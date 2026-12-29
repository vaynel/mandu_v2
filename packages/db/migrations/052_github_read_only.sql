-- 검사와 삭제 사이에 새 요청이 들어오지 않도록 이 파일의 트랜잭션이 끝날 때까지 잠근다.
lock table mandu.pull_requests in access exclusive mode;
do $$
begin
  if exists (select from mandu.pull_requests) then
    raise exception 'mandu.pull_requests is not empty';
  end if;
end $$;

drop function mandu.link_requested_pull(uuid,uuid,text,integer,text,boolean,bigint,bigint),
  mandu.note_pull_result(uuid,uuid,integer,text),
  mandu.reserve_pull(uuid,bigint,uuid,text,bigint,bigint,uuid,text,text,boolean,integer,bytea,uuid,boolean),
  mandu.pull_refusal(uuid,uuid), mandu.sent_pull(uuid,bigint,text), mandu.pull_creation(uuid),
  mandu.allow_pull_creation(uuid,bigint,text,boolean);

-- 사람 소유자와 활성 프로젝트 확인은 유지한다.
create or replace function mandu.github_settings(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects;
  c mandu.github_connections;
begin
  select * into p from mandu.projects where public_id=p_project;
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id,actor) is distinct from 'owner'
     or p.state <> 'active' or not exists(select from mandu.users where id=actor and kind='human')
    then perform mandu_private.deny(); end if;
  select * into c from mandu.github_connections where project_id=p.id;
  return jsonb_build_object('connected',found,'fingerprint',c.fingerprint,'version',p.version);
end $$;

-- 050에서 추가한 task_card의 단계 방문 기록은 그대로 둔다.
create or replace function mandu_private.task_card_before_visits(k mandu.tasks) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', k.public_id,
    'title', k.title,
    'status', k.status,
    'priority', k.priority,
    'owner', mandu_private.person(k.owner_id),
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
    -- 작업이 멈춘 결정 요청의 답을 기다리는지. 참이면 판단 단계로 넘기거나 완료할 수 없다(mandu_private.require_decisions_answered).
    'decisionPending', exists (select 1 from mandu.decision_requests r where r.task_id = k.id and r.state in ('open', 'clarify') and r.blocking),
    'subtasks', (
      select jsonb_build_object('total', count(*), 'open', count(*) filter (where c.status not in ('done', 'canceled')))
      from mandu.tasks c where c.project_id = k.project_id and c.parent_id = k.id
    )
  )
$$;

alter table mandu.github_connections drop column create_pulls;
drop table mandu.pull_requests;
