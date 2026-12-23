-- 003. 프로젝트 만들기, 초대, 역할 변경, 이탈과 보관
--
-- 구성원과 권한을 바꾸는 일은 모두 아래 함수로만 한다. 앱 계정에는 테이블 쓰기 권한을 주지 않는다.
-- 함수는 현재 요청의 사용자(mandu.user_id)를 기준으로 허용 여부를 직접 판단하므로,
-- API가 확인을 빠뜨려도 허용되지 않은 변경은 저장되지 않는다. 명시하지 않은 동작은 거부한다.
--
-- 거절 사유는 SQLSTATE로 구분한다.
--   MD400 요청 내용이 맞지 않음   MD403 없거나 허용되지 않음   MD409 대상이 그사이 바뀜(버전 불일치)
-- 참여하지 않은 프로젝트와 없는 프로젝트는 같은 MD403으로 거절한다.

alter table mandu.projects
  add column state text not null default 'active' check (state in ('active', 'archived'));

-- 초대. 대상 계정을 정해서 만들고 그 계정만 수락할 수 있다.
create table mandu.invitations (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  project_id bigint not null references mandu.projects (id) on delete restrict,
  target_user_id bigint not null references mandu.users (id) on delete restrict,
  invited_by bigint not null references mandu.users (id) on delete restrict,
  role text not null check (role in ('admin', 'member', 'viewer')),
  state text not null default 'open' check (state in ('open', 'accepted', 'declined', 'canceled')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at timestamptz
);
-- 한 프로젝트에서 한 계정에게 열려 있는 초대는 하나.
create unique index invitations_one_open_idx on mandu.invitations (project_id, target_user_id) where state = 'open';
create index invitations_target_idx on mandu.invitations (target_user_id) where state = 'open';
create index invitations_invited_by_idx on mandu.invitations (invited_by);
alter table mandu.invitations enable row level security;

-- 처리한 쓰기 요청. 같은 요청 번호가 다시 오면 저장한 결과를 돌려주고, 내용이 다르면 충돌로 거절한다.
create table mandu.operations (
  user_id bigint not null references mandu.users (id) on delete cascade,
  operation_id uuid not null,
  action text not null check (length(action) between 1 and 64),
  request_digest bytea not null check (octet_length(request_digest) = 32),
  -- 결과가 속한 프로젝트. 다시 돌려주기 전에 지금도 구성원인지 확인한다.
  project_id bigint references mandu.projects (id) on delete cascade,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);
create index operations_project_id_idx on mandu.operations (project_id);
alter table mandu.operations enable row level security;

create policy operations_select_own on mandu.operations
  for select to mandu_app
  using (user_id = (select mandu.current_user_id()));
create policy operations_insert_own on mandu.operations
  for insert to mandu_app
  with check (user_id = (select mandu.current_user_id()));
grant select, insert on mandu.operations to mandu_app;

-- ---------------------------------------------------------------------------
-- 내부 도우미. 아래 공개 함수 안에서만 부른다(앱 계정에는 실행 권한이 없다).
-- ---------------------------------------------------------------------------

create function mandu_private.deny() returns void
language plpgsql immutable
set search_path = ''
as $$ begin raise exception using errcode = 'MD403', message = 'Not found or not allowed'; end $$;

create function mandu_private.reject(p_reason text) returns void
language plpgsql immutable
set search_path = ''
as $$ begin raise exception using errcode = 'MD400', message = p_reason; end $$;

-- 현재 요청의 사용자. 범위가 없거나 정지된 계정이면 거절한다.
create function mandu_private.require_user() returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_user bigint;
begin
  select u.id into v_user from mandu.users u where u.id = mandu.current_user_id() and u.disabled_at is null;
  if v_user is null then perform mandu_private.deny(); end if;
  return v_user;
end $$;

-- 그 사용자의 활성 역할. 구성원이 아니면 null.
create function mandu_private.role_of(p_project_id bigint, p_user_id bigint) returns text
language sql stable
set search_path = ''
as $$
  select m.role from mandu.memberships m
  where m.project_id = p_project_id and m.user_id = p_user_id and m.state = 'active'
$$;

-- 역할의 서열. 숫자가 클수록 권한이 크다.
create function mandu_private.rank(p_role text) returns int
language sql immutable
set search_path = ''
as $$ select case p_role when 'owner' then 4 when 'admin' then 3 when 'member' then 2 when 'viewer' then 1 else 0 end $$;

-- 프로젝트 행을 잠그고 돌려준다. 같은 프로젝트의 구성원 변경이 한 번에 하나씩만 진행된다.
create function mandu_private.lock_project(p_project uuid) returns mandu.projects
language plpgsql volatile
set search_path = ''
as $$
declare
  v_project mandu.projects;
begin
  select * into v_project from mandu.projects p where p.public_id = p_project for update;
  if not found then perform mandu_private.deny(); end if;
  return v_project;
end $$;

-- 버전을 대조하고 보관 여부를 확인한다. 구성원 확인을 마친 뒤에 부른다.
create function mandu_private.require_current(p_project mandu.projects, p_expected_version bigint) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_project.version <> p_expected_version then
    raise exception using errcode = 'MD409', message = 'The project changed since it was read';
  end if;
  if p_project.state <> 'active' then perform mandu_private.deny(); end if;
end $$;

-- 초대한 사람의 지금 역할로 그 역할을 줄 수 있는지.
create function mandu_private.can_grant(p_actor_role text, p_role text) returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when p_actor_role = 'owner' then p_role in ('admin', 'member', 'viewer')
    when p_actor_role = 'admin' then p_role in ('member', 'viewer')
    else false
  end
$$;

-- 권한이 줄거나 사라진 사람이 보낸 초대 중, 지금 권한으로는 줄 수 없는 것을 닫는다.
create function mandu_private.close_invitations_beyond(p_project_id bigint, p_user_id bigint) returns void
language sql volatile
set search_path = ''
as $$
  update mandu.invitations i
  set state = 'canceled', closed_at = now()
  where i.project_id = p_project_id and i.invited_by = p_user_id and i.state = 'open'
    and not coalesce(mandu_private.can_grant(mandu_private.role_of(p_project_id, p_user_id), i.role), false)
$$;

-- ---------------------------------------------------------------------------
-- 프로젝트
-- ---------------------------------------------------------------------------

-- 설치 운영자가 허용한 계정만 만든다. 만든 사람이 첫 소유자가 된다.
create function mandu.create_project(p_name text, p_time_zone text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_name text := btrim(coalesce(p_name, ''));
  v_id bigint;
  v_public uuid;
begin
  if not (select u.can_create_projects from mandu.users u where u.id = v_user) then perform mandu_private.deny(); end if;
  if length(v_name) not between 1 and 120 then perform mandu_private.reject('Project name must be 1 to 120 characters'); end if;
  if p_time_zone is null or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_time_zone) then
    perform mandu_private.reject('Unknown time zone');
  end if;

  insert into mandu.projects (name, time_zone, owner_id) values (v_name, p_time_zone, v_user)
  returning id, public_id into v_id, v_public;
  insert into mandu.memberships (project_id, user_id, role) values (v_id, v_user, 'owner');
  return v_public;
end $$;

create function mandu.set_project_state(p_project uuid, p_state text, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
begin
  -- 보관과 복원은 소유자만 한다.
  if mandu_private.role_of(v_project.id, v_user) is distinct from 'owner' then perform mandu_private.deny(); end if;
  if p_state not in ('active', 'archived') then perform mandu_private.reject('Unknown state'); end if;
  if v_project.version <> p_expected_version then
    raise exception using errcode = 'MD409', message = 'The project changed since it was read';
  end if;
  if v_project.state = p_state then perform mandu_private.reject('The project is already in that state'); end if;

  update mandu.projects set state = p_state, version = version + 1 where id = v_project.id;
  return v_project.version + 1;
end $$;

-- ---------------------------------------------------------------------------
-- 초대
-- ---------------------------------------------------------------------------

create function mandu.invite(p_project uuid, p_account uuid, p_role text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_actor_role text := mandu_private.role_of(v_project.id, v_user);
  v_target bigint;
  v_invitation mandu.invitations;
begin
  if v_actor_role is null then perform mandu_private.deny(); end if;
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then perform mandu_private.reject('Role must be admin, member or viewer'); end if;
  if not mandu_private.can_grant(v_actor_role, p_role) then perform mandu_private.deny(); end if;
  if v_project.state <> 'active' then perform mandu_private.deny(); end if;

  select u.id into v_target from mandu.users u where u.public_id = p_account and u.disabled_at is null;
  if v_target is null then perform mandu_private.reject('No such account'); end if;
  if v_target = v_user or mandu_private.role_of(v_project.id, v_target) is not null then
    perform mandu_private.reject('That account is already a member');
  end if;

  -- 같은 계정에게 보낸 이전 초대는 닫고 새 초대만 남긴다.
  update mandu.invitations i set state = 'canceled', closed_at = now()
  where i.project_id = v_project.id and i.target_user_id = v_target and i.state = 'open';

  insert into mandu.invitations (project_id, target_user_id, invited_by, role, expires_at)
  values (v_project.id, v_target, v_user, p_role, now() + interval '7 days')
  returning * into v_invitation;

  return jsonb_build_object('id', v_invitation.public_id, 'role', v_invitation.role, 'expiresAt', v_invitation.expires_at);
end $$;

-- 내가 받은, 아직 쓸 수 있는 초대.
create function mandu.my_invitations() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.public_id,
    'projectName', p.name,
    'role', i.role,
    'invitedBy', inviter.display_name,
    'expiresAt', i.expires_at
  ) order by i.created_at desc, i.id desc), '[]'::jsonb)
  from mandu.invitations i
  join mandu.projects p on p.id = i.project_id
  join mandu.users inviter on inviter.id = i.invited_by
  where i.target_user_id = mandu_private.require_user() and i.state = 'open' and i.expires_at > now()
$$;

-- 프로젝트에서 보낸, 아직 열려 있는 초대. 소유자와 관리자만 본다.
create function mandu.project_invitations(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or coalesce(mandu_private.role_of(v_project_id, v_user), '') not in ('owner', 'admin') then
    perform mandu_private.deny();
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.public_id,
      'role', i.role,
      'account', jsonb_build_object('id', target.public_id, 'displayName', target.display_name),
      'invitedBy', inviter.display_name,
      'expiresAt', i.expires_at
    ) order by i.created_at desc, i.id desc), '[]'::jsonb)
    from mandu.invitations i
    join mandu.users target on target.id = i.target_user_id
    join mandu.users inviter on inviter.id = i.invited_by
    where i.project_id = v_project_id and i.state = 'open' and i.expires_at > now()
  );
end $$;

-- 대상 계정만 수락한다. 수락하는 시점에 초대한 사람의 권한과 프로젝트 상태를 다시 확인한다.
create function mandu.accept_invitation(p_invitation uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_invitation mandu.invitations;
  v_project mandu.projects;
begin
  select * into v_invitation from mandu.invitations i
  where i.public_id = p_invitation and i.target_user_id = v_user and i.state = 'open' and i.expires_at > now();
  if not found then perform mandu_private.deny(); end if;

  select * into v_project from mandu.projects p where p.id = v_invitation.project_id for update;
  -- 프로젝트를 잠근 뒤 초대를 다시 읽는다. 그사이 취소됐을 수 있다.
  select * into v_invitation from mandu.invitations i where i.id = v_invitation.id and i.state = 'open' for update;
  if not found then perform mandu_private.deny(); end if;

  if v_project.state <> 'active' then perform mandu_private.deny(); end if;
  if not coalesce(mandu_private.can_grant(mandu_private.role_of(v_project.id, v_invitation.invited_by), v_invitation.role), false) then
    perform mandu_private.deny();
  end if;
  -- 이미 구성원이면 초대로 역할을 바꾸지 않는다.
  if mandu_private.role_of(v_project.id, v_user) is not null then perform mandu_private.deny(); end if;

  insert into mandu.memberships (project_id, user_id, role) values (v_project.id, v_user, v_invitation.role)
  on conflict (project_id, user_id) do update set role = excluded.role, state = 'active', updated_at = now();
  update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
  update mandu.projects set version = version + 1 where id = v_project.id;
  return v_project.public_id;
end $$;

create function mandu.decline_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  update mandu.invitations i set state = 'declined', closed_at = now()
  where i.public_id = p_invitation and i.target_user_id = v_user and i.state = 'open';
  if not found then perform mandu_private.deny(); end if;
end $$;

-- 초대를 보낼 수 있는 사람이 취소한다. 관리자는 구성원·열람자 초대만 취소한다.
create function mandu.cancel_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_invitation mandu.invitations;
begin
  select * into v_invitation from mandu.invitations i where i.public_id = p_invitation and i.state = 'open' for update;
  if not found then perform mandu_private.deny(); end if;
  if not coalesce(mandu_private.can_grant(mandu_private.role_of(v_invitation.project_id, v_user), v_invitation.role), false) then
    perform mandu_private.deny();
  end if;
  update mandu.invitations set state = 'canceled', closed_at = now() where id = v_invitation.id;
end $$;

-- ---------------------------------------------------------------------------
-- 역할 변경, 제외, 탈퇴
-- ---------------------------------------------------------------------------

create function mandu.change_role(p_project uuid, p_account uuid, p_role text, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_actor_role text := mandu_private.role_of(v_project.id, v_user);
  v_target bigint;
  v_target_role text;
begin
  if v_actor_role is null then perform mandu_private.deny(); end if;
  select u.id into v_target from mandu.users u where u.public_id = p_account;
  v_target_role := mandu_private.role_of(v_project.id, v_target);
  -- 자기 역할과 소유자의 역할은 여기서 바꿀 수 없다.
  if v_target_role is null or v_target = v_user or v_target_role = 'owner' then perform mandu_private.deny(); end if;
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then perform mandu_private.reject('Role must be admin, member or viewer'); end if;
  -- 지금 역할과 새 역할 모두 자기가 줄 수 있는 범위여야 한다.
  if not (mandu_private.can_grant(v_actor_role, v_target_role) and mandu_private.can_grant(v_actor_role, p_role)) then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  update mandu.memberships set role = p_role, updated_at = now() where project_id = v_project.id and user_id = v_target;
  if mandu_private.rank(p_role) < mandu_private.rank(v_target_role) then
    -- 권한이 줄면 접근 버전을 올리고, 그 사람이 보낸 초대 중 이제 줄 수 없는 것을 닫는다.
    perform mandu_private.close_invitations_beyond(v_project.id, v_target);
    update mandu.projects set access_version = access_version + 1 where id = v_project.id;
  end if;
  update mandu.projects set version = version + 1 where id = v_project.id;
  return v_project.version + 1;
end $$;

create function mandu.remove_member(p_project uuid, p_account uuid, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_actor_role text := mandu_private.role_of(v_project.id, v_user);
  v_target bigint;
  v_target_role text;
begin
  if v_actor_role is null then perform mandu_private.deny(); end if;
  select u.id into v_target from mandu.users u where u.public_id = p_account;
  v_target_role := mandu_private.role_of(v_project.id, v_target);
  if v_target_role is null or v_target = v_user or not mandu_private.can_grant(v_actor_role, v_target_role) then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  update mandu.memberships set state = 'removed', updated_at = now() where project_id = v_project.id and user_id = v_target;
  perform mandu_private.close_invitations_beyond(v_project.id, v_target);
  update mandu.projects set access_version = access_version + 1, version = version + 1 where id = v_project.id;
  return v_project.version + 1;
end $$;

-- 스스로 나간다. 소유자는 후임에게 넘기기 전에는 나갈 수 없다.
create function mandu.leave_project(p_project uuid, p_expected_version bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_role text := mandu_private.role_of(v_project.id, v_user);
begin
  if v_role is null or v_role = 'owner' then perform mandu_private.deny(); end if;
  if v_project.version <> p_expected_version then
    raise exception using errcode = 'MD409', message = 'The project changed since it was read';
  end if;

  update mandu.memberships set state = 'removed', updated_at = now() where project_id = v_project.id and user_id = v_user;
  perform mandu_private.close_invitations_beyond(v_project.id, v_user);
  update mandu.projects set access_version = access_version + 1, version = version + 1 where id = v_project.id;
end $$;

grant execute on function
  mandu.create_project(text, text),
  mandu.set_project_state(uuid, text, bigint),
  mandu.invite(uuid, uuid, text),
  mandu.my_invitations(),
  mandu.project_invitations(uuid),
  mandu.accept_invitation(uuid),
  mandu.decline_invitation(uuid),
  mandu.cancel_invitation(uuid),
  mandu.change_role(uuid, uuid, text, bigint),
  mandu.remove_member(uuid, uuid, bigint),
  mandu.leave_project(uuid, bigint)
to mandu_app;
