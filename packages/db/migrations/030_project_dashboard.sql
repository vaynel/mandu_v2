-- 030. 프로젝트의 대시보드가 한 번에 읽는 요약
--
-- 처리할 사항, 업무의 상태별 건수, 최근 완료와 결정 기록, 주의할 업무를 싣는다. AI 작업 현황은 mandu.project_agent_work가 따로 준다.
-- 표와 권한은 바꾸지 않는다. 처리할 사항은 내 결정함과 같은 판단(mandu_private.decisions_of)에서 이 프로젝트의 것만 고른다.
-- 그래서 건수가 결정함의 이 프로젝트 건수와 같고, 구성원마다 자기가 처리할 수 있는 것만 나온다.
-- 업무 목록 전체를 카드로 받아 화면에서 세면 업무가 늘수록 무거워지므로 여기서 센다.

create function mandu.project_dashboard(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects;
  v_today date;
begin
  select * into v_project from mandu.projects p where p.public_id = p_project;
  if v_project.id is null or mandu_private.role_of(v_project.id, v_user) is null then perform mandu_private.deny(); end if;
  -- 마감은 프로젝트 시간대의 날짜다.
  v_today := (now() at time zone v_project.time_zone)::date;
  return jsonb_build_object(
    -- 내가 처리할 것. 작업이 멈춘 결정 요청이 먼저, 그다음은 오래 기다린 것부터 3건. 내가 올린 요청(sent)은 세지 않는다.
    'inbox', (
      with found as materialized (
        select d.kind, d.task_id, d.request_id,
          row_number() over (order by coalesce(q.blocking, false) desc, d.waiting_since, d.kind, d.task_id, d.request_id) as place
        from mandu_private.decisions_of(v_user) d
        left join mandu.decision_requests q on d.kind = 'decision' and q.id = d.request_id
        where d.project_id = v_project.id and d.kind in ('decision', 'document', 'review', 'request')
      )
      select jsonb_build_object('total', (select count(*) from found),
        'items', (
          -- id는 눌러서 갈 곳의 식별자다. 결정과 문서 변경은 그 요청, 리뷰와 수정 요청은 그 업무다.
          select coalesce(jsonb_agg(
            case f.kind
              when 'decision' then (select jsonb_build_object('kind', f.kind, 'id', q.public_id, 'title', q.question) from mandu.decision_requests q where q.id = f.request_id)
              when 'document' then (
                select jsonb_build_object('kind', f.kind, 'id', r.public_id, 'title', case when r.action = 'create' then r.title else o.title end)
                from mandu.document_requests r left join mandu.documents o on o.id = r.document_id where r.id = f.request_id)
              else (select jsonb_build_object('kind', f.kind, 'id', k.public_id, 'title', k.title) from mandu.tasks k where k.id = f.task_id)
            end order by f.place), '[]'::jsonb)
          from found f where f.place <= 3))
    ),
    -- 칸반의 열과 같게 상위 업무만 세고 취소한 것은 뺀다.
    'tasks', (
      select jsonb_build_object(
        'todo', count(*) filter (where k.status = 'todo'), 'active', count(*) filter (where k.status = 'active'),
        'review', count(*) filter (where k.status = 'review'), 'done', count(*) filter (where k.status = 'done'))
      from mandu.tasks k where k.project_id = v_project.id and k.parent_id is null
    ),
    'recentDone', (
      select coalesce(jsonb_agg(jsonb_build_object('id', r.public_id, 'title', r.title, 'at', r.closed_at) order by r.closed_at desc, r.id desc), '[]'::jsonb)
      from (
        select k.id, k.public_id, k.title, k.closed_at from mandu.tasks k
        where k.project_id = v_project.id and k.parent_id is null and k.status = 'done' and k.closed_at is not null
        order by k.closed_at desc, k.id desc limit 3
      ) r
    ),
    -- Wiki의 결정 기록과 같은 순서와 날짜(마지막으로 바뀐 때)다. 폐지한 것은 뺀다.
    'recentDecisions', (
      select coalesce(jsonb_agg(jsonb_build_object('id', r.public_id, 'title', r.title, 'at', r.changed_at) order by r.changed_at desc, r.id desc), '[]'::jsonb)
      from (
        select d.id, d.public_id, d.title, d.changed_at from mandu.documents d
        where d.project_id = v_project.id and d.kind = 'decision' and not d.retired
        order by d.changed_at desc, d.id desc limit 3
      ) r
    ),
    -- 끝나지 않은 업무 가운데 마감이 지났거나 3일 안인 것, 보류한 것, 선행 업무를 기다려 시작하지 못하는 것. 하위 업무도 넣는다.
    'watch', (
      with open_tasks as (
        select k.id, k.public_id, k.title, k.held_at,
          -- 마감까지 남은 날. 지났으면 음수, 3일보다 멀거나 마감이 없으면 null.
          case when k.due_date <= v_today + 3 then k.due_date - v_today end as due_in,
          -- 시작 전일 때만 센다. 칸반 카드의 표시와 같다.
          case when k.status = 'todo' then (
            select count(*) from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id
            where d.task_id = k.id and b.status <> 'done') else 0 end as waiting_on
        from mandu.tasks k where k.project_id = v_project.id and k.status in ('todo', 'active', 'review')
          -- 상위 업무가 끝났거나 취소됐으면 뺀다. 칸반과 목록에 그 상위 업무가 없어 찾아갈 수 없는 일을 재촉하지 않는다.
          and not exists (select 1 from mandu.tasks up where up.id = k.parent_id and up.status in ('done', 'canceled'))
      ), found as materialized (
        select o.*, row_number() over (order by o.due_in nulls last, o.held_at nulls last, o.id) as place
        from open_tasks o where o.due_in is not null or o.held_at is not null or o.waiting_on > 0
      )
      select jsonb_build_object('total', (select count(*) from found),
        'items', (
          select coalesce(jsonb_agg(jsonb_build_object('id', f.public_id, 'title', f.title, 'dueIn', f.due_in, 'onHold', f.held_at is not null, 'waitingOn', f.waiting_on) order by f.place), '[]'::jsonb)
          from found f where f.place <= 50))
    ));
end $$;

grant execute on function mandu.project_dashboard(uuid) to mandu_app;
