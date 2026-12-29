-- 039. 038의 하위 업무 등록에서 인증과 등록 사이에 끊긴 AI 서버를 거절한다.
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
      -- 인증 직후 책임자가 바뀌면 이전 서버가 끊긴다. 계정 행을 잠근 뒤 그 서버가 여전히 연결돼 있는지 확인한다.
      perform mandu_private.require_device(v_user);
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
