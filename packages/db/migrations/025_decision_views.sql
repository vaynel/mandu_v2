-- 025. 결정 요청과 답변을 보여 주는 조회: 업무 카드와 상세, 내 결정함과 개수, AI가 기다리는 것
--
-- 024가 만든 결정 요청을 이미 있는 조회에 싣는다. 아래 여섯 함수는 가장 최근의 정의에서 출발해 결정 요청에 관한 것만 더했다.
--   mandu_private.task_card      018의 정의 + decisionPending
--   mandu.task_detail            023의 정의 + decisions, decisionTotal, agentDecisions
--   mandu_private.decisions_of   019의 정의 + decision 묶음
--   mandu.my_decisions           018의 정의 + decision 묶음(작업이 멈춘 것이 먼저)
--   mandu.my_decision_count      016의 정의 + decision
--   mandu.my_waiting             020의 정의 + asked, decided
-- 누가 무엇을 볼 수 있는지는 바뀌지 않는다. 결정 요청은 그 프로젝트의 활성 구성원만 읽는다.

-- 요청에 온 답. 결정하기 전이면 null. byManager는 답한 사람이 지금도 그 AI를 책임지는 사람인지다.
create function mandu_private.decision_answer(r mandu.decision_requests) returns jsonb
language sql stable
set search_path = ''
as $$
  select case when r.state <> 'decided' then null else jsonb_build_object(
    'option', r.answer_option,
    -- 고른 선택지의 이름이거나 직접 입력한 글.
    'text', coalesce(r.answer_text, r.options -> (r.answer_option - 1) ->> 'name'),
    'comment', r.answer_comment,
    'by', mandu_private.person(r.decided_by),
    'byManager', exists (select 1 from mandu.users a where a.id = r.requested_by and a.managed_by = r.decided_by),
    'at', r.closed_at) end
$$;

-- 결정 요청 하나. 그 프로젝트의 구성원임을 확인한 뒤에만 부른다.
-- canAnswer는 mandu_private.lock_decision_to_answer의 조건과 함께 고친다.
create function mandu_private.decision_view(r mandu.decision_requests, p_project_id bigint, p_user bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.public_id, 'version', r.version, 'state', r.state,
    'question', r.question, 'background', r.background, 'options', r.options,
    'recommended', r.recommended, 'recommendReason', r.recommend_reason, 'blocking', r.blocking,
    'requestedBy', mandu_private.person(r.requested_by), 'createdAt', r.created_at, 'askedAt', r.asked_at, 'closedAt', r.closed_at,
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object('kind', n.kind, 'body', n.body, 'by', mandu_private.person(n.written_by), 'at', n.created_at) order by n.id), '[]'::jsonb)
      from (select * from mandu.decision_request_notes n where n.request_id = r.id order by n.id desc limit 40) n
    ),
    'answer', mandu_private.decision_answer(r),
    -- 답할 사람의 이름. 책임지는 사람이 프로젝트를 떠났으면 null이다.
    'answerer', (select u.display_name from mandu.users u where u.id = mandu_private.decision_answerer(p_project_id, r.requested_by)),
    'canAnswer', r.state in ('open', 'clarify') and p_user = mandu_private.decision_answerer(p_project_id, r.requested_by)
      and exists (select 1 from mandu.projects p where p.id = p_project_id and p.state = 'active')
  )
$$;

-- 결정 화면이 읽는 요청 하나. 그 프로젝트의 구성원에게만 준다. 없는 요청과 볼 수 없는 요청은 같은 오류로 답한다.
create function mandu.decision_request(p_request uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests;
  v_task mandu.tasks;
begin
  select * into v_request from mandu.decision_requests r where r.public_id = p_request;
  select * into v_task from mandu.tasks k where k.id = v_request.task_id;
  if v_task.id is null or mandu_private.role_of(v_task.project_id, v_user) is null then perform mandu_private.deny(); end if;
  return mandu_private.decision_view(v_request, v_task.project_id, v_user) || jsonb_build_object(
    'project', (select jsonb_build_object('id', p.public_id, 'name', p.name) from mandu.projects p where p.id = v_task.project_id),
    'task', jsonb_build_object('id', v_task.public_id, 'title', v_task.title));
end $$;

grant execute on function mandu.decision_request(uuid) to mandu_app;

-- 업무 카드.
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
    -- 작업이 멈춘 결정 요청의 답을 기다리는지. 참이면 판단 단계로 넘기거나 완료할 수 없다(mandu_private.require_decisions_answered).
    'decisionPending', exists (select 1 from mandu.decision_requests r where r.task_id = k.id and r.state in ('open', 'clarify') and r.blocking),
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

-- 업무 상세.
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
          'requestedByKind', (select u.kind from mandu.users u where u.id = c.requested_by),
          'device', (select d.name from mandu.agent_devices d where d.id = c.device_id)) as item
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
            and not mandu_private.agent_cannot_apply(v_role, v_task, r.changes)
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
    -- 결정 요청. 끝나지 않은 것이 먼저, 그다음 최근 것부터 30건.
    'decisions', (
      select coalesce(jsonb_agg(mandu_private.decision_view(q.r, v_task.project_id, v_user) order by (q.r).state in ('open', 'clarify') desc, (q.r).id desc), '[]'::jsonb)
      from (
        select r from mandu.decision_requests r where r.task_id = v_task.id
        order by r.state in ('open', 'clarify') desc, r.id desc limit 30
      ) q
    ),
    -- 싣지 않은 것까지 센 결정 요청의 수.
    'decisionTotal', (select count(*) from mandu.decision_requests r where r.task_id = v_task.id),
    -- AI가 스스로 정한 내용과 사유. 최근 것부터. 업무마다 50건까지만 남길 수 있다.
    'agentDecisions', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.public_id, 'content', d.content, 'reason', d.reason, 'by', mandu_private.person(d.decided_by), 'at', d.created_at) order by d.id desc), '[]'::jsonb)
      from mandu.agent_decisions d where d.task_id = v_task.id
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

-- 내가 처리할 것과 내가 올린 것.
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
      or (k.status not in ('done', 'canceled') and mandu_private.can_edit_task(mine.role, k, p_user)
        and not mandu_private.agent_cannot_apply(mine.role, k, r.changes))
    )
  union all
  -- 내가 책임지는 AI의, 내 답변을 기다리는 결정 요청. 추가 설명을 기다리는 동안(clarify)은 내 차례가 아니다.
  -- 답할 수 있는 조건은 mandu_private.lock_decision_to_answer와 함께 고친다.
  select 'decision', k.project_id, k.id, r.id, r.asked_at, r.requested_by
  from mandu.users a
  join mandu.decision_requests r on r.requested_by = a.id and r.state = 'open'
  join mandu.tasks k on k.id = r.task_id
  join mine on mine.project_id = k.project_id
  where a.managed_by = p_user and a.kind = 'agent'
$$;

-- 내 결정함.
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
      -- 결정 요청은 작업이 멈춘 것이 먼저다. 그 안에서와 다른 묶음에서는 오래 기다린 것이 먼저다.
      select d.*, row_number() over (partition by d.kind order by coalesce(q.blocking, false) desc, d.waiting_since, d.task_id, d.request_id) as place,
        count(*) over (partition by d.kind) as total,
        q.public_id as decision_id, q.question, q.blocking, q.options -> (q.recommended - 1) ->> 'name' as recommended
      from mandu_private.decisions_of(v_user) d
      left join mandu.decision_requests q on d.kind = 'decision' and q.id = d.request_id
    ), items as (
      select f.kind, f.place, jsonb_build_object(
        -- 줄을 구분하는 값. 리뷰는 업무, 수정 요청과 결정 요청은 그 요청의 식별자다.
        'id', coalesce(f.decision_id, r.public_id, k.public_id),
        'project', jsonb_build_object('id', p.public_id, 'name', p.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title,
          'parentTitle', (select u.title from mandu.tasks u where u.id = k.parent_id)),
        'step', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position),
        'owner', mandu_private.person(k.owner_id),
        'by', mandu_private.person(f.from_user),
        'at', f.waiting_since)
        || case when f.kind = 'decision' then jsonb_build_object('question', f.question, 'recommended', f.recommended, 'blocking', f.blocking) else '{}'::jsonb end as item
      from found f
      join mandu.tasks k on k.id = f.task_id
      join mandu.projects p on p.id = f.project_id
      left join mandu.task_change_requests r on f.kind in ('request', 'sent') and r.id = f.request_id
      where f.place <= v_limit
    )
    select jsonb_object_agg(g.kind, jsonb_build_object(
      'total', coalesce((select max(f.total) from found f where f.kind = g.kind), 0),
      'items', coalesce((select jsonb_agg(i.item order by i.place) from items i where i.kind = g.kind), '[]'::jsonb)))
    from (values ('decision'), ('review'), ('request'), ('sent')) g (kind)
  );
end $$;

-- 위쪽 줄에 보일 개수. 내가 올린 요청과, 추가 설명을 기다리는 결정 요청은 세지 않는다.
create or replace function mandu.my_decision_count() returns int
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (select count(*) from mandu_private.decisions_of(v_user) d where d.kind in ('decision', 'review', 'request'));
end $$;

-- 내가 기다리는 것.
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
    ), asked as materialized (
      -- 내가 올린, 끝나지 않은 결정 요청. state가 clarify이면 사람이 설명을 더 청한 것이고 ask에 그 글이 있다.
      -- 설명을 덧붙일 차례인 것을 먼저 싣는다.
      select r.id, r.created_at as since, r.state = 'clarify' as mine, jsonb_build_object(
        'id', r.public_id,
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'question', r.question, 'state', r.state, 'blocking', r.blocking,
        'ask', case when r.state = 'clarify' then (
          select n.body from mandu.decision_request_notes n where n.request_id = r.id and n.kind = 'ask' order by n.id desc limit 1) end,
        'at', r.asked_at) as item
      from mandu.decision_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state in ('open', 'clarify')
    ), decided as materialized (
      -- 답이 온 결정 요청. 끝나지 않은 업무의 답은 오래됐어도 준다. 멈췄던 AI가 한참 뒤에 다시 실행돼도 답을 놓치지 않는다.
      -- 계속 쌓이는 묶음이라 번호와 시각만 고르고, 내용은 싣기로 한 것만 아래에서 만든다.
      select r.id, r.closed_at as since
      from mandu.decision_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state = 'decided'
        and (k.status not in ('done', 'canceled') or r.closed_at > now() - interval '7 days')
    )
    select jsonb_build_object(
      'asked', jsonb_build_object('total', (select count(*) from asked),
        'items', (select coalesce(jsonb_agg(q.item order by q.mine desc, q.since, q.id), '[]'::jsonb) from (select * from asked order by mine desc, since, id limit v_limit) q)),
      'decided', jsonb_build_object('total', (select count(*) from decided),
        'items', (select coalesce(jsonb_agg(jsonb_build_object(
            'id', r.public_id,
            'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
            'task', jsonb_build_object('id', k.public_id, 'title', k.title),
            'question', r.question, 'answer', mandu_private.decision_answer(r)) order by q.since desc, q.id desc), '[]'::jsonb)
          from (select * from decided order by since desc, id desc limit v_limit) q
          join mandu.decision_requests r on r.id = q.id
          join mandu.tasks k on k.id = r.task_id
          join mine on mine.project_id = k.project_id)),
      'submitted', jsonb_build_object('total', (select count(*) from submitted),
        'items', (select coalesce(jsonb_agg(q.item order by q.since, q.id), '[]'::jsonb) from (select * from submitted order by since, id limit v_limit) q)),
      'answered', jsonb_build_object('total', (select count(*) from answered),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from answered order by since desc, id desc limit v_limit) q)),
      'reviewed', jsonb_build_object('total', (select count(*) from reviewed),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from reviewed order by since desc, id desc limit v_limit) q)))
  );
end $$;
