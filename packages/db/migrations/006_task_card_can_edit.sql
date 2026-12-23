-- 006. 업무 목록의 각 업무에 "내가 고칠 수 있는지"를 함께 돌려준다.
--
-- 구성원은 자기가 만들었거나 맡은 업무만 고칠 수 있는데, 목록에는 그 정보가 없어
-- 화면이 고칠 수 없는 카드에도 상태 메뉴를 보여 주고 누르면 거절됐다.
-- 판단은 수정 함수가 쓰는 것과 같은 규칙(can_edit_task)이며, 보관한 프로젝트에서는 누구에게도 false다.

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
    'canEdit', mandu_private.can_edit_task(mandu_private.role_of(k.project_id, mandu.current_user_id()), k, mandu.current_user_id())
      and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active'),
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;
