-- 삭제 요청은 별도 상태다. 보관 복원, 초대 수락, 활성 프로젝트를 모으는 집계로 다시 열리지 않는다.
alter table mandu.projects drop constraint projects_state_check,
  add constraint projects_state_check check (state in ('active','archived','deletion_pending'));

create table mandu.project_deletions (
  project_id bigint not null references mandu.projects(id),
  version bigint not null,
  prior_state text not null check (prior_state in ('active','archived')),
  requested_by bigint not null references mandu.users(id),
  requested_at timestamptz not null default clock_timestamp(),
  undone_by bigint references mandu.users(id),
  undone_at timestamptz,
  primary key (project_id, version),
  check ((undone_at is null) = (undone_by is null) and (undone_by is null or undone_by = requested_by))
);
alter table mandu.project_deletions enable row level security;
create unique index project_deletions_pending on mandu.project_deletions(project_id) where undone_at is null;
create index project_deletions_by_owner on mandu.project_deletions(requested_by, requested_at desc) where undone_at is null;

-- 일반 로그인과 자동 갱신은 삭제를 위한 본인 확인이 아니다.
alter table mandu.login_attempts add column deletion_project uuid, add column reauth_user bigint;
alter table mandu.sessions add column deletion_project uuid, add column reauthenticated_at timestamptz;

drop function mandu.begin_login(bytea,text,text,text,text);
create function mandu.begin_login(p_id_hash bytea, p_state text, p_nonce text, p_code_verifier text, p_return_to text,
  p_project uuid default null, p_user bigint default null)
returns void language sql volatile security definer set search_path = '' as $$
  delete from mandu.login_attempts
  where id_hash in (select a.id_hash from mandu.login_attempts a where a.expires_at < now() limit 100 for update skip locked);
  insert into mandu.login_attempts (id_hash,state,nonce,code_verifier,return_to,expires_at,deletion_project,reauth_user)
  values (p_id_hash,p_state,p_nonce,p_code_verifier,p_return_to,now() + interval '10 minutes',p_project,p_user);
$$;

drop function mandu.take_login(bytea);
create function mandu.take_login(p_id_hash bytea)
returns table (state text, nonce text, code_verifier text, return_to text, deletion_project uuid, reauth_user bigint, created_at timestamptz)
language sql volatile security definer set search_path = '' as $$
  delete from mandu.login_attempts a
  where a.id_hash = p_id_hash and a.expires_at > now()
  returning a.state, a.nonce, a.code_verifier, a.return_to, a.deletion_project, a.reauth_user, a.created_at
$$;

drop function mandu.create_session(bytea,bigint,interval,bytea);
create function mandu.create_session(p_token_hash bytea, p_user_id bigint, p_ttl interval, p_refresh bytea default null,
  p_project uuid default null, p_reauthenticated_at timestamptz default null)
returns timestamptz language sql volatile security definer set search_path = '' as $$
  delete from mandu.sessions
  where token_hash in (select s.token_hash from mandu.sessions s where s.expires_at < now() limit 100 for update skip locked);
  insert into mandu.sessions (token_hash,user_id,expires_at,oidc_refresh,oidc_checked_at,deletion_project,reauthenticated_at)
  values (p_token_hash,p_user_id,now() + least(greatest(p_ttl,interval '1 minute'),interval '24 hours'),
          p_refresh,case when p_refresh is not null then now() end,p_project,p_reauthenticated_at)
  returning expires_at
$$;

grant execute on function mandu.begin_login(bytea,text,text,text,text,uuid,bigint), mandu.take_login(bytea),
  mandu.create_session(bytea,bigint,interval,bytea,uuid,timestamptz) to mandu_app;

-- 행 보안과 소유자 권한으로 실행하는 함수가 같은 기준으로 판단한다.
create or replace function mandu_private.role_of(p_project_id bigint, p_user_id bigint) returns text
language sql stable set search_path = '' as $$
  select case when u.kind = 'agent' then 'agent' else m.role end
  from mandu.memberships m join mandu.users u on u.id = m.user_id
  join mandu.projects p on p.id = m.project_id and p.state <> 'deletion_pending'
  where m.project_id = p_project_id and m.user_id = p_user_id and m.state = 'active'
$$;

create or replace function mandu_private.is_active_member(p_project_id bigint) returns boolean
language sql stable security definer set search_path = '' as $$
  select mandu_private.role_of(p_project_id, mandu.current_user_id()) is not null
$$;

alter policy projects_select_member on mandu.projects using (mandu_private.is_active_member(id));
-- 제외된 사람도 자신의 과거 참여 기록은 볼 수 있다. 삭제를 요청한 프로젝트만 제외한다.
create function mandu_private.can_read_own_membership(p_project_id bigint) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from mandu.memberships m join mandu.projects p on p.id=m.project_id
    where m.user_id=mandu.current_user_id() and m.project_id=p_project_id and p.state <> 'deletion_pending')
$$;
grant execute on function mandu_private.can_read_own_membership(bigint) to mandu_app;
alter policy memberships_select_own on mandu.memberships using (
  user_id = (select mandu.current_user_id()) and mandu_private.can_read_own_membership(project_id)
);
-- 구성원이 아닌 책임자가 AI 초대를 수락하면 기존 응답에는 외부 번호만 있고 project_id는 없다.
-- 책임지는 AI가 여전히 참여하는 동안에만 그 수락 결과를 다시 볼 수 있다.
create function mandu_private.can_read_agent_acceptance(p_public_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select from mandu.projects p join mandu.memberships m on m.project_id=p.id join mandu.users u on u.id=m.user_id
    where p.public_id=p_public_id and p.state='active' and m.state='active'
      and u.kind='agent' and u.managed_by=mandu.current_user_id() and u.disabled_at is null
  )
$$;
grant execute on function mandu_private.can_read_agent_acceptance(uuid) to mandu_app;
alter policy operations_select_own on mandu.operations using (
  user_id = (select mandu.current_user_id()) and case
    when project_id is not null then mandu_private.is_active_member(project_id)
    when action='accept_invitation' then mandu_private.can_read_agent_acceptance((result #>> '{body,project,id}')::uuid)
    else true end
);

-- 이전 워커에서 문서 변경 요청을 거둔 응답에도 프로젝트 범위를 붙인다. 공통 규칙은 그대로 둔다.
update mandu.operations o set project_id = r.project_id
from mandu.document_requests r
where o.project_id is null and o.action = 'withdraw_document_request' and r.project_id is not null
  and o.user_id = r.requested_by and o.result #>> '{body,requestId}' = r.public_id::text;

create or replace function mandu_private.lock_project(p_project uuid) returns mandu.projects
language plpgsql volatile set search_path = '' as $$
declare
  p mandu.projects;
begin
  select * into p from mandu.projects where public_id = p_project and state <> 'deletion_pending' for update;
  if not found then perform mandu_private.deny(); end if;
  return p;
end $$;

-- 확인 후 쓰는 동안에는 삭제가 앞지르지 못한다. 그림을 올리기 전의 읽기 전용 사전 검사는 잠그지 않는다.
create or replace function mandu_private.require_active_project(p_project_id bigint) returns void
language plpgsql volatile set search_path = '' as $$
begin
  if current_setting('transaction_read_only') = 'on' then
    perform 1 from mandu.projects where id = p_project_id and state = 'active';
  else
    perform 1 from mandu.projects where id = p_project_id and state = 'active' for share;
  end if;
  if not found then perform mandu_private.deny(); end if;
end $$;

-- AI 본인에게도 삭제 요청 중인 초대가 있다는 단서를 주지 않는다.
-- 기존 수락 함수는 프로젝트 잠금 뒤 상태와 초대 권한을 한 번 더 확인한다.
alter function mandu.accept_invitation(uuid) set schema mandu_private;
revoke execute on function mandu_private.accept_invitation(uuid) from mandu_app;
create function mandu.accept_invitation(p_invitation uuid) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform mandu_private.require_user();
  if not exists (select from mandu.projects p join mandu.invitations i on i.project_id=p.id
    where i.public_id=p_invitation and p.state='active') then perform mandu_private.deny(); end if;
  return mandu_private.accept_invitation(p_invitation);
end $$;
grant execute on function mandu.accept_invitation(uuid) to mandu_app;

-- 초대받은 사람은 아직 구성원이 아니다. 보관 중에는 거절할 수 있지만 삭제 요청 뒤에는 할 수 없다.
create or replace function mandu.decline_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  perform 1 from mandu.projects p join mandu.invitations i on i.project_id = p.id
    where i.public_id = p_invitation and p.state <> 'deletion_pending' for share of p;
  if not found then perform mandu_private.deny(); end if;
  if mandu_private.is_agent(v_user) then
    if exists (select from mandu.invitations i where i.public_id = p_invitation and i.target_user_id = v_user and i.state = 'open') then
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

-- 프로젝트를 먼저 잠근 다음 초대를 잠근다. 수락, 소유권 이전과 같은 순서다.
create or replace function mandu.cancel_invitation(p_invitation uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user bigint := mandu_private.require_user();
  v_invitation mandu.invitations;
  v_role text;
begin
  perform mandu_private.require_active_project((select project_id from mandu.invitations where public_id = p_invitation));
  select * into v_invitation from mandu.invitations i where i.public_id = p_invitation and i.state = 'open' for update;
  if not found then perform mandu_private.deny(); end if;
  v_role := mandu_private.role_of(v_invitation.project_id, v_user);
  if not coalesce(case when v_invitation.role = 'owner' then v_role = 'owner' else mandu_private.can_grant(v_role, v_invitation.role) end, false) then
    perform mandu_private.deny();
  end if;
  update mandu.invitations set state = 'canceled', closed_at = now() where id = v_invitation.id;
end $$;

create or replace function mandu.read_notification(p_notification uuid) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user bigint := mandu_private.require_person();
  v_notice mandu.notifications;
  v_project uuid;
begin
  select * into v_notice from mandu.notifications
    where public_id = p_notification and recipient = v_user and closed_at is null for update;
  if not found then perform mandu_private.deny(); end if;
  select p.public_id into v_project from mandu.tasks k join mandu.projects p on p.id = k.project_id
    where k.id = v_notice.task_id and p.state = 'active'
      and mandu_private.notification_for(v_user, k, v_notice.kind, v_notice.event_id, v_notice.event_version)
    for share of p;
  if not found then perform mandu_private.deny(); end if;
  if v_notice.read_at is null then
    update mandu.notifications set read_at = now() where id = v_notice.id;
  end if;
  return v_project;
end $$;

-- 삭제 요청은 대기와 실행을 중지하되 한도 설정은 보존한다. 되돌려도 실행은 새로 허용해야 한다.
drop trigger mock_project on mandu.projects;
create trigger mock_project after update on mandu.projects for each row
  when (old.owner_id is distinct from new.owner_id or
    (old.state <> 'deletion_pending' and new.state <> 'deletion_pending' and old.state is distinct from new.state))
  execute function mandu_private.mock_revoke();

create function mandu_private.deletion_expiry(p_project uuid, p_session bytea, p_user bigint) returns timestamptz
language sql stable set search_path = '' as $$
  select reauthenticated_at + interval '5 minutes' from mandu.sessions
  where token_hash = p_session and user_id = p_user and deletion_project = p_project
    and expires_at > statement_timestamp() and oidc_refresh is not null
    and reauthenticated_at <= statement_timestamp() and reauthenticated_at > statement_timestamp() - interval '5 minutes'
$$;

create function mandu.deletion_impact(p_project uuid, p_session bytea, p_offset integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_person();
  p mandu.projects;
begin
  select * into p from mandu.projects where public_id = p_project;
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id,actor) is distinct from 'owner'
    then perform mandu_private.deny(); end if;
  return jsonb_build_object(
    'name',p.name,'version',p.version,'state',p.state,
    'reauthUntil',mandu_private.deletion_expiry(p_project,p_session,actor),
    'members',(select count(*) from mandu.memberships where project_id=p.id and state='active'),
    'documents',(select count(*) from mandu.documents where project_id=p.id and not retired),
    'unconfirmedRuns',(select count(*) from mandu.mock_runs where project_id=p.id and device is not null and confirmed_at is null),
    'fingerprint',(select fingerprint from mandu.github_connections where project_id=p.id),
    'tasks',count(*),'active',count(*) filter (where status='active'),'review',count(*) filter (where status='review'),
    'ongoing',(select coalesce(jsonb_agg(jsonb_build_object('id',k.public_id,'title',k.title,'status',k.status)
      order by k.id),'[]'::jsonb) from (select id,public_id,title,status from mandu.tasks
      where project_id=p.id and status in ('active','review') order by id limit 20 offset p_offset) k)
  ) from mandu.tasks where project_id=p.id;
end $$;

create function mandu.request_project_deletion(p_project uuid, p_expected bigint, p_name text, p_session bytea)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_person();
  p mandu.projects := mandu_private.lock_project(p_project);
begin
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id,actor) is distinct from 'owner'
    then perform mandu_private.deny(); end if;
  if p.version is distinct from p_expected then raise exception using errcode='MD409'; end if;
  if p.name is distinct from p_name then perform mandu_private.reject('project.name_mismatch'); end if;
  -- 잠금을 기다린 시간도 포함한다. 한 번 승인한 뒤에는 같은 세션으로 다시 요청할 수 없다.
  update mandu.sessions set deletion_project=null, reauthenticated_at=null
    where token_hash=p_session and user_id=actor and deletion_project=p_project and oidc_refresh is not null
      and expires_at>clock_timestamp() and reauthenticated_at<=clock_timestamp()
      and reauthenticated_at>clock_timestamp() - interval '5 minutes';
  if not found then perform mandu_private.reject('project.reauth_required'); end if;
  insert into mandu.project_deletions(project_id,version,prior_state,requested_by) values(p.id,p.version+1,p.state,actor);
  update mandu.projects set state='deletion_pending', version=version+1, access_version=access_version+1 where id=p.id;
  perform mandu_private.stop_mock(null,p.id,null,'settings');
end $$;

-- 삭제 요청 중의 역할은 일반 경로에서 항상 비어 있다. 복구만 요청자, 현재 소유자와 원래 구성원 기록을 대조한다.
create function mandu.my_project_deletions() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_person();
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id',p.public_id,'name',p.name,'version',d.version,
    'priorState',d.prior_state,'requestedAt',d.requested_at,'undoUntil',d.requested_at + interval '720 hours')
    order by d.requested_at desc,p.id),'[]'::jsonb)
    from mandu.project_deletions d join mandu.projects p on p.id=d.project_id and p.version=d.version
    where d.requested_by=actor and d.undone_at is null and d.requested_at > statement_timestamp() - interval '720 hours'
      and p.state='deletion_pending' and p.owner_id=actor and mandu_private.stored_role(p.id,actor)='owner');
end $$;

create function mandu.undo_project_deletion(p_project uuid, p_expected bigint) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_person();
  p mandu.projects;
  prior text;
begin
  select * into p from mandu.projects where public_id=p_project and state='deletion_pending' and owner_id=actor for update;
  if not found or mandu_private.stored_role(p.id,actor) is distinct from 'owner' then perform mandu_private.deny(); end if;
  update mandu.project_deletions set undone_by=actor, undone_at=clock_timestamp()
    where project_id=p.id and version=p.version and requested_by=actor and undone_at is null
      and requested_at > clock_timestamp() - interval '720 hours' returning prior_state into prior;
  if not found then perform mandu_private.deny(); end if;
  if p.version is distinct from p_expected then raise exception using errcode='MD409'; end if;
  update mandu.projects set state=prior, version=version+1, access_version=access_version+1 where id=p.id;
  return p.version+1;
end $$;

grant execute on function mandu.deletion_impact(uuid,bytea,integer),
  mandu.request_project_deletion(uuid,bigint,text,bytea), mandu.my_project_deletions(),
  mandu.undo_project_deletion(uuid,bigint) to mandu_app;
