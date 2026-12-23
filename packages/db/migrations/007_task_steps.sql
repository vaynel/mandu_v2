-- 007. 업무 흐름도(단계)와 완료 시각
--
-- 모든 업무는 흐름도 하나를 가진다. 단계는 작업(step)과 판단(gate) 두 가지이고,
-- 판단 단계에서는 통과하거나 정해진 앞 단계로 되돌린다(수정 요청, 반려).
-- 칸반의 열은 따로 고르지 않고 지금 단계에서 정해진다. 단계마다 진행 중(active)인지 리뷰 중(review)인지가 있고,
-- 마지막 단계를 넘기면 완료다. 그래서 열을 건너뛰는 이동은 없고 단계를 하나씩 넘긴다.
--
-- 기본 흐름은 두 가지다.
--   일반 업무:        요건 확정 → 작업 → 리뷰◆
--   리뷰 필수 업무:   요건 확정 → 기획 → 개발 → 코드 리뷰◆ → 문서화 → 문서 리뷰◆ → 최종 승인◆
-- 리뷰 필수 여부는 시작 전에만 바꿀 수 있고, 바꾸면 흐름도가 그에 맞게 다시 만들어진다.

alter table mandu.tasks
  add column step_position int check (step_position is null or step_position >= 1),
  -- 완료하거나 취소한 시각. 다시 열면 지운다.
  add column closed_at timestamptz;

create table mandu.task_steps (
  project_id bigint not null,
  task_id bigint not null,
  position int not null check (position between 1 and 50),
  -- 기본 흐름의 단계는 화면이 이 이름으로 표시 언어에 맞는 말을 고른다.
  key text not null check (length(key) between 1 and 40),
  label text not null check (length(label) between 1 and 80),
  shape text not null check (shape in ('step', 'gate')),
  -- 이 단계에 있는 동안 칸반의 어느 열에 두는지.
  stage text not null check (stage in ('active', 'review')),
  -- 판단 단계에서 되돌릴 때 가는 단계.
  back_to int check (back_to is null or (shape = 'gate' and back_to < position)),
  primary key (task_id, position),
  foreign key (project_id, task_id) references mandu.tasks (project_id, id) on delete cascade
);
alter table mandu.task_steps enable row level security;

-- 그 업무의 흐름도를 기본 흐름으로 (다시) 만든다.
create function mandu_private.set_default_steps(p_task_id bigint, p_project_id bigint, p_review_required boolean) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  delete from mandu.task_steps where task_id = p_task_id;
  if p_review_required then
    insert into mandu.task_steps (project_id, task_id, position, key, label, shape, stage, back_to) values
      (p_project_id, p_task_id, 1, 'req', '요건 확정', 'step', 'active', null),
      (p_project_id, p_task_id, 2, 'plan', '기획', 'step', 'active', null),
      (p_project_id, p_task_id, 3, 'dev', '개발', 'step', 'active', null),
      (p_project_id, p_task_id, 4, 'review', '코드 리뷰', 'gate', 'review', 3),
      (p_project_id, p_task_id, 5, 'doc', '문서화', 'step', 'review', null),
      (p_project_id, p_task_id, 6, 'docreview', '문서 리뷰', 'gate', 'review', 5),
      (p_project_id, p_task_id, 7, 'approve', '최종 승인', 'gate', 'review', 3);
  else
    insert into mandu.task_steps (project_id, task_id, position, key, label, shape, stage, back_to) values
      (p_project_id, p_task_id, 1, 'req', '요건 확정', 'step', 'active', null),
      (p_project_id, p_task_id, 2, 'work', '작업', 'step', 'active', null),
      (p_project_id, p_task_id, 3, 'check', '리뷰', 'gate', 'review', 2);
  end if;
end $$;

-- 이미 있는 업무에 흐름도를 붙이고, 지금 열에 맞는 단계에 둔다.
do $$
declare
  k record;
begin
  for k in select id, project_id, review_required from mandu.tasks loop
    perform mandu_private.set_default_steps(k.id, k.project_id, k.review_required);
  end loop;
end $$;

update mandu.tasks set
  step_position = case
    when status in ('todo', 'canceled') then null
    when review_required then case status when 'active' then 3 when 'review' then 4 else 7 end
    else case status when 'active' then 2 else 3 end
  end,
  closed_at = case when status in ('done', 'canceled') then updated_at end;

-- 지금 단계를 넘기거나 되돌릴 수 없는 이유. 할 수 있으면 null.
--   'forbidden'               역할이나 담당 범위 밖
--   'task.review_by_other'    리뷰 필수 업무의 코드 리뷰는 책임자 본인이 판단할 수 없음
--   'task.approve_by_owner'   최종 승인은 소유자와 관리자만
create function mandu_private.move_block(p_role text, p_task mandu.tasks, p_user bigint) returns text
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
  if v_step.key = 'review' and p_task.review_required and p_task.owner_id = p_user then return 'task.review_by_other'; end if;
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
    'canEdit', mandu_private.can_edit_task(mandu_private.role_of(k.project_id, mandu.current_user_id()), k, mandu.current_user_id())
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
    coalesce((p_fields ->> 'reviewRequired')::boolean, false), coalesce((p_fields ->> 'docsRequired')::boolean, false)
  )
  returning * into v_task;
  insert into mandu.task_revisions (project_id, task_id, revision, goal, criteria, created_by)
  values (v_task.project_id, v_task.id, 1, v_task.goal, v_task.criteria, v_user);
  perform mandu_private.set_default_steps(v_task.id, v_task.project_id, v_task.review_required);
  return v_task.public_id;
end $$;

-- 넘긴 항목만 바꾼다. 시작과 되돌리기(status), 단계 넘기기와 되돌리기(step), 순서 변경(before)도 여기서 한다.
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
  v_fields jsonb := p_changes - 'status' - 'step';
  v_step mandu.task_steps;
  v_block text;
  v_before mandu.tasks;
  v_previous double precision;
begin
  -- 항목을 고치려면 고칠 수 있는 업무여야 한다. 단계만 넘기는 요청은 아래에서 단계별 규칙으로 따로 확인한다.
  if v_fields <> '{}'::jsonb and not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  if v_role = 'viewer' then perform mandu_private.deny(); end if;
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
  end if;
  if p_changes ? 'start' then
    v_new.start_date := case when p_changes ->> 'start' is null then null else mandu_private.task_date(p_changes ->> 'start') end;
  end if;
  if p_changes ? 'due' then
    v_new.due_date := case when p_changes ->> 'due' is null then null else mandu_private.task_date(p_changes ->> 'due') end;
  end if;
  if v_new.start_date > v_new.due_date then perform mandu_private.reject('task.dates_out_of_order'); end if;
  if p_changes ? 'docsRequired' then v_new.docs_required := coalesce((p_changes ->> 'docsRequired')::boolean, false); end if;
  if p_changes ? 'reviewRequired' then
    v_new.review_required := coalesce((p_changes ->> 'reviewRequired')::boolean, false);
    -- 시작한 뒤에는 바꿀 수 없다. 흐름도가 달라져 이미 정한 리뷰를 건너뛰는 길이 된다.
    if v_new.review_required <> v_task.review_required and v_task.status <> 'todo' then
      perform mandu_private.reject('task.review_locked');
    end if;
  end if;

  if v_status is not null and v_move is not null then perform mandu_private.reject('task.move_not_allowed'); end if;

  if v_status is not null and v_status <> v_task.status then
    -- status로는 시작과 시작 취소만 한다. 그 밖의 이동은 단계를 넘겨서 한다.
    if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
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
    v_block := mandu_private.move_block(v_role, v_new, v_user);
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
      v_new.position := case when v_previous is null then v_before.position - 1024 else (v_previous + v_before.position) / 2 end;
    end if;
  end if;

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
    closed_at = case when p_reopen then null else now() end,
    position = mandu_private.last_position(v_task.project_id, v_status),
    version = version + 1, updated_at = now()
  where id = v_task.id;
  return v_task.version + 1;
end $$;
