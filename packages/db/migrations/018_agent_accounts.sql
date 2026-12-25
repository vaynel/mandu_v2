-- 018. AI 팀원 계정을 사람 계정과 구분하고 권한을 정한다
--
-- 지금까지 AI 팀원은 발급자(issuer)만 다른 보통 계정이었다. 받은 역할의 권한을 사람과 똑같이 가졌고,
-- 자기 업무의 리뷰를 스스로 통과시키거나 자기 업무에 온 수정 요청을 반려할 수 있었다.
--
-- 1. 계정에 종류(kind)와 책임지는 사람(managed_by)을 둔다. AI 계정은 책임지는 사람이 있고 그 사람이 정지되지 않았을 때만 쓸 수 있다.
-- 2. mandu_private.role_of가 AI 계정에는 저장된 역할 대신 'agent'를 돌려준다. 역할을 'owner', 'admin', 'member'로 견주는
--    기존 함수와 앞으로의 함수는 따로 적지 않는 한 AI를 거절한다. AI에게 허용하는 곳만 'agent'를 적는다.
-- 3. AI 팀원이 할 수 있는 것과 없는 것
--    허용  업무 등록, 자기 업무(만들었거나 맡은 것)의 수정과 시작과 작업 단계 넘기기, 그림과 선행 업무, 남의 업무에 수정 요청,
--          남의 업무의 리뷰 통과와 되돌리기(만들지도 맡지도 넘기지도 않았고 그 업무에서 작업한 적도 없을 때),
--          자기 업무에 온 수정 요청의 승인, 자기가 올린 요청 거두기
--    불가  자기 업무의 판단 단계, 시작한 업무의 책임자 바꾸기, 리뷰 필수 업무의 코드 리뷰, 최종 승인, 수정 요청의 반려, 초대와 역할 변경과 제외,
--          초대 수락과 거절(책임지는 사람이 한다), 프로젝트 나가기와 만들기, 보관, 팀장 역할과 소유권 받기, 업무 삭제와 보류와 취소
-- 4. 사람 이름을 주는 조회에 그 사람의 종류를 함께 싣는다. AI가 통과시키거나 승인한 것이 사람이 한 것처럼 보이지 않게 한다.
--
-- 사람 계정의 권한은 바꾸지 않는다. 아래에서 다시 만드는 함수는 AI에 관한 조건과 돌려주는 값의 종류 칸만 더했다.

-- ---------------------------------------------------------------------------
-- 계정의 종류와 책임지는 사람
-- ---------------------------------------------------------------------------

alter table mandu.users
  add column kind text not null default 'human' check (kind in ('human', 'agent')),
  -- AI 계정을 책임지는 사람. 사람 계정은 비운다.
  add column managed_by bigint,
  -- 책임지는 사람이 사람 계정임을 아래 외래 키로 보장하려고 두는 칸. 직접 쓰지 않는다.
  add column manager_kind text generated always as (case when managed_by is not null then 'human' end) stored;

-- 운영자가 준 권한은 사람 계정에만 둔다. 제약을 걸기 전에 이미 있는 AI 계정의 값을 맞춘다.
update mandu.users
set kind = 'agent', is_install_admin = false, can_create_projects = false
where issuer = 'urn:mandu:dev-host:agent';

alter table mandu.users
  add constraint users_id_kind_key unique (id, kind),
  -- 책임지는 사람은 사람 계정이어야 한다. AI를 책임지고 있는 계정을 AI로 바꾸는 것도 이 제약이 막는다.
  add constraint users_managed_by_fkey foreign key (managed_by, manager_kind) references mandu.users (id, kind) on delete restrict,
  add constraint users_manager_only_for_agent_check check (kind = 'agent' or managed_by is null),
  -- AI 계정에는 설치 관리 권한과 프로젝트 생성 권한을 줄 수 없다.
  add constraint users_agent_no_install_rights_check check (kind = 'human' or (not is_install_admin and not can_create_projects));
-- 책임지는 AI에게 온 초대를 찾을 때와 외래 키 확인에 쓴다.
create index users_managed_by_idx on mandu.users (managed_by) where managed_by is not null;

-- 이미 있는 AI 계정의 책임지는 사람을 정한다. 이름이나 계정을 여기에 적지 않고 규칙으로 정한다.
--   그 AI가 활성 구성원인 프로젝트의 소유자(정지되지 않은 사람)가 한 명뿐이면 그 사람.
--   소유자가 여럿이거나 참여한 프로젝트가 없으면 정하지 않는다. 그 AI 계정은 책임지는 사람이 정해질 때까지 모든 요청이 거절되고,
--   운영자가 packages/db/src/cli.ts의 agent set-manager 명령으로 정한다.
update mandu.users a
set managed_by = found.owner_id
from (
  select m.user_id as agent_id, min(o.id) as owner_id
  from mandu.memberships m
  join mandu.projects p on p.id = m.project_id
  join mandu.users o on o.id = p.owner_id and o.kind = 'human' and o.disabled_at is null
  where m.state = 'active'
  group by m.user_id
  having count(distinct o.id) = 1
) found
where a.id = found.agent_id and a.kind = 'agent';

-- AI 계정은 팀원 역할만 가진다. 팀장으로 들어와 있던 AI 계정은 팀원으로 내리고, 팀원이 아닌 역할로 보낸 초대는 닫는다.
-- 프로젝트의 소유자인 AI 계정은 여기서 고칠 수 없다(소유자를 정할 사람이 없다). 그 계정도 아래 role_of가 'agent'로 다루므로
-- 소유자의 권한은 쓰지 못하며, 운영자가 소유자를 사람으로 바꿔야 한다.
update mandu.memberships m set role = 'member', updated_at = now()
from mandu.users u
where u.id = m.user_id and u.kind = 'agent' and m.role = 'admin';

update mandu.invitations i set state = 'canceled', closed_at = now()
from mandu.users u
where u.id = i.target_user_id and u.kind = 'agent' and i.state = 'open' and i.role <> 'member';

do $$
declare
  v_unmanaged int := (select count(*) from mandu.users u where u.kind = 'agent' and u.managed_by is null);
  v_owning int := (select count(*) from mandu.memberships m join mandu.users u on u.id = m.user_id where u.kind = 'agent' and m.role = 'owner' and m.state = 'active');
begin
  if v_unmanaged > 0 then
    raise notice 'AI 계정 %개의 책임지는 사람을 정하지 못했습니다. 정할 때까지 그 계정의 요청은 거절됩니다. agent set-manager 명령으로 정하세요.', v_unmanaged;
  end if;
  if v_owning > 0 then
    raise notice 'AI 계정이 소유자인 프로젝트가 %개 있습니다. AI 계정은 소유자의 권한을 쓸 수 없으므로 소유자를 사람으로 바꿔야 합니다.', v_owning;
  end if;
end $$;

-- 어느 경로로 구성원을 넣거나 역할을 바꾸든 AI 계정이 팀원이 아닌 역할을 갖지 못하게 한다.
create function mandu_private.refuse_agent_role() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.role <> 'member' and exists (select 1 from mandu.users u where u.id = new.user_id and u.kind = 'agent') then
    perform mandu_private.reject('project.agent_role');
  end if;
  return new;
end $$;

create trigger memberships_refuse_agent_role
  before insert or update of role, user_id on mandu.memberships
  for each row execute function mandu_private.refuse_agent_role();

-- ---------------------------------------------------------------------------
-- 사용자와 역할을 읽는 도우미
-- ---------------------------------------------------------------------------

create function mandu_private.is_agent(p_user_id bigint) returns boolean
language sql stable
set search_path = ''
as $$ select exists (select 1 from mandu.users u where u.id = p_user_id and u.kind = 'agent') $$;

-- 현재 요청의 사용자. 범위가 없거나 정지된 계정이면 거절한다.
-- AI 계정은 책임지는 사람이 있고 그 사람이 정지되지 않았을 때만 통과한다. 사람을 정지하면 그 사람의 AI도 함께 멈춘다.
create or replace function mandu_private.require_user() returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_user bigint;
begin
  select u.id into v_user
  from mandu.users u
  where u.id = mandu.current_user_id() and u.disabled_at is null
    and (u.kind = 'human' or exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null));
  if v_user is null then perform mandu_private.deny(); end if;
  return v_user;
end $$;

-- 구성원 행에 저장된 역할. 권한을 판단할 때가 아니라, 역할을 바꾸거나 제외할 대상의 지금 역할을 읽을 때만 쓴다.
create function mandu_private.stored_role(p_project_id bigint, p_user_id bigint) returns text
language sql stable
set search_path = ''
as $$
  select m.role from mandu.memberships m
  where m.project_id = p_project_id and m.user_id = p_user_id and m.state = 'active'
$$;

-- 그 사용자가 이 프로젝트에서 무엇을 할 수 있는지 판단할 때 쓰는 역할. 구성원이 아니면 null.
-- AI 계정은 저장된 역할과 상관없이 'agent'다. 'owner', 'admin', 'member'로 허용하는 조건은 AI에게 열리지 않는다.
create or replace function mandu_private.role_of(p_project_id bigint, p_user_id bigint) returns text
language sql stable
set search_path = ''
as $$
  select case when u.kind = 'agent' then 'agent' else m.role end
  from mandu.memberships m
  join mandu.users u on u.id = m.user_id
  where m.project_id = p_project_id and m.user_id = p_user_id and m.state = 'active'
$$;

-- 이름과 함께 그 계정이 사람인지 AI인지를 싣는다. 없으면 null.
create function mandu_private.person(p_user_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object('id', u.public_id, 'displayName', u.display_name, 'kind', u.kind) from mandu.users u where u.id = p_user_id
$$;

-- ---------------------------------------------------------------------------
-- 로그인과 세션
-- ---------------------------------------------------------------------------

-- 로그인 서버로 들어오는 로그인은 사람 계정에만 닿는다. AI 계정은 정지된 계정처럼 빈 결과를 받는다.
create or replace function mandu.sign_in(p_issuer text, p_subject text, p_display_name text, p_email text)
returns table (id bigint, public_id uuid, display_name text, is_install_admin boolean, can_create_projects boolean)
language sql volatile security definer
set search_path = ''
as $$
  insert into mandu.users as u (issuer, subject, display_name, email, last_login_at)
  values (p_issuer, p_subject, p_display_name, p_email, now())
  on conflict (issuer, subject) do update
    set display_name = excluded.display_name,
        email = excluded.email,
        last_login_at = excluded.last_login_at
    where u.disabled_at is null and u.kind = 'human'
  returning u.id, u.public_id, u.display_name, u.is_install_admin, u.can_create_projects
$$;

-- 세션의 계정에 종류를 함께 돌려준다. 돌려주는 칸이 늘어 함수를 다시 만든다.
-- 행 보안으로 직접 읽는 조회(참여 프로젝트 목록)도 막히도록, 책임지는 사람이 없거나 정지된 AI 계정의 세션은 여기서부터 거절한다.
drop function mandu.find_session(bytea);

create function mandu.find_session(p_token_hash bytea)
returns table (user_id bigint, public_id uuid, display_name text, is_install_admin boolean, can_create_projects boolean, kind text)
language sql stable security definer
set search_path = ''
as $$
  select u.id, u.public_id, u.display_name, u.is_install_admin, u.can_create_projects, u.kind
  from mandu.sessions s
  join mandu.users u on u.id = s.user_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.disabled_at is null
    and (u.kind = 'human' or exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null))
$$;

grant execute on function mandu.find_session(bytea) to mandu_app;

-- ---------------------------------------------------------------------------
-- 프로젝트: 만들기, 구성원 목록, 나가기
-- ---------------------------------------------------------------------------

-- 설치 운영자가 허용한 사람 계정만 만든다. AI 계정에는 그 권한을 줄 수 없고(제약), 여기서도 거절한다.
create or replace function mandu.create_project(p_name text, p_time_zone text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_name text := btrim(coalesce(p_name, ''));
  v_id bigint;
  v_public uuid;
begin
  if not coalesce((select u.can_create_projects and u.kind = 'human' from mandu.users u where u.id = v_user), false) then perform mandu_private.deny(); end if;
  if length(v_name) not between 1 and 120 then perform mandu_private.reject('Project name must be 1 to 120 characters'); end if;
  if p_time_zone is null or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_time_zone) then
    perform mandu_private.reject('Unknown time zone');
  end if;

  insert into mandu.projects (name, time_zone, owner_id) values (v_name, p_time_zone, v_user)
  returning id, public_id into v_id, v_public;
  insert into mandu.memberships (project_id, user_id, role) values (v_id, v_user, 'owner');
  return v_public;
end $$;

-- 프로젝트의 활성 구성원. 구성원에게만 준다. AI 팀원에는 책임지는 사람의 이름을 함께 싣는다.
-- 책임지는 사람은 이 프로젝트의 구성원이 아닐 수 있어 행 보안으로는 읽을 수 없다. 이름만 싣고 계정 코드는 싣지 않는다.
create function mandu.project_members(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', u.public_id,
      'displayName', u.display_name,
      'role', m.role,
      'kind', u.kind,
      'managedBy', (select jsonb_build_object('displayName', g.display_name) from mandu.users g where g.id = u.managed_by)
    -- 소유자, 팀장, 팀원 순. 같은 역할 안에서는 이름 순.
    ) order by array_position(array['owner', 'admin', 'member'], m.role), u.display_name, u.id), '[]'::jsonb)
    from mandu.memberships m
    join mandu.users u on u.id = m.user_id
    where m.project_id = v_project_id and m.state = 'active'
  );
end $$;

grant execute on function mandu.project_members(uuid) to mandu_app;

-- 스스로 나간다. 소유자는 후임에게 넘기기 전에는 나갈 수 없고, 보관 중에는 나가지 못한다.
-- AI 팀원은 스스로 나가지 못한다. 구성원을 바꾸는 일이라 사람이 제외한다.
create or replace function mandu.leave_project(p_project uuid, p_expected_version bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_role text := mandu_private.role_of(v_project.id, v_user);
begin
  if v_role is null or v_role = 'owner' then perform mandu_private.deny(); end if;
  if v_role = 'agent' then perform mandu_private.reject('project.agent_leave'); end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  update mandu.memberships set state = 'removed', updated_at = now() where project_id = v_project.id and user_id = v_user;
  perform mandu_private.close_invitations_beyond(v_project.id, v_user);
  update mandu.projects set access_version = access_version + 1, version = version + 1 where id = v_project.id;
end $$;

-- ---------------------------------------------------------------------------
-- 초대: AI 계정은 팀원으로만 초대하고, 책임지는 사람이 수락하거나 거절한다
-- ---------------------------------------------------------------------------

create or replace function mandu.invite(p_project uuid, p_account uuid, p_role text) returns jsonb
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
  if p_role is null or p_role not in ('admin', 'member') then perform mandu_private.reject('Role must be admin or member'); end if;
  if not mandu_private.can_grant(v_actor_role, p_role) then perform mandu_private.deny(); end if;
  if v_project.state <> 'active' then perform mandu_private.deny(); end if;

  select u.id into v_target from mandu.users u where u.public_id = p_account and u.disabled_at is null;
  if v_target is null then perform mandu_private.reject('No such account'); end if;
  if v_target = v_user or mandu_private.role_of(v_project.id, v_target) is not null then
    perform mandu_private.reject('That account is already a member');
  end if;
  -- AI 팀원은 팀장이 될 수 없다.
  if p_role <> 'member' and mandu_private.is_agent(v_target) then perform mandu_private.reject('project.agent_role'); end if;

  -- 같은 계정에게 보낸 이전 초대는 닫고 새 초대만 남긴다.
  -- 다만 자기가 취소할 수 없는 초대(팀장이 본 소유자의 팀장 초대)는 새 초대로 바꿀 수도 없다.
  if exists (
    select 1 from mandu.invitations i
    where i.project_id = v_project.id and i.target_user_id = v_target and i.state = 'open'
      and not mandu_private.can_grant(v_actor_role, i.role)
  ) then
    perform mandu_private.deny();
  end if;
  update mandu.invitations i set state = 'canceled', closed_at = now()
  where i.project_id = v_project.id and i.target_user_id = v_target and i.state = 'open';

  insert into mandu.invitations (project_id, target_user_id, invited_by, role, expires_at)
  values (v_project.id, v_target, v_user, p_role, now() + interval '7 days')
  returning * into v_invitation;

  return jsonb_build_object('id', v_invitation.public_id, 'role', v_invitation.role, 'expiresAt', v_invitation.expires_at);
end $$;

-- 내가 받은, 지금 수락할 수 있는 초대. 보관된 프로젝트나 권한을 잃은 사람이 보낸 초대는 보이지 않는다.
-- 내가 책임지는 AI 팀원에게 온 초대도 함께 나온다(for에 그 AI 계정). AI 계정 자신에게는 아무것도 나오지 않는다.
create or replace function mandu.my_invitations() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.public_id,
      'projectName', p.name,
      'role', i.role,
      'invitedBy', inviter.display_name,
      'invitedByKind', inviter.kind,
      'for', case when target.id = v_user then null else mandu_private.person(target.id) end,
      'expiresAt', i.expires_at
    ) order by i.created_at desc, i.id desc), '[]'::jsonb)
    from mandu.invitations i
    join mandu.projects p on p.id = i.project_id and p.state = 'active'
    join mandu.users inviter on inviter.id = i.invited_by
    join mandu.users target on target.id = i.target_user_id
    where i.state = 'open' and i.expires_at > now()
      and (
        (target.id = v_user and target.kind = 'human')
        or (target.kind = 'agent' and target.managed_by = v_user and target.disabled_at is null)
      )
      and mandu_private.inviter_can_still_grant(i)
  );
end $$;

-- 프로젝트에서 보낸, 아직 열려 있는 초대. 소유자와 팀장만 본다.
create or replace function mandu.project_invitations(p_project uuid) returns jsonb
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
      'account', mandu_private.person(target.id),
      'invitedBy', inviter.display_name,
      'invitedByKind', inviter.kind,
      'expiresAt', i.expires_at
    ) order by i.created_at desc, i.id desc), '[]'::jsonb)
    from mandu.invitations i
    join mandu.users target on target.id = i.target_user_id
    join mandu.users inviter on inviter.id = i.invited_by
    where i.project_id = v_project_id and i.state = 'open' and i.expires_at > now()
  );
end $$;

-- 사람에게 온 초대는 그 사람만, AI 팀원에게 온 초대는 그 AI를 책임지는 사람만 수락한다. AI 계정은 스스로 수락하지 못한다.
-- 수락하는 시점에 초대한 사람의 권한과 프로젝트 상태를 다시 확인한다.
-- 소유권 이전 요청을 수락하면 받는 사람이 소유자가 되고 이전 소유자는 팀장이 된다. 둘을 한 번에 저장한다.
create or replace function mandu.accept_invitation(p_invitation uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_invitation mandu.invitations;
  v_project mandu.projects;
  v_target bigint;
  v_target_is_agent boolean;
begin
  select i.* into v_invitation
  from mandu.invitations i
  join mandu.users target on target.id = i.target_user_id
  where i.public_id = p_invitation and i.state = 'open' and i.expires_at > now()
    and (i.target_user_id = v_user or (target.kind = 'agent' and target.managed_by = v_user and target.disabled_at is null));
  if not found then perform mandu_private.deny(); end if;
  v_target := v_invitation.target_user_id;
  v_target_is_agent := mandu_private.is_agent(v_target);
  -- 자기에게 온 초대를 AI 계정이 부른 경우다.
  if v_target = v_user and v_target_is_agent then perform mandu_private.reject('invitation.by_manager'); end if;

  select * into v_project from mandu.projects p where p.id = v_invitation.project_id for update;
  -- 프로젝트를 잠근 뒤 초대를 다시 읽는다. 그사이 취소됐을 수 있다.
  select * into v_invitation from mandu.invitations i where i.id = v_invitation.id and i.state = 'open' for update;
  if not found then perform mandu_private.deny(); end if;

  if v_project.state <> 'active' then perform mandu_private.deny(); end if;
  if not mandu_private.inviter_can_still_grant(v_invitation) then perform mandu_private.deny(); end if;
  -- AI 팀원은 팀원으로만 들어온다. 소유권 이전 요청도 받지 못한다.
  if v_target_is_agent and v_invitation.role <> 'member' then perform mandu_private.deny(); end if;

  if v_invitation.role = 'owner' then
    -- 소유자는 프로젝트마다 한 명이라 이전 소유자를 먼저 팀장으로 내린다.
    update mandu.memberships set role = 'admin', updated_at = now() where project_id = v_project.id and user_id = v_invitation.invited_by;
    update mandu.memberships set role = 'owner', updated_at = now() where project_id = v_project.id and user_id = v_target;
    update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
    -- 이전 소유자의 권한이 줄었으므로 접근 버전을 올리고, 팀장으로는 줄 수 없는 초대를 닫는다.
    perform mandu_private.close_invitations_beyond(v_project.id, v_invitation.invited_by);
    update mandu.projects set owner_id = v_target, access_version = access_version + 1, version = version + 1 where id = v_project.id;
    return v_project.public_id;
  end if;

  -- 이미 구성원이면 초대로 역할을 바꾸지 않는다.
  if mandu_private.role_of(v_project.id, v_target) is not null then perform mandu_private.deny(); end if;

  insert into mandu.memberships (project_id, user_id, role) values (v_project.id, v_target, v_invitation.role)
  on conflict (project_id, user_id) do update set role = excluded.role, state = 'active', updated_at = now();
  update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
  update mandu.projects set version = version + 1 where id = v_project.id;
  return v_project.public_id;
end $$;

-- 거절도 수락과 같은 사람이 한다. AI 계정은 자기에게 온 초대를 스스로 거절하지 못한다.
create or replace function mandu.decline_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  if mandu_private.is_agent(v_user) then
    if exists (select 1 from mandu.invitations i where i.public_id = p_invitation and i.target_user_id = v_user and i.state = 'open') then
      perform mandu_private.reject('invitation.by_manager');
    end if;
    perform mandu_private.deny();
  end if;
  update mandu.invitations i set state = 'declined', closed_at = now()
  from mandu.users target
  where i.public_id = p_invitation and i.state = 'open' and target.id = i.target_user_id
    and (target.id = v_user or (target.kind = 'agent' and target.managed_by = v_user and target.disabled_at is null));
  if not found then perform mandu_private.deny(); end if;
end $$;

-- ---------------------------------------------------------------------------
-- 역할 변경, 제외, 소유권 이전: 대상이 AI 팀원일 때
-- ---------------------------------------------------------------------------

-- 대상의 지금 역할은 저장된 값으로 읽는다(role_of는 AI에 'agent'를 돌려주어 누구도 줄 수 없는 역할이 된다).
create or replace function mandu.change_role(p_project uuid, p_account uuid, p_role text, p_expected_version bigint) returns bigint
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
  v_target_role := mandu_private.stored_role(v_project.id, v_target);
  -- 자기 역할과 소유자의 역할은 여기서 바꿀 수 없다. 소유자는 소유권 이전으로만 바뀐다.
  if v_target_role is null or v_target = v_user or v_target_role = 'owner' then perform mandu_private.deny(); end if;
  if p_role is null or p_role not in ('admin', 'member') then perform mandu_private.reject('Role must be admin or member'); end if;
  -- 지금 역할과 새 역할 모두 자기가 줄 수 있는 범위여야 한다.
  if not (mandu_private.can_grant(v_actor_role, v_target_role) and mandu_private.can_grant(v_actor_role, p_role)) then
    perform mandu_private.deny();
  end if;
  -- AI 팀원은 팀장이 될 수 없다.
  if p_role <> 'member' and mandu_private.is_agent(v_target) then perform mandu_private.reject('project.agent_role'); end if;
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

-- AI 팀원은 팀원을 제외할 수 있는 사람(소유자와 팀장)이 제외한다.
create or replace function mandu.remove_member(p_project uuid, p_account uuid, p_expected_version bigint) returns bigint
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
  v_target_role := mandu_private.stored_role(v_project.id, v_target);
  if v_target_role is null or v_target = v_user or not mandu_private.can_grant(v_actor_role, v_target_role) then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  update mandu.memberships set state = 'removed', updated_at = now() where project_id = v_project.id and user_id = v_target;
  perform mandu_private.close_invitations_beyond(v_project.id, v_target);
  update mandu.projects set access_version = access_version + 1, version = version + 1 where id = v_project.id;
  return v_project.version + 1;
end $$;

-- 소유자가 지금의 팀장이나 팀원에게 소유권을 넘기겠다고 요청한다. 받는 사람이 수락해야 바뀐다. AI 팀원에게는 넘길 수 없다.
create or replace function mandu.offer_ownership(p_project uuid, p_account uuid, p_expected_version bigint) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_target bigint;
  v_target_role text;
  v_invitation mandu.invitations;
begin
  if mandu_private.role_of(v_project.id, v_user) is distinct from 'owner' then perform mandu_private.deny(); end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  select u.id into v_target from mandu.users u where u.public_id = p_account and u.disabled_at is null;
  v_target_role := mandu_private.role_of(v_project.id, v_target);
  if v_target_role = 'agent' then perform mandu_private.reject('project.agent_role'); end if;
  if v_target is null or coalesce(v_target_role, '') not in ('admin', 'member') then
    perform mandu_private.reject('project.transfer_to_member');
  end if;

  -- 이전 요청은 프로젝트마다 하나만 열어 둔다.
  update mandu.invitations i set state = 'canceled', closed_at = now()
  where i.project_id = v_project.id and i.state = 'open' and (i.role = 'owner' or i.target_user_id = v_target);

  insert into mandu.invitations (project_id, target_user_id, invited_by, role, expires_at)
  values (v_project.id, v_target, v_user, 'owner', now() + interval '7 days')
  returning * into v_invitation;

  return jsonb_build_object('id', v_invitation.public_id, 'role', v_invitation.role, 'expiresAt', v_invitation.expires_at);
end $$;

-- ---------------------------------------------------------------------------
-- 업무: 고칠 수 있는 범위와 판단 단계
-- ---------------------------------------------------------------------------

-- 소유자와 팀장은 모든 업무를, 팀원과 AI 팀원은 자기가 만들었거나 맡은 업무를 고친다.
-- AI 팀원에게 여는 것은 의도한 것이다. 업무 등록(mandu.create_task)과 수정 요청 올리기(mandu.request_task_change)도
-- "구성원이면 허용"이라 AI 팀원에게 그대로 열려 있다.
create or replace function mandu_private.can_edit_task(p_role text, p_task mandu.tasks, p_user bigint) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_role in ('owner', 'admin') or (p_role in ('member', 'agent') and p_user in (p_task.created_by, p_task.owner_id)), false)
$$;

-- 그 AI 팀원이 이 업무에서 작업한 적이 있는지: 판단 단계의 통과와 되돌리기 말고 다른 것을 바꾼 이력이 있으면 참이다.
-- 지금은 만든 사람도 책임자도 아니어도(사람이 책임자를 바꿔 준 경우) 자기가 한 작업을 스스로 통과시키지 못하게 한다.
-- 판단 단계에서 한 일은 단계를 옮긴 기록의 출발 단계가 판단 단계이거나, 마지막 단계를 넘겨 완료한 기록이다.
create function mandu_private.agent_worked_on(p_task_id bigint, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from mandu.task_changes c
    where c.task_id = p_task_id and c.changed_by = p_user
      and not coalesce(
        case when c.changes ? 'step' then exists (
          select 1 from mandu.task_steps s
          where s.task_id = c.task_id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate')
        else c.changes #>> '{status,to}' = 'done' end, false)
  )
$$;

-- 지금 단계를 넘기거나 되돌릴 수 없는 이유. 할 수 있으면 null.
--   'forbidden'               역할이나 담당 범위 밖
--   'task.review_by_other'    리뷰 필수 업무의 코드 리뷰는 책임자도, 그 리뷰를 요청한 사람도 판단할 수 없음
--   'task.approve_by_owner'   최종 승인은 소유자와 팀장만
--   'task.gate_by_person'     리뷰 필수 업무의 코드 리뷰는 사람이 판단함(AI 팀원)
--   'task.gate_by_other'      자기가 만들었거나 맡았거나 넘겼거나 작업한 적이 있는 업무의 판단 단계는 AI 팀원이 스스로 판단할 수 없음
-- AI 팀원은 남의 업무의 리뷰(일반 업무의 리뷰, 문서 리뷰)만 통과시키거나 되돌린다. 사람의 조건은 008과 같다.
create or replace function mandu_private.move_block(p_role text, p_task mandu.tasks, p_user bigint) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_step mandu.task_steps;
begin
  if p_role is null or p_role = 'viewer' then return 'forbidden'; end if;
  if p_task.status not in ('active', 'review') then
    return case when mandu_private.can_edit_task(p_role, p_task, p_user) then null else 'forbidden' end;
  end if;
  select * into v_step from mandu.task_steps s where s.task_id = p_task.id and s.position = p_task.step_position;
  if v_step.shape is distinct from 'gate' then
    return case when mandu_private.can_edit_task(p_role, p_task, p_user) then null else 'forbidden' end;
  end if;
  if p_role = 'agent' then
    -- 리뷰 필수라는 표시는 사람이 확인하겠다는 뜻이다. 그 코드 리뷰는 남의 업무여도 AI 팀원이 판단하지 않는다.
    if v_step.key = 'review' and p_task.review_required then return 'task.gate_by_person'; end if;
    if v_step.key = 'approve' then return 'task.approve_by_owner'; end if;
    -- 자기 결과를 스스로 통과시키지 않는다. 고칠 수 있는 업무(만들었거나 맡은 것), 자기가 넘긴 업무,
    -- 전에 작업한 적이 있는 업무는 판단하지 못한다. AI 팀원 둘이 한 업무를 주고받아 통과시키는 길도 여기서 막힌다.
    if mandu_private.can_edit_task(p_role, p_task, p_user) or p_user is not distinct from p_task.submitted_by
       or mandu_private.agent_worked_on(p_task.id, p_user) then
      return 'task.gate_by_other';
    end if;
    return null;
  end if;
  -- 판단 단계는 구성원이면 맡을 수 있다.
  -- 리뷰 필수 업무의 코드 리뷰는 책임자도, 그 리뷰를 요청한 사람도 판단할 수 없다.
  if v_step.key = 'review' and p_task.review_required and p_user in (p_task.owner_id, p_task.submitted_by) then
    return 'task.review_by_other';
  end if;
  if v_step.key = 'approve' and p_role not in ('owner', 'admin') then return 'task.approve_by_owner'; end if;
  return null;
end $$;

-- 업무 수정. 012의 정의에 AI 팀원의 책임자 잠금 하나만 더했다. 사람의 조건은 그대로다.
create or replace function mandu.update_task(p_task uuid, p_expected_version bigint, p_changes jsonb) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_new mandu.tasks := v_task;
  v_status text := p_changes ->> 'status';
  v_move text := p_changes ->> 'step';
  v_fields jsonb := case when jsonb_typeof(p_changes) = 'object' then p_changes - 'status' - 'step' else '{}'::jsonb end;
  v_step mandu.task_steps;
  v_block text;
  v_before mandu.tasks;
  v_previous double precision;
begin
  if v_role = 'viewer' then perform mandu_private.deny(); end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb then perform mandu_private.reject('task.no_changes'); end if;
  -- 항목을 고치거나 시작과 시작 취소를 하려면 고칠 수 있는 업무여야 한다.
  -- 단계만 넘기는 요청(step)은 아래에서 단계별 규칙으로 따로 확인한다.
  if (v_fields <> '{}'::jsonb or p_changes ? 'status') and not mandu_private.can_edit_task(v_role, v_task, v_user) then
    perform mandu_private.deny();
  end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  -- 완료했거나 취소한 업무는 다시 열기 전에는 바꿀 수 없다.
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  if p_changes ? 'title' then
    v_new.title := btrim(coalesce(p_changes ->> 'title', ''));
    if length(v_new.title) not between 1 and 200 then perform mandu_private.reject('task.title_invalid'); end if;
  end if;
  if p_changes ? 'goal' then v_new.goal := coalesce(p_changes ->> 'goal', ''); end if;
  if p_changes ? 'criteria' then v_new.criteria := coalesce(p_changes ->> 'criteria', ''); end if;
  if p_changes ? 'result' then v_new.result := coalesce(p_changes ->> 'result', ''); end if;
  if length(v_new.goal) > 10000 or length(v_new.criteria) > 10000 or length(v_new.result) > 20000 then perform mandu_private.reject('task.text_too_long'); end if;
  if p_changes ? 'priority' then
    v_new.priority := p_changes ->> 'priority';
    if v_new.priority is null or v_new.priority not in ('urgent', 'high', 'normal', 'low') then perform mandu_private.reject('task.priority_invalid'); end if;
  end if;
  if p_changes ? 'ownerId' then
    v_new.owner_id := case when p_changes ->> 'ownerId' is null then null else mandu_private.task_owner(v_task.project_id, p_changes ->> 'ownerId') end;
    -- 시작한 리뷰 필수 업무의 책임자는 소유자와 관리자만 바꾼다. 책임자를 바꿔 자기 리뷰를 통과시키는 길을 막는다.
    if v_new.owner_id is distinct from v_task.owner_id and v_task.review_required and v_task.status <> 'todo' and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.owner_locked');
    end if;
    -- AI 팀원은 시작한 업무의 책임자를 바꿀 수 없다(일반 업무도). 리뷰로 넘어간 뒤 책임자에서 빠져 스스로 통과시키는 길을 막는다.
    -- 수정 요청의 승인도 이 함수를 지나므로 승인으로도 바꾸지 못한다.
    if v_new.owner_id is distinct from v_task.owner_id and v_task.status <> 'todo' and v_role = 'agent' then
      perform mandu_private.reject('task.owner_locked');
    end if;
  end if;
  if p_changes ? 'start' then
    v_new.start_date := case when p_changes ->> 'start' is null then null else mandu_private.task_date(p_changes ->> 'start') end;
  end if;
  if p_changes ? 'due' then
    v_new.due_date := case when p_changes ->> 'due' is null then null else mandu_private.task_date(p_changes ->> 'due') end;
  end if;
  if v_new.start_date > v_new.due_date then perform mandu_private.reject('task.dates_out_of_order'); end if;
  if p_changes ? 'docsRequired' then v_new.docs_required := mandu_private.task_flag(p_changes, 'docsRequired', false); end if;
  if p_changes ? 'reviewRequired' then
    v_new.review_required := mandu_private.task_flag(p_changes, 'reviewRequired', false);
    -- 시작한 뒤에는 누구도 바꿀 수 없다. 흐름도가 달라져 이미 정한 리뷰를 건너뛰는 길이 된다.
    if v_new.review_required <> v_task.review_required and v_task.status <> 'todo' then
      perform mandu_private.reject('task.review_locked');
    end if;
    -- 시작 전에 리뷰 필수를 끄는 것은 소유자와 관리자만 한다. 리뷰를 받아야 하는 사람이 스스로 끌 수 없다.
    if v_task.review_required and not v_new.review_required and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.review_off_by_admin');
    end if;
  end if;

  if v_status is not null and v_move is not null then perform mandu_private.reject('task.move_not_allowed'); end if;

  if v_status is not null and v_status <> v_task.status then
    -- status로는 시작과 시작 취소만 한다. 그 밖의 이동은 단계를 넘겨서 한다.
    if v_task.status = 'todo' and v_status = 'active' then
      if v_new.owner_id is null then perform mandu_private.reject('task.owner_required'); end if;
      v_new.step_position := 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = 1;
    elsif v_status = 'todo' and v_task.step_position = 1 then
      v_new.step_position := null;
      v_new.status := 'todo';
    else
      perform mandu_private.reject('task.move_not_allowed');
    end if;
  end if;

  if v_move is not null then
    if v_move not in ('next', 'back') or v_task.status not in ('active', 'review') then perform mandu_private.reject('task.move_not_allowed'); end if;
    -- 이 요청으로 바꾸려는 값이 아니라 지금 저장된 책임자를 기준으로 판단한다.
    v_block := mandu_private.move_block(v_role, v_task, v_user);
    if v_block = 'forbidden' then perform mandu_private.deny(); end if;
    if v_block is not null then perform mandu_private.reject(v_block); end if;
    select * into v_step from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position;

    if v_move = 'back' then
      if v_step.shape <> 'gate' or v_step.back_to is null then perform mandu_private.reject('task.move_not_allowed'); end if;
      v_new.step_position := v_step.back_to;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_step.back_to;
    elsif exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position + 1) then
      v_new.step_position := v_task.step_position + 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position;
      -- 판단 단계로 넘긴 사람을 남긴다. 리뷰를 요청한 사람이 그 리뷰를 통과시킬 수 없게 한다.
      if exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position and s.shape = 'gate') then
        -- 리뷰하는 사람이 무엇을 봐야 하는지 알 수 있게, 작업 결과를 적어야 판단 단계로 넘길 수 있다.
        if btrim(v_new.result) = '' then perform mandu_private.reject('task.result_required'); end if;
        v_new.submitted_by := v_user;
      end if;
    else
      -- 마지막 단계를 넘기면 완료다.
      if exists (
        select 1 from mandu.tasks c
        where c.project_id = v_task.project_id and c.parent_id = v_task.id and c.required and c.status not in ('done', 'canceled')
      ) then
        perform mandu_private.reject('task.subtasks_open');
      end if;
      v_new.status := 'done';
      v_new.closed_at := now();
    end if;
  end if;

  if v_new.status <> v_task.status then v_new.position := mandu_private.last_position(v_task.project_id, v_new.status); end if;

  if p_changes ? 'before' then
    if p_changes ->> 'before' is null then
      v_new.position := coalesce((
        select max(k.position) from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id
      ), 0) + 1024;
    else
      select * into v_before from mandu.tasks k
      where k.public_id::text = p_changes ->> 'before' and k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id;
      if v_before.id is null then perform mandu_private.reject('task.before_not_found'); end if;
      select max(k.position) into v_previous from mandu.tasks k
      where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      -- 두 자리 사이가 너무 좁아졌으면 그 열의 자리 값을 다시 넓게 매긴 뒤 계산한다.
      if v_previous is not null and v_before.position - v_previous < 0.001 then
        perform mandu_private.renumber_column(v_task.project_id, v_new.status, v_task.id);
        select k.position into v_before.position from mandu.tasks k where k.id = v_before.id;
        select max(k.position) into v_previous from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      end if;
      v_new.position := case when v_previous is null then v_before.position - 1024 else (v_previous + v_before.position) / 2 end;
    end if;
  end if;

  -- 바뀌는 것이 없으면 저장하지 않는다. 버전만 올려 다른 사람의 저장을 막는 일이 없게 한다.
  if v_new is not distinct from v_task and not (p_changes ? 'before') then perform mandu_private.reject('task.no_changes'); end if;

  if v_new.goal <> v_task.goal or v_new.criteria <> v_task.criteria then
    v_new.revision := v_task.revision + 1;
    insert into mandu.task_revisions (project_id, task_id, revision, goal, criteria, created_by)
    values (v_task.project_id, v_task.id, v_new.revision, v_new.goal, v_new.criteria, v_user);
  end if;

  update mandu.tasks set
    title = v_new.title, goal = v_new.goal, criteria = v_new.criteria, result = v_new.result, revision = v_new.revision,
    owner_id = v_new.owner_id, priority = v_new.priority, start_date = v_new.start_date, due_date = v_new.due_date,
    review_required = v_new.review_required, docs_required = v_new.docs_required,
    status = v_new.status, position = v_new.position, step_position = v_new.step_position, closed_at = v_new.closed_at,
    submitted_by = v_new.submitted_by,
    version = version + 1, updated_at = now()
  where id = v_task.id;
  -- 시작 전에 리뷰 필수 여부가 바뀌면 흐름도를 그에 맞게 다시 만든다.
  if v_new.review_required <> v_task.review_required then
    perform mandu_private.set_default_steps(v_task.id, v_task.project_id, v_new.review_required);
  end if;
  return v_task.version + 1;
end $$;

-- 수정 요청을 승인하거나 반려한다. 그 업무를 고칠 수 있는 사람이 한다. 승인하면 요청한 내용이 업무에 반영된다.
-- 반영은 승인하는 사람의 권한으로 update_task가 하므로, 그 사람이 직접 고칠 수 없는 내용은 승인으로도 들어가지 않는다.
-- AI 팀원은 자기 업무에 온 요청을 승인할 수 있지만 반려하지는 못한다. 반려는 그 업무를 고칠 수 있는 사람(팀장 이상은 언제나)이 한다.
create or replace function mandu.decide_task_change(p_request uuid, p_approve boolean, p_note text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.task_change_requests;
  v_task mandu.tasks;
  v_role text;
begin
  select * into v_request from mandu.task_change_requests r where r.public_id = p_request;
  select * into v_task from mandu.tasks k where k.id = v_request.task_id for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.can_edit_task(v_role, v_task, v_user) or v_request.requested_by = v_user then perform mandu_private.deny(); end if;
  if v_role = 'agent' and p_approve is false then perform mandu_private.reject('task.reject_by_person'); end if;
  -- 업무를 잠근 뒤 요청을 다시 읽는다. 그사이 다른 사람이 처리했을 수 있다.
  select * into v_request from mandu.task_change_requests r where r.id = v_request.id and r.state = 'open' for update;
  if not found or p_approve is null then perform mandu_private.reject('task.request_closed'); end if;
  if length(coalesce(p_note, '')) > 2000 then perform mandu_private.reject('task.text_too_long'); end if;

  if p_approve then
    -- 이력에 요청한 사람이 함께 남도록 알려 둔다.
    perform set_config('mandu.change_requested_by', v_request.requested_by::text, true);
    perform mandu.update_task(v_task.public_id, v_task.version, v_request.changes);
    perform set_config('mandu.change_requested_by', '', true);
  end if;
  update mandu.task_change_requests set
    state = case when p_approve then 'approved' else 'rejected' end,
    decided_by = v_user, decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = v_request.id;
  return v_task.public_id;
end $$;

-- ---------------------------------------------------------------------------
-- 업무 조회: 사람의 종류를 함께 싣는다
-- ---------------------------------------------------------------------------

create or replace function mandu_private.task_card(k mandu.tasks) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', k.public_id,
    'title', k.title,
    'status', k.status,
    'priority', k.priority,
    'owner', mandu_private.person(k.owner_id),
    'start', k.start_date,
    'due', k.due_date,
    'parentId', (select p.public_id from mandu.tasks p where p.id = k.parent_id),
    'reviewRequired', k.review_required,
    'docsRequired', k.docs_required,
    'version', k.version,
    'closedAt', k.closed_at,
    'steps', (
      select coalesce(jsonb_agg(jsonb_build_object('key', s.key, 'label', s.label, 'shape', s.shape, 'backTo', s.back_to) order by s.position), '[]'::jsonb)
      from mandu.task_steps s where s.task_id = k.id
    ),
    'stepPosition', k.step_position,
    'canEdit', k.status not in ('done', 'canceled')
      and mandu_private.can_edit_task(mandu_private.role_of(k.project_id, mandu.current_user_id()), k, mandu.current_user_id())
      and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active'),
    'canAdvance', k.status not in ('done', 'canceled') and k.held_at is null
      and mandu_private.move_block(mandu_private.role_of(k.project_id, mandu.current_user_id()), k, mandu.current_user_id()) is null
      and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active'),
    -- 아직 끝나지 않은 선행 업무의 수. 0이 아니면 시작할 수 없다.
    'waitingOn', (
      select count(*) from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id
      where d.task_id = k.id and b.status <> 'done'
    ),
    -- 보류 중이면 단계를 옮길 수 없다.
    'onHold', k.held_at is not null,
    'openRequests', (select count(*) from mandu.task_change_requests r where r.task_id = k.id and r.state = 'open'),
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

-- 이름만 싣던 칸(보류한 사람, 이력의 행위자와 요청자, 요청을 결정한 사람, 그림을 올린 사람) 옆에 그 사람의 종류를 싣는다.
-- 수정 요청에는 반려할 수 있는지(canReject)를 따로 싣는다. AI 팀원은 승인만 할 수 있어 canDecide와 달라진다.
create or replace function mandu.task_detail(p_task uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  return mandu_private.task_card(v_task) || jsonb_build_object(
    'projectId', (select p.public_id from mandu.projects p where p.id = v_task.project_id),
    'goal', v_task.goal,
    'criteria', v_task.criteria,
    'result', v_task.result,
    'statusReason', v_task.status_reason,
    'createdBy', mandu_private.person(v_task.created_by),
    'createdAt', v_task.created_at,
    'updatedAt', v_task.updated_at,
    'parent', (select jsonb_build_object('id', p.public_id, 'title', p.title) from mandu.tasks p where p.id = v_task.parent_id),
    'children', (
      select coalesce(jsonb_agg(mandu_private.task_card(c) order by c.created_at, c.id), '[]'::jsonb)
      from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id
    ),
    'predecessors', (
      select coalesce(jsonb_agg(jsonb_build_object('id', b.public_id, 'title', b.title, 'status', b.status) order by d.created_at, b.id), '[]'::jsonb)
      from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id where d.task_id = v_task.id
    ),
    'successors', (
      select coalesce(jsonb_agg(jsonb_build_object('id', a.public_id, 'title', a.title, 'status', a.status) order by d.created_at, a.id), '[]'::jsonb)
      from mandu.task_dependencies d join mandu.tasks a on a.id = d.task_id where d.predecessor_id = v_task.id
    ),
    'hold', case when v_task.held_at is null then null else jsonb_build_object(
      'reason', v_task.hold_reason, 'at', v_task.held_at,
      'by', (select u.display_name from mandu.users u where u.id = v_task.held_by),
      'byKind', (select u.kind from mandu.users u where u.id = v_task.held_by)) end,
    -- 수정 이력. 최근 것부터 100건.
    'history', (
      select coalesce(jsonb_agg(h.item order by h.id desc), '[]'::jsonb) from (
        select c.id, jsonb_build_object(
          'version', c.version, 'at', c.created_at, 'changes', c.changes,
          'by', (select u.display_name from mandu.users u where u.id = c.changed_by),
          'byKind', (select u.kind from mandu.users u where u.id = c.changed_by),
          'requestedBy', (select u.display_name from mandu.users u where u.id = c.requested_by),
          'requestedByKind', (select u.kind from mandu.users u where u.id = c.requested_by)) as item
        from mandu.task_changes c where c.task_id = v_task.id order by c.id desc limit 100
      ) h
    ),
    -- 수정 요청. 열려 있는 것이 먼저, 그다음 최근 것부터 30건.
    'changeRequests', (
      select coalesce(jsonb_agg(q.item order by q.open desc, q.id desc), '[]'::jsonb) from (
        select r.id, r.state = 'open' as open, jsonb_build_object(
          'id', r.public_id, 'state', r.state, 'note', r.note, 'changes', r.changes, 'createdAt', r.created_at,
          'ownerName', (select u.display_name from mandu.users u where u.public_id::text = r.changes ->> 'ownerId'),
          'ownerKind', (select u.kind from mandu.users u where u.public_id::text = r.changes ->> 'ownerId'),
          'requestedBy', mandu_private.person(r.requested_by),
          'decidedBy', (select u.display_name from mandu.users u where u.id = r.decided_by),
          'decidedByKind', (select u.kind from mandu.users u where u.id = r.decided_by),
          'decisionNote', r.decision_note, 'decidedAt', r.decided_at,
          'canDecide', r.state = 'open' and r.requested_by <> v_user and v_task.status not in ('done', 'canceled')
            and mandu_private.can_edit_task(v_role, v_task, v_user)
            and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
          -- mandu.decide_task_change의 반려 조건과 함께 고친다.
          'canReject', r.state = 'open' and r.requested_by <> v_user and v_task.status not in ('done', 'canceled')
            and v_role <> 'agent' and mandu_private.can_edit_task(v_role, v_task, v_user)
            and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
          'canCancel', r.state = 'open' and r.requested_by = v_user) as item
        from mandu.task_change_requests r where r.task_id = v_task.id
        order by (r.state = 'open') desc, r.id desc limit 30
      ) q
    ),
    -- 고칠 수 없는 구성원은 수정을 요청할 수 있다.
    'canRequest', v_task.status not in ('done', 'canceled') and not mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    -- 작업 결과에 붙인 화면 그림. 올린 순서대로.
    'files', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.public_id, 'name', f.name, 'contentType', f.content_type, 'size', f.size, 'createdAt', f.created_at,
        'uploadedBy', (select u.display_name from mandu.users u where u.id = f.uploaded_by),
        'uploadedByKind', (select u.kind from mandu.users u where u.id = f.uploaded_by),
        'canRemove', v_task.status not in ('done', 'canceled')
          and (f.uploaded_by = v_user or mandu_private.can_edit_task(v_role, v_task, v_user))
          and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
      ) order by f.id), '[]'::jsonb)
      from mandu.task_files f where f.task_id = v_task.id
    ),
    'canAttach', v_task.status not in ('done', 'canceled') and mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;

-- ---------------------------------------------------------------------------
-- 내 결정함
-- ---------------------------------------------------------------------------

-- 017과 같은 조회다. 역할을 구성원 행에서 직접 읽던 것을 mandu_private.role_of와 같게 고친다(AI 계정은 'agent').
-- AI 팀원에게도 같은 판단(mandu_private.move_block, mandu_private.can_edit_task)으로 나온다.
--   review   내가 통과시키거나 되돌릴 수 있는 남의 리뷰
--   request  내가 승인할 수 있는 수정 요청. AI 팀원은 반려하지 못하므로 "처리할 수 있는 것"이 아니라 "승인할 수 있는 것"이다
--   sent     내가 올려 아직 답이 없는 수정 요청
create or replace function mandu_private.decisions_of(p_user bigint)
returns table (kind text, project_id bigint, task_id bigint, request_id bigint, waiting_since timestamptz, from_user bigint)
language sql stable
set search_path = ''
as $$
  with mine as (
    select m.project_id, case when u.kind = 'agent' then 'agent' else m.role end as role
    from mandu.memberships m
    join mandu.users u on u.id = m.user_id
    join mandu.projects p on p.id = m.project_id
    where m.user_id = p_user and m.state = 'active' and p.state = 'active'
  ), gates as materialized (
    -- 값만 비교해 걸러지는 것을 여기서 모두 거른다. 권한 함수는 아래에서 남은 업무에만 부른다.
    select k as task, mine.role
    from mine
    join mandu.tasks k on k.project_id = mine.project_id
    join mandu.task_steps s on s.task_id = k.id and s.position = k.step_position
    where k.status in ('active', 'review') and k.held_at is null and s.shape = 'gate'
      and k.owner_id is distinct from p_user and k.submitted_by is distinct from p_user
  )
  select 'review', (g.task).project_id, (g.task).id, null::bigint,
    -- 지금 단계로 넘어온 시각. 단계를 옮긴 마지막 기록에서 읽는다.
    coalesce((
      select c.created_at from mandu.task_changes c
      where c.task_id = (g.task).id and c.changes ? 'step' order by c.id desc limit 1
    ), (g.task).updated_at),
    (g.task).submitted_by
  from gates g
  where mandu_private.move_block(g.role, g.task, p_user) is null
  union all
  select case when r.requested_by = p_user then 'sent' else 'request' end, k.project_id, k.id, r.id, r.created_at, r.requested_by
  from mandu.task_change_requests r
  join mandu.tasks k on k.id = r.task_id
  join mine on mine.project_id = k.project_id
  where r.state = 'open'
    and (
      r.requested_by = p_user
      or (k.status not in ('done', 'canceled') and mandu_private.can_edit_task(mine.role, k, p_user))
    )
$$;

-- 책임자와 넘긴 사람(요청한 사람)에 종류를 함께 싣는다.
create or replace function mandu.my_decisions(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 100);
begin
  return (
    with found as materialized (
      select d.*, row_number() over (partition by d.kind order by d.waiting_since, d.task_id, d.request_id) as place,
        count(*) over (partition by d.kind) as total
      from mandu_private.decisions_of(v_user) d
    ), items as (
      select f.kind, f.place, jsonb_build_object(
        -- 줄을 구분하는 값. 리뷰는 업무, 수정 요청은 그 요청의 식별자다.
        'id', coalesce(r.public_id, k.public_id),
        'project', jsonb_build_object('id', p.public_id, 'name', p.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title,
          'parentTitle', (select u.title from mandu.tasks u where u.id = k.parent_id)),
        'step', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position),
        'owner', mandu_private.person(k.owner_id),
        'by', mandu_private.person(f.from_user),
        'at', f.waiting_since) as item
      from found f
      join mandu.tasks k on k.id = f.task_id
      join mandu.projects p on p.id = f.project_id
      left join mandu.task_change_requests r on r.id = f.request_id
      where f.place <= v_limit
    )
    select jsonb_object_agg(g.kind, jsonb_build_object(
      'total', coalesce((select max(f.total) from found f where f.kind = g.kind), 0),
      'items', coalesce((select jsonb_agg(i.item order by i.place) from items i where i.kind = g.kind), '[]'::jsonb)))
    from (values ('review'), ('request'), ('sent')) g (kind)
  );
end $$;
