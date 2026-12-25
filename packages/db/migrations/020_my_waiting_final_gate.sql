-- 020. 내가 기다리는 것(mandu.my_waiting)이 마지막 판단 단계의 통과를 빠뜨리던 것을 고친다
--
-- 019의 mandu.my_waiting은 "내 업무의 판단 단계를 남이 통과시키거나 되돌린 것"을 단계가 옮겨진 변경에서만 찾았다.
-- 흐름의 마지막 판단 단계(일반 업무의 리뷰, 리뷰 필수 업무의 최종 승인)를 통과시키면 단계의 자리는 그대로이고 상태만 완료로 바뀐다.
-- 그래서 가장 흔한 답인 "리뷰를 통과해 완료됨"이 AI 팀원의 "최근에 온 답"에 나오지 않았다(`mandu mcp`의 mandu_list_waiting을 만들며 찾음).
-- 고치는 것은 reviewed 묶음의 조건과 단계 표시뿐이다. 누가 무엇을 볼 수 있는지(내가 맡았거나 만든 업무, 내가 구성원인 프로젝트)는 그대로다.
-- 함수의 이름, 인수, 소유자와 권한은 바뀌지 않는다(create or replace).

create or replace function mandu.my_waiting(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 50);
begin
  return (
    with mine as (
      select m.project_id, p.public_id, p.name
      from mandu.memberships m
      join mandu.projects p on p.id = m.project_id
      where m.user_id = v_user and m.state = 'active' and p.state = 'active'
    ), submitted as materialized (
      select k.id, k.updated_at as since, jsonb_build_object(
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'step', jsonb_build_object('key', s.key, 'label', s.label),
        'owner', mandu_private.person(k.owner_id),
        'onHold', k.held_at is not null,
        'at', coalesce((
          select c.created_at from mandu.task_changes c
          where c.task_id = k.id and c.changes ? 'step' order by c.id desc limit 1), k.updated_at)) as item
      from mine
      join mandu.tasks k on k.project_id = mine.project_id
      join mandu.task_steps s on s.task_id = k.id and s.position = k.step_position
      where k.submitted_by = v_user and k.status in ('active', 'review') and s.shape = 'gate'
    ), answered as materialized (
      select r.id, r.decided_at as since, jsonb_build_object(
        'id', r.public_id,
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'state', r.state,
        'by', mandu_private.person(r.decided_by),
        'note', r.decision_note,
        'at', r.decided_at) as item
      from mandu.task_change_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state in ('approved', 'rejected') and r.decided_at > now() - interval '7 days'
    ), reviewed as materialized (
      select c.id, c.created_at as since, jsonb_build_object(
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        -- 마지막 단계를 넘겨 완료했거나 뒤의 단계로 갔으면 통과, 앞의 단계로 갔으면 되돌림이다.
        'outcome', case
          when c.changes #>> '{status,to}' = 'done' then 'passed'
          when (select t.position from mandu.task_steps t where t.task_id = k.id and t.key = c.changes #>> '{step,to,key}')
             > (select f.position from mandu.task_steps f where f.task_id = k.id and f.key = c.changes #>> '{step,from,key}') then 'passed'
          else 'returned' end,
        -- 마지막 판단 단계를 통과해 완료한 변경에는 단계 이동이 없다. 그때는 업무가 끝난 자리의 단계를 싣는다.
        'step', coalesce(c.changes #> '{step,from}', (
          select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position)),
        'by', mandu_private.person(c.changed_by),
        'at', c.created_at) as item
      from mine
      join mandu.tasks k on k.project_id = mine.project_id and (k.owner_id = v_user or k.created_by = v_user)
      join mandu.task_changes c on c.task_id = k.id
      where c.created_at > now() - interval '7 days' and c.changed_by is distinct from v_user
        and (
          (c.changes ? 'step'
            and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate'))
          -- 마지막 판단 단계의 통과. 단계의 자리는 그대로이고 상태만 완료로 바뀐다.
          or (not c.changes ? 'step' and c.changes #>> '{status,to}' = 'done' and c.changes #>> '{status,from}' in ('active', 'review')
            and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position and s.shape = 'gate')))
    )
    select jsonb_build_object(
      'submitted', jsonb_build_object('total', (select count(*) from submitted),
        'items', (select coalesce(jsonb_agg(q.item order by q.since, q.id), '[]'::jsonb) from (select * from submitted order by since, id limit v_limit) q)),
      'answered', jsonb_build_object('total', (select count(*) from answered),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from answered order by since desc, id desc limit v_limit) q)),
      'reviewed', jsonb_build_object('total', (select count(*) from reviewed),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from reviewed order by since desc, id desc limit v_limit) q)))
  );
end $$;
