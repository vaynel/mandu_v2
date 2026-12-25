-- 024. AI 팀원의 결정 요청과 답변, AI가 정한 사항
--
-- 1. 결정 요청(mandu.decision_requests). AI 팀원이 스스로 정하기 어려운 것을 질문, 배경, 선택지 2~3개, 권장안으로 올린다.
--    - 자기가 책임자인 업무의 작업 단계에서만 올린다(리뷰 중 열의 문서화도 작업 단계다). 답할 사람(그 AI를 책임지는 사람)이 그 프로젝트의 활성 구성원이 아니면 거절한다.
--      업무의 내용이 구성원 밖으로 나가지 않게 한다.
--    - 답변은 책임지는 사람만 한다. 소유자와 팀장도 남의 AI의 요청에는 답하지 못한다. 답한 계정이 사람임은 외래 키도 확인한다.
--      누가 답할지는 저장하지 않고 그때의 users.managed_by로 판단한다. 책임지는 사람이 바뀌면 열린 요청은 새 책임자의 것이 된다.
--    - 답변은 선택지 하나, 직접 입력한 글, 추가 설명 요청 가운데 하나다. 추가 설명을 요청하면 AI가 글을 덧붙여 다시 답변을 청한다.
--    - 질문, 배경, 선택지, 권장안은 올린 뒤 바뀌지 않는다. 덧붙은 설명이 있으면 버전이 오르고, 답변은 읽은 버전을 대조한다.
--    - 기한과 자동 승인은 없다.
-- 2. 작업이 멈춘(blocking) 열린 요청이 있으면 그 업무를 판단 단계로 넘기거나 완료할 수 없다. 어느 경로로 옮기든 같게 트리거로 막는다.
-- 3. 업무를 완료하거나 취소하거나 책임자를 바꾸면 열린 요청은 닫는다. 답할 수 없는 요청이 개수에 남거나 새 책임자의 업무를 막지 않는다.
-- 4. AI가 정한 사항(mandu.agent_decisions). AI가 스스로 정한 내용과 사유다. 답변이 필요 없고 개수에 들어가지 않는다.
-- 5. 등록, 추가 설명의 요청과 답, 답변, 거둠, 닫힘은 업무 이력(mandu.task_changes)에 남는다. 업무의 버전은 올리지 않는다.
--
-- 잠금 순서는 다른 쓰기 함수와 같다: 업무 행 다음에 요청 행. 답변할 때만 그 뒤에 AI 계정 행을 잠근다(책임지는 사람의 변경과 순서를 가린다).
-- 계정 행을 잠근 채 업무나 요청을 잠그는 함수는 없으므로 서로 엇갈리지 않는다. 그런 함수를 만들지 않는다.

create table mandu.decision_requests (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  requested_by bigint not null,
  -- 요청한 계정이 AI임을 아래 외래 키로 보장하려고 두는 칸. 직접 쓰지 않는다.
  requested_by_kind text generated always as ('agent'::text) stored,
  question text not null check (length(question) between 1 and 300),
  background text not null check (length(background) between 1 and 4000),
  -- [{"name": 이름, "impact": 영향, "reversible": 나중에 변경 가능한지}]. 형식은 mandu.request_decision이 확인한다.
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 3),
  -- 권장안의 순서(1부터).
  recommended int not null,
  recommend_reason text not null check (length(recommend_reason) between 1 and 1000),
  -- 답이 올 때까지 작업이 멈췄는지.
  blocking boolean not null,
  -- open: 답변 대기, clarify: 추가 설명 대기, decided: 결정 완료, closed: 업무가 끝났거나 책임자가 바뀌어 닫힘
  -- withdrawn: 올린 AI가 거둠. 그 AI가 시작을 취소하고 책임자를 비우는 식으로 스스로 닫은 것도 여기에 든다
  state text not null default 'open' check (state in ('open', 'clarify', 'decided', 'withdrawn', 'closed')),
  version bigint not null default 1,
  answer_option int,
  answer_text text check (length(answer_text) between 1 and 2000),
  answer_comment text check (length(answer_comment) between 1 and 2000),
  decided_by bigint,
  -- 답한 계정이 사람임을 아래 외래 키로 보장하려고 두는 칸. 직접 쓰지 않는다.
  decided_by_kind text generated always as (case when decided_by is not null then 'human' end) stored,
  created_at timestamptz not null default now(),
  -- 사람이 답할 차례가 된 때. 추가 설명을 덧붙이면 그때로 바뀐다.
  asked_at timestamptz not null default now(),
  -- 결정했거나 거뒀거나 닫힌 때.
  closed_at timestamptz,
  constraint decision_requests_agent_fkey foreign key (requested_by, requested_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint decision_requests_person_fkey foreign key (decided_by, decided_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint decision_requests_recommended_check check (recommended between 1 and jsonb_array_length(options)),
  constraint decision_requests_option_check check (answer_option between 1 and jsonb_array_length(options)),
  -- 결정한 요청에는 답한 사람과 답 하나가 있고, 그 밖의 요청에는 없다.
  constraint decision_requests_answer_check check (
    case when state = 'decided' then decided_by is not null and num_nonnulls(answer_option, answer_text) = 1
    else num_nonnulls(decided_by, answer_option, answer_text, answer_comment) = 0 end),
  constraint decision_requests_closed_check check ((state in ('open', 'clarify')) = (closed_at is null))
);
create index decision_requests_task_idx on mandu.decision_requests (task_id, id);
-- 아직 끝나지 않은 요청은 전체의 일부다. 결정함은 AI 계정에서, 카드와 트리거는 업무에서 찾는다.
create index decision_requests_open_agent_idx on mandu.decision_requests (requested_by) where state in ('open', 'clarify');
create index decision_requests_open_task_idx on mandu.decision_requests (task_id) where state in ('open', 'clarify');
create index decision_requests_requested_by_idx on mandu.decision_requests (requested_by, id);
create index decision_requests_decided_by_idx on mandu.decision_requests (decided_by) where decided_by is not null;
alter table mandu.decision_requests enable row level security;

-- 한 요청에서 오간 글: 사람의 추가 설명 요청(ask)과 AI의 설명(explain). 오간 순서대로 남고 고치지 않는다.
create table mandu.decision_request_notes (
  id bigint generated always as identity primary key,
  request_id bigint not null references mandu.decision_requests (id) on delete cascade,
  kind text not null check (kind in ('ask', 'explain')),
  -- 추가 설명을 청할 때는 무엇이 궁금한지 적지 않아도 된다.
  body text not null check (length(body) <= 4000 and (kind = 'ask' or body <> '')),
  written_by bigint not null references mandu.users (id) on delete restrict,
  created_at timestamptz not null default now()
);
create index decision_request_notes_request_idx on mandu.decision_request_notes (request_id, id);
create index decision_request_notes_written_by_idx on mandu.decision_request_notes (written_by);
alter table mandu.decision_request_notes enable row level security;

-- AI가 스스로 정한 내용과 사유.
create table mandu.agent_decisions (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  decided_by bigint not null,
  decided_by_kind text generated always as ('agent'::text) stored,
  content text not null check (length(content) between 1 and 500),
  reason text not null check (length(reason) between 1 and 1000),
  created_at timestamptz not null default now(),
  constraint agent_decisions_agent_fkey foreign key (decided_by, decided_by_kind) references mandu.users (id, kind) on delete restrict
);
create index agent_decisions_task_idx on mandu.agent_decisions (task_id, id);
create index agent_decisions_decided_by_idx on mandu.agent_decisions (decided_by);
alter table mandu.agent_decisions enable row level security;

-- ---------------------------------------------------------------------------
-- 어느 경로로 바꾸든 지키는 규칙
-- ---------------------------------------------------------------------------

-- 사람이 본 내용과 다른 내용에 답이 붙지 않게, 요청의 내용은 올린 뒤 바꾸지 못하고 끝난 요청은 아무것도 바꾸지 못한다.
create function mandu_private.lock_decision_content() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.state in ('decided', 'withdrawn', 'closed')
     or (new.task_id, new.requested_by, new.question, new.background, new.options, new.recommended, new.recommend_reason, new.blocking)
        is distinct from (old.task_id, old.requested_by, old.question, old.background, old.options, old.recommended, old.recommend_reason, old.blocking) then
    perform mandu_private.reject('decision.closed');
  end if;
  return new;
end $$;

create trigger decision_requests_lock_content
  before update on mandu.decision_requests
  for each row execute function mandu_private.lock_decision_content();

-- 작업이 멈춘 요청의 답을 기다리는 동안에는 판단 단계(리뷰, 승인)로 넘기거나 완료할 수 없다. 되돌리기와 취소는 막지 않는다.
create function mandu_private.require_decisions_answered() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.status = 'done'
      or (new.step_position > coalesce(old.step_position, 0)
        and exists (select 1 from mandu.task_steps s where s.task_id = new.id and s.position = new.step_position and s.shape = 'gate')))
     and exists (select 1 from mandu.decision_requests r where r.task_id = new.id and r.state in ('open', 'clarify') and r.blocking) then
    perform mandu_private.reject('task.decision_pending');
  end if;
  return new;
end $$;

create trigger tasks_require_decisions_answered
  before update of status, step_position on mandu.tasks
  for each row
  when (old.status is distinct from new.status or old.step_position is distinct from new.step_position)
  execute function mandu_private.require_decisions_answered();

-- 업무가 끝나거나 책임자가 바뀌면 열린 요청을 닫는다. 요청은 책임자인 AI만 올리므로, 책임자가 바뀐 뒤의 요청은 물을 쪽이 없는 것이다.
-- 답할 사람이 프로젝트를 떠나 답할 수 없게 된 요청도, 팀장이 책임자를 바꾸면 여기서 풀린다.
create function mandu_private.close_task_decisions() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- 올린 AI 자신의 행동으로 닫힌 것은 거둔 것과 같다. 이력과 상태에 거둠으로 남긴다.
  update mandu.decision_requests r set state = case when r.requested_by = mandu.current_user_id() then 'withdrawn' else 'closed' end, closed_at = now(), version = r.version + 1
  where r.task_id = new.id and r.state in ('open', 'clarify');
  return null;
end $$;

create trigger tasks_close_decisions
  after update of status, owner_id on mandu.tasks
  for each row
  when ((old.status is distinct from new.status and new.status in ('done', 'canceled')) or old.owner_id is distinct from new.owner_id)
  execute function mandu_private.close_task_decisions();

-- 결정 요청의 이력. 업무의 버전은 올리지 않고 지금 버전에 붙인다. 오간 글과 의견은 요청에 있으므로 여기에는 질문과 답만 남긴다.
create function mandu_private.log_decision_change() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_version bigint := (select k.version from mandu.tasks k where k.id = new.task_id);
  v_event text;
begin
  if tg_op = 'INSERT' then v_event := 'decisionRequested';
  elsif new.state = old.state then return null;
  else
    v_event := case new.state when 'clarify' then 'decisionClarify' when 'open' then 'decisionExplained' when 'decided' then 'decisionAnswered'
      when 'withdrawn' then 'decisionWithdrawn' else 'decisionClosed' end;
  end if;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (new.task_id, v_version, mandu.current_user_id(), jsonb_build_object(v_event, case when v_event = 'decisionAnswered'
    then jsonb_build_object('from', new.question, 'to', coalesce(new.answer_text, new.options -> (new.answer_option - 1) ->> 'name'))
    else jsonb_build_object('from', null, 'to', new.question) end));
  return null;
end $$;

create trigger decision_requests_log_change
  after insert or update of state on mandu.decision_requests
  for each row execute function mandu_private.log_decision_change();

-- 018의 정의에서 자동으로 닫힌 결정 요청의 기록을 작업에서 뺐다. 리뷰만 한 AI가 완료시키며 닫은 요청 때문에 다시 연 업무를 리뷰하지 못하는 일이 없게 한다.
-- 요청, 설명과 거두기는 책임자였던 AI만 하므로 전처럼 작업으로 센다.
create or replace function mandu_private.agent_worked_on(p_task_id bigint, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from mandu.task_changes c
    where c.task_id = p_task_id and c.changed_by = p_user
      -- 자동으로 닫힌 결정 요청의 기록에는 이 칸 하나만 있다. 업무를 옮긴 사람이 적히지만 그 사람이 업무를 고친 것은 아니다.
      and not c.changes ? 'decisionClosed'
      and not coalesce(
        case when c.changes ? 'step' then exists (
          select 1 from mandu.task_steps s
          where s.task_id = c.task_id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate')
        else c.changes #>> '{status,to}' = 'done' end, false)
  )
$$;

-- ---------------------------------------------------------------------------
-- 내부 도우미
-- ---------------------------------------------------------------------------

-- 그 AI의 요청에 답할 사람: 책임지는 사람이 이 프로젝트의 활성 구성원일 때만 그 사람이다. 아니면 null.
create function mandu_private.decision_answerer(p_project_id bigint, p_agent bigint) returns bigint
language sql stable
set search_path = ''
as $$
  select m.user_id
  from mandu.users a
  join mandu.memberships m on m.user_id = a.managed_by and m.project_id = p_project_id and m.state = 'active'
  where a.id = p_agent and a.kind = 'agent'
$$;

-- 앞뒤의 빈칸을 뺀 글. 비었거나 길면 거절한다.
create function mandu_private.decision_text(p_text text, p_max int) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := btrim(coalesce(p_text, ''), E' \t\r\n');
begin
  if v_text = '' then perform mandu_private.reject('decision.text_required'); end if;
  if length(v_text) > p_max then perform mandu_private.reject('decision.text_too_long'); end if;
  return v_text;
end $$;

-- 두 이름이 사람 눈에 같은지 견줄 때 쓰는 값. 글자의 다른 표기(자모를 풀어 쓴 한글, 전각)를 하나로 모으고, 폭이 없거나 보이지 않는 문자와 대소문자를 없앤다.
create function mandu_private.visible_name(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select btrim(regexp_replace(regexp_replace(lower(normalize(p_text, NFKC)),
    '[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\ufe00-\ufe0f\ufeff\u0001-\u0008\u000e-\u001f]', '', 'g'), '\s+', ' ', 'g'))
$$;

-- 요청 하나를 업무와 함께 잠그고 돌려준다. 없거나 그 프로젝트의 구성원이 아니면 같은 사유로 거절한다. 업무를 먼저 잠근 뒤 요청을 다시 읽는다.
create function mandu_private.lock_decision(p_request uuid, p_user bigint) returns mandu.decision_requests
language plpgsql volatile
set search_path = ''
as $$
declare
  v_request mandu.decision_requests;
  v_task mandu.tasks;
begin
  select k.* into v_task from mandu.tasks k
  where k.id = (select r.task_id from mandu.decision_requests r where r.public_id = p_request) for update;
  if not found or mandu_private.role_of(v_task.project_id, p_user) is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  select * into v_request from mandu.decision_requests r where r.public_id = p_request for update;
  if not found then perform mandu_private.deny(); end if;
  return v_request;
end $$;

-- 답변하려는 요청을 잠근다. 그 AI를 지금 책임지는 사람만 통과한다(AI 계정은 책임지는 사람이 될 수 없어 언제나 거절된다).
-- 읽은 버전이 다르면 충돌로 거절한다. 사용자가 보지 못한 설명이 붙은 요청에 답하지 않게 한다.
create function mandu_private.lock_decision_to_answer(p_request uuid, p_user bigint, p_expected_version bigint) returns mandu.decision_requests
language plpgsql volatile
set search_path = ''
as $$
declare
  v_request mandu.decision_requests := mandu_private.lock_decision(p_request, p_user);
begin
  -- 책임지는 사람을 바꾸는 명령과 동시에 오면 하나씩 처리한다.
  perform 1 from mandu.users a where a.id = v_request.requested_by and a.kind = 'agent' and a.managed_by = p_user for share;
  if not found then perform mandu_private.deny(); end if;
  if v_request.state not in ('open', 'clarify') then perform mandu_private.reject('decision.closed'); end if;
  if v_request.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The decision request changed since it was read';
  end if;
  return v_request;
end $$;

-- ---------------------------------------------------------------------------
-- AI가 하는 일: 올리기, 설명 덧붙이기, 거두기, 스스로 정한 것 기록하기
-- ---------------------------------------------------------------------------

-- 결정 요청을 올린다. AI마다 업무 하나에 열린 요청은 셋까지다.
--   p_fields  question, background, options([{name, impact, reversible}]), recommended(1부터), recommendReason, blocking
create function mandu.request_decision(p_task uuid, p_fields jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_options jsonb := '[]'::jsonb;
  v_option jsonb;
  v_recommended int;
  v_request uuid;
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

  insert into mandu.decision_requests (task_id, requested_by, question, background, options, recommended, recommend_reason, blocking)
  values (v_task.id, v_user, mandu_private.decision_text(p_fields ->> 'question', 300), mandu_private.decision_text(p_fields ->> 'background', 4000),
    v_options, v_recommended, mandu_private.decision_text(p_fields ->> 'recommendReason', 1000), (p_fields ->> 'blocking')::boolean)
  returning public_id into v_request;
  return v_request;
end $$;

-- 추가 설명을 요청받은 AI가 글을 덧붙이고 다시 답변을 청한다. 올린 AI만, 설명을 기다리는 동안에만 한다. 업무의 식별자를 돌려준다.
create function mandu.explain_decision(p_request uuid, p_text text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision(p_request, v_user);
  v_task mandu.tasks;
begin
  if v_request.requested_by <> v_user then perform mandu_private.deny(); end if;
  if v_request.state in ('decided', 'withdrawn', 'closed') then perform mandu_private.reject('decision.closed'); end if;
  if v_request.state <> 'clarify' then perform mandu_private.reject('decision.not_asked'); end if;
  select * into v_task from mandu.tasks k where k.id = v_request.task_id;
  if mandu_private.decision_answerer(v_task.project_id, v_user) is null then perform mandu_private.reject('decision.no_answerer'); end if;

  insert into mandu.decision_request_notes (request_id, kind, body, written_by)
  values (v_request.id, 'explain', mandu_private.decision_text(p_text, 4000), v_user);
  update mandu.decision_requests set state = 'open', asked_at = now(), version = version + 1 where id = v_request.id;
  return v_task.public_id;
end $$;

-- 올린 AI가 답이 오기 전에 자기 요청을 거둔다. 업무의 식별자를 돌려준다.
create function mandu.withdraw_decision(p_request uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision(p_request, v_user);
begin
  if v_request.requested_by <> v_user then perform mandu_private.deny(); end if;
  if v_request.state not in ('open', 'clarify') then perform mandu_private.reject('decision.closed'); end if;
  update mandu.decision_requests set state = 'withdrawn', closed_at = now(), version = version + 1 where id = v_request.id;
  return (select k.public_id from mandu.tasks k where k.id = v_request.task_id);
end $$;

-- AI가 스스로 정한 내용과 사유를 업무에 남긴다. 자기가 고칠 수 있는, 끝나지 않은 업무에만 남긴다. 업무마다 50건까지다.
create function mandu.record_agent_decision(p_task uuid, p_content text, p_reason text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_id uuid;
begin
  if v_role is distinct from 'agent' or not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  if (select count(*) from mandu.agent_decisions d where d.task_id = v_task.id) >= 50 then perform mandu_private.reject('decision.record_too_many'); end if;

  insert into mandu.agent_decisions (task_id, decided_by, content, reason)
  values (v_task.id, v_user, mandu_private.decision_text(p_content, 500), mandu_private.decision_text(p_reason, 1000))
  returning public_id into v_id;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (v_task.id, v_task.version, v_user, jsonb_build_object('agentDecision', jsonb_build_object('from', null, 'to', btrim(p_content, E' \t\r\n'))));
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 사람이 하는 일: 결정하기, 추가 설명 요청하기
-- ---------------------------------------------------------------------------

-- 선택지 하나(p_option, 1부터)나 직접 입력한 글(p_text)로 결정한다. 둘 가운데 하나만 준다. 의견(p_comment)은 비울 수 있다.
-- 추가 설명을 기다리는 동안에도 결정할 수 있다. 설명할 AI가 실행 중이 아니어도 사람의 결정이 막히지 않는다.
create function mandu.answer_decision(p_request uuid, p_expected_version bigint, p_option int, p_text text, p_comment text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision_to_answer(p_request, v_user, p_expected_version);
  v_comment text := nullif(btrim(coalesce(p_comment, ''), E' \t\r\n'), '');
begin
  if num_nonnulls(p_option, p_text) <> 1 or p_option not between 1 and jsonb_array_length(v_request.options) then
    perform mandu_private.reject('decision.answer_invalid');
  end if;
  if length(v_comment) > 2000 then perform mandu_private.reject('decision.text_too_long'); end if;
  update mandu.decision_requests set
    state = 'decided', answer_option = p_option,
    answer_text = case when p_option is null then mandu_private.decision_text(p_text, 2000) end,
    answer_comment = v_comment, decided_by = v_user, closed_at = now(), version = version + 1
  where id = v_request.id;
end $$;

-- 결정하기 전에 AI에게 설명을 더 청한다. 설명이 올 때까지 처리할 개수에서 빠진다.
create function mandu.clarify_decision(p_request uuid, p_expected_version bigint, p_text text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision_to_answer(p_request, v_user, p_expected_version);
  v_text text := btrim(coalesce(p_text, ''), E' \t\r\n');
begin
  if v_request.state <> 'open' then perform mandu_private.reject('decision.already_asked'); end if;
  if length(v_text) > 2000 then perform mandu_private.reject('decision.text_too_long'); end if;
  insert into mandu.decision_request_notes (request_id, kind, body, written_by) values (v_request.id, 'ask', v_text, v_user);
  update mandu.decision_requests set state = 'clarify', version = version + 1 where id = v_request.id;
end $$;

grant execute on function
  mandu.request_decision(uuid, jsonb),
  mandu.explain_decision(uuid, text),
  mandu.withdraw_decision(uuid),
  mandu.record_agent_decision(uuid, text, text),
  mandu.answer_decision(uuid, bigint, int, text, text),
  mandu.clarify_decision(uuid, bigint, text)
to mandu_app;
