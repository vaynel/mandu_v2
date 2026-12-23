-- 013. 업무에 붙이는 화면 그림
--
-- 작업 결과를 글로만 적으면 리뷰하는 사람이 정확하게 됐는지 알기 어렵다. 이전과 지금의 화면 그림을 업무에 붙인다.
-- 파일의 내용은 DB에 두지 않는다. DB에는 이름, 형식, 크기, 내용 지문(SHA-256)과 저장소의 열쇠를 두고, 내용은 비공개 저장소에 둔다.
-- 저장소의 열쇠는 서버가 만든 임의의 값이다. 내용 지문으로 찾지 않으므로, 어떤 내용이 다른 프로젝트에 있는지 알아낼 수 없다.
-- 파일은 그 프로젝트의 구성원만 볼 수 있고, API가 내려 줄 때마다 아래 함수로 권한을 다시 확인한다.

create table mandu.task_files (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  -- 내용을 확인해 받아들인 그림 형식만 둔다. 스크립트를 담을 수 있는 형식(SVG, HTML)은 받지 않는다.
  content_type text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp')),
  size int not null check (size between 1 and 5242880),
  sha256 bytea not null check (octet_length(sha256) = 32),
  -- 저장소에서 내용을 찾는 열쇠. 파일마다 따로 만든다.
  storage_key uuid not null unique,
  uploaded_by bigint not null references mandu.users (id) on delete restrict,
  created_at timestamptz not null default now()
);
create index task_files_task_idx on mandu.task_files (task_id, id);
create index task_files_uploaded_by_idx on mandu.task_files (uploaded_by);
alter table mandu.task_files enable row level security;

-- 업무에 그림을 붙인다. 그 업무를 고칠 수 있는 사람이 한다. API가 내용을 저장소에 넣은 뒤에 부른다.
create function mandu.add_task_file(p_task uuid, p_name text, p_content_type text, p_size int, p_sha256 bytea, p_storage_key uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
  v_name text := btrim(coalesce(p_name, ''));
  v_file uuid;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  if length(v_name) not between 1 and 200 or v_name ~ '[[:cntrl:]/\\]' then perform mandu_private.reject('file.name_invalid'); end if;
  if p_content_type is null or p_content_type not in ('image/png', 'image/jpeg', 'image/webp') then perform mandu_private.reject('file.type_not_allowed'); end if;
  if p_size is null or p_size not between 1 and 5242880 then perform mandu_private.reject('file.too_large'); end if;
  if p_sha256 is null or octet_length(p_sha256) <> 32 or p_storage_key is null then perform mandu_private.reject('file.invalid'); end if;
  if (select count(*) from mandu.task_files f where f.task_id = v_task.id) >= 20 then perform mandu_private.reject('file.too_many'); end if;

  insert into mandu.task_files (task_id, name, content_type, size, sha256, storage_key, uploaded_by)
  values (v_task.id, v_name, p_content_type, p_size, p_sha256, p_storage_key, v_user)
  returning public_id into v_file;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (v_task.id, v_task.version, v_user, jsonb_build_object('file', jsonb_build_object('from', null, 'to', v_name)));
  return v_file;
end $$;

-- 그림 한 장의 정보. 그 프로젝트의 구성원에게만 준다. 없는 파일과 볼 수 없는 파일은 같은 오류로 답한다.
create function mandu.task_file(p_file uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_file mandu.task_files;
  v_project bigint;
begin
  select * into v_file from mandu.task_files f where f.public_id = p_file;
  select k.project_id into v_project from mandu.tasks k where k.id = v_file.task_id;
  if v_file.id is null or mandu_private.role_of(v_project, v_user) is null then perform mandu_private.deny(); end if;
  return jsonb_build_object('name', v_file.name, 'contentType', v_file.content_type, 'size', v_file.size, 'sha256', encode(v_file.sha256, 'hex'), 'storageKey', v_file.storage_key);
end $$;

-- 그림을 뗀다. 올린 사람이나 그 업무를 고칠 수 있는 사람이 한다. 저장소에서도 지울 수 있게 열쇠를 돌려준다.
create function mandu.remove_task_file(p_file uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_file mandu.task_files;
  v_task mandu.tasks;
  v_role text;
begin
  select * into v_file from mandu.task_files f where f.public_id = p_file;
  select * into v_task from mandu.tasks k where k.id = v_file.task_id for update;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_file.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not (v_file.uploaded_by = v_user or mandu_private.can_edit_task(v_role, v_task, v_user)) then perform mandu_private.deny(); end if;
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  delete from mandu.task_files f where f.id = v_file.id;
  if not found then perform mandu_private.deny(); end if;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (v_task.id, v_task.version, v_user, jsonb_build_object('file', jsonb_build_object('from', v_file.name, 'to', null)));
  return jsonb_build_object('task', v_task.public_id, 'storageKey', v_file.storage_key);
end $$;

grant execute on function
  mandu.add_task_file(uuid, text, text, int, bytea, uuid),
  mandu.task_file(uuid),
  mandu.remove_task_file(uuid)
to mandu_app;

-- 상세에 붙인 그림의 목록과 붙일 수 있는지를 싣는다.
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
    -- 작업 결과에 붙인 화면 그림. 올린 순서대로.
    'files', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.public_id, 'name', f.name, 'contentType', f.content_type, 'size', f.size, 'createdAt', f.created_at,
        'uploadedBy', (select u.display_name from mandu.users u where u.id = f.uploaded_by),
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
