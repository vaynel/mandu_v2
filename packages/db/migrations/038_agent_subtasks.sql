-- 038. 하위 업무 등록만 허용한다. 상위 업무 수정과 리뷰에는 이 판단을 쓰지 않는다.
-- require_user가 두 계정의 정지 여부를, role_of가 요청자의 참여와 계정 종류를 확인한다.
create function mandu_private.can_add_subtask(p_role text, k mandu.tasks, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select k.id is not null and k.parent_id is null and k.status not in ('done', 'canceled')
    and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active')
    and (
      mandu_private.can_edit_task(p_role, k, p_user)
      or (p_role = 'agent' and k.status in ('todo', 'active') and k.held_at is null
        and exists (
          select 1 from mandu.users a
          join mandu.users h on h.id = a.managed_by and h.kind = 'human' and h.disabled_at is null
          join mandu.memberships m on m.project_id = k.project_id and m.user_id = h.id and m.state = 'active'
          where a.id = p_user and a.kind = 'agent' and a.disabled_at is null and h.id = k.created_by
        ))
    )
$$;

-- 012의 등록 함수에서 상위 업무를 확인하는 부분만 변경한다.
create or replace function mandu.create_task(p_project uuid, p_fields jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_role text;
  v_title text := btrim(coalesce(p_fields ->> 'title', ''));
  v_parent mandu.tasks;
  v_owner bigint;
  v_start date;
  v_due date;
  v_task mandu.tasks;
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  v_role := mandu_private.role_of(v_project_id, v_user);
  if v_project_id is null or v_role is null or v_role = 'viewer' then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_project_id);
  if jsonb_typeof(p_fields) is distinct from 'object' then perform mandu_private.reject('task.value_invalid'); end if;

  if length(v_title) not between 1 and 200 then perform mandu_private.reject('task.title_invalid'); end if;
  if p_fields ->> 'priority' is not null and p_fields ->> 'priority' not in ('urgent', 'high', 'normal', 'low') then
    perform mandu_private.reject('task.priority_invalid');
  end if;
  if p_fields ->> 'parentId' is not null then
    select * into v_parent from mandu.tasks k where k.public_id::text = p_fields ->> 'parentId' and k.project_id = v_project_id for share;
    if v_role = 'agent' and v_parent.id is not null then
      -- 상위 업무와 함께 권한의 근거를 등록이 끝날 때까지 유지한다. 기다리는 동안 바뀐 값은 다시 읽는다.
      perform 1 from mandu.users where id in (v_user, v_parent.created_by) order by id for share;
      perform 1 from mandu.projects where id = v_project_id for share;
      perform 1 from mandu.memberships where project_id = v_project_id and user_id in (v_user, v_parent.created_by)
        order by user_id for share;
      perform mandu_private.require_user();
      v_role := mandu_private.role_of(v_project_id, v_user);
      if v_role is distinct from 'agent' then perform mandu_private.deny(); end if;
    end if;
    if mandu_private.can_add_subtask(v_role, v_parent, v_user) is not true then
      -- 사람의 기존 권한 오류는 유지한다. AI에는 상위 업무의 존재나 상태를 구별해 주지 않는다.
      if v_role <> 'agent' and v_parent.id is not null and v_parent.parent_id is null
         and v_parent.status not in ('done', 'canceled') then perform mandu_private.deny(); end if;
      perform mandu_private.reject('task.parent_not_allowed');
    end if;
  end if;
  if length(coalesce(p_fields ->> 'goal', '')) > 10000 or length(coalesce(p_fields ->> 'criteria', '')) > 10000 then
    perform mandu_private.reject('task.text_too_long');
  end if;
  if p_fields ->> 'ownerId' is not null then v_owner := mandu_private.task_owner(v_project_id, p_fields ->> 'ownerId'); end if;
  if p_fields ->> 'start' is not null then v_start := mandu_private.task_date(p_fields ->> 'start'); end if;
  if p_fields ->> 'due' is not null then v_due := mandu_private.task_date(p_fields ->> 'due'); end if;
  if v_start > v_due then perform mandu_private.reject('task.dates_out_of_order'); end if;

  if length(coalesce(p_fields ->> 'result', '')) > 20000 then perform mandu_private.reject('task.text_too_long'); end if;
  insert into mandu.tasks (project_id, parent_id, title, goal, criteria, result, owner_id, created_by, priority, start_date, due_date, position, review_required, docs_required)
  values (
    v_project_id, v_parent.id, v_title,
    coalesce(p_fields ->> 'goal', ''), coalesce(p_fields ->> 'criteria', ''), coalesce(p_fields ->> 'result', ''),
    v_owner, v_user, coalesce(p_fields ->> 'priority', 'normal'), v_start, v_due,
    mandu_private.last_position(v_project_id, 'todo'),
    mandu_private.task_flag(p_fields, 'reviewRequired', false), mandu_private.task_flag(p_fields, 'docsRequired', false)
  )
  returning * into v_task;
  insert into mandu.task_revisions (project_id, task_id, revision, goal, criteria, created_by)
  values (v_task.project_id, v_task.id, 1, v_task.goal, v_task.criteria, v_user);
  perform mandu_private.set_default_steps(v_task.id, v_task.project_id, v_task.review_required);
  return v_task.public_id;
end $$;

-- 025의 상세 조회에 등록과 같은 판단을 싣는다.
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
    'canAddSubtask', mandu_private.can_add_subtask(v_role, v_task, v_user),
    'canAttach', v_task.status not in ('done', 'canceled') and mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;
