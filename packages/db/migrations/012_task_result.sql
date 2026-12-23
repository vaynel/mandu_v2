-- 012. 업무의 작업 결과
--
-- 리뷰하는 사람이 무엇이 어떻게 바뀌었는지 업무 안에서 볼 수 있게, 목표·완료 조건과 따로 작업 결과를 적는 칸을 둔다.
-- 결과에는 바뀐 곳으로 가는 주소, 확인한 방법과 실제 데이터를 적는다.
-- 결과가 비어 있으면 판단 단계(리뷰·승인)로 넘길 수 없다.

alter table mandu.tasks
  add column result text not null default '' check (length(result) <= 20000);

-- 수정 이력에 작업 결과의 변경도 남긴다.
create or replace function mandu_private.log_task_change() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    v := jsonb_build_object('created', jsonb_build_object('from', null, 'to', new.title));
  else
    if new.title is distinct from old.title then v := v || jsonb_build_object('title', jsonb_build_object('from', old.title, 'to', new.title)); end if;
    if new.goal is distinct from old.goal then v := v || jsonb_build_object('goal', jsonb_build_object('from', old.goal, 'to', new.goal)); end if;
    if new.criteria is distinct from old.criteria then v := v || jsonb_build_object('criteria', jsonb_build_object('from', old.criteria, 'to', new.criteria)); end if;
    if new.result is distinct from old.result then v := v || jsonb_build_object('result', jsonb_build_object('from', old.result, 'to', new.result)); end if;
    if new.priority is distinct from old.priority then v := v || jsonb_build_object('priority', jsonb_build_object('from', old.priority, 'to', new.priority)); end if;
    if new.start_date is distinct from old.start_date then v := v || jsonb_build_object('start', jsonb_build_object('from', old.start_date, 'to', new.start_date)); end if;
    if new.due_date is distinct from old.due_date then v := v || jsonb_build_object('due', jsonb_build_object('from', old.due_date, 'to', new.due_date)); end if;
    if new.review_required is distinct from old.review_required then
      v := v || jsonb_build_object('reviewRequired', jsonb_build_object('from', old.review_required, 'to', new.review_required));
    end if;
    if new.docs_required is distinct from old.docs_required then
      v := v || jsonb_build_object('docsRequired', jsonb_build_object('from', old.docs_required, 'to', new.docs_required));
    end if;
    if new.owner_id is distinct from old.owner_id then
      v := v || jsonb_build_object('owner', jsonb_build_object(
        'from', (select u.display_name from mandu.users u where u.id = old.owner_id),
        'to', (select u.display_name from mandu.users u where u.id = new.owner_id)));
    end if;
    if new.status is distinct from old.status then
      v := v || jsonb_build_object('status', jsonb_build_object('from', old.status, 'to', new.status, 'reason', new.status_reason));
    end if;
    if new.step_position is distinct from old.step_position then
      v := v || jsonb_build_object('step', jsonb_build_object(
        'from', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = new.id and s.position = old.step_position),
        'to', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = new.id and s.position = new.step_position)));
    end if;
    if (new.held_at is null) is distinct from (old.held_at is null) then
      v := v || jsonb_build_object('hold', jsonb_build_object('from', old.hold_reason, 'to', new.hold_reason));
    end if;
  end if;
  -- 순서만 바뀐 것처럼 사람이 볼 변화가 없으면 남기지 않는다.
  if v = '{}'::jsonb then return new; end if;
  insert into mandu.task_changes (task_id, version, changed_by, requested_by, changes)
  values (new.id, new.version, mandu.current_user_id(), nullif(current_setting('mandu.change_requested_by', true), '')::bigint, v);
  return new;
end $$;

-- 상세에 작업 결과를 싣는다.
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
    'createdBy', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = v_task.created_by),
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
      'by', (select u.display_name from mandu.users u where u.id = v_task.held_by)) end,
    -- 수정 이력. 최근 것부터 100건.
    'history', (
      select coalesce(jsonb_agg(h.item order by h.id desc), '[]'::jsonb) from (
        select c.id, jsonb_build_object(
          'version', c.version, 'at', c.created_at, 'changes', c.changes,
          'by', (select u.display_name from mandu.users u where u.id = c.changed_by),
          'requestedBy', (select u.display_name from mandu.users u where u.id = c.requested_by)) as item
        from mandu.task_changes c where c.task_id = v_task.id order by c.id desc limit 100
      ) h
    ),
    -- 수정 요청. 열려 있는 것이 먼저, 그다음 최근 것부터 30건.
    'changeRequests', (
      select coalesce(jsonb_agg(q.item order by q.open desc, q.id desc), '[]'::jsonb) from (
        select r.id, r.state = 'open' as open, jsonb_build_object(
          'id', r.public_id, 'state', r.state, 'note', r.note, 'changes', r.changes, 'createdAt', r.created_at,
          'ownerName', (select u.display_name from mandu.users u where u.public_id::text = r.changes ->> 'ownerId'),
          'requestedBy', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = r.requested_by),
          'decidedBy', (select u.display_name from mandu.users u where u.id = r.decided_by),
          'decisionNote', r.decision_note, 'decidedAt', r.decided_at,
          'canDecide', r.state = 'open' and r.requested_by <> v_user and v_task.status not in ('done', 'canceled')
            and mandu_private.can_edit_task(v_role, v_task, v_user)
            and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
          'canCancel', r.state = 'open' and r.requested_by = v_user) as item
        from mandu.task_change_requests r where r.task_id = v_task.id
        order by (r.state = 'open') desc, r.id desc limit 30
      ) q
    ),
    -- 고칠 수 없는 구성원은 수정을 요청할 수 있다.
    'canRequest', v_task.status not in ('done', 'canceled') and not mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;

-- 등록할 때 결과를 함께 적을 수 있다(다른 도구에서 옮겨 올 때 쓴다).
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
    -- 상위 업무는 같은 프로젝트의 열려 있는 업무여야 하고, 그 자신이 하위 업무여서는 안 된다.
    if v_parent.id is null or v_parent.parent_id is not null or v_parent.status in ('done', 'canceled') then
      perform mandu_private.reject('task.parent_not_allowed');
    end if;
    -- 하위 업무는 상위 업무를 고칠 수 있는 사람만 만든다. 남이 끼워 넣은 필수 하위 업무가 그 업무의 완료를 막지 않게 한다.
    if not mandu_private.can_edit_task(v_role, v_parent, v_user) then perform mandu_private.deny(); end if;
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

-- 작업 결과를 고치고, 결과 없이는 판단 단계로 넘기지 못하게 한다.
create or replace function mandu.update_task(p_task uuid, p_expected_version bigint, p_changes jsonb) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_new mandu.tasks := v_task;
  v_status text := p_changes ->> 'status';
  v_move text := p_changes ->> 'step';
  v_fields jsonb := case when jsonb_typeof(p_changes) = 'object' then p_changes - 'status' - 'step' else '{}'::jsonb end;
  v_step mandu.task_steps;
  v_block text;
  v_before mandu.tasks;
  v_previous double precision;
begin
  if v_role = 'viewer' then perform mandu_private.deny(); end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb then perform mandu_private.reject('task.no_changes'); end if;
  -- 항목을 고치거나 시작·시작 취소를 하려면 고칠 수 있는 업무여야 한다.
  -- 단계만 넘기는 요청(step)은 아래에서 단계별 규칙으로 따로 확인한다.
  if (v_fields <> '{}'::jsonb or p_changes ? 'status') and not mandu_private.can_edit_task(v_role, v_task, v_user) then
    perform mandu_private.deny();
  end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  -- 완료했거나 취소한 업무는 다시 열기 전에는 바꿀 수 없다.
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  if p_changes ? 'title' then
    v_new.title := btrim(coalesce(p_changes ->> 'title', ''));
    if length(v_new.title) not between 1 and 200 then perform mandu_private.reject('task.title_invalid'); end if;
  end if;
  if p_changes ? 'goal' then v_new.goal := coalesce(p_changes ->> 'goal', ''); end if;
  if p_changes ? 'criteria' then v_new.criteria := coalesce(p_changes ->> 'criteria', ''); end if;
  if p_changes ? 'result' then v_new.result := coalesce(p_changes ->> 'result', ''); end if;
  if length(v_new.goal) > 10000 or length(v_new.criteria) > 10000 or length(v_new.result) > 20000 then perform mandu_private.reject('task.text_too_long'); end if;
  if p_changes ? 'priority' then
    v_new.priority := p_changes ->> 'priority';
    if v_new.priority is null or v_new.priority not in ('urgent', 'high', 'normal', 'low') then perform mandu_private.reject('task.priority_invalid'); end if;
  end if;
  if p_changes ? 'ownerId' then
    v_new.owner_id := case when p_changes ->> 'ownerId' is null then null else mandu_private.task_owner(v_task.project_id, p_changes ->> 'ownerId') end;
    -- 시작한 리뷰 필수 업무의 책임자는 소유자와 관리자만 바꾼다. 책임자를 바꿔 자기 리뷰를 통과시키는 길을 막는다.
    if v_new.owner_id is distinct from v_task.owner_id and v_task.review_required and v_task.status <> 'todo' and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.owner_locked');
    end if;
  end if;
  if p_changes ? 'start' then
    v_new.start_date := case when p_changes ->> 'start' is null then null else mandu_private.task_date(p_changes ->> 'start') end;
  end if;
  if p_changes ? 'due' then
    v_new.due_date := case when p_changes ->> 'due' is null then null else mandu_private.task_date(p_changes ->> 'due') end;
  end if;
  if v_new.start_date > v_new.due_date then perform mandu_private.reject('task.dates_out_of_order'); end if;
  if p_changes ? 'docsRequired' then v_new.docs_required := mandu_private.task_flag(p_changes, 'docsRequired', false); end if;
  if p_changes ? 'reviewRequired' then
    v_new.review_required := mandu_private.task_flag(p_changes, 'reviewRequired', false);
    -- 시작한 뒤에는 누구도 바꿀 수 없다. 흐름도가 달라져 이미 정한 리뷰를 건너뛰는 길이 된다.
    if v_new.review_required <> v_task.review_required and v_task.status <> 'todo' then
      perform mandu_private.reject('task.review_locked');
    end if;
    -- 시작 전에 리뷰 필수를 끄는 것은 소유자와 관리자만 한다. 리뷰를 받아야 하는 사람이 스스로 끌 수 없다.
    if v_task.review_required and not v_new.review_required and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.review_off_by_admin');
    end if;
  end if;

  if v_status is not null and v_move is not null then perform mandu_private.reject('task.move_not_allowed'); end if;

  if v_status is not null and v_status <> v_task.status then
    -- status로는 시작과 시작 취소만 한다. 그 밖의 이동은 단계를 넘겨서 한다.
    if v_task.status = 'todo' and v_status = 'active' then
      if v_new.owner_id is null then perform mandu_private.reject('task.owner_required'); end if;
      v_new.step_position := 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = 1;
    elsif v_status = 'todo' and v_task.step_position = 1 then
      v_new.step_position := null;
      v_new.status := 'todo';
    else
      perform mandu_private.reject('task.move_not_allowed');
    end if;
  end if;

  if v_move is not null then
    if v_move not in ('next', 'back') or v_task.status not in ('active', 'review') then perform mandu_private.reject('task.move_not_allowed'); end if;
    -- 이 요청으로 바꾸려는 값이 아니라 지금 저장된 책임자를 기준으로 판단한다.
    v_block := mandu_private.move_block(v_role, v_task, v_user);
    if v_block = 'forbidden' then perform mandu_private.deny(); end if;
    if v_block is not null then perform mandu_private.reject(v_block); end if;
    select * into v_step from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position;

    if v_move = 'back' then
      if v_step.shape <> 'gate' or v_step.back_to is null then perform mandu_private.reject('task.move_not_allowed'); end if;
      v_new.step_position := v_step.back_to;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_step.back_to;
    elsif exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position + 1) then
      v_new.step_position := v_task.step_position + 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position;
      -- 판단 단계로 넘긴 사람을 남긴다. 리뷰를 요청한 사람이 그 리뷰를 통과시킬 수 없게 한다.
      if exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position and s.shape = 'gate') then
        -- 리뷰하는 사람이 무엇을 봐야 하는지 알 수 있게, 작업 결과를 적어야 판단 단계로 넘길 수 있다.
        if btrim(v_new.result) = '' then perform mandu_private.reject('task.result_required'); end if;
        v_new.submitted_by := v_user;
      end if;
    else
      -- 마지막 단계를 넘기면 완료다.
      if exists (
        select 1 from mandu.tasks c
        where c.project_id = v_task.project_id and c.parent_id = v_task.id and c.required and c.status not in ('done', 'canceled')
      ) then
        perform mandu_private.reject('task.subtasks_open');
      end if;
      v_new.status := 'done';
      v_new.closed_at := now();
    end if;
  end if;

  if v_new.status <> v_task.status then v_new.position := mandu_private.last_position(v_task.project_id, v_new.status); end if;

  if p_changes ? 'before' then
    if p_changes ->> 'before' is null then
      v_new.position := coalesce((
        select max(k.position) from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id
      ), 0) + 1024;
    else
      select * into v_before from mandu.tasks k
      where k.public_id::text = p_changes ->> 'before' and k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id;
      if v_before.id is null then perform mandu_private.reject('task.before_not_found'); end if;
      select max(k.position) into v_previous from mandu.tasks k
      where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      -- 두 자리 사이가 너무 좁아졌으면 그 열의 자리 값을 다시 넓게 매긴 뒤 계산한다.
      if v_previous is not null and v_before.position - v_previous < 0.001 then
        perform mandu_private.renumber_column(v_task.project_id, v_new.status, v_task.id);
        select k.position into v_before.position from mandu.tasks k where k.id = v_before.id;
        select max(k.position) into v_previous from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      end if;
      v_new.position := case when v_previous is null then v_before.position - 1024 else (v_previous + v_before.position) / 2 end;
    end if;
  end if;

  -- 바뀌는 것이 없으면 저장하지 않는다. 버전만 올려 다른 사람의 저장을 막는 일이 없게 한다.
  if v_new is not distinct from v_task and not (p_changes ? 'before') then perform mandu_private.reject('task.no_changes'); end if;

  if v_new.goal <> v_task.goal or v_new.criteria <> v_task.criteria then
    v_new.revision := v_task.revision + 1;
    insert into mandu.task_revisions (project_id, task_id, revision, goal, criteria, created_by)
    values (v_task.project_id, v_task.id, v_new.revision, v_new.goal, v_new.criteria, v_user);
  end if;

  update mandu.tasks set
    title = v_new.title, goal = v_new.goal, criteria = v_new.criteria, result = v_new.result, revision = v_new.revision,
    owner_id = v_new.owner_id, priority = v_new.priority, start_date = v_new.start_date, due_date = v_new.due_date,
    review_required = v_new.review_required, docs_required = v_new.docs_required,
    status = v_new.status, position = v_new.position, step_position = v_new.step_position, closed_at = v_new.closed_at,
    submitted_by = v_new.submitted_by,
    version = version + 1, updated_at = now()
  where id = v_task.id;
  -- 시작 전에 리뷰 필수 여부가 바뀌면 흐름도를 그에 맞게 다시 만든다.
  if v_new.review_required <> v_task.review_required then
    perform mandu_private.set_default_steps(v_task.id, v_task.project_id, v_new.review_required);
  end if;
  return v_task.version + 1;
end $$;
