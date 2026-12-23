-- 010. 선행·후속 업무 연결
--
-- 업무는 같은 프로젝트의 다른 업무를 선행 업무로 둘 수 있다. 선행 업무가 모두 끝나야 후속 업무를 시작할 수 있다.
-- 선행 업무가 취소돼도 후속 업무가 저절로 풀리지 않는다. 책임자가 연결을 지우거나 선행 업무를 다시 열어야 한다.
-- 돌고 도는 연결(A가 B를 기다리고 B가 A를 기다림)은 만들 수 없다.

create table mandu.task_dependencies (
  -- 기다리는 쪽(후속 업무).
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  -- 먼저 끝나야 하는 쪽(선행 업무).
  predecessor_id bigint not null references mandu.tasks (id) on delete cascade,
  created_by bigint not null references mandu.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (task_id, predecessor_id),
  check (task_id <> predecessor_id)
);
-- 어떤 업무의 후속 업무를 찾을 때와 외래 키 확인에 쓴다.
create index task_dependencies_predecessor_idx on mandu.task_dependencies (predecessor_id);
create index task_dependencies_created_by_idx on mandu.task_dependencies (created_by);
-- 앱 계정은 아래 함수로만 읽고 쓴다.
alter table mandu.task_dependencies enable row level security;

-- 끝나지 않은 선행 업무가 있으면 시작할 수 없다. 어느 경로로 상태를 바꾸든 같은 규칙이 적용되게 여기서 막는다.
create function mandu_private.require_predecessors_done() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id
    where d.task_id = new.id and b.status <> 'done'
  ) then
    perform mandu_private.reject('task.predecessors_open');
  end if;
  return new;
end $$;

create trigger tasks_require_predecessors_done
  before update of status on mandu.tasks
  for each row
  when (old.status = 'todo' and new.status in ('active', 'review', 'done'))
  execute function mandu_private.require_predecessors_done();

-- 선행 업무를 연결한다. 후속 업무를 고칠 수 있는 사람이 한다.
create function mandu.link_task(p_task uuid, p_predecessor uuid, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_predecessor mandu.tasks;
  v_role text;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  -- 이미 시작한 업무에는 선행 업무를 새로 걸지 않는다.
  if v_task.status <> 'todo' then perform mandu_private.reject('task.link_after_start'); end if;

  -- 다른 프로젝트의 업무와 없는 업무는 같은 사유로 거절한다.
  select * into v_predecessor from mandu.tasks k where k.public_id = p_predecessor and k.project_id = v_task.project_id;
  if v_predecessor.id is null or v_predecessor.id = v_task.id or v_predecessor.status = 'canceled' then
    perform mandu_private.reject('task.link_not_allowed');
  end if;

  -- 같은 프로젝트의 연결 변경은 한 번에 하나씩 한다. 두 요청이 서로 반대 방향으로 이어 고리를 만드는 일을 막는다.
  perform pg_advisory_xact_lock(hashtextextended('mandu.task_dependencies', v_task.project_id));
  if exists (select 1 from mandu.task_dependencies d where d.task_id = v_task.id and d.predecessor_id = v_predecessor.id) then
    perform mandu_private.reject('task.link_exists');
  end if;
  -- 선행 업무가 이미(직접이든 여러 단계를 거쳐서든) 이 업무를 기다리고 있으면 고리가 된다.
  if exists (
    with recursive waits(id) as (
      select d.predecessor_id from mandu.task_dependencies d where d.task_id = v_predecessor.id
      union
      select d.predecessor_id from mandu.task_dependencies d join waits w on d.task_id = w.id
    )
    select 1 from waits where id = v_task.id
  ) then
    perform mandu_private.reject('task.link_cycle');
  end if;

  insert into mandu.task_dependencies (task_id, predecessor_id, created_by) values (v_task.id, v_predecessor.id, v_user);
  update mandu.tasks set version = version + 1, updated_at = now() where id = v_task.id;
  return v_task.version + 1;
end $$;

-- 선행 업무 연결을 지운다. 후속 업무를 고칠 수 있는 사람이 한다. 끝났거나 취소한 업무의 연결은 기록으로 남긴다.
create function mandu.unlink_task(p_task uuid, p_predecessor uuid, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  delete from mandu.task_dependencies d
  using mandu.tasks b
  where d.task_id = v_task.id and b.id = d.predecessor_id and b.public_id = p_predecessor;
  if not found then perform mandu_private.reject('task.link_not_allowed'); end if;
  update mandu.tasks set version = version + 1, updated_at = now() where id = v_task.id;
  return v_task.version + 1;
end $$;

grant execute on function mandu.link_task(uuid, uuid, bigint), mandu.unlink_task(uuid, uuid, bigint) to mandu_app;

-- 카드에 기다리는 선행 업무의 수를, 상세에 선행·후속 업무 목록을 싣는다.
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
    -- 아직 끝나지 않은 선행 업무의 수. 0이 아니면 시작할 수 없다.
    'waitingOn', (
      select count(*) from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id
      where d.task_id = k.id and b.status <> 'done'
    ),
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
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;
