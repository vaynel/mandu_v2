-- 기한은 요청 내용의 일부다. 지나도 요청의 상태, 업무의 보류나 진행 단계는 바꾸지 않는다.
alter table mandu.decision_requests
  add column due_at timestamptz,
  add column deferred_by bigint references mandu.users(id) on delete restrict,
  add constraint decision_deferred_open check (deferred_by is null or state = 'open');
create index decision_requests_deferred_by_idx on mandu.decision_requests (deferred_by) where deferred_by is not null;

create or replace function mandu_private.lock_decision_content() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.state in ('decided', 'withdrawn', 'closed')
     or new.due_at is distinct from old.due_at
     or (new.task_id, new.requested_by, new.question, new.background, new.options, new.recommended, new.recommend_reason, new.blocking)
        is distinct from (old.task_id, old.requested_by, old.question, old.background, old.options, old.recommended, old.recommend_reason, old.blocking) then
    perform mandu_private.reject('decision.closed');
  end if;
  -- 추가 설명이 오면 다시 답할 차례다. 이전에 미뤄 둔 표시는 남기지 않는다.
  if new.state <> 'open' then new.deferred_by := null; end if;
  return new;
end $$;

create or replace function mandu.request_decision(p_task uuid, p_fields jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_options jsonb := '[]'::jsonb;
  v_option jsonb;
  v_recommended int;
  v_request uuid;
  v_due timestamptz;
  v_now timestamptz;
begin
  if mandu_private.role_of(v_task.project_id, v_user) is distinct from 'agent' or v_task.owner_id is distinct from v_user then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  -- 리뷰 필수 업무의 문서화처럼 리뷰 중 열에 있어도 작업 단계이면 올릴 수 있다. 판단 단계에서는 올리지 못한다.
  if v_task.status not in ('active', 'review')
     or not exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position and s.shape = 'step') then
    perform mandu_private.reject('decision.task_not_active');
  end if;
  if mandu_private.decision_answerer(v_task.project_id, v_user) is null then perform mandu_private.reject('decision.no_answerer'); end if;

  if jsonb_typeof(p_fields -> 'options') is distinct from 'array' or jsonb_array_length(p_fields -> 'options') not between 2 and 3 then
    perform mandu_private.reject('decision.options_invalid');
  end if;
  for v_option in select e.value from jsonb_array_elements(p_fields -> 'options') with ordinality e (value, place) order by e.place loop
    if jsonb_typeof(v_option) is distinct from 'object' or jsonb_typeof(v_option -> 'reversible') is distinct from 'boolean' then
      perform mandu_private.reject('decision.options_invalid');
    end if;
    v_options := v_options || jsonb_build_array(jsonb_build_object(
      'name', mandu_private.decision_text(v_option ->> 'name', 80),
      'impact', mandu_private.decision_text(v_option ->> 'impact', 500),
      'reversible', v_option -> 'reversible'));
  end loop;
  -- 이름이 같아 보이는 선택지는 사람이 구분할 수 없다. 보이지 않는 이름도 받지 않는다.
  if exists (select 1 from jsonb_array_elements(v_options) e where mandu_private.visible_name(e.value ->> 'name') = '')
     or (select count(distinct mandu_private.visible_name(e.value ->> 'name')) from jsonb_array_elements(v_options) e) <> jsonb_array_length(v_options) then
    perform mandu_private.reject('decision.options_invalid');
  end if;
  if coalesce(p_fields ->> 'recommended', '') !~ '^[1-3]$' then perform mandu_private.reject('decision.options_invalid'); end if;
  v_recommended := (p_fields ->> 'recommended')::int;
  if v_recommended > jsonb_array_length(v_options) or jsonb_typeof(p_fields -> 'blocking') is distinct from 'boolean' then
    perform mandu_private.reject('decision.options_invalid');
  end if;
  if (select count(*) from mandu.decision_requests r where r.task_id = v_task.id and r.requested_by = v_user and r.state in ('open', 'clarify')) >= 3 then
    perform mandu_private.reject('decision.too_many');
  end if;

  -- 서버의 기본 시간대로 해석되는 값이나 무한대, 존재하지 않는 날짜는 받지 않는다.
  if p_fields ? 'dueAt' then
    if coalesce(p_fields ->> 'dueAt', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,3})?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$'
       or not pg_catalog.pg_input_is_valid(p_fields ->> 'dueAt', 'timestamptz') then
      perform mandu_private.reject('decision.due_invalid');
    end if;
    v_due := (p_fields ->> 'dueAt')::timestamptz;
    -- 잠금을 기다린 시간까지 반영해 저장 직전에 한 시각을 기준으로 검사한다.
    v_now := clock_timestamp();
    if v_due <= v_now or v_due > v_now + interval '90 days' then
      perform mandu_private.reject('decision.due_invalid');
    end if;
  end if;

  insert into mandu.decision_requests (task_id, requested_by, question, background, options, recommended, recommend_reason, blocking, due_at)
  values (v_task.id, v_user, mandu_private.decision_text(p_fields ->> 'question', 300), mandu_private.decision_text(p_fields ->> 'background', 4000),
    v_options, v_recommended, mandu_private.decision_text(p_fields ->> 'recommendReason', 1000), (p_fields ->> 'blocking')::boolean, v_due)
  returning public_id into v_request;
  return v_request;
end $$;

-- 답변과 같은 잠금 순서, 현재 책임자와 버전 검사. 개인 표시만 바꾸고 답변, 업무 이력, 알림은 만들지 않는다.
create function mandu.defer_decision(p_request uuid, p_expected_version bigint, p_deferred boolean) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision_to_answer(p_request, v_user, p_expected_version);
begin
  if v_request.state <> 'open' then perform mandu_private.reject('decision.already_asked'); end if;
  if p_deferred is null then perform mandu_private.reject('decision.invalid'); end if;
  update mandu.decision_requests
  set deferred_by = case when p_deferred then v_user end, version = version + 1
  where id = v_request.id and coalesce(deferred_by = v_user, false) <> p_deferred;
end $$;

grant execute on function mandu.defer_decision(uuid, bigint, boolean) to mandu_app;

-- 027의 상세, 내 결정함과 워커 대기 목록. AI가 보는 상태는 그대로 open이다.
create or replace function mandu_private.decision_view(r mandu.decision_requests, p_project_id bigint, p_user bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.public_id, 'version', r.version, 'state', r.state,
    'dueAt', r.due_at, 'deferred', coalesce(r.deferred_by = p_user, false),
    'question', r.question, 'background', r.background, 'options', r.options,
    'recommended', r.recommended, 'recommendReason', r.recommend_reason, 'blocking', r.blocking,
    'requestedBy', mandu_private.person(r.requested_by), 'createdAt', r.created_at, 'askedAt', r.asked_at, 'closedAt', r.closed_at,
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object('kind', n.kind, 'body', n.body, 'by', mandu_private.person(n.written_by), 'at', n.created_at) order by n.id), '[]'::jsonb)
      from (select * from mandu.decision_request_notes n where n.request_id = r.id order by n.id desc limit 40) n
    ),
    'answer', mandu_private.decision_answer(r),
    -- 답할 사람의 이름. 책임지는 사람이 프로젝트를 떠났으면 null이다.
    'answerer', (select u.display_name from mandu.users u where u.id = mandu_private.decision_answerer(p_project_id, r.requested_by)),
    'canAnswer', r.state in ('open', 'clarify') and p_user = mandu_private.decision_answerer(p_project_id, r.requested_by)
      and exists (select 1 from mandu.projects p where p.id = p_project_id and p.state = 'active'),
    -- 답하면서 프로젝트 결정 기록에 등록할 수 있는지. 실제 허용은 mandu.answer_decision이 다시 판단한다.
    'canRecord', mandu_private.can_manage_document(p_project_id, null, p_user),
    -- 답하면서 등록한 결정 기록.
    'record', (select jsonb_build_object('id', d.public_id, 'title', d.title, 'retired', d.retired) from mandu.documents d where d.decision_request_id = r.id order by d.id limit 1)
  )
$$;

create or replace function mandu.my_decisions(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 100);
begin
  return (
    -- 100건 제한을 두 묶음에 따로 적용한다. 다른 사람에게 넘어간 요청은 미루지 않은 것으로 본다.
    with grouped as (
      select case when q.deferred_by = v_user then 'deferred' else d.kind end as kind,
        d.project_id, d.task_id, d.request_id, d.waiting_since, d.from_user,
        q.public_id as decision_id, q.question, q.blocking, q.due_at, q.options -> (q.recommended - 1) ->> 'name' as recommended
      from mandu_private.decisions_of(v_user) d
      left join mandu.decision_requests q on d.kind = 'decision' and q.id = d.request_id
    ), found as materialized (
      select g.*, row_number() over (partition by g.kind order by g.due_at nulls last, g.blocking desc, g.waiting_since, g.task_id, g.request_id) as place,
        count(*) over (partition by g.kind) as total
      from grouped g
    ), items as (
      select f.kind, f.place, jsonb_build_object(
        -- 줄을 구분하는 값. 리뷰는 업무, 수정 요청과 결정 요청은 그 요청의 식별자다.
        'id', coalesce(f.decision_id, r.public_id, k.public_id),
        'project', jsonb_build_object('id', p.public_id, 'name', p.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title,
          'parentTitle', (select u.title from mandu.tasks u where u.id = k.parent_id)),
        'step', (select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position),
        'owner', mandu_private.person(k.owner_id),
        'by', mandu_private.person(f.from_user),
        'at', f.waiting_since)
        || case when f.kind in ('decision', 'deferred') then jsonb_build_object('dueAt', f.due_at, 'question', f.question, 'recommended', f.recommended, 'blocking', f.blocking) else '{}'::jsonb end as item
      from found f
      join mandu.tasks k on k.id = f.task_id
      join mandu.projects p on p.id = f.project_id
      left join mandu.task_change_requests r on f.kind in ('request', 'sent') and r.id = f.request_id
      where f.kind <> 'document' and f.place <= v_limit
      union all
      select f.kind, f.place, mandu_private.document_request_summary(r.id) || jsonb_build_object(
        'project', (select jsonb_build_object('id', p.public_id, 'name', p.name) from mandu.projects p where p.id = r.project_id))
      from found f
      join mandu.document_requests r on r.id = f.request_id
      where f.kind = 'document' and f.place <= v_limit
    )
    select jsonb_object_agg(g.kind, jsonb_build_object(
      'total', coalesce((select max(f.total) from found f where f.kind = g.kind), 0),
      'items', coalesce((select jsonb_agg(i.item order by i.place) from items i where i.kind = g.kind), '[]'::jsonb)))
    from (values ('decision'), ('deferred'), ('document'), ('review'), ('request'), ('sent')) g (kind)
  );
end $$;

create or replace function mandu.my_waiting(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 50);
begin
  return (
    with mine as (
      select m.project_id, p.public_id, p.name
      from mandu.memberships m
      join mandu.projects p on p.id = m.project_id
      where m.user_id = v_user and m.state = 'active' and p.state = 'active'
    ), submitted as materialized (
      select k.id, k.updated_at as since, jsonb_build_object(
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'step', jsonb_build_object('key', s.key, 'label', s.label),
        'owner', mandu_private.person(k.owner_id),
        'onHold', k.held_at is not null,
        'at', coalesce((
          select c.created_at from mandu.task_changes c
          where c.task_id = k.id and c.changes ? 'step' order by c.id desc limit 1), k.updated_at)) as item
      from mine
      join mandu.tasks k on k.project_id = mine.project_id
      join mandu.task_steps s on s.task_id = k.id and s.position = k.step_position
      where k.submitted_by = v_user and k.status in ('active', 'review') and s.shape = 'gate'
    ), answered as materialized (
      select r.id, r.decided_at as since, jsonb_build_object(
        'id', r.public_id,
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'state', r.state,
        'by', mandu_private.person(r.decided_by),
        'note', r.decision_note,
        'at', r.decided_at) as item
      from mandu.task_change_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state in ('approved', 'rejected') and r.decided_at > now() - interval '7 days'
    ), reviewed as materialized (
      select c.id, c.created_at as since, jsonb_build_object(
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        -- 마지막 단계를 넘겨 완료했거나 뒤의 단계로 갔으면 통과, 앞의 단계로 갔으면 되돌림이다.
        'outcome', case
          when c.changes #>> '{status,to}' = 'done' then 'passed'
          when (select t.position from mandu.task_steps t where t.task_id = k.id and t.key = c.changes #>> '{step,to,key}')
             > (select f.position from mandu.task_steps f where f.task_id = k.id and f.key = c.changes #>> '{step,from,key}') then 'passed'
          else 'returned' end,
        -- 마지막 판단 단계를 통과해 완료한 변경에는 단계 이동이 없다. 그때는 업무가 끝난 자리의 단계를 싣는다.
        'step', coalesce(c.changes #> '{step,from}', (
          select jsonb_build_object('key', s.key, 'label', s.label) from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position)),
        'by', mandu_private.person(c.changed_by),
        'at', c.created_at) as item
      from mine
      join mandu.tasks k on k.project_id = mine.project_id and (k.owner_id = v_user or k.created_by = v_user)
      join mandu.task_changes c on c.task_id = k.id
      where c.created_at > now() - interval '7 days' and c.changed_by is distinct from v_user
        and (
          (c.changes ? 'step'
            and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate'))
          -- 마지막 판단 단계의 통과. 단계의 자리는 그대로이고 상태만 완료로 바뀐다.
          or (not c.changes ? 'step' and c.changes #>> '{status,to}' = 'done' and c.changes #>> '{status,from}' in ('active', 'review')
            and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position and s.shape = 'gate')))
    ), asked as materialized (
      -- 내가 올린, 끝나지 않은 결정 요청. state가 clarify이면 사람이 설명을 더 청한 것이고 ask에 그 글이 있다.
      -- 설명을 덧붙일 차례인 것을 먼저 싣는다.
      select r.id, r.created_at as since, r.state = 'clarify' as mine, jsonb_build_object(
        'id', r.public_id,
        'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
        'task', jsonb_build_object('id', k.public_id, 'title', k.title),
        'question', r.question, 'state', r.state, 'blocking', r.blocking, 'dueAt', r.due_at,
        'ask', case when r.state = 'clarify' then (
          select n.body from mandu.decision_request_notes n where n.request_id = r.id and n.kind = 'ask' order by n.id desc limit 1) end,
        'at', r.asked_at) as item
      from mandu.decision_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state in ('open', 'clarify')
    ), decided as materialized (
      -- 답이 온 결정 요청. 끝나지 않은 업무의 답은 오래됐어도 준다. 멈췄던 AI가 한참 뒤에 다시 실행돼도 답을 놓치지 않는다.
      -- 계속 쌓이는 묶음이라 번호와 시각만 고르고, 내용은 싣기로 한 것만 아래에서 만든다.
      select r.id, r.closed_at as since
      from mandu.decision_requests r
      join mandu.tasks k on k.id = r.task_id
      join mine on mine.project_id = k.project_id
      where r.requested_by = v_user and r.state = 'decided'
        and (k.status not in ('done', 'canceled') or r.closed_at > now() - interval '7 days')
    ), documents as materialized (
      -- 내가 올린 문서 변경 요청: 답을 기다리는 것과 최근 7일에 답이 온 것. 내가 지금 읽을 수 있는 범위(활성 프로젝트, 지금 책임지는 사람의 공통 규칙)의 것만이다.
      select r.id, r.state = 'open' as open, case when r.state = 'open' then r.created_at else r.closed_at end as since
      from mandu.document_requests r
      where r.requested_by = v_user and (r.state = 'open' or (r.state in ('approved', 'rejected') and r.closed_at > now() - interval '7 days'))
        and (r.project_id in (select mine.project_id from mine) or r.owner_id = (select a.managed_by from mandu.users a where a.id = v_user))
    )
    select jsonb_build_object(
      'documentAsked', jsonb_build_object('total', (select count(*) from documents d where d.open),
        'items', (select coalesce(jsonb_agg(mandu_private.document_request_summary(r.id) order by q.since, q.id), '[]'::jsonb)
          from (select * from documents d where d.open order by d.since, d.id limit v_limit) q
          join mandu.document_requests r on r.id = q.id)),
      'documentAnswered', jsonb_build_object('total', (select count(*) from documents d where not d.open),
        'items', (select coalesce(jsonb_agg(mandu_private.document_request_summary(r.id) || jsonb_build_object(
            'state', r.state, 'decidedBy', mandu_private.person(r.decided_by), 'note', r.decision_note, 'decidedAt', r.closed_at) order by q.since desc, q.id desc), '[]'::jsonb)
          from (select * from documents d where not d.open order by d.since desc, d.id desc limit v_limit) q
          join mandu.document_requests r on r.id = q.id)),
      'asked', jsonb_build_object('total', (select count(*) from asked),
        'items', (select coalesce(jsonb_agg(q.item order by q.mine desc, q.since, q.id), '[]'::jsonb) from (select * from asked order by mine desc, since, id limit v_limit) q)),
      'decided', jsonb_build_object('total', (select count(*) from decided),
        'items', (select coalesce(jsonb_agg(jsonb_build_object(
            'id', r.public_id,
            'project', jsonb_build_object('id', mine.public_id, 'name', mine.name),
            'task', jsonb_build_object('id', k.public_id, 'title', k.title),
            'question', r.question, 'answer', mandu_private.decision_answer(r)) order by q.since desc, q.id desc), '[]'::jsonb)
          from (select * from decided order by since desc, id desc limit v_limit) q
          join mandu.decision_requests r on r.id = q.id
          join mandu.tasks k on k.id = r.task_id
          join mine on mine.project_id = k.project_id)),
      'submitted', jsonb_build_object('total', (select count(*) from submitted),
        'items', (select coalesce(jsonb_agg(q.item order by q.since, q.id), '[]'::jsonb) from (select * from submitted order by since, id limit v_limit) q)),
      'answered', jsonb_build_object('total', (select count(*) from answered),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from answered order by since desc, id desc limit v_limit) q)),
      'reviewed', jsonb_build_object('total', (select count(*) from reviewed),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from reviewed order by since desc, id desc limit v_limit) q)))
  );
end $$;

-- 030과 같은 범위에서 미뤄 둔 요청도 처리할 건수에 포함한다.
create or replace function mandu.project_dashboard(p_project uuid) returns jsonb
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
    -- 내가 처리할 것. 기한이 빠른 결정 요청부터 3건. 내가 올린 요청(sent)은 세지 않는다.
    'inbox', (
      with found as materialized (
        select d.kind, d.task_id, d.request_id,
          row_number() over (order by q.due_at nulls last, coalesce(q.blocking, false) desc, d.waiting_since, d.kind, d.task_id, d.request_id) as place
        from mandu_private.decisions_of(v_user) d
        left join mandu.decision_requests q on d.kind = 'decision' and q.id = d.request_id
        where d.project_id = v_project.id and d.kind in ('decision', 'document', 'review', 'request')
      )
      select jsonb_build_object('total', (select count(*) from found),
        'items', (
          -- id는 눌러서 갈 곳의 식별자다. 결정과 문서 변경은 그 요청, 리뷰와 수정 요청은 그 업무다.
          select coalesce(jsonb_agg(
            case f.kind
              when 'decision' then (select jsonb_build_object('kind', f.kind, 'id', q.public_id, 'title', q.question)
                || case when q.due_at is null then '{}'::jsonb else jsonb_build_object('dueAt', q.due_at) end
                from mandu.decision_requests q where q.id = f.request_id)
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
