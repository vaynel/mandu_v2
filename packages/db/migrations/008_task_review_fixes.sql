-- 008. 업무 기능 보완 (독립 보안 리뷰 반영)
--
-- 1. 리뷰 필수 업무의 책임자가 책임자를 바꾸면서(또는 바꾼 뒤) 자기 코드 리뷰를 통과시킬 수 있었다.
--    판단은 이 요청으로 바꾸려는 값이 아니라 저장된 책임자를 기준으로 하고, 리뷰를 요청한 사람도 통과시킬 수 없게 한다.
--    시작한 리뷰 필수 업무의 책임자는 소유자와 관리자만 바꾼다.
-- 2. 리뷰를 받아야 하는 사람이 시작 전에 리뷰 필수를 스스로 끌 수 있었다. 끄는 것은 소유자와 관리자만 한다.
-- 3. 구성원이 남의 업무 아래에 필수 하위 업무를 만들어 그 업무의 완료를 막을 수 있었다.
-- 4. 고칠 수 없는 사람이 아무것도 바꾸지 않는 요청으로 버전을 올릴 수 있었다.
-- 5. 순서를 여러 번 바꾸면 자리 값의 간격이 바닥나 순서가 흐트러졌다.
-- 6. 형식이 어긋난 인자(객체가 아닌 변경, 참·거짓이 아닌 값, 비어 있는 다시 열기 여부)를 걸러 내지 않았다.
-- 7. 끝난 업무도 고칠 수 있다고 알려 주어 화면이 할 수 없는 동작을 보여 주었다.

alter table mandu.tasks
  -- 지금의 판단 단계로 넘긴(리뷰를 요청한) 사람.
  add column submitted_by bigint references mandu.users (id) on delete restrict;
create index tasks_submitted_by_idx on mandu.tasks (submitted_by) where submitted_by is not null;

-- 참·거짓 값을 읽는다. 다른 형식이면 거절한다.
create function mandu_private.task_flag(p_values jsonb, p_key text, p_default boolean) returns boolean
language plpgsql immutable
set search_path = ''
as $$
begin
  if not (p_values ? p_key) or jsonb_typeof(p_values -> p_key) = 'null' then return p_default; end if;
  if jsonb_typeof(p_values -> p_key) <> 'boolean' then perform mandu_private.reject('task.value_invalid'); end if;
  return (p_values ->> p_key)::boolean;
end $$;

-- 한 열의 자리 값을 지금 순서 그대로 1024 간격으로 다시 매긴다. 옮기는 중인 업무는 건드리지 않는다.
create function mandu_private.renumber_column(p_project_id bigint, p_status text, p_except bigint) returns void
language sql volatile
set search_path = ''
as $$
  update mandu.tasks k set position = ordered.place * 1024
  from (
    select t.id, row_number() over (order by t.position, t.id) as place
    from mandu.tasks t
    where t.project_id = p_project_id and t.status = p_status and t.id <> p_except
  ) ordered
  where k.id = ordered.id
$$;

create or replace function mandu_private.move_block(p_role text, p_task mandu.tasks, p_user bigint) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_step mandu.task_steps;
begin
  if p_role is null or p_role = 'viewer' then return 'forbidden'; end if;
  if p_task.status not in ('active', 'review') then
    return case when mandu_private.can_edit_task(p_role, p_task, p_user) then null else 'forbidden' end;
  end if;
  select * into v_step from mandu.task_steps s where s.task_id = p_task.id and s.position = p_task.step_position;
  if v_step.shape is distinct from 'gate' then
    return case when mandu_private.can_edit_task(p_role, p_task, p_user) then null else 'forbidden' end;
  end if;
  -- 판단 단계는 열람자가 아닌 구성원이면 맡을 수 있다. 누가 맡는지 지정하는 기능은 결정함과 함께 들어온다.
  -- 리뷰 필수 업무의 코드 리뷰는 책임자도, 그 리뷰를 요청한 사람도 판단할 수 없다.
  if v_step.key = 'review' and p_task.review_required and p_user in (p_task.owner_id, p_task.submitted_by) then
    return 'task.review_by_other';
  end if;
  if v_step.key = 'approve' and p_role not in ('owner', 'admin') then return 'task.approve_by_owner'; end if;
  return null;
end $$;

create or replace function mandu_private.task_card(k mandu.tasks) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', k.public_id,
    'title', k.title,
    'status', k.status,
    'priority', k.priority,
    'owner', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = k.owner_id),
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
    'canAdvance', k.status not in ('done', 'canceled')
      and mandu_private.move_block(mandu_private.role_of(k.project_id, mandu.current_user_id()), k, mandu.current_user_id()) is null
      and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active'),
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

-- 상세도 카드와 같은 기준으로 고칠 수 있는지 알린다(끝난 업무는 고칠 수 없다).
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
    'statusReason', v_task.status_reason,
    'createdBy', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = v_task.created_by),
    'createdAt', v_task.created_at,
    'updatedAt', v_task.updated_at,
    'parent', (select jsonb_build_object('id', p.public_id, 'title', p.title) from mandu.tasks p where p.id = v_task.parent_id),
    'children', (
      select coalesce(jsonb_agg(mandu_private.task_card(c) order by c.created_at, c.id), '[]'::jsonb)
      from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id
    ),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;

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

  insert into mandu.tasks (project_id, parent_id, title, goal, criteria, owner_id, created_by, priority, start_date, due_date, position, review_required, docs_required)
  values (
    v_project_id, v_parent.id, v_title,
    coalesce(p_fields ->> 'goal', ''), coalesce(p_fields ->> 'criteria', ''),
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
  if length(v_new.goal) > 10000 or length(v_new.criteria) > 10000 then perform mandu_private.reject('task.text_too_long'); end if;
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
    title = v_new.title, goal = v_new.goal, criteria = v_new.criteria, revision = v_new.revision,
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

create or replace function mandu.close_or_reopen_task(p_task uuid, p_expected_version bigint, p_reason text, p_reopen boolean) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_status text := case when p_reopen then 'todo' else 'canceled' end;
begin
  if coalesce(mandu_private.role_of(v_task.project_id, v_user), '') not in ('owner', 'admin') then perform mandu_private.deny(); end if;
  if p_reopen is null then perform mandu_private.reject('task.move_not_allowed'); end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if length(v_reason) not between 1 and 2000 then perform mandu_private.reject('task.reason_required'); end if;
  if p_reopen and v_task.status not in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  if not p_reopen and v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  -- 다시 열면 흐름의 처음으로 돌아가고, 취소하면 지금 단계를 남겨 둔다.
  update mandu.tasks set
    status = v_status, status_reason = v_reason,
    step_position = case when p_reopen then null else step_position end,
    submitted_by = case when p_reopen then null else submitted_by end,
    closed_at = case when p_reopen then null else now() end,
    position = mandu_private.last_position(v_task.project_id, v_status),
    version = version + 1, updated_at = now()
  where id = v_task.id;
  return v_task.version + 1;
end $$;
