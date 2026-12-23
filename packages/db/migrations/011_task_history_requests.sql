-- 011. 업무 수정 이력, 수정 요청과 승인, 보류와 삭제
--
-- 1. 수정 이력: 업무가 바뀔 때마다 누가 무엇을 어떻게 바꿨는지 버전과 함께 남긴다. 어느 경로로 바꾸든 남도록 트리거로 기록한다.
-- 2. 수정 요청: 업무를 고칠 수 없는 팀원은 바꿀 내용을 요청으로 올린다. 그 업무를 고칠 수 있는 사람(책임자, 만든 사람, 팀장, 소유자)이
--    승인하면 그 내용이 업무에 반영되고, 이력에는 승인한 사람과 요청한 사람이 함께 남는다.
-- 3. 보류와 삭제: 소유자와 팀장만 한다. 보류한 업무는 풀기 전까지 단계를 옮길 수 없다.
--    삭제한 업무는 목록에서 사라지고, 지운 사람과 그때의 내용을 따로 보관한다.

-- ---------------------------------------------------------------------------
-- 보류
-- ---------------------------------------------------------------------------

alter table mandu.tasks
  add column held_at timestamptz,
  add column held_by bigint references mandu.users (id) on delete restrict,
  add column hold_reason text check (hold_reason is null or length(hold_reason) between 1 and 2000),
  add constraint tasks_hold_together_check check ((held_at is null) = (hold_reason is null));
create index tasks_held_by_idx on mandu.tasks (held_by) where held_by is not null;

-- 보류 중에는 어느 경로로도 상태와 단계를 옮길 수 없다.
create function mandu_private.refuse_move_on_hold() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.reject('task.on_hold');
  return new;
end $$;

create trigger tasks_refuse_move_on_hold
  before update of status, step_position on mandu.tasks
  for each row
  when (old.held_at is not null and new.held_at is not null
    and (old.status is distinct from new.status or old.step_position is distinct from new.step_position))
  execute function mandu_private.refuse_move_on_hold();

-- 보류하거나 보류를 푼다. 소유자와 팀장만 한다. 보류할 때는 사유를 남긴다.
create function mandu.hold_task(p_task uuid, p_expected_version bigint, p_reason text, p_hold boolean) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  if v_task.id is null or coalesce(mandu_private.role_of(v_task.project_id, v_user), '') not in ('owner', 'admin') then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  if p_hold is null or v_task.status in ('done', 'canceled') or p_hold = (v_task.held_at is not null) then
    perform mandu_private.reject('task.move_not_allowed');
  end if;
  if p_hold and v_reason is null then perform mandu_private.reject('task.reason_required'); end if;
  if length(v_reason) > 2000 then perform mandu_private.reject('task.text_too_long'); end if;

  update mandu.tasks set
    held_at = case when p_hold then now() end,
    held_by = case when p_hold then v_user end,
    hold_reason = case when p_hold then v_reason end,
    version = version + 1, updated_at = now()
  where id = v_task.id;
  return v_task.version + 1;
end $$;

-- ---------------------------------------------------------------------------
-- 수정 이력
-- ---------------------------------------------------------------------------

create table mandu.task_changes (
  id bigint generated always as identity primary key,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  -- 이 변경으로 된 업무의 버전.
  version bigint not null,
  changed_by bigint references mandu.users (id) on delete restrict,
  -- 수정 요청을 승인해 반영한 변경이면 그 요청을 올린 사람.
  requested_by bigint references mandu.users (id) on delete restrict,
  -- 바뀐 항목마다 {"from": 이전 값, "to": 새 값}.
  changes jsonb not null,
  created_at timestamptz not null default now()
);
create index task_changes_task_idx on mandu.task_changes (task_id, id);
create index task_changes_changed_by_idx on mandu.task_changes (changed_by);
create index task_changes_requested_by_idx on mandu.task_changes (requested_by) where requested_by is not null;
alter table mandu.task_changes enable row level security;

create function mandu_private.log_task_change() returns trigger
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

create trigger tasks_log_change
  after insert or update on mandu.tasks
  for each row execute function mandu_private.log_task_change();

-- 선행 업무를 잇거나 끊은 것도 이력에 남긴다.
create function mandu_private.log_task_link_change() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_row mandu.task_dependencies := case when tg_op = 'DELETE' then old else new end;
  v_title text := (select k.title from mandu.tasks k where k.id = v_row.predecessor_id);
  v_version bigint := (select k.version from mandu.tasks k where k.id = v_row.task_id);
begin
  -- 업무가 지워지면서 함께 사라진 연결은 남길 곳이 없다.
  if v_version is null then return null; end if;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (v_row.task_id, v_version + 1, mandu.current_user_id(), jsonb_build_object('predecessor',
    case when tg_op = 'DELETE' then jsonb_build_object('from', v_title, 'to', null) else jsonb_build_object('from', null, 'to', v_title) end));
  return null;
end $$;

create trigger task_dependencies_log_change
  after insert or delete on mandu.task_dependencies
  for each row execute function mandu_private.log_task_link_change();

-- ---------------------------------------------------------------------------
-- 수정 요청과 승인
-- ---------------------------------------------------------------------------

create table mandu.task_change_requests (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  requested_by bigint not null references mandu.users (id) on delete restrict,
  -- 바꾸자는 항목과 새 값. update_task가 받는 형식 그대로다.
  changes jsonb not null check (jsonb_typeof(changes) = 'object'),
  note text not null default '' check (length(note) <= 2000),
  state text not null default 'open' check (state in ('open', 'approved', 'rejected', 'canceled')),
  decided_by bigint references mandu.users (id) on delete restrict,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index task_change_requests_task_idx on mandu.task_change_requests (task_id, state);
create index task_change_requests_requested_by_idx on mandu.task_change_requests (requested_by);
create index task_change_requests_decided_by_idx on mandu.task_change_requests (decided_by) where decided_by is not null;
alter table mandu.task_change_requests enable row level security;

-- 고칠 수 없는 업무에 수정을 요청한다. 열람만 하는 사람은 없으므로 그 프로젝트의 구성원이면 누구나 요청할 수 있다.
create function mandu.request_task_change(p_task uuid, p_changes jsonb, p_note text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
  v_request uuid;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  -- 직접 고칠 수 있는 사람은 요청하지 않고 고친다.
  if mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.reject('task.request_not_needed'); end if;
  -- 요청할 수 있는 항목만 받는다. 리뷰 필수 여부와 단계 이동은 요청으로 바꾸지 않는다.
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb
     or exists (select 1 from jsonb_object_keys(p_changes) k where k not in ('title', 'goal', 'criteria', 'ownerId', 'priority', 'start', 'due')) then
    perform mandu_private.reject('task.request_invalid');
  end if;
  if length(coalesce(p_note, '')) > 2000 or length(p_changes::text) > 30000 then perform mandu_private.reject('task.text_too_long'); end if;
  if (select count(*) from mandu.task_change_requests r where r.task_id = v_task.id and r.state = 'open') >= 20 then
    perform mandu_private.reject('task.request_too_many');
  end if;

  insert into mandu.task_change_requests (task_id, requested_by, changes, note)
  values (v_task.id, v_user, p_changes, btrim(coalesce(p_note, '')))
  returning public_id into v_request;
  return v_request;
end $$;

-- 수정 요청을 승인하거나 반려한다. 그 업무를 고칠 수 있는 사람이 한다. 승인하면 요청한 내용이 업무에 반영된다.
-- 반영은 승인하는 사람의 권한으로 update_task가 하므로, 그 사람이 직접 고칠 수 없는 내용은 승인으로도 들어가지 않는다.
create function mandu.decide_task_change(p_request uuid, p_approve boolean, p_note text) returns uuid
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
  -- 업무를 잠근 뒤 요청을 다시 읽는다. 그사이 다른 사람이 처리했을 수 있다.
  select * into v_request from mandu.task_change_requests r where r.id = v_request.id and r.state = 'open' for update;
  if not found or p_approve is null then perform mandu_private.reject('task.request_closed'); end if;
  if length(coalesce(p_note, '')) > 2000 then perform mandu_private.reject('task.text_too_long'); end if;

  if p_approve then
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

-- 요청한 사람이 자기 요청을 거둔다.
create function mandu.cancel_task_change(p_request uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task uuid;
begin
  update mandu.task_change_requests r set state = 'canceled', decided_at = now()
  from mandu.tasks k
  where r.public_id = p_request and r.requested_by = v_user and r.state = 'open' and k.id = r.task_id
    and mandu_private.role_of(k.project_id, v_user) is not null
  returning k.public_id into v_task;
  if v_task is null then perform mandu_private.deny(); end if;
  return v_task;
end $$;

-- ---------------------------------------------------------------------------
-- 삭제
-- ---------------------------------------------------------------------------

-- 지운 업무의 기록. 누가 언제 지웠는지와 지울 때의 내용을 남긴다. 화면에는 나오지 않는다.
create table mandu.deleted_tasks (
  id bigint generated always as identity primary key,
  project_id bigint not null references mandu.projects (id) on delete cascade,
  task_public_id uuid not null,
  deleted_by bigint not null references mandu.users (id) on delete restrict,
  deleted_at timestamptz not null default now(),
  snapshot jsonb not null
);
create index deleted_tasks_project_idx on mandu.deleted_tasks (project_id);
create index deleted_tasks_deleted_by_idx on mandu.deleted_tasks (deleted_by);
alter table mandu.deleted_tasks enable row level security;

-- 업무를 지운다. 소유자와 팀장만 한다. 하위 업무도 함께 지운다.
-- 이 업무가 끝나기를 기다리는 다른 업무가 있으면 지우지 못한다. 그 연결을 먼저 지워야 한다.
create function mandu.delete_task(p_task uuid, p_expected_version bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  if v_task.id is null or coalesce(mandu_private.role_of(v_task.project_id, v_user), '') not in ('owner', 'admin') then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  -- 하위 업무도 함께 잠근다.
  perform 1 from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id for update;
  if exists (
    select 1 from mandu.task_dependencies d
    where d.predecessor_id in (select k.id from mandu.tasks k where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id))
      and d.task_id not in (select k.id from mandu.tasks k where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id))
  ) then
    perform mandu_private.reject('task.delete_has_successors');
  end if;

  insert into mandu.deleted_tasks (project_id, task_public_id, deleted_by, snapshot)
  select k.project_id, k.public_id, v_user, jsonb_build_object(
    'task', to_jsonb(k),
    'steps', (select coalesce(jsonb_agg(to_jsonb(s) order by s.position), '[]'::jsonb) from mandu.task_steps s where s.task_id = k.id),
    'changes', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb) from mandu.task_changes c where c.task_id = k.id))
  from mandu.tasks k
  where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id);

  delete from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id;
  delete from mandu.tasks k where k.id = v_task.id;
end $$;

grant execute on function
  mandu.hold_task(uuid, bigint, text, boolean),
  mandu.request_task_change(uuid, jsonb, text),
  mandu.decide_task_change(uuid, boolean, text),
  mandu.cancel_task_change(uuid),
  mandu.delete_task(uuid, bigint)
to mandu_app;

-- 카드에 보류 여부와 열린 수정 요청 수를, 상세에 보류 사유와 수정 이력, 수정 요청을 싣는다.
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
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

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
