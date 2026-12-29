-- 043. 독립 검수에만 적용한다. 리뷰 단계의 move_block과 agent_worked_on은 그대로 둔다.
-- 기존 작업 계정 중 세션 연결만 남은 행을 구분한다. 원래 구간과 이력은 그대로 보존한다.
drop trigger session_worker on mandu.agent_work;
alter table mandu.task_workers add column confirmed boolean not null default true;

-- 040은 시작 전 취소도, 041은 모든 세션도 이관했다. 현재 배정, 최초 결과,
-- 또는 책임자를 바꿀 때 그 계정의 작업 구간이 종료된 기록은 실제 참여 근거다.
update mandu.task_workers w set confirmed=false from mandu.tasks k
where w.task_id=k.id
  and (exists(select from mandu.agent_work a where a.task_id=k.id and a.user_id=w.user_id)
    or (k.status='canceled' and not exists(select from mandu.task_changes c
      where c.task_id=k.id and c.changes #>> '{status,to}' in ('active','review'))))
  and not (k.status in ('active','review','done') and k.owner_id is not distinct from w.user_id)
  and not (k.created_by is not distinct from w.user_id and mandu_private.visible_text(coalesce((
    select c.changes #>> '{result,from}' from mandu.task_changes c
    where c.task_id=k.id and c.changes ? 'result' order by c.id limit 1
  ),k.result))<>'')
  and not exists(select from mandu.agent_work a join mandu.task_changes c
    on c.task_id=a.task_id and c.created_at=a.ended_at and c.changes ? 'owner'
    where a.task_id=k.id and a.user_id=w.user_id and a.end_reason='task');

create or replace function mandu_private.record_initial_worker() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by is not null and mandu_private.visible_text(new.result)<>'' then
    insert into mandu.task_workers(task_id,user_id) values(new.id,new.created_by) on conflict do nothing;
  end if;
  return new;
end $$;

create or replace function mandu_private.inspection_task_changed() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status in ('active','review') and new.owner_id is not null
    and (new.owner_id is distinct from old.owner_id or old.status not in ('active','review')) then
    insert into mandu.task_workers(task_id,user_id) values(new.id,new.owner_id)
      on conflict (task_id,user_id) do update set confirmed=true where not mandu.task_workers.confirmed;
    perform mandu_private.invalidate_inspection(new.id,'participated',new.owner_id);
  end if;
  if old.goal<>new.goal then perform mandu_private.invalidate_inspection(new.id,'goal');
  elsif old.criteria<>new.criteria then perform mandu_private.invalidate_inspection(new.id,'criteria');
  elsif old.status in ('done','canceled') and new.status='todo' then perform mandu_private.invalidate_inspection(new.id,'reopened');
  end if;
  return new;
end $$;

-- 업무 관리, 요청 승인, 판단과 대화 연결은 제외한다. 한 변경에서 실제 작업을 함께 했으면 포함한다.
create or replace function mandu_private.worked_on(k mandu.tasks, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select (k.status in ('active','review') and k.owner_id is not distinct from actor)
    or exists(select from mandu.task_workers w where w.task_id=k.id and w.user_id=actor and w.confirmed)
    or exists(select from mandu.task_progress p where p.task_id=k.id and p.written_by=actor)
    or exists(
      select from mandu.task_changes c
      where c.task_id=k.id and c.changed_by=actor and c.requested_by is null and (
        c.changes ?| array['result','file','pull']
        or exists(select from mandu.task_steps s join mandu.task_steps dest
          on dest.task_id=s.task_id and dest.position=s.position+1
          where s.task_id=k.id and s.shape='step' and s.key=c.changes #>> '{step,from,key}'
            and dest.key=c.changes #>> '{step,to,key}')
      )
    )
$$;

-- 기존 검수는 당시의 줄 구분으로 계속 읽는다. 새 검수는 제목과 확인 방법을 결과에서 분리한다.
alter table mandu.inspections add column legacy_lines boolean not null default true;
alter table mandu.inspections alter column legacy_lines set default false;
alter table mandu.inspections drop constraint inspections_verdict_check,
  add check (verdict in ('pass','changes','exception','solo'));
alter function mandu_private.criteria_lines(text) rename to legacy_criteria_lines;

create function mandu_private.inspection_criteria(body text) returns table(items text[], notes text)
language plpgsql immutable set search_path = '' as $$
declare
  part text;
  reference_section boolean := false;
begin
  items:='{}';
  notes:='';
  foreach part in array regexp_split_to_array(coalesce(body,''),E'\r\n?|\n') loop
    part:=btrim(part,E' \t');
    if part='' then continue; end if;
    if part like '#%' or (left(part,1)='[' and right(part,1)=']') then
      reference_section:=btrim(part,E' #[]\t')='확인 방법';
    elsif reference_section then
      notes:=concat_ws(E'\n',nullif(notes,''),part);
    else
      items:=array_append(items,part);
    end if;
  end loop;
  if cardinality(items)=0 then items:=array['']; end if;
  return next;
end $$;

create function mandu_private.can_go_solo(k mandu.tasks, actor bigint, r text) returns boolean
language sql stable set search_path = '' as $$
  select r in ('owner','admin','member') and not k.review_required
    and exists(select from mandu.task_steps s where s.task_id=k.id and s.position=k.step_position and s.shape='gate')
    and mandu_private.move_block(r,k,actor) is null and mandu_private.worked_on(k,actor)
$$;

create or replace function mandu_private.invalidate_inspection(target bigint, why text, participant bigint default null)
returns void language plpgsql volatile set search_path = '' as $$
declare
  last_review mandu.inspections;
begin
  select * into last_review from mandu.inspections where task_id=target order by id desc limit 1;
  if not found or last_review.verdict in ('exception','solo') or
    (participant is not null and (last_review.reviewer<>participant or last_review.verdict<>'pass')) then return; end if;
  insert into mandu.inspection_invalidations(inspection_id,reason) values (last_review.id,why) on conflict do nothing;
  if found and why not in ('superseded','exception') then
    perform mandu_private.notify_task(target,'reinspect',last_review.id,1);
  end if;
end $$;

create or replace function mandu.inspection_state(target uuid, skip int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r text;
  allowed boolean;
  gate boolean;
  parsed record;
begin
  select * into k from mandu.tasks where public_id=target;
  r:=mandu_private.role_of(k.project_id,actor);
  if r is null then perform mandu_private.deny(); end if;
  allowed:=r<>'viewer' and k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.projects where id=k.project_id and state='active')
    and exists(select from mandu.github_pulls where project_id=k.project_id and task_id=k.id);
  gate:=exists(select from mandu.task_steps where task_id=k.id and position=k.step_position and shape='gate');
  select * into parsed from mandu_private.inspection_criteria(k.criteria);
  return jsonb_build_object('version',k.version,'revision',k.revision,'gate',gate,
    'canMove',allowed and gate and mandu_private.move_block(r,k,actor) is null,
    'canRecord',allowed,'canPass',allowed and not mandu_private.worked_on(k,actor),
    'canSolo',allowed and mandu_private.can_go_solo(k,actor,r),
    'criteria',parsed.items,'reference',parsed.notes,
    'total',(select count(*) from mandu.inspections where task_id=k.id),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'by',mandu_private.person(i.reviewer),'creator',i.reviewer=k.created_by,'at',i.created_at,'step',i.step,
      'revision',i.revision,'verdict',i.verdict,'opinion',i.opinion,'results',i.results,'heads',
      case when exists(select from mandu.github_connections where project_id=k.project_id and generation=i.generation)
        then i.heads else '[]'::jsonb end,
      'criteria',case when i.legacy_lines then mandu_private.legacy_criteria_lines(v.criteria) else parsed_past.items end,
      'reference',case when i.legacy_lines then '' else parsed_past.notes end,'reason',d.reason) order by i.id desc)
      from (select * from mandu.inspections where task_id=k.id order by id desc limit 5 offset greatest(skip,0)) i
      join mandu.task_revisions v on v.task_id=i.task_id and v.revision=i.revision
      cross join lateral mandu_private.inspection_criteria(v.criteria) parsed_past
      left join mandu.inspection_invalidations d on d.inspection_id=i.id),'[]'));
end $$;

-- 단독 진행도 서버가 방금 조회한 전체 커밋과 사용자가 확인한 대상을 대조한다.
create or replace function mandu.apply_task_change(target uuid, expected bigint, changes jsonb, verification jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target,actor);
  inspection jsonb := changes->'inspection';
  solo jsonb := changes->'solo';
  exception_reason text := changes->>'exceptionReason';
  fields jsonb := case when jsonb_typeof(changes)='object' then changes - 'inspection' - 'exceptionReason' - 'solo' end;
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
  if not (changes ?| array['inspection','exceptionReason','solo']) and (not advancing or verification->>'status'='disabled'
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
    if changes ?| array['exceptionReason','solo'] then perform mandu_private.deny(); end if;
  end if;
  if k.version is distinct from expected then raise exception using errcode='MD409'; end if;
  if solo is not null and (not advancing or changes ?| array['exceptionReason','inspection']) then
    perform mandu_private.reject('inspection.invalid');
  end if;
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
  elsif solo is not null then
    perform mandu_private.require_person();
    if mandu_private.can_go_solo(k,actor,r) is not true then perform mandu_private.deny(); end if;
    if solo->'heads' is distinct from heads then perform mandu_private.reject('inspection.changed'); end if;
    opinion:=mandu_private.visible_text(solo->>'reason');
    if jsonb_typeof(solo->'reason') is distinct from 'string' or length(opinion) not between 1 and 2000 then
      perform mandu_private.reject('inspection.invalid');
    end if;
    judgment:='solo'; results:='[]';
  elsif inspection is not null then
    if judgment is null or judgment not in ('pass','changes') or (advancing and judgment<>'pass')
      or jsonb_typeof(inspection->'opinion') is distinct from 'string' or length(opinion)>2000 or opinion !~ '[^[:space:]]'
      or jsonb_typeof(results) is distinct from 'array' then perform mandu_private.reject('inspection.invalid'); end if;
    if inspection->'heads' is distinct from heads then perform mandu_private.reject('inspection.changed'); end if;
    if jsonb_array_length(results)<>(select cardinality(items) from mandu_private.inspection_criteria(k.criteria))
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
    perform mandu_private.invalidate_inspection(k.id,case when judgment in ('exception','solo') then 'exception' else 'superseded' end);
    insert into mandu.inspections(project_id,task_id,revision,reviewer,verdict,opinion,results,heads,generation,step)
      values(k.project_id,k.id,k.revision,actor,judgment,opinion,results,heads,(info->>'generation')::uuid,stage.key);
    update mandu.notifications set closed_at=now() where task_id=k.id and kind='reinspect' and closed_at is null;
  end if;
  if advancing then return mandu_private.update_task(target,expected,fields); end if;
  update mandu.tasks set version=version+1,updated_at=now() where id=k.id;
  return k.version+1;
end $$;
