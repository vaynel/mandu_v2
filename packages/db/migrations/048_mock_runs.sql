-- 모의 실행 전용. 업무 결과, 단계, 작업 과정에는 쓰지 않는다.
create table mandu.mock_limits (
  project_id bigint primary key references mandu.projects(id),
  enabled boolean not null,
  parallelism integer not null check (parallelism between 1 and 1000),
  minutes integer not null check (minutes between 1 and 10080),
  daily integer not null check (daily between 1 and 100000),
  approved_by bigint not null references mandu.users(id)
);
alter table mandu.mock_limits enable row level security;

-- 업무를 지워도 발급 건수는 보존한다. 종료 증빙이 없으면 자리를 반환하지 않는다.
create table mandu.mock_runs (
  id uuid primary key default gen_random_uuid(),
  task_id bigint references mandu.tasks(id) on delete set null,
  project_id bigint not null references mandu.projects(id),
  agent bigint not null references mandu.users(id),
  manager bigint not null references mandu.users(id),
  generation integer not null check (generation > 0),
  retry boolean not null default false,
  state text not null default 'queued' check (state in ('queued','claimed','running','stopping','check','stopped','completed','failed')),
  reason text not null default 'allowed',
  queued_at timestamptz not null default clock_timestamp(),
  device bigint references mandu.agent_devices(id),
  instance uuid,
  issued_at timestamptz,
  started_at timestamptz,
  renewed_at timestamptz,
  deadline timestamptz,
  expires_at timestamptz,
  stop_at timestamptz,
  confirmed_at timestamptz,
  confirmed_by bigint references mandu.users(id),
  unique(task_id,generation)
);
alter table mandu.mock_runs enable row level security;
create unique index mock_one_per_task on mandu.mock_runs(task_id) where state in ('queued','claimed','running','stopping','check');
create unique index mock_one_per_device on mandu.mock_runs(device) where device is not null and confirmed_at is null;
create index mock_wait on mandu.mock_runs(agent,queued_at) where state='queued';
create index mock_count on mandu.mock_runs(project_id,issued_at) where issued_at is not null;

create table mandu.mock_events (
  id bigint generated always as identity primary key,
  run uuid not null references mandu.mock_runs(id),
  actor bigint,
  state text not null,
  reason text not null,
  at timestamptz not null default clock_timestamp()
);
alter table mandu.mock_events enable row level security;
create index mock_events_run on mandu.mock_events(run,id desc);

create function mandu_private.mock_history() returns trigger language plpgsql set search_path='' as $$
begin
  insert into mandu.mock_events(run,actor,state,reason) values(new.id,mandu.current_user_id(),new.state,new.reason);
  return null;
end $$;
create trigger mock_created after insert on mandu.mock_runs for each row execute function mandu_private.mock_history();
create trigger mock_changed after update of state on mandu.mock_runs for each row
  when (old.state is distinct from new.state) execute function mandu_private.mock_history();

-- 허용했던 값으로 되돌려도 옛 허용이 살아나지 않는다.
create function mandu_private.stop_mock(p_task bigint, p_project bigint, p_user bigint, why text)
returns void language plpgsql set search_path='' as $$
begin
  update mandu.mock_runs set state=case when device is null then 'stopped' else 'stopping' end,
    stop_at=clock_timestamp(), reason=why
  where state in ('queued','claimed','running') and (p_task is null or task_id=p_task)
    and (p_project is null or project_id=p_project) and (p_user is null or p_user in (agent,manager));
end $$;

create function mandu_private.mock_revoke() returns trigger language plpgsql set search_path='' as $$
begin
  case tg_table_name
    when 'tasks' then perform mandu_private.stop_mock(new.id,null,null,'changed');
    when 'users' then
      perform mandu_private.stop_mock(null,null,new.id,'permission');
      update mandu.mock_limits set enabled=false where approved_by=new.id and enabled;
    when 'memberships' then perform mandu_private.stop_mock(null,new.project_id,new.user_id,'permission');
    when 'projects' then
      update mandu.mock_limits set enabled=false where project_id=new.id and enabled;
    when 'mock_limits' then perform mandu_private.stop_mock(null,new.project_id,null,'settings');
    when 'decision_requests' then perform mandu_private.stop_mock(new.task_id,null,null,'decision');
    when 'agent_work' then
      -- 직접 시작한 작업이 우선이다. 배정 대기는 그대로 두고 이미 발급한 것만 회수한다.
      update mandu.mock_runs set state='stopping',stop_at=clock_timestamp(),reason='manual'
        where task_id=new.task_id and state in ('claimed','running');
  end case;
  return null;
end $$;
create trigger mock_task after update on mandu.tasks for each row
  when ((old.goal,old.criteria,old.owner_id,old.status,old.step_position,old.held_at)
    is distinct from (new.goal,new.criteria,new.owner_id,new.status,new.step_position,new.held_at))
  execute function mandu_private.mock_revoke();
create trigger mock_account after update on mandu.users for each row
  when ((old.managed_by,old.disabled_at) is distinct from (new.managed_by,new.disabled_at)) execute function mandu_private.mock_revoke();
create trigger mock_member after update on mandu.memberships for each row
  when (new.state <> 'active') execute function mandu_private.mock_revoke();
create trigger mock_project after update on mandu.projects for each row
  when (old.owner_id is distinct from new.owner_id or old.state is distinct from new.state) execute function mandu_private.mock_revoke();
create trigger mock_settings after update on mandu.mock_limits for each row execute function mandu_private.mock_revoke();
create trigger mock_decision after insert on mandu.decision_requests for each row
  when (new.blocking) execute function mandu_private.mock_revoke();
create trigger mock_direct after insert or update of state on mandu.agent_work for each row
  when (new.state='working') execute function mandu_private.mock_revoke();

create function mandu_private.mock_before_delete() returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select from mandu.mock_runs where task_id=old.id and device is not null and confirmed_at is null)
    then perform mandu_private.reject('task.run_pending'); end if;
  perform mandu_private.stop_mock(old.id,null,null,'changed');
  return old;
end $$;
create trigger mock_delete before delete on mandu.tasks for each row execute function mandu_private.mock_before_delete();

create function mandu.mock_settings(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects;
  l mandu.mock_limits;
begin
  select * into p from mandu.projects where public_id=target;
  if p.owner_id is distinct from actor or p.state <> 'active' or mandu_private.role_of(p.id,actor) is distinct from 'owner'
    then perform mandu_private.deny(); end if;
  select * into l from mandu.mock_limits where project_id=p.id;
  return jsonb_build_object('enabled',coalesce(l.enabled,false),'parallelism',l.parallelism,'minutes',l.minutes,'daily',l.daily,'version',p.version);
end $$;

create function mandu.configure_mock(target uuid, expected bigint, enabled boolean, slots int, minutes int, daily int)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := mandu_private.lock_project(target);
begin
  perform mandu.mock_settings(target);
  if p.version is distinct from expected then raise exception using errcode='MD409'; end if;
  insert into mandu.mock_limits values(p.id,enabled,slots,minutes,daily,actor)
    on conflict(project_id) do update set enabled=excluded.enabled, parallelism=excluded.parallelism,
      minutes=excluded.minutes,daily=excluded.daily,approved_by=excluded.approved_by;
  update mandu.projects set version=version+1 where id=p.id;
end $$;

create function mandu_private.mock_ready(k mandu.tasks, person bigint) returns boolean language sql stable set search_path='' as $$
  select mandu_private.agent_can_work(k,k.owner_id) and k.held_at is null and k.goal ~ '[^[:space:]]' and k.criteria ~ '[^[:space:]]'
    and exists(select from mandu.users a join mandu.users h on h.id=a.managed_by
      where a.id=k.owner_id and h.id=person and a.disabled_at is null and h.disabled_at is null
        and mandu_private.role_of(k.project_id,h.id) in ('owner','admin','member'))
    and exists(select from mandu.mock_limits l join mandu.projects p on p.id=l.project_id
      join mandu.users u on u.id=p.owner_id where l.project_id=k.project_id and l.enabled
      and l.approved_by=p.owner_id and u.disabled_at is null and u.kind='human')
    and not exists(select from mandu.decision_requests where task_id=k.id and blocking and state in ('open','clarify'))
    and not exists(select from mandu.task_dependencies d join mandu.tasks b on b.id=d.predecessor_id where d.task_id=k.id and b.status<>'done')
$$;

create function mandu_private.mock_state(r mandu.mock_runs) returns text language sql volatile set search_path='' as $$
  select case when r.confirmed_at is null and r.expires_at<=clock_timestamp() then 'check' else r.state end
$$;
create function mandu_private.mock_block(k mandu.tasks, moment timestamptz) returns text language sql stable set search_path='' as $$
  select case
    when exists(select from mandu.agent_work w where w.task_id=k.id and w.state='working') then 'manual'
    when (select count(*) from mandu.mock_runs r where r.project_id=p.id and r.issued_at is not null and confirmed_at is null)>=l.parallelism then 'parallel'
    when (select count(*) from mandu.mock_runs r where r.project_id=p.id
      and r.issued_at >= date_trunc('day',moment,p.time_zone))>=l.daily then 'daily'
  end from mandu.projects p join mandu.mock_limits l on l.project_id=p.id where p.id=k.project_id
$$;

create function mandu.mock_status(target uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r mandu.mock_runs;
  phase text;
  eligible boolean;
  can_stop boolean;
begin
  select * into k from mandu.tasks where public_id=target;
  if mandu_private.role_of(k.project_id,actor) is null then perform mandu_private.deny(); end if;
  select * into r from mandu.mock_runs where task_id=k.id order by generation desc limit 1;
  phase:=mandu_private.mock_state(r);
  if r.id is null and mandu_private.role_of(k.project_id,k.owner_id) is distinct from 'agent' then return null; end if;
  if not exists(select from mandu.mock_limits where project_id=k.project_id and enabled)
    and (phase is null or phase not in ('stopping','check')) then return null; end if;
  eligible:=mandu_private.mock_ready(k,actor);
  can_stop:=mandu_private.role_of(k.project_id,actor) in ('owner','admin') or
    exists(select from mandu.users where id=r.agent and managed_by=actor and actor=r.manager);
  return jsonb_build_object('runId',r.id,'state',coalesce(phase,'off'),
    'reason',case when phase='queued' then mandu_private.mock_block(k,clock_timestamp())
      when phase='check' and r.state<>'check' then case when r.deadline<=clock_timestamp() then 'timeout' else 'expired' end
      else r.reason end,
    'device',(select name from mandu.agent_devices where id=r.device),
    'canAllow',eligible and (phase is null or phase in ('completed','stopped','failed')),
    'canStop',coalesce(can_stop and phase in ('queued','claimed','running'),false),
    'canConfirm',coalesce(can_stop and phase='check',false),
    'history',(select coalesce(jsonb_agg(h),'[]'::jsonb) from (
      select e.state,e.reason,e.at,u.display_name as actor,d.name as device
      from mandu.mock_runs a join mandu.mock_events e on e.run=a.id left join mandu.users u on u.id=e.actor
      left join mandu.agent_devices d on d.id=a.device where a.task_id=k.id order by e.id desc limit 20) h));
end $$;

-- 업무 버전은 사람이 보고 허용한 목표를, run과 상태는 이전 화면의 허용과 정리를 대조한다.
create function mandu.control_mock(target uuid, expected bigint, action text, prior uuid, seen text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target,actor);
  p mandu.projects;
  r mandu.mock_runs;
  info jsonb;
begin
  select * into p from mandu.projects where id=k.project_id for share;
  perform 1 from mandu.users where id in (actor,k.owner_id,p.owner_id,
    (select agent from mandu.mock_runs where task_id=k.id order by generation desc limit 1)) order by id for share;
  perform 1 from mandu.memberships where project_id=p.id and user_id in (actor,k.owner_id) order by user_id for share;
  if not exists(select from mandu.users where id=actor and kind='human' and disabled_at is null)
    then perform mandu_private.deny(); end if;
  select * into r from mandu.mock_runs where task_id=k.id order by generation desc limit 1 for update;
  info:=mandu.mock_status(target);
  if action='allow' then
    if (info->>'canAllow')::boolean is not true then perform mandu_private.deny(); end if;
    if k.version is distinct from expected or r.id is distinct from prior or info->>'state' is distinct from seen
      then raise exception using errcode='MD409'; end if;
    insert into mandu.mock_runs(task_id,project_id,agent,manager,generation)
      values(k.id,p.id,k.owner_id,actor,coalesce(r.generation,0)+1);
  -- 첫 실패와 중지가 겹치면 같은 허용에서 생긴 재시도까지 멈춘다.
  elsif action='stop' and (info->>'canStop')::boolean and (r.id=prior or (r.retry and exists(
    select from mandu.mock_runs where id=prior and task_id=k.id and generation=r.generation-1 and state='failed'))) then
    perform mandu_private.stop_mock(k.id,null,null,'requested');
  elsif action='confirm' and (info->>'canConfirm')::boolean and r.id=prior and seen='check' then
    update mandu.mock_runs set state='stopped',confirmed_at=clock_timestamp(),confirmed_by=actor,reason='verified' where id=r.id;
  else perform mandu_private.deny();
  end if;
  return p.public_id;
end $$;

-- 변경 대기는 실행권을 주지 않는다. 대기열 앞의 프로젝트가 막혀도 다음 프로젝트를 조회한다.
create function mandu.mock_changes(watching uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  server bigint := mandu_private.require_device(actor);
begin
  if watching is not null then
    if not exists(select from mandu.mock_runs r join mandu.tasks k on k.id=r.task_id
      where r.id=watching and r.agent=actor and r.device=server and r.state='running'
        and r.expires_at>clock_timestamp() and mandu_private.mock_ready(k,r.manager))
      then return jsonb_build_object('kind','stop'); end if;
    return null;
  end if;
  if exists(select from mandu.mock_runs where device=server and confirmed_at is null) then return null; end if;
  return (select jsonb_build_object('kind','mock','taskId',k.public_id,'runId',r.id,'generation',r.generation)
    from mandu.mock_runs r join mandu.tasks k on k.id=r.task_id
    where r.state='queued' and r.agent=actor and k.owner_id=actor and mandu_private.mock_ready(k,r.manager)
      and mandu_private.mock_block(k,clock_timestamp()) is null order by r.queued_at limit 1);
end $$;

-- 업무, 프로젝트, 계정, 구성원, 기기와 토큰, 실행 순으로 잠근다. 발급 때만 프로젝트별 한도를 직렬화한다.
create function mandu.mock_lease(target uuid, ref uuid, epoch int, daemon uuid, action text, proof bytea)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor bigint := mandu_private.require_user();
  server bigint := mandu_private.require_device(actor);
  k mandu.tasks := mandu_private.lock_task(target,actor);
  p mandu.projects;
  r mandu.mock_runs;
  moment timestamptz;
  expiry timestamptz;
  valid boolean;
  next_state text;
begin
  if action='claim' then
    select * into p from mandu.projects where id=k.project_id for no key update;
  else
    select * into p from mandu.projects where id=k.project_id for share;
  end if;
  perform 1 from mandu.users where id in (actor,p.owner_id,(select managed_by from mandu.users where id=actor)) order by id for share;
  perform 1 from mandu.memberships where project_id=p.id and user_id in (actor,(select managed_by from mandu.users where id=actor))
    order by user_id for share;
  perform 1 from mandu.agent_devices where id=server and disconnected_at is null for update;
  if not found then perform mandu_private.deny(); end if;
  perform 1 from mandu.agent_tokens where device_id=server and user_id=actor and token_hash=proof and revoked_at is null
    and expires_at>clock_timestamp() and last_used_at>clock_timestamp()-interval '14 days' for share;
  if not found or daemon is null or mandu_private.role_of(p.id,actor) is distinct from 'agent' then perform mandu_private.deny(); end if;
  select * into r from mandu.mock_runs where task_id=k.id and id=ref and agent=actor for update;
  if not found then perform mandu_private.deny(); end if;
  -- 같은 제안을 받은 다른 서버는 경합에서 져도 다음 배정을 기다린다.
  if action='claim' and r.device is not null then raise exception using errcode='MD410'; end if;
  if r.device is not null and (r.device<>server or r.instance<>daemon) then perform mandu_private.deny(); end if;
  if r.generation is distinct from epoch or r.confirmed_at is not null or r.state in ('stopped','completed','failed')
    then raise exception using errcode='MD410'; end if;
  moment:=clock_timestamp();
  valid:=k.owner_id=actor and mandu_private.mock_ready(k,r.manager)
    and not exists(select from mandu.agent_work where task_id=k.id and state='working');

  if action='claim' then
    if r.state<>'queued' or valid is not true or mandu_private.mock_block(k,moment) is not null
      or exists(select from mandu.mock_runs where device=server and confirmed_at is null)
      then raise exception using errcode='MD410'; end if;
    r.deadline:=moment+make_interval(mins=>(select minutes from mandu.mock_limits where project_id=p.id));
    expiry:=least(moment+interval '30 seconds',r.deadline);
    update mandu.mock_runs set device=server,instance=daemon,issued_at=moment,deadline=r.deadline,
      expires_at=expiry,state='claimed',reason='assigned' where id=ref;
  elsif r.device is null then raise exception using errcode='MD410';
  elsif action in ('terminated','unknown') then
    -- 종료 증빙만은 중지나 만료 뒤에도 받는다. 업무 결과와 단계에는 반영하지 않는다.
    if action='unknown' then
      update mandu.mock_runs set state='check',reason='unverified',stop_at=coalesce(stop_at,moment) where id=ref;
    else
      update mandu.mock_runs set state='stopped',confirmed_at=moment,confirmed_by=actor,
        reason=case when stop_at is not null then reason when deadline<=moment then 'timeout'
          when expires_at<=moment then 'expired' else 'interrupted' end where id=ref;
    end if;
  else
    if r.state in ('stopping','check') then raise exception using errcode='MD411'; end if;
    if valid is not true or r.expires_at<=moment or (action='start' and r.state<>'claimed') or (action<>'start' and r.state<>'running')
      then raise exception using errcode='MD410'; end if;
    if action in ('start','renew') then
      expiry:=least(moment+interval '30 seconds',r.deadline);
      update mandu.mock_runs set state='running',reason='started',started_at=coalesce(started_at,moment),
        renewed_at=moment,expires_at=expiry where id=ref;
    elsif action in ('completed','failed') then
      next_state:=case when action='failed' and r.retry then 'stopped' else action end;
      update mandu.mock_runs set state=next_state,confirmed_at=moment,confirmed_by=actor,
        reason=case when next_state='stopped' then 'repeated' else action end where id=ref;
      if next_state='failed' then
        insert into mandu.mock_runs(task_id,project_id,agent,manager,generation,retry,reason)
          values(k.id,p.id,actor,r.manager,r.generation+1,true,'retry');
      end if;
    else perform mandu_private.deny();
    end if;
  end if;
  return jsonb_build_object('project',p.public_id,'ttlMs',case when expiry is null then 0
    else greatest(0,floor(extract(epoch from expiry-clock_timestamp())*1000))::int end);
end $$;

grant execute on function mandu.mock_settings(uuid),mandu.configure_mock(uuid,bigint,boolean,int,int,int),
  mandu.mock_status(uuid),mandu.control_mock(uuid,bigint,text,uuid,text),mandu.mock_changes(uuid),
  mandu.mock_lease(uuid,uuid,int,uuid,text,bytea) to mandu_app;
