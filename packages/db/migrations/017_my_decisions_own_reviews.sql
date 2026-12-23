-- 017. 내 결정함: 내가 넘겼거나 내가 책임자인 리뷰를 빼고, 판단 단계의 업무만 골라 권한을 판단한다
--
-- 1. 리뷰 필수가 아닌 업무의 판단 단계는 열람자가 아닌 구성원이면 누구나 넘길 수 있다. 그래서 리뷰로 넘긴 본인과
--    책임자 본인의 결정함과 개수에도 그 업무가 나왔고, 숫자가 "남이 기다리는 내 차례"를 뜻하지 못했다.
--    리뷰 묶음에서 책임자가 나이거나 지금의 판단 단계로 넘긴 사람(tasks.submitted_by)이 나인 업무를 뺀다.
--    권한은 바꾸지 않는다. mandu_private.move_block과 mandu.update_task는 그대로이고, 본인은 업무 상세에서 전처럼 넘길 수 있다.
--    그래서 리뷰 묶음은 "카드의 canAdvance가 참이고, 판단 단계이고, 내가 책임자도 넘긴 사람도 아닌 업무"다.
-- 2. 016의 조회는 계획에서 move_block이 task_steps 조인보다 먼저 붙어, 진행 중과 리뷰 중인 업무 전부에 불렸다.
--    판단 단계에 있고 위 조건에 맞는 업무를 먼저 고른 뒤(materialized로 순서를 고정한다) 남은 업무에만 부른다.
--    역할은 출발점인 내 활성 구성원 행에서 읽는다. mandu_private.role_of가 읽는 행과 같은 행이다.
--
-- 수정 요청 쪽의 조건은 016과 같다. mandu.my_decisions와 mandu.my_decision_count는 이 함수를 부르므로 다시 만들지 않는다.

-- 그 사용자가 활성 구성원인, 보관하지 않은 프로젝트의 것만 고른다. 구성원이 아닌 프로젝트의 행은 여기서 걸러진다.
create or replace function mandu_private.decisions_of(p_user bigint)
returns table (kind text, project_id bigint, task_id bigint, request_id bigint, waiting_since timestamptz, from_user bigint)
language sql stable
set search_path = ''
as $$
  with mine as (
    select m.project_id, m.role
    from mandu.memberships m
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
