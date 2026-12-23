-- 005. 초대와 버전 확인 보완 (독립 보안 리뷰 반영)
--
-- 1. 관리자가 같은 사람을 다시 초대하는 방법으로 소유자의 관리자 초대를 없앨 수 있었다.
-- 2. 정지된 계정이 보낸 초대가 계속 수락됐다.
-- 3. 보관한 프로젝트에서 탈퇴와 초대 취소가 됐다. 보관 중에는 받은 초대의 거절만 허용한다.
-- 4. 예상 버전을 비워 부르면 버전 확인을 건너뛰었다.

create or replace function mandu_private.require_current(p_project mandu.projects, p_expected_version bigint) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_project.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The project changed since it was read';
  end if;
  if p_project.state <> 'active' then perform mandu_private.deny(); end if;
end $$;

-- 초대한 사람이 지금도 그 역할을 줄 수 있는지. 정지된 계정이 보낸 초대는 쓸 수 없다.
create function mandu_private.inviter_can_still_grant(p_invitation mandu.invitations) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(
    mandu_private.can_grant(mandu_private.role_of(p_invitation.project_id, p_invitation.invited_by), p_invitation.role)
    and exists (select 1 from mandu.users u where u.id = p_invitation.invited_by and u.disabled_at is null),
    false)
$$;

create or replace function mandu.set_project_state(p_project uuid, p_state text, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
begin
  -- 보관과 복원은 소유자만 한다.
  if mandu_private.role_of(v_project.id, v_user) is distinct from 'owner' then perform mandu_private.deny(); end if;
  if p_state is null or p_state not in ('active', 'archived') then perform mandu_private.reject('Unknown state'); end if;
  if v_project.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The project changed since it was read';
  end if;
  if v_project.state = p_state then perform mandu_private.reject('The project is already in that state'); end if;

  update mandu.projects set state = p_state, version = version + 1 where id = v_project.id;
  return v_project.version + 1;
end $$;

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
  if p_role is null or p_role not in ('admin', 'member', 'viewer') then perform mandu_private.reject('Role must be admin, member or viewer'); end if;
  if not mandu_private.can_grant(v_actor_role, p_role) then perform mandu_private.deny(); end if;
  if v_project.state <> 'active' then perform mandu_private.deny(); end if;

  select u.id into v_target from mandu.users u where u.public_id = p_account and u.disabled_at is null;
  if v_target is null then perform mandu_private.reject('No such account'); end if;
  if v_target = v_user or mandu_private.role_of(v_project.id, v_target) is not null then
    perform mandu_private.reject('That account is already a member');
  end if;

  -- 같은 계정에게 보낸 이전 초대는 닫고 새 초대만 남긴다.
  -- 다만 자기가 취소할 수 없는 초대(관리자가 본 소유자의 관리자 초대)는 새 초대로 바꿀 수도 없다.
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
create or replace function mandu.my_invitations() returns jsonb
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
  join mandu.projects p on p.id = i.project_id and p.state = 'active'
  join mandu.users inviter on inviter.id = i.invited_by
  where i.target_user_id = mandu_private.require_user() and i.state = 'open' and i.expires_at > now()
    and mandu_private.inviter_can_still_grant(i)
$$;

create or replace function mandu.accept_invitation(p_invitation uuid) returns uuid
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
  if not mandu_private.inviter_can_still_grant(v_invitation) then perform mandu_private.deny(); end if;
  -- 이미 구성원이면 초대로 역할을 바꾸지 않는다.
  if mandu_private.role_of(v_project.id, v_user) is not null then perform mandu_private.deny(); end if;

  insert into mandu.memberships (project_id, user_id, role) values (v_project.id, v_user, v_invitation.role)
  on conflict (project_id, user_id) do update set role = excluded.role, state = 'active', updated_at = now();
  update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
  update mandu.projects set version = version + 1 where id = v_project.id;
  return v_project.public_id;
end $$;

-- 초대를 보낼 수 있는 사람이 취소한다. 관리자는 구성원·열람자 초대만 취소한다. 보관 중에는 취소하지 못한다.
create or replace function mandu.cancel_invitation(p_invitation uuid) returns void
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
  perform mandu_private.require_active_project(v_invitation.project_id);
  update mandu.invitations set state = 'canceled', closed_at = now() where id = v_invitation.id;
end $$;

-- 스스로 나간다. 소유자는 후임에게 넘기기 전에는 나갈 수 없고, 보관 중에는 나가지 못한다.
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
  perform mandu_private.require_current(v_project, p_expected_version);

  update mandu.memberships set state = 'removed', updated_at = now() where project_id = v_project.id and user_id = v_user;
  perform mandu_private.close_invitations_beyond(v_project.id, v_user);
  update mandu.projects set access_version = access_version + 1, version = version + 1 where id = v_project.id;
end $$;
