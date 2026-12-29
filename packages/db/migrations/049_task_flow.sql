-- 단계 순서와 되돌림은 함께 저장한다. 변경안은 기존 수정 요청, 알림과 결정함을 쓴다.
alter table mandu.inspection_invalidations drop constraint inspection_invalidations_reason_check,
  add check (reason in ('commit','linked','unlinked','goal','criteria','participated','reopened','superseded','exception','flow'));

create or replace function mandu_private.agent_cannot_apply(p_role text, p_task mandu.tasks, p_changes jsonb) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(p_role = 'agent' and (p_changes ? 'flow' or
    (p_task.status <> 'todo' and p_changes ? 'ownerId'
    and (p_changes ->> 'ownerId') is distinct from (select u.public_id::text from mandu.users u where u.id = p_task.owner_id))), false)
$$;

-- 호출자가 업무 행을 잠근 채로 제안과 승인 모두에서 같은 조건을 확인한다.
create function mandu_private.check_flow(k mandu.tasks, steps jsonb) returns void
language plpgsql stable set search_path = '' as $$
declare
  s jsonb;
  prior mandu.task_steps;
  n int := 0;
  dest int;
  keys text[] := '{}';
  labels text[] := '{}';
begin
  if jsonb_typeof(steps) is distinct from 'array' or jsonb_array_length(steps) not between 2 and 50
     or steps->0->>'shape' is distinct from 'step' or steps->-1->>'shape' is distinct from 'gate'
     or jsonb_array_length(steps) < coalesce(k.step_position,0) then
    perform mandu_private.reject('task.flow_invalid');
  end if;
  for s in select value from jsonb_array_elements(steps) loop
    n := n+1;
    if jsonb_typeof(s) is distinct from 'object' or not s ?& array['key','label','shape','backTo']
       or s - array['key','label','shape','backTo'] <> '{}'
       or jsonb_typeof(s->'key') <> 'string' or jsonb_typeof(s->'label') <> 'string'
       or coalesce(s->>'shape','') not in ('step','gate')
       or length(s->>'label') not between 1 and 40 or s->>'label' ~ '(^[[:space:]]|[[:space:]]$|[[:cntrl:]])'
       or s->>'key'=any(keys) or s->>'label'=any(labels) then
      perform mandu_private.reject('task.flow_invalid');
    end if;
    select * into prior from mandu.task_steps where task_id=k.id and key=s->>'key';
    -- 기본 단계의 권한은 이름이 아니라 키와 종류에 매여 있다. 새 단계는 UUID만 쓴다.
    if (prior.key is null and s->>'key' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
       or (prior.key is not null and prior.shape <> s->>'shape')
       or (prior.key in ('review','approve') and prior.label <> s->>'label') then
      perform mandu_private.reject('task.flow_invalid');
    end if;
    if s->>'shape'='gate' then
      if jsonb_typeof(s->'backTo') <> 'number' or s->>'backTo' !~ '^[1-9][0-9]?$' then
        perform mandu_private.reject('task.flow_invalid');
      end if;
      dest := (s->>'backTo')::int;
      if dest >= n or steps->(dest-1)->>'shape' is distinct from 'step' then
        perform mandu_private.reject('task.flow_invalid');
      end if;
    elsif s->'backTo' <> 'null'::jsonb then
      perform mandu_private.reject('task.flow_invalid');
    end if;
    if n <= k.step_position and (prior.position is distinct from n or prior.label <> s->>'label'
       or prior.back_to is distinct from (s->>'backTo')::int) then
      perform mandu_private.reject('task.flow_locked');
    end if;
    keys := array_append(keys,s->>'key');
    labels := array_append(labels,s->>'label');
  end loop;
  if k.review_required and (not 'review'=any(keys) or keys[n] <> 'approve') then
    perform mandu_private.reject('task.flow_invalid');
  end if;
end $$;

create function mandu_private.save_flow(k mandu.tasks, steps jsonb, actor bigint, requester bigint) returns void
language plpgsql volatile set search_path = '' as $$
declare
  previous jsonb := mandu_private.task_card(k)->'steps';
begin
  if previous=steps then perform mandu_private.reject('task.no_changes'); end if;
  delete from mandu.task_steps where task_id=k.id;
  insert into mandu.task_steps(project_id,task_id,position,key,label,shape,stage,back_to)
    select k.project_id,k.id,n,s->>'key',s->>'label',s->>'shape',
      case when bool_or(s->>'shape'='gate') over(order by n) then 'review' else 'active' end,
      (s->>'backTo')::int
    from jsonb_array_elements(steps) with ordinality as p(s,n);
  update mandu.tasks set version=version+1, updated_at=now() where id=k.id;
  insert into mandu.task_changes(task_id,version,changed_by,requested_by,changes)
    values(k.id,k.version+1,actor,requester,jsonb_build_object('flow',jsonb_build_object('from',previous,'to',steps)));
  perform mandu_private.invalidate_inspection(k.id,'flow');
end $$;

create function mandu.edit_task_flow(target uuid, expected bigint, steps jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target,actor);
  r text := mandu_private.role_of(k.project_id,actor);
begin
  if r='agent' or not mandu_private.can_edit_task(r,k,actor) then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(k.project_id);
  if k.version is distinct from expected then raise exception using errcode='MD409',message='Task changed'; end if;
  if k.status not in ('todo','active','review') then perform mandu_private.reject('task.move_not_allowed'); end if;
  perform mandu_private.check_flow(k,steps);
  if k.status='todo' then
    perform mandu_private.save_flow(k,steps,actor,null);
  else
    if mandu_private.task_card(k)->'steps'=steps then perform mandu_private.reject('task.no_changes'); end if;
    if (select count(*) from mandu.task_change_requests where task_id=k.id and state='open') >= 20 then
      perform mandu_private.reject('task.request_too_many');
    end if;
    insert into mandu.task_change_requests(task_id,requested_by,changes)
      values(k.id,actor,jsonb_build_object('flow',jsonb_build_object('version',expected,'steps',steps)));
  end if;
end $$;
grant execute on function mandu.edit_task_flow(uuid,bigint,jsonb) to mandu_app;

-- 일반 요청과 같은 권한과 잠금 순서를 지키며, 흐름 변경안은 제안 당시 버전에서만 반영한다.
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

  if p_approve and v_request.changes ? 'flow' then
    if v_role='agent' then perform mandu_private.deny(); end if;
    if v_task.status not in ('active','review') or v_task.version is distinct from (v_request.changes #>> '{flow,version}')::bigint then
      perform mandu_private.reject('task.flow_stale');
    end if;
    perform mandu_private.check_flow(v_task,v_request.changes #> '{flow,steps}');
    perform mandu_private.save_flow(v_task,v_request.changes #> '{flow,steps}',v_user,v_request.requested_by);
  elsif p_approve then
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
