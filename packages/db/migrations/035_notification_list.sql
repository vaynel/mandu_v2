-- 035. 인계 시각이 바뀐 요청도 최근 것부터 보인다. 같은 업무의 수정 요청은 항목 이름으로 구분한다.
-- 권한을 확인한 한 쪽에만 항목 이름을 붙이고, 변경 전후의 값과 사유는 보내지 않는다.
create or replace function mandu.my_notifications(p_offset int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
begin
  return (
    with visible as materialized (
      select n.id, n.public_id, n.kind, n.created_at, n.task_id, n.event_id
      from mandu.notifications n
      join mandu.tasks k on k.id = n.task_id
      join mandu.projects p on p.id = k.project_id and p.state = 'active'
      where n.recipient = v_user and n.read_at is null and n.closed_at is null
        and mandu_private.notification_for(v_user, k, n.kind, n.event_id, n.event_version)
    ), page as (
      select * from visible order by created_at desc, id desc limit case when p_offset is null then 0 else 50 end offset greatest(p_offset, 0)
    )
    select jsonb_build_object('count', (select count(*) from visible), 'items',
      coalesce(jsonb_agg(jsonb_build_object(
        'id', n.public_id, 'kind', n.kind, 'at', n.created_at, 'projectId', p.public_id, 'project', p.name,
        'taskId', k.public_id, 'title', coalesce(r.question, k.title), 'decisionId', r.public_id,
        'changeFields', array(select jsonb_object_keys(c.changes))
      ) order by n.created_at desc, n.id desc), '[]'::jsonb))
    from page n join mandu.tasks k on k.id = n.task_id join mandu.projects p on p.id = k.project_id
    left join mandu.decision_requests r on n.kind = 'decision' and r.id = n.event_id and r.task_id = k.id
    left join mandu.task_change_requests c on n.kind = 'request' and c.id = n.event_id and c.task_id = k.id
  );
end $$;
