-- 016. 내 결정함: 내가 처리할 리뷰와 수정 요청을 참여 중인 모든 프로젝트에서 모은다
--
-- 칸반의 리뷰 열만 봐서는 하위 업무의 리뷰와 할 일 상태인 업무의 수정 요청을 놓친다.
-- 아래 조회는 내가 지금 처리할 수 있는 것을 프로젝트를 가리지 않고 한곳에 모은다.
--
-- 새 권한 규칙은 없다. 무엇을 처리할 수 있는지는 업무 카드와 상세가 쓰는 판단을 그대로 부른다.
--   review   지금 단계가 판단(gate)이고 카드의 canAdvance가 참인 업무: mandu_private.move_block이 null, 보류가 아님
--   request  상세의 canDecide가 참인 수정 요청: 열려 있고, 내가 올린 것이 아니고, mandu_private.can_edit_task가 참
--   sent     내가 올려 아직 답이 없는 수정 요청(상세의 canCancel). 처리할 것의 개수에는 넣지 않는다
-- 이 판단을 고칠 때는 mandu_private.task_card와 mandu.task_detail의 같은 조건과 함께 고친다.
-- 어긋나면 결정함에 나온 것을 열어도 처리할 수 없거나, 처리할 수 있는 것이 결정함에 나오지 않는다.

-- 열린 수정 요청은 전체의 일부다. 열린 것에서 출발해 업무로 가도록 부분 인덱스를 둔다.
create index task_change_requests_open_idx on mandu.task_change_requests (task_id, requested_by) where state = 'open';

-- 그 사용자가 활성 구성원인, 보관하지 않은 프로젝트의 것만 고른다. 구성원이 아닌 프로젝트의 행은 여기서 걸러진다.
create function mandu_private.decisions_of(p_user bigint)
returns table (kind text, project_id bigint, task_id bigint, request_id bigint, waiting_since timestamptz, from_user bigint)
language sql stable
set search_path = ''
as $$
  with mine as (
    select m.project_id
    from mandu.memberships m
    join mandu.projects p on p.id = m.project_id
    where m.user_id = p_user and m.state = 'active' and p.state = 'active'
  )
  select 'review', k.project_id, k.id, null::bigint,
    -- 지금 단계로 넘어온 시각. 단계를 옮긴 마지막 기록에서 읽는다.
    coalesce((
      select c.created_at from mandu.task_changes c
      where c.task_id = k.id and c.changes ? 'step' order by c.id desc limit 1
    ), k.updated_at),
    k.submitted_by
  from mine
  join mandu.tasks k on k.project_id = mine.project_id
  join mandu.task_steps s on s.task_id = k.id and s.position = k.step_position
  where k.status in ('active', 'review') and k.held_at is null and s.shape = 'gate'
    and mandu_private.move_block(mandu_private.role_of(k.project_id, p_user), k, p_user) is null
  union all
  select case when r.requested_by = p_user then 'sent' else 'request' end, k.project_id, k.id, r.id, r.created_at, r.requested_by
  from mandu.task_change_requests r
  join mandu.tasks k on k.id = r.task_id
  join mine on mine.project_id = k.project_id
  where r.state = 'open'
    and (
      r.requested_by = p_user
      or (k.status not in ('done', 'canceled') and mandu_private.can_edit_task(mandu_private.role_of(k.project_id, p_user), k, p_user))
    )
$$;

-- 내 결정함. 묶음마다 오래 기다린 것부터 p_limit건(1에서 100)까지 싣고, total에 전체 건수를 싣는다.
create function mandu.my_decisions(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 100);
begin
  return (
    with found as materialized (
      select d.*, row_number() over (partition by d.kind order by d.waiting_since, d.task_id, d.request_id) as place,
        count(*) over (partition by d.kind) as total
      from mandu_private.decisions_of(v_user) d
    ), items as (
      select f.kind, f.place, jsonb_build_object(
        -- 줄을 구분하는 값. 리뷰는 업무, 수정 요청은 그 요청의 식별자다.
        'id', coalesce(r.public_id, k.public_id),
        'project', jsonb_build_object('id', p.public_id, 'name', p.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title,
          'parentTitle', (select u.title from mandu.tasks u where u.id = k.parent_id)),
        'step', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position),
        'owner', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = k.owner_id),
        'by', (select jsonb_build_object('id', u.public_id, 'displayName', u.display_name) from mandu.users u where u.id = f.from_user),
        'at', f.waiting_since) as item
      from found f
      join mandu.tasks k on k.id = f.task_id
      join mandu.projects p on p.id = f.project_id
      left join mandu.task_change_requests r on r.id = f.request_id
      where f.place <= v_limit
    )
    select jsonb_object_agg(g.kind, jsonb_build_object(
      'total', coalesce((select max(f.total) from found f where f.kind = g.kind), 0),
      'items', coalesce((select jsonb_agg(i.item order by i.place) from items i where i.kind = g.kind), '[]'::jsonb)))
    from (values ('review'), ('request'), ('sent')) g (kind)
  );
end $$;

-- 위쪽 줄에 보일 개수: 내가 처리할 리뷰와 수정 요청의 합. 내가 올린 요청은 세지 않는다.
create function mandu.my_decision_count() returns int
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (select count(*) from mandu_private.decisions_of(v_user) d where d.kind in ('review', 'request'));
end $$;

grant execute on function mandu.my_decisions(int), mandu.my_decision_count() to mandu_app;
