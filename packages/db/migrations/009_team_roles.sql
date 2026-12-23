-- 009. 역할을 팀장과 팀원 두 가지로 줄이고 소유권 이전을 추가
--
-- 프로젝트의 권한은 팀장(admin)과 팀원(member) 두 가지다. 열람자(viewer)는 없앤다.
-- 소유자(owner)는 프로젝트를 만든 사람이고 팀장의 권한에 더해 프로젝트 보관, 팀장 지정과 소유권 이전을 한다.
-- 소유권은 소유자가 지금의 팀장이나 팀원에게 넘기겠다고 요청하고, 받는 사람이 수락하면 한 번에 바뀐다.
-- 요청은 초대와 같은 표(invitations)에 역할 'owner'로 남긴다. 수락·거절·취소와 만료가 초대와 같다.

-- ---------------------------------------------------------------------------
-- 열람자 없애기
-- ---------------------------------------------------------------------------

update mandu.memberships set role = 'member', updated_at = now() where role = 'viewer';
update mandu.invitations set role = 'member' where role = 'viewer';

alter table mandu.memberships
  drop constraint memberships_role_check,
  add constraint memberships_role_check check (role in ('owner', 'admin', 'member'));
alter table mandu.invitations
  drop constraint invitations_role_check,
  add constraint invitations_role_check check (role in ('owner', 'admin', 'member'));

create or replace function mandu_private.rank(p_role text) returns int
language sql immutable
set search_path = ''
as $$ select case p_role when 'owner' then 3 when 'admin' then 2 when 'member' then 1 else 0 end $$;

-- 초대하거나 역할을 바꿀 때 줄 수 있는 역할. 소유자는 팀장과 팀원을, 팀장은 팀원만 정한다.
create or replace function mandu_private.can_grant(p_actor_role text, p_role text) returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when p_actor_role = 'owner' then p_role in ('admin', 'member')
    when p_actor_role = 'admin' then p_role = 'member'
    else false
  end
$$;

-- 초대한 사람이 지금도 그 역할을 줄 수 있는지. 정지된 계정이 보낸 초대는 쓸 수 없다.
-- 소유권 이전 요청은 보낸 사람이 지금도 소유자이고 받는 사람이 지금도 구성원일 때만 쓸 수 있다.
create or replace function mandu_private.inviter_can_still_grant(p_invitation mandu.invitations) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(
    case
      when p_invitation.role = 'owner' then
        mandu_private.role_of(p_invitation.project_id, p_invitation.invited_by) = 'owner'
        and mandu_private.role_of(p_invitation.project_id, p_invitation.target_user_id) in ('admin', 'member')
      else mandu_private.can_grant(mandu_private.role_of(p_invitation.project_id, p_invitation.invited_by), p_invitation.role)
    end
    and exists (select 1 from mandu.users u where u.id = p_invitation.invited_by and u.disabled_at is null),
    false)
$$;

-- 권한이 줄거나 사라진 사람이 보낸 초대 중, 지금 권한으로는 줄 수 없는 것을 닫는다.
create or replace function mandu_private.close_invitations_beyond(p_project_id bigint, p_user_id bigint) returns void
language sql volatile
set search_path = ''
as $$
  update mandu.invitations i
  set state = 'canceled', closed_at = now()
  where i.project_id = p_project_id and i.invited_by = p_user_id and i.state = 'open'
    and not mandu_private.inviter_can_still_grant(i)
$$;

-- ---------------------------------------------------------------------------
-- 초대와 역할 변경: 팀장과 팀원만 받는다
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
  v_target_role := mandu_private.role_of(v_project.id, v_target);
  -- 자기 역할과 소유자의 역할은 여기서 바꿀 수 없다. 소유자는 소유권 이전으로만 바뀐다.
  if v_target_role is null or v_target = v_user or v_target_role = 'owner' then perform mandu_private.deny(); end if;
  if p_role is null or p_role not in ('admin', 'member') then perform mandu_private.reject('Role must be admin or member'); end if;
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

-- ---------------------------------------------------------------------------
-- 소유권 이전
-- ---------------------------------------------------------------------------

-- 소유자가 지금의 팀장이나 팀원에게 소유권을 넘기겠다고 요청한다. 받는 사람이 수락해야 바뀐다.
create function mandu.offer_ownership(p_project uuid, p_account uuid, p_expected_version bigint) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_target bigint;
  v_invitation mandu.invitations;
begin
  if mandu_private.role_of(v_project.id, v_user) is distinct from 'owner' then perform mandu_private.deny(); end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  select u.id into v_target from mandu.users u where u.public_id = p_account and u.disabled_at is null;
  if v_target is null or coalesce(mandu_private.role_of(v_project.id, v_target), '') not in ('admin', 'member') then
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

-- 대상 계정만 수락한다. 수락하는 시점에 초대한 사람의 권한과 프로젝트 상태를 다시 확인한다.
-- 소유권 이전 요청을 수락하면 받는 사람이 소유자가 되고 이전 소유자는 팀장이 된다. 둘을 한 번에 저장한다.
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

  if v_invitation.role = 'owner' then
    -- 소유자는 프로젝트마다 한 명이라 이전 소유자를 먼저 팀장으로 내린다.
    update mandu.memberships set role = 'admin', updated_at = now() where project_id = v_project.id and user_id = v_invitation.invited_by;
    update mandu.memberships set role = 'owner', updated_at = now() where project_id = v_project.id and user_id = v_user;
    update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
    -- 이전 소유자의 권한이 줄었으므로 접근 버전을 올리고, 팀장으로는 줄 수 없는 초대를 닫는다.
    perform mandu_private.close_invitations_beyond(v_project.id, v_invitation.invited_by);
    update mandu.projects set owner_id = v_user, access_version = access_version + 1, version = version + 1 where id = v_project.id;
    return v_project.public_id;
  end if;

  -- 이미 구성원이면 초대로 역할을 바꾸지 않는다.
  if mandu_private.role_of(v_project.id, v_user) is not null then perform mandu_private.deny(); end if;

  insert into mandu.memberships (project_id, user_id, role) values (v_project.id, v_user, v_invitation.role)
  on conflict (project_id, user_id) do update set role = excluded.role, state = 'active', updated_at = now();
  update mandu.invitations set state = 'accepted', closed_at = now() where id = v_invitation.id;
  update mandu.projects set version = version + 1 where id = v_project.id;
  return v_project.public_id;
end $$;

-- 초대를 보낼 수 있는 사람이 취소한다. 팀장은 팀원 초대만, 소유권 이전 요청은 소유자만 취소한다. 보관 중에는 취소하지 못한다.
create or replace function mandu.cancel_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_invitation mandu.invitations;
  v_role text;
begin
  select * into v_invitation from mandu.invitations i where i.public_id = p_invitation and i.state = 'open' for update;
  if not found then perform mandu_private.deny(); end if;
  v_role := mandu_private.role_of(v_invitation.project_id, v_user);
  if not coalesce(case when v_invitation.role = 'owner' then v_role = 'owner' else mandu_private.can_grant(v_role, v_invitation.role) end, false) then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_active_project(v_invitation.project_id);
  update mandu.invitations set state = 'canceled', closed_at = now() where id = v_invitation.id;
end $$;

grant execute on function mandu.offer_ownership(uuid, uuid, bigint) to mandu_app;
