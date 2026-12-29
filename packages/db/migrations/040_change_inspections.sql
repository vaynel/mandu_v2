-- 040. 작업한 계정, 검수한 대상과 무효 사유는 서로 다른 사실이다.
-- 업무를 지우는 기존 절차 외에는 검수와 무효 기록을 덮어쓰거나 지우지 않는다.
create table mandu.task_workers (
  task_id bigint references mandu.tasks on delete cascade,
  user_id bigint references mandu.users,
  primary key (task_id, user_id)
);
alter table mandu.task_workers enable row level security;
create index task_workers_user_idx on mandu.task_workers(user_id);
insert into mandu.task_workers select id, owner_id from mandu.tasks where owner_id is not null and status <> 'todo';

create table mandu.inspections (
  id bigint generated always as identity primary key,
  project_id bigint not null,
  task_id bigint not null,
  revision int not null,
  reviewer bigint not null references mandu.users,
  verdict text not null check (verdict in ('pass','changes','exception')),
  opinion text not null check (length(opinion) between 1 and 2000 and opinion ~ '[^[:space:]]'),
  results jsonb not null,
  heads jsonb not null,
  generation uuid not null,
  step text not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (project_id, task_id) references mandu.tasks(project_id,id) on delete cascade,
  foreign key (task_id,revision) references mandu.task_revisions on delete cascade
);
alter table mandu.inspections enable row level security;
create index inspections_task_idx on mandu.inspections(task_id,id desc);
create index inspections_reviewer_idx on mandu.inspections(reviewer);
create table mandu.inspection_invalidations (
  inspection_id bigint primary key references mandu.inspections on delete cascade,
  reason text not null check (reason in ('commit','linked','unlinked','goal','criteria','participated','reopened','superseded','exception')),
  created_at timestamptz not null default clock_timestamp()
);
alter table mandu.inspection_invalidations enable row level security;

-- 028의 참여 판단. 등록만 한 계정은 제외하고 판단 단계 이동과 동시에 내용을 바꾼 경우는 포함한다.
-- 검수 자체는 task_changes나 task_progress에 넣지 않는다. move_block의 등록자 제한은 그대로다.
create function mandu_private.worked_on(k mandu.tasks, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select k.owner_id is not distinct from actor
    or exists (select from mandu.task_workers w where w.task_id=k.id and w.user_id=actor)
    or exists (select from mandu.task_progress p where p.task_id=k.id and p.written_by=actor)
    or exists (
      select from mandu.task_changes c where c.task_id=k.id and c.changed_by=actor
      and not (c.changes ? 'created' or c.changes ? 'decisionClosed')
      and not (c.changes - 'step' - 'status' = '{}'::jsonb and (
        exists (select from mandu.task_steps s where s.task_id=k.id
          and s.key=c.changes #>> '{step,from,key}' and s.shape='gate')
        or coalesce(c.changes #>> '{status,to}'='done',false)))
    )
$$;

-- 번호 목록이면 번호를 기준으로, 그 밖에는 비지 않은 줄을 기준으로 한다.
create function mandu_private.criteria_lines(body text) returns text[]
language sql immutable set search_path = '' as $$
  with lines as (
    select btrim(line, E' \t\r') as label, n, line ~ '^[[:space:]]*[0-9]+[.)][[:space:]]*' as numbered
    from regexp_split_to_table(body,E'\n') with ordinality as l(line,n) where line ~ '[^[:space:]]'
  )
  select coalesce(array_agg(label order by n) filter (where numbered), array_agg(label order by n), array['']) from lines
$$;

alter table mandu.notifications drop constraint notifications_kind_check,
  add check (kind in ('review','approval','returned','decision','request','reinspect'));
alter function mandu_private.notification_for(bigint,mandu.tasks,text,bigint,bigint) rename to prior_notification_for;
create function mandu_private.notification_for(p_user bigint,k mandu.tasks,p_kind text,p_event bigint,p_version bigint)
returns boolean language sql stable set search_path = '' as $$
  select case when p_kind <> 'reinspect' then mandu_private.prior_notification_for(p_user,k,p_kind,p_event,p_version)
    else k.status in ('active','review') and mandu_private.role_of(k.project_id,p_user) in ('owner','admin','member')
      and exists (select from mandu.inspections i join mandu.users u on u.id in (k.owner_id,i.reviewer)
        where i.task_id=k.id and i.id=p_event and (u.id=p_user or (u.kind='agent' and u.managed_by=p_user)))
    end
$$;

create function mandu_private.invalidate_inspection(target bigint, why text, participant bigint default null)
returns void language plpgsql volatile set search_path = '' as $$
declare
  last_review mandu.inspections;
begin
  select * into last_review from mandu.inspections where task_id=target order by id desc limit 1;
  if not found or last_review.verdict='exception' or
    (participant is not null and (last_review.reviewer<>participant or last_review.verdict<>'pass')) then return; end if;
  insert into mandu.inspection_invalidations(inspection_id,reason) values (last_review.id,why) on conflict do nothing;
  if found and why not in ('superseded','exception') then
    perform mandu_private.notify_task(target,'reinspect',last_review.id,1);
  end if;
end $$;

create function mandu_private.inspection_task_changed() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status in ('active','review') and new.owner_id is not null then
    insert into mandu.task_workers values(new.id,new.owner_id) on conflict do nothing;
  end if;
  if old.goal<>new.goal then perform mandu_private.invalidate_inspection(new.id,'goal');
  elsif old.criteria<>new.criteria then perform mandu_private.invalidate_inspection(new.id,'criteria');
  elsif old.status in ('done','canceled') and new.status='todo' then perform mandu_private.invalidate_inspection(new.id,'reopened');
  elsif new.owner_id is not null and new.owner_id is distinct from old.owner_id then
    perform mandu_private.invalidate_inspection(new.id,'participated',new.owner_id);
  end if;
  return new;
end $$;
create trigger tasks_inspection after update of owner_id,status,goal,criteria on mandu.tasks
  for each row execute function mandu_private.inspection_task_changed();

create function mandu_private.inspection_work_changed() returns trigger
language plpgsql set search_path = '' as $$
declare
  k mandu.tasks;
  actor bigint;
begin
  if tg_table_name='task_progress' then actor:=new.written_by; else actor:=new.changed_by; end if;
  if exists(select from mandu.inspections where task_id=new.task_id and reviewer=actor) then
    select * into k from mandu.tasks where id=new.task_id;
    if mandu_private.worked_on(k,actor) then perform mandu_private.invalidate_inspection(k.id,'participated',actor); end if;
  end if;
  return new;
end $$;
create trigger changes_inspection after insert on mandu.task_changes for each row execute function mandu_private.inspection_work_changed();
create trigger progress_inspection after insert on mandu.task_progress for each row execute function mandu_private.inspection_work_changed();

create function mandu_private.inspection_pull_changed() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op='DELETE' then perform mandu_private.invalidate_inspection(old.task_id,'unlinked');
  elsif tg_op='INSERT' then perform mandu_private.invalidate_inspection(new.task_id,'linked');
  elsif old.head<>new.head then perform mandu_private.invalidate_inspection(new.task_id,'commit');
  end if;
  return null;
end $$;
create trigger github_inspection after insert or update of head or delete on mandu.github_pulls
  for each row execute function mandu_private.inspection_pull_changed();

-- 실제 연결과 조회에 쓰는 항목 순서를 고정한다.
create function mandu_private.inspection_heads(k mandu.tasks) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('number',x.number,'head',x.head) order by x.number),'[]')
  from mandu.github_pulls x where x.project_id=k.project_id and x.task_id=k.id
$$;

create function mandu.inspection_state(target uuid, skip int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r text;
  allowed boolean;
  gate boolean;
begin
  select * into k from mandu.tasks where public_id=target;
  r:=mandu_private.role_of(k.project_id,actor);
  if r is null then perform mandu_private.deny(); end if;
  allowed:=r<>'viewer' and k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.projects where id=k.project_id and state='active')
    and exists(select from mandu.github_pulls where project_id=k.project_id and task_id=k.id);
  gate:=exists(select from mandu.task_steps where task_id=k.id and position=k.step_position and shape='gate');
  return jsonb_build_object('version',k.version,'revision',k.revision,'gate',gate,
    'canMove',allowed and gate and mandu_private.move_block(r,k,actor) is null,
    'canRecord',allowed,'canPass',allowed and not mandu_private.worked_on(k,actor),
    'criteria',mandu_private.criteria_lines(k.criteria),
    'total',(select count(*) from mandu.inspections where task_id=k.id),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'by',mandu_private.person(i.reviewer),'creator',i.reviewer=k.created_by,'at',i.created_at,'step',i.step,
      'revision',i.revision,'verdict',i.verdict,'opinion',i.opinion,'results',i.results,'heads',i.heads,
      'criteria',mandu_private.criteria_lines(v.criteria),'reason',d.reason) order by i.id desc)
      from (select * from mandu.inspections where task_id=k.id order by id desc limit 5 offset greatest(skip,0)) i
      join mandu.task_revisions v on v.task_id=i.task_id and v.revision=i.revision
      left join mandu.inspection_invalidations d on d.inspection_id=i.id),'[]'));
end $$;

-- 019의 단계 전환과 권한 검사를 그대로 쓰되 기존 호출로 새 검사를 건너뛸 수 없게 한다.
revoke execute on function mandu.update_task(uuid,bigint,jsonb) from mandu_app;
alter function mandu.update_task(uuid,bigint,jsonb) set schema mandu_private;

-- verification은 요청 본문과 분리된 서버의 관찰 결과다. 외부 조회 중에는 잠금을 잡지 않는다.
create function mandu.apply_task_change(target uuid, expected bigint, changes jsonb, verification jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target,actor);
  inspection jsonb := changes->'inspection';
  exception_reason text := changes->>'exceptionReason';
  fields jsonb := case when jsonb_typeof(changes)='object' then changes - 'inspection' - 'exceptionReason' end;
  stage mandu.task_steps;
  advancing boolean;
  r text;
  info jsonb;
  heads jsonb;
  latest mandu.inspections;
  judgment text := inspection->>'verdict';
  opinion text := inspection->>'opinion';
  results jsonb := inspection->'results';
begin
  select * into stage from mandu.task_steps where task_id=k.id and position=k.step_position;
  advancing:=coalesce(fields->>'step'='next' and stage.shape='gate',false);
  if not (changes ?| array['inspection','exceptionReason']) and (not advancing or verification->>'status'='disabled'
    or not exists(select from mandu.github_pulls where project_id=k.project_id and task_id=k.id)) then
    return mandu_private.update_task(target,expected,changes);
  end if;
  perform 1 from mandu.users where id=actor for share;
  perform 1 from mandu.projects where id=k.project_id for share;
  perform 1 from mandu.memberships where project_id=k.project_id and user_id=actor for share;
  perform mandu_private.require_user();
  r:=mandu_private.role_of(k.project_id,actor);
  if r is null or r='viewer' or k.status not in ('active','review') or k.held_at is not null
    or not exists(select from mandu.projects where id=k.project_id and state='active') then perform mandu_private.deny(); end if;
  if r='agent' then
    perform 1 from mandu.agent_devices where id=mandu_private.require_device(actor) for share;
    perform mandu_private.require_device(actor);
    if changes ? 'exceptionReason' then perform mandu_private.deny(); end if;
  end if;
  if k.version is distinct from expected then raise exception using errcode='MD409'; end if;
  if advancing then
    if mandu_private.move_block(r,k,actor)='forbidden' then perform mandu_private.deny(); end if;
    if mandu_private.move_block(r,k,actor) is not null then perform mandu_private.reject(mandu_private.move_block(r,k,actor)); end if;
    if fields - 'step' - 'before' <> '{}' then perform mandu_private.reject('inspection.invalid'); end if;
  elsif fields <> '{}' or inspection is null or changes ? 'exceptionReason' then perform mandu_private.reject('inspection.invalid');
  end if;

  perform 1 from mandu.github_pulls where project_id=k.project_id and task_id=k.id order by number for share;
  info:=mandu.github_links(target);
  heads:=mandu_private.inspection_heads(k);
  if info is null or heads='[]' or info->>'generation' is distinct from verification->>'generation'
    or info->>'owner' is distinct from verification->>'owner' or info->>'fingerprint' is distinct from verification->>'fingerprint'
    or info->'items' is distinct from verification->'items' then raise exception using errcode='MD409'; end if;

  if verification->>'status'='unavailable' then
    if not advancing or inspection is not null or exception_reason is null or length(exception_reason)>2000
      or exception_reason !~ '[^[:space:]]' then perform mandu_private.reject('inspection.unavailable'); end if;
    perform mandu_private.require_person();
    judgment:='exception'; opinion:=exception_reason; results:='[]'; heads:='[]';
  elsif verification->>'status' is distinct from 'verified' or changes ? 'exceptionReason' then
    perform mandu_private.reject('inspection.required');
  elsif inspection is not null then
    if judgment is null or judgment not in ('pass','changes') or (advancing and judgment<>'pass')
      or jsonb_typeof(inspection->'opinion') is distinct from 'string' or length(opinion)>2000 or opinion !~ '[^[:space:]]'
      or jsonb_typeof(results) is distinct from 'array' then perform mandu_private.reject('inspection.invalid'); end if;
    if inspection->'heads' is distinct from heads then perform mandu_private.reject('inspection.changed'); end if;
    if jsonb_array_length(results)<>cardinality(mandu_private.criteria_lines(k.criteria))
      or exists(select from jsonb_array_elements(results) as x where x not in ('"pass"'::jsonb,'"changes"'::jsonb))
      or (judgment='pass' and results ? 'changes') then perform mandu_private.reject('inspection.invalid'); end if;
    if judgment='pass' and mandu_private.worked_on(k,actor) then perform mandu_private.reject('inspection.self'); end if;
  else
    select * into latest from mandu.inspections where task_id=k.id order by id desc limit 1;
    if not found or latest.verdict<>'pass' or latest.revision<>k.revision or latest.heads<>heads
      or latest.generation<>(info->>'generation')::uuid or mandu_private.worked_on(k,latest.reviewer)
      or exists(select from mandu.inspection_invalidations where inspection_id=latest.id) then
      perform mandu_private.reject('inspection.required');
    end if;
  end if;
  if judgment is not null then
    perform mandu_private.invalidate_inspection(k.id,case when judgment='exception' then 'exception' else 'superseded' end);
    insert into mandu.inspections(project_id,task_id,revision,reviewer,verdict,opinion,results,heads,generation,step)
      values(k.project_id,k.id,k.revision,actor,judgment,opinion,results,heads,(info->>'generation')::uuid,stage.key);
    update mandu.notifications set closed_at=now() where task_id=k.id and kind='reinspect' and closed_at is null;
  end if;
  if advancing then return mandu_private.update_task(target,expected,fields); end if;
  update mandu.tasks set version=version+1,updated_at=now() where id=k.id;
  return k.version+1;
end $$;

create function mandu.update_task(p_task uuid,p_expected_version bigint,p_changes jsonb) returns bigint
language sql volatile security definer set search_path = '' as $$
  select mandu.apply_task_change(p_task,p_expected_version,p_changes,'{"status":"unchecked"}')
$$;
grant execute on function mandu.inspection_state(uuid,int), mandu.apply_task_change(uuid,bigint,jsonb,jsonb),
  mandu.update_task(uuid,bigint,jsonb) to mandu_app;

-- 뒤늦게 끝난 조회가 그 사이에 확인한 커밋을 되돌리지 않도록 조회 시작 전 값을 대조한다.
create function mandu.observe_current_pull(project uuid, approved_owner uuid, proof text, ref uuid, sha text, previous timestamptz)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  perform 1 from mandu.tasks k join mandu.github_pulls x on x.task_id=k.id
    join mandu.projects p on p.id=k.project_id
    where x.link=ref and p.public_id=project and p.owner_id=mandu_private.require_user() for update of k;
  if not found then return false; end if;
  perform 1 from mandu.github_pulls where link=ref and checked_at=previous for update;
  if not found then return false; end if;
  return mandu.observe_github_pull(project,approved_owner,proof,ref,sha);
end $$;
revoke execute on function mandu.observe_github_pull(uuid,uuid,text,uuid,text) from mandu_app;
grant execute on function mandu.observe_current_pull(uuid,uuid,text,uuid,text,timestamptz) to mandu_app;
create function mandu.scheduled_pulls(project uuid,approved_owner uuid,proof text,ref uuid)
returns table(link uuid,number integer,ended boolean,checked text)
language sql stable security definer set search_path = '' as $$
  select s.*, x.checked_at::text from mandu.github_schedule(project,approved_owner,proof,ref) s
    join mandu.github_pulls x on x.link=s.link
$$;
grant execute on function mandu.scheduled_pulls(uuid,uuid,text,uuid) to mandu_app;
