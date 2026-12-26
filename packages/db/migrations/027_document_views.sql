-- 027. 문서와 변경 요청의 조회, 업무 맥락에 싣는 규칙과 결정, 내 결정함의 변경 요청
--
-- 026이 만든 문서를 화면과 AI에게 보여 준다. 이미 있던 다섯 함수는 025의 정의에서 출발해 문서에 관한 것만 더했다.
--   mandu_private.decision_view   + canRecord, record
--   mandu_private.decisions_of    + document 묶음(내가 승인하거나 반려할 변경 요청)
--   mandu.my_decisions            + document 묶음
--   mandu.my_decision_count       + document
--   mandu.my_waiting              + documentAsked, documentAnswered
-- 읽을 수 있는지는 mandu_private.can_read_document 한 곳에서 판단한다. 공통 규칙은 본인과 그 사람이 지금 책임지는 AI만 읽는다.

-- ---------------------------------------------------------------------------
-- 한 건의 모양
-- ---------------------------------------------------------------------------

-- 답을 기다리는 요청인지. 공통 규칙의 요청은 책임지는 사람이 바뀌면 누구의 처리할 것도 아니다.
create function mandu_private.document_request_live(p_state text, p_owner_id bigint, p_agent bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select p_state = 'open' and (p_owner_id is null or exists (select 1 from mandu.users a where a.id = p_agent and a.managed_by = p_owner_id))
$$;

-- 목록의 한 줄. 내용은 싣지 않는다. 행이 아니라 번호를 받는다. 행을 통째로 넘기면 긴 본문까지 풀어 읽어 목록이 느려진다.
create function mandu_private.document_summary(p_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', d.public_id, 'kind', d.kind, 'title', d.title, 'version', d.version, 'retired', d.retired,
    'writtenBy', mandu_private.person(d.written_by), 'approvedBy', mandu_private.person(d.approved_by), 'changedAt', d.changed_at,
    'openRequests', (select count(*) from mandu.document_requests r where r.document_id = d.id and mandu_private.document_request_live(r.state, r.owner_id, r.requested_by)))
  from mandu.documents d where d.id = p_id
$$;

-- 변경 요청의 한 줄. 있는 문서의 요청이면 문서의 지금 제목을, 새 문서의 요청이면 요청한 제목을 싣는다.
-- stale은 요청한 뒤 원문이 바뀌어 승인할 수 없는지다. mandu.decide_document_request의 조건과 함께 고친다.
create function mandu_private.document_request_summary(p_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.public_id, 'action', r.action, 'kind', r.kind,
    'documentId', d.public_id,
    'title', case when r.action = 'create' then r.title else d.title end,
    'by', mandu_private.person(r.requested_by), 'at', r.created_at,
    'stale', r.state = 'open' and r.action <> 'create' and d.version is distinct from r.base_version)
  from mandu.document_requests r
  left join mandu.documents d on d.id = r.document_id
  where r.id = p_id
$$;

-- ---------------------------------------------------------------------------
-- 화면이 읽는 것
-- ---------------------------------------------------------------------------

-- 프로젝트의 문서 목록. 구성원에게만 준다. 종류마다 최근에 바뀐 것부터 200건까지 싣고 전체 건수를 함께 알린다. 규칙은 등록한 순서다.
create function mandu.project_documents(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects;
begin
  select * into v_project from mandu.projects p where p.public_id = p_project;
  if v_project.id is null or mandu_private.role_of(v_project.id, v_user) is null then perform mandu_private.deny(); end if;
  return (
    -- 순서는 번호로만 정하고, 싣기로 한 줄만 다시 읽는다. 내용이 긴 문서가 많아도 본문을 읽지 않는다.
    with found as materialized (
      select d.id, case when d.retired then 'retired' else d.kind end as part,
        row_number() over (partition by case when d.retired then 'retired' else d.kind end
          order by case when d.kind = 'rule' and not d.retired then d.id end, d.changed_at desc, d.id desc) as place
      from mandu.documents d where d.project_id = v_project.id
    )
    select jsonb_object_agg(g.part, jsonb_build_object(
      'total', (select count(*) from found f where f.part = g.part),
      'items', (select coalesce(jsonb_agg(mandu_private.document_summary(f.id) order by f.place), '[]'::jsonb) from found f where f.part = g.part and f.place <= 200)))
      || jsonb_build_object(
        'requests', (
          select coalesce(jsonb_agg(mandu_private.document_request_summary(r.id) order by r.created_at, r.id), '[]'::jsonb)
          from (select r.id, r.created_at from mandu.document_requests r where r.project_id = v_project.id and r.state = 'open' order by r.created_at, r.id limit 200) r),
        'canManage', v_project.state = 'active' and mandu_private.can_manage_document(v_project.id, null, v_user),
        'used', mandu_private.rules_used('rule', v_project.id, null, null), 'limit', mandu_private.rules_limit('rule'))
    from (values ('rule'), ('decision'), ('reference'), ('retired')) g (part)
  );
end $$;

-- 내 공통 규칙. 다른 사람의 것은 어떤 경우에도 나오지 않는다. AI 계정에게는 빈 목록이다(AI는 문서 조회와 업무 맥락으로 읽는다).
create function mandu.my_common_rules() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return jsonb_build_object(
    'items', (select coalesce(jsonb_agg(mandu_private.document_summary(d.id) order by d.retired, d.id), '[]'::jsonb) from mandu.documents d where d.owner_id = v_user),
    'requests', (
      select coalesce(jsonb_agg(mandu_private.document_request_summary(r.id) order by r.created_at, r.id), '[]'::jsonb)
      from mandu.document_requests r where r.owner_id = v_user and mandu_private.document_request_live(r.state, r.owner_id, r.requested_by)),
    'used', mandu_private.rules_used('common', null, v_user, null), 'limit', mandu_private.rules_limit('common'));
end $$;

-- 문서 하나: 내용, 승인한 사람과 때, 변경 이력(최근 50건), 열린 변경 요청, 내가 바꿀 수 있는지.
-- 없는 문서와 볼 수 없는 문서는 같은 오류로 답한다.
create function mandu.document_detail(p_document uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_document mandu.documents;
  v_active boolean;
begin
  select * into v_document from mandu.documents d where d.public_id = p_document;
  if v_document.id is null or not mandu_private.can_read_document(v_document.project_id, v_document.owner_id, v_user) then perform mandu_private.deny(); end if;
  v_active := v_document.project_id is null or exists (select 1 from mandu.projects p where p.id = v_document.project_id and p.state = 'active');
  return mandu_private.document_summary(v_document.id) || jsonb_build_object(
    'body', v_document.body, 'change', v_document.change, 'reason', v_document.reason,
    'approvedByManager', v_document.approved_by is not null and v_document.approved_by = (select u.managed_by from mandu.users u where u.id = v_user),
    'project', (select jsonb_build_object('id', p.public_id, 'name', p.name) from mandu.projects p where p.id = v_document.project_id),
    -- 결정 요청에 답하며 등록한 것이면 그 요청.
    'source', (select jsonb_build_object('id', q.public_id, 'question', q.question) from mandu.decision_requests q where q.id = v_document.decision_request_id),
    'versions', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'version', v.version, 'change', v.change, 'restoredFrom', v.restored_from, 'reason', v.reason,
        'writtenBy', mandu_private.person(v.written_by), 'approvedBy', mandu_private.person(v.approved_by), 'requestedBy', mandu_private.person(v.requested_by),
        'device', (select a.name from mandu.agent_devices a where a.id = v.device_id), 'at', v.created_at) order by v.version desc), '[]'::jsonb)
      from (select * from mandu.document_versions v where v.document_id = v_document.id order by v.version desc limit 50) v
    ),
    'requests', (
      select coalesce(jsonb_agg(mandu_private.document_request_summary(r.id) order by r.created_at, r.id), '[]'::jsonb)
      from mandu.document_requests r where r.document_id = v_document.id and mandu_private.document_request_live(r.state, r.owner_id, r.requested_by)
    ),
    'canManage', v_active and mandu_private.can_manage_document(v_document.project_id, v_document.owner_id, v_user),
    -- AI가 직접 고칠 수 있는지. mandu.update_document의 조건과 함께 고친다. 거짓이면 변경 요청으로 한다.
    'canEdit', v_active and not v_document.retired and (mandu_private.can_manage_document(v_document.project_id, v_document.owner_id, v_user)
      or (mandu_private.is_agent(v_user) and v_document.kind = 'reference' and v_document.approved_by is null)));
end $$;

-- 이전 버전 하나의 제목과 내용.
create function mandu.document_version(p_document uuid, p_version bigint) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_document mandu.documents;
  v_version mandu.document_versions;
begin
  select * into v_document from mandu.documents d where d.public_id = p_document;
  if v_document.id is null or not mandu_private.can_read_document(v_document.project_id, v_document.owner_id, v_user) then perform mandu_private.deny(); end if;
  select * into v_version from mandu.document_versions v where v.document_id = v_document.id and v.version = p_version;
  if v_version.document_id is null then perform mandu_private.deny(); end if;
  return jsonb_build_object('version', v_version.version, 'title', v_version.title, 'body', v_version.body, 'at', v_version.created_at);
end $$;

-- 변경 요청 하나와, 요청한 AI가 읽은 때의 원문(base). 프로젝트 문서의 요청은 구성원이, 공통 규칙의 요청은 본인과 올린 AI가 읽는다.
create function mandu.document_request(p_request uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.document_requests;
begin
  select * into v_request from mandu.document_requests r where r.public_id = p_request;
  if v_request.id is null or not mandu_private.can_read_document(v_request.project_id, v_request.owner_id, v_user)
     or (v_request.owner_id is not null and v_user not in (v_request.owner_id, v_request.requested_by)) then
    perform mandu_private.deny();
  end if;
  return mandu_private.document_request_summary(v_request.id) || jsonb_build_object(
    'state', v_request.state, 'reason', v_request.reason,
    'project', (select jsonb_build_object('id', p.public_id, 'name', p.name) from mandu.projects p where p.id = v_request.project_id),
    'proposed', case when v_request.action <> 'retire' then jsonb_build_object('title', v_request.title, 'body', v_request.body) end,
    'base', (select jsonb_build_object('title', v.title, 'body', v.body) from mandu.document_versions v where v.document_id = v_request.document_id and v.version = v_request.base_version),
    'decidedBy', mandu_private.person(v_request.decided_by), 'note', v_request.decision_note, 'decidedAt', v_request.closed_at,
    -- mandu.decide_document_request의 조건과 함께 고친다.
    'canDecide', v_request.state = 'open' and mandu_private.can_manage_document(v_request.project_id, v_request.owner_id, v_user)
      and case when v_request.owner_id is not null
        then exists (select 1 from mandu.users a where a.id = v_request.requested_by and a.managed_by = v_user)
        else exists (select 1 from mandu.projects p where p.id = v_request.project_id and p.state = 'active') end);
end $$;

-- ---------------------------------------------------------------------------
-- AI가 읽는 것
-- ---------------------------------------------------------------------------

-- 프로젝트의 문서 목록을 쪽으로 나눠 준다. 폐지한 것은 뺀다. p_kind가 common이면 나를 책임지는 사람의 공통 규칙이다.
create function mandu.project_document_page(p_project uuid, p_kind text, p_limit int, p_offset int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_owner bigint;
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  if p_kind is not null and p_kind not in ('rule', 'common', 'decision', 'reference') then perform mandu_private.reject('document.kind_invalid'); end if;
  select case when u.kind = 'agent' then u.managed_by else u.id end into v_owner from mandu.users u where u.id = v_user;
  return (
    -- 순서는 번호로만 정하고, 이 쪽에 싣는 줄만 다시 읽는다.
    with found as materialized (
      select d.id, row_number() over (order by array_position(array['rule', 'common', 'decision', 'reference'], d.kind),
        case when d.kind in ('rule', 'common') then d.id end, d.changed_at desc, d.id desc) as place
      from mandu.documents d
      where (d.project_id = v_project_id or d.owner_id = v_owner) and not d.retired and (p_kind is null or d.kind = p_kind)
    )
    select jsonb_build_object('total', (select count(*) from found), 'limit', v_limit, 'offset', v_offset,
      'items', (select coalesce(jsonb_agg(mandu_private.document_summary(f.id) order by f.place), '[]'::jsonb) from found f where f.place > v_offset and f.place <= v_offset + v_limit))
  );
end $$;

-- 이 프로젝트에서 일하는 AI가 지킬 것과 참고할 것. 업무 맥락에 함께 싣는다.
--   rules, common  적용 중인 규칙 전부의 전체 내용. 저장할 때의 합계 한도가 크기를 보장하므로 여기서 자르거나 빼지 않는다.
--   decisions      결정 기록. 최근 것부터 20건, 합계 4,000자 안에서 싣고 전체 건수를 알린다.
--   references     참고 문서의 제목. 최근 것부터 30건과 전체 건수.
-- common은 나를 지금 책임지는 사람의 것이다. approvedByManager는 승인한 사람이 나를 책임지는 사람인지다. 글에서 읽은 것이 아니라 서버의 값이다.
create function mandu.project_guidance(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_owner bigint;
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  select case when u.kind = 'agent' then u.managed_by else u.id end into v_owner from mandu.users u where u.id = v_user;
  return (
    -- 결정 기록은 계속 쌓이므로 최근 20건의 번호를 먼저 고른 뒤 그 내용만 읽는다.
    with latest as materialized (
      select d.id from mandu.documents d where d.project_id = v_project_id and d.kind = 'decision' and not d.retired order by d.changed_at desc, d.id desc limit 20
    ), entries as materialized (
      select d.id, d.kind, d.changed_at, length(d.title) + length(d.body) as size, jsonb_build_object(
        'id', d.public_id, 'title', d.title, 'body', d.body, 'version', d.version,
        'approvedBy', mandu_private.person(d.approved_by), 'approvedByManager', d.approved_by = v_owner, 'at', d.changed_at) as item
      from mandu.documents d
      where not d.retired and ((d.project_id = v_project_id and d.kind = 'rule') or d.owner_id = v_owner or d.id in (select l.id from latest l))
    ), recent as (
      select e.*, row_number() over w as place, sum(e.size) over w as filled
      from entries e where e.kind = 'decision'
      window w as (order by e.changed_at desc, e.id desc)
    )
    select jsonb_build_object(
      'rules', (select coalesce(jsonb_agg(e.item order by e.id), '[]'::jsonb) from entries e where e.kind = 'rule'),
      'common', (select coalesce(jsonb_agg(e.item order by e.id), '[]'::jsonb) from entries e where e.kind = 'common'),
      'decisions', jsonb_build_object('total', (select count(*) from mandu.documents d where d.project_id = v_project_id and d.kind = 'decision' and not d.retired),
        'items', (select coalesce(jsonb_agg(r.item order by r.place), '[]'::jsonb) from recent r where r.filled <= 4000)),
      'references', jsonb_build_object(
        'total', (select count(*) from mandu.documents d where d.project_id = v_project_id and d.kind = 'reference' and not d.retired),
        'items', (
          select coalesce(jsonb_agg(jsonb_build_object('id', d.public_id, 'title', d.title, 'byAgent', d.approved_by is null, 'at', d.changed_at) order by d.changed_at desc, d.id desc), '[]'::jsonb)
          from (select d.id, d.public_id, d.title, d.approved_by, d.changed_at from mandu.documents d where d.project_id = v_project_id and d.kind = 'reference' and not d.retired order by d.changed_at desc, d.id desc limit 30) d)))
  );
end $$;

grant execute on function
  mandu.project_documents(uuid),
  mandu.my_common_rules(),
  mandu.document_detail(uuid),
  mandu.document_version(uuid, bigint),
  mandu.document_request(uuid),
  mandu.project_document_page(uuid, text, int, int),
  mandu.project_guidance(uuid)
to mandu_app;

-- ---------------------------------------------------------------------------
-- 이미 있던 조회에 더한 것
-- ---------------------------------------------------------------------------

-- 결정 요청 하나. 그 프로젝트의 구성원임을 확인한 뒤에만 부른다.
-- canAnswer는 mandu_private.lock_decision_to_answer의 조건과 함께 고친다.
create or replace function mandu_private.decision_view(r mandu.decision_requests, p_project_id bigint, p_user bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.public_id, 'version', r.version, 'state', r.state,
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

-- 내가 처리할 것과 내가 올린 것.
create or replace function mandu_private.decisions_of(p_user bigint)
returns table (kind text, project_id bigint, task_id bigint, request_id bigint, waiting_since timestamptz, from_user bigint)
language sql stable
set search_path = ''
as $$
  with mine as (
    select m.project_id, case when u.kind = 'agent' then 'agent' else m.role end as role
    from mandu.memberships m
    join mandu.users u on u.id = m.user_id
    join mandu.projects p on p.id = m.project_id
    where m.user_id = p_user and m.state = 'active' and p.state = 'active'
  ), gates as materialized (
    -- 값만 비교해 걸러지는 것을 여기서 모두 거른다. 권한 함수는 아래에서 남은 업무에만 부른다.
    select k as task, mine.role
    from mine
    join mandu.tasks k on k.project_id = mine.project_id
    join mandu.task_steps s on s.task_id = k.id and s.position = k.step_position
    where k.status in ('active', 'review') and k.held_at is null and s.shape = 'gate'
      and k.owner_id is distinct from p_user and k.submitted_by is distinct from p_user
  )
  select 'review', (g.task).project_id, (g.task).id, null::bigint,
    -- 지금 단계로 넘어온 시각. 단계를 옮긴 마지막 기록에서 읽는다.
    coalesce((
      select c.created_at from mandu.task_changes c
      where c.task_id = (g.task).id and c.changes ? 'step' order by c.id desc limit 1
    ), (g.task).updated_at),
    (g.task).submitted_by
  from gates g
  where mandu_private.move_block(g.role, g.task, p_user) is null
  union all
  select case when r.requested_by = p_user then 'sent' else 'request' end, k.project_id, k.id, r.id, r.created_at, r.requested_by
  from mandu.task_change_requests r
  join mandu.tasks k on k.id = r.task_id
  join mine on mine.project_id = k.project_id
  where r.state = 'open'
    and (
      r.requested_by = p_user
      or (k.status not in ('done', 'canceled') and mandu_private.can_edit_task(mine.role, k, p_user)
        and not mandu_private.agent_cannot_apply(mine.role, k, r.changes))
    )
  union all
  -- 내가 책임지는 AI의, 내 답변을 기다리는 결정 요청. 추가 설명을 기다리는 동안(clarify)은 내 차례가 아니다.
  -- 답할 수 있는 조건은 mandu_private.lock_decision_to_answer와 함께 고친다.
  select 'decision', k.project_id, k.id, r.id, r.asked_at, r.requested_by
  from mandu.users a
  join mandu.decision_requests r on r.requested_by = a.id and r.state = 'open'
  join mandu.tasks k on k.id = r.task_id
  join mine on mine.project_id = k.project_id
  where a.managed_by = p_user and a.kind = 'agent'
  union all
  -- 내가 승인하거나 반려할 문서 변경 요청. 결정할 수 있는 조건은 mandu.decide_document_request와 함께 고친다. 업무에 속하지 않아 업무 칸은 비운다.
  select 'document', r.project_id, null::bigint, r.id, r.created_at, r.requested_by
  from mine
  join mandu.document_requests r on r.project_id = mine.project_id and r.state = 'open'
  where mine.role in ('owner', 'admin')
  union all
  -- 공통 규칙의 요청은 그 AI를 지금도 책임질 때만 내 것이다. 프로젝트에 속하지 않아 프로젝트 칸도 비운다.
  select 'document', null::bigint, null::bigint, r.id, r.created_at, r.requested_by
  from mandu.document_requests r
  join mandu.users a on a.id = r.requested_by and a.managed_by = p_user
  where r.owner_id = p_user and r.state = 'open'
$$;

-- 내 결정함.
create or replace function mandu.my_decisions(p_limit int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 100);
begin
  return (
    with found as materialized (
      -- 결정 요청은 작업이 멈춘 것이 먼저다. 그 안에서와 다른 묶음에서는 오래 기다린 것이 먼저다.
      select d.*, row_number() over (partition by d.kind order by coalesce(q.blocking, false) desc, d.waiting_since, d.task_id, d.request_id) as place,
        count(*) over (partition by d.kind) as total,
        q.public_id as decision_id, q.question, q.blocking, q.options -> (q.recommended - 1) ->> 'name' as recommended
      from mandu_private.decisions_of(v_user) d
      left join mandu.decision_requests q on d.kind = 'decision' and q.id = d.request_id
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
        || case when f.kind = 'decision' then jsonb_build_object('question', f.question, 'recommended', f.recommended, 'blocking', f.blocking) else '{}'::jsonb end as item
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
    from (values ('decision'), ('document'), ('review'), ('request'), ('sent')) g (kind)
  );
end $$;

-- 위쪽 줄에 보일 개수. 내가 올린 요청과, 추가 설명을 기다리는 결정 요청은 세지 않는다.
create or replace function mandu.my_decision_count() returns int
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (select count(*) from mandu_private.decisions_of(v_user) d where d.kind in ('decision', 'document', 'review', 'request'));
end $$;

-- 내가 기다리는 것.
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
        'question', r.question, 'state', r.state, 'blocking', r.blocking,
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
