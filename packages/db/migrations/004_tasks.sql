-- 004. 업무: 등록, 수정, 상태 이동, 취소와 다시 열기, 하위 업무
--
-- 003과 같은 방식이다. 앱 계정은 업무 테이블을 직접 읽거나 쓰지 않고 아래 함수만 부른다.
-- 함수가 현재 요청의 사용자를 기준으로 구성원 여부, 역할, 버전과 이동 규칙을 직접 판단한다.
-- 거절 사유는 MD400의 메시지에 'task.owner_required' 같은 고정된 이름으로 싣고, 화면이 그 이름을 문구로 바꾼다.

create table mandu.tasks (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  project_id bigint not null references mandu.projects (id) on delete restrict,
  -- 하위 업무는 한 단계만 둔다. 상위 업무는 같은 프로젝트에 있어야 한다.
  parent_id bigint,
  title text not null check (length(btrim(title)) between 1 and 200),
  goal text not null default '' check (length(goal) <= 10000),
  criteria text not null default '' check (length(criteria) <= 10000),
  -- 목표와 완료 조건의 현재 판 번호. 바뀔 때마다 task_revisions에 새 판을 남긴다.
  revision int not null default 1 check (revision >= 1),
  owner_id bigint references mandu.users (id) on delete restrict,
  created_by bigint not null references mandu.users (id) on delete restrict,
  status text not null default 'todo' check (status in ('todo', 'active', 'review', 'done', 'canceled')),
  -- 취소하거나 다시 열 때 남긴 사유.
  status_reason text check (status_reason is null or length(status_reason) between 1 and 2000),
  priority text not null default 'normal' check (priority in ('urgent', 'high', 'normal', 'low')),
  -- 프로젝트 시간대의 날짜.
  start_date date,
  due_date date,
  -- 같은 열 안의 순서. 작을수록 위.
  position double precision not null,
  -- 하위 업무일 때, 끝나야 상위 업무를 완료할 수 있는지.
  required boolean not null default true,
  review_required boolean not null default false,
  docs_required boolean not null default false,
  version bigint not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, id),
  foreign key (project_id, parent_id) references mandu.tasks (project_id, id) on delete restrict,
  check (parent_id is null or parent_id <> id),
  check (start_date is null or due_date is null or start_date <= due_date)
);
create index tasks_board_idx on mandu.tasks (project_id, status, position);
create index tasks_parent_idx on mandu.tasks (project_id, parent_id) where parent_id is not null;
create index tasks_owner_id_idx on mandu.tasks (owner_id);
create index tasks_created_by_idx on mandu.tasks (created_by);

create table mandu.task_revisions (
  project_id bigint not null,
  task_id bigint not null,
  revision int not null check (revision >= 1),
  goal text not null,
  criteria text not null,
  created_by bigint not null references mandu.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (task_id, revision),
  foreign key (project_id, task_id) references mandu.tasks (project_id, id) on delete cascade
);
create index task_revisions_created_by_idx on mandu.task_revisions (created_by);

-- 정책을 두지 않는다: 앱 계정에는 어떤 행도 보이지 않고 아래 함수로만 읽고 쓴다.
alter table mandu.tasks enable row level security;
alter table mandu.task_revisions enable row level security;

-- ---------------------------------------------------------------------------
-- 내부 도우미
-- ---------------------------------------------------------------------------

-- 업무 행을 잠그고 돌려준다. 없거나 그 프로젝트의 구성원이 아니면 같은 사유로 거절한다.
create function mandu_private.lock_task(p_task uuid, p_user bigint) returns mandu.tasks
language plpgsql volatile
set search_path = ''
as $$
declare
  v_task mandu.tasks;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  if not found or mandu_private.role_of(v_task.project_id, p_user) is null then perform mandu_private.deny(); end if;
  return v_task;
end $$;

-- 소유자와 관리자는 모든 업무를, 구성원은 자기가 만들었거나 맡은 업무를 고친다. 열람자는 고치지 못한다.
create function mandu_private.can_edit_task(p_role text, p_task mandu.tasks, p_user bigint) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_role in ('owner', 'admin') or (p_role = 'member' and p_user in (p_task.created_by, p_task.owner_id)), false)
$$;

create function mandu_private.require_active_project(p_project_id bigint) returns void
language plpgsql stable
set search_path = ''
as $$
begin
  if not exists (select 1 from mandu.projects p where p.id = p_project_id and p.state = 'active') then
    perform mandu_private.deny();
  end if;
end $$;

-- 책임자로 지정할 수 있는 계정: 그 프로젝트의 활성 구성원 중 열람자가 아닌 사람.
create function mandu_private.task_owner(p_project_id bigint, p_account text) returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_owner bigint;
begin
  select u.id into v_owner
  from mandu.users u
  join mandu.memberships m on m.user_id = u.id and m.project_id = p_project_id and m.state = 'active' and m.role <> 'viewer'
  where u.public_id::text = p_account and u.disabled_at is null;
  if v_owner is null then perform mandu_private.reject('task.owner_not_member'); end if;
  return v_owner;
end $$;

create function mandu_private.task_date(p_value text) returns date
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then perform mandu_private.reject('task.date_invalid'); end if;
  return p_value::date;
exception when datetime_field_overflow or invalid_datetime_format then
  perform mandu_private.reject('task.date_invalid');
  return null;
end $$;

-- 그 열의 맨 끝 자리.
create function mandu_private.last_position(p_project_id bigint, p_status text) returns double precision
language sql stable
set search_path = ''
as $$
  select coalesce(max(k.position), 0) + 1024 from mandu.tasks k where k.project_id = p_project_id and k.status = p_status
$$;

create function mandu_private.task_card(k mandu.tasks) returns jsonb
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
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- 조회
-- ---------------------------------------------------------------------------

-- 프로젝트의 업무. 칸반 열 순서, 그 안에서는 저장한 순서로 돌려준다. 취소한 업무는 요청할 때만 넣는다.
create function mandu.project_tasks(p_project uuid, p_include_canceled boolean) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  return (
    select coalesce(jsonb_agg(mandu_private.task_card(k)
      order by array_position(array['todo', 'active', 'review', 'done', 'canceled'], k.status), k.position, k.id), '[]'::jsonb)
    from mandu.tasks k
    where k.project_id = v_project_id and (p_include_canceled or k.status <> 'canceled')
  );
end $$;

create function mandu.task_detail(p_task uuid) returns jsonb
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
    'canEdit', mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;

-- ---------------------------------------------------------------------------
-- 등록과 수정
-- ---------------------------------------------------------------------------

create function mandu.create_task(p_project uuid, p_fields jsonb) returns uuid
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
  return v_task.public_id;
end $$;

-- 넘긴 항목만 바꾼다. 상태 이동과 순서 변경도 여기서 한다.
create function mandu.update_task(p_task uuid, p_expected_version bigint, p_changes jsonb) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_new mandu.tasks := v_task;
  v_status text := p_changes ->> 'status';
  v_before mandu.tasks;
  v_previous double precision;
begin
  if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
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
    -- 시작한 뒤에는 리뷰 필수를 끌 수 없다. 이미 정한 리뷰를 건너뛰는 길이 된다.
    if v_task.review_required and not v_new.review_required and v_task.status <> 'todo' then
      perform mandu_private.reject('task.review_locked');
    end if;
  end if;

  if v_status is not null and v_status <> v_task.status then
    if (v_task.status, v_status) not in (('todo', 'active'), ('active', 'todo'), ('active', 'review'), ('review', 'active'), ('active', 'done'), ('review', 'done')) then
      perform mandu_private.reject('task.move_not_allowed');
    end if;
    if v_status = 'active' and v_new.owner_id is null then perform mandu_private.reject('task.owner_required'); end if;
    if v_status = 'done' then
      if v_new.review_required and v_task.status <> 'review' then perform mandu_private.reject('task.review_required'); end if;
      -- 리뷰가 필수인 업무는 책임자 본인이 통과시킬 수 없다.
      if v_new.review_required and v_new.owner_id = v_user then perform mandu_private.reject('task.review_by_other'); end if;
      if exists (
        select 1 from mandu.tasks c
        where c.project_id = v_task.project_id and c.parent_id = v_task.id and c.required and c.status not in ('done', 'canceled')
      ) then
        perform mandu_private.reject('task.subtasks_open');
      end if;
    end if;
    v_new.status := v_status;
    v_new.position := mandu_private.last_position(v_task.project_id, v_status);
  end if;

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
    status = v_new.status, position = v_new.position,
    version = version + 1, updated_at = now()
  where id = v_task.id;
  return v_task.version + 1;
end $$;

-- 취소하거나(p_reopen = false) 완료·취소한 업무를 다시 연다(p_reopen = true). 소유자와 관리자만 하며 사유를 남긴다.
create function mandu.close_or_reopen_task(p_task uuid, p_expected_version bigint, p_reason text, p_reopen boolean) returns bigint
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

  update mandu.tasks set
    status = v_status, status_reason = v_reason,
    position = mandu_private.last_position(v_task.project_id, v_status),
    version = version + 1, updated_at = now()
  where id = v_task.id;
  return v_task.version + 1;
end $$;

grant execute on function
  mandu.project_tasks(uuid, boolean),
  mandu.task_detail(uuid),
  mandu.create_task(uuid, jsonb),
  mandu.update_task(uuid, bigint, jsonb),
  mandu.close_or_reopen_task(uuid, bigint, text, boolean)
to mandu_app;
