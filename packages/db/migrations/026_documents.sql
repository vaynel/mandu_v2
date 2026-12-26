-- 026. 프로젝트 문서(작업 규칙, 결정 기록, 참고 문서)와 공통 규칙, 변경 요청
--
-- 1. 문서(mandu.documents)의 종류는 넷이다.
--      rule       작업 규칙. AI가 항상 지킬 기준. 업무 맥락에 전체 내용이 실린다.
--      decision   결정 기록. 프로젝트 전체에 적용할 결정. 업무 맥락에 최근 것부터 정한 양까지 실린다.
--      reference  참고 문서. AI에게는 제목만 실린다.
--      common     공통 규칙. 프로젝트가 아니라 사람에 속한다(owner_id). 그 사람이 책임지는 AI에게 모든 프로젝트에서 실린다.
-- 2. 누가 바꾸는가
--      프로젝트 문서: 소유자와 팀장. 팀원은 읽기만 한다. 공통 규칙: 본인만 읽고 바꾼다. 그 사람이 지금 책임지는 AI는 읽는다.
--      AI: 참고 문서만 직접 등록하고, 사람이 쓰거나 승인하지 않은 참고 문서만 직접 고친다. 나머지는 변경 요청으로 한다.
--      approved_by가 비어 있으면 AI가 승인 없이 쓴 내용이다. 참고 문서만 그럴 수 있다(제약).
-- 3. 변경 요청(mandu.document_requests)은 AI가 올리고 사람이 승인하거나 반려한다. 승인 전에는 문서가 바뀌지 않는다.
--    요청할 때 읽은 버전(base_version)과 지금 버전이 다르면 승인되지 않는다. 요청의 내용은 올린 뒤 바뀌지 않는다.
--    결정한 계정이 사람임은 외래 키도 확인한다.
-- 4. 바뀔 때마다 그때의 내용이 mandu.document_versions에 남는다(트리거). 폐지해도 이력은 남고, 이전 내용의 복원은 새 버전이 된다.
-- 5. 한도. 작업 규칙은 프로젝트마다 20건, 합계 8,000자. 공통 규칙은 사람마다 10건, 합계 4,000자. 결정 기록은 한 건에 제목과 내용을 더해 500자.
--    참고 문서는 한 건에 20,000자, 프로젝트마다 200건. 규칙 전체가 도구 결과 하나(25,000자)에 잘리지 않고 들어가는 크기로 정했다.
--    넘는 등록은 거절한다. 받은 뒤에 자르지 않는다.
-- 6. AI가 보낸 글의 보이지 않는 문자는 저장하기 전에 뺀다. 사람이 승인할 때 보지 못한 글이 AI에게 전달되지 않게 한다.
--    사람이 보낸 글에 있으면 거절한다(화면이 적는 동안 뺀다). 본 글과 저장되는 글이 언제나 같다. 결정 요청과 AI가 정한 사항의 글도 같은 방법으로 뺀다.
--
-- 잠금 순서: 문서의 범위(프로젝트나 사람마다 하나인 자문 잠금), 문서 행, 변경 요청 행, AI 계정 행(for share).
-- 결정 요청에 답하며 결정 기록을 등록할 때는 024의 순서(업무, 결정 요청, AI 계정) 뒤에 새 행을 넣기만 한다. 합계 한도가 없는 종류라 범위를 잠그지 않는다.
-- 문서를 잠근 채 업무나 결정 요청을 잠그는 함수를 만들지 않는다.

create table mandu.documents (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  kind text not null check (kind in ('rule', 'decision', 'reference', 'common')),
  project_id bigint references mandu.projects (id) on delete restrict,
  -- 공통 규칙의 주인. 사람 계정만 될 수 있다.
  owner_id bigint,
  owner_kind text generated always as (case when owner_id is not null then 'human' end) stored,
  title text not null check (length(title) between 1 and 120),
  body text not null check (length(body) between 1 and 20000),
  version bigint not null default 1 check (version >= 1),
  retired boolean not null default false,
  -- 아래는 지금 버전이 어떻게 생겼는지다. 버전마다 mandu.document_versions에 그대로 남는다.
  change text not null default 'create' check (change in ('create', 'edit', 'retire', 'restore')),
  restored_from bigint,
  reason text not null default '' check (length(reason) <= 1000),
  -- 지금 내용을 쓴 계정.
  written_by bigint not null references mandu.users (id) on delete restrict,
  -- 이 버전을 직접 쓰거나 승인한 사람. 비어 있으면 AI가 승인 없이 쓴 것이다.
  approved_by bigint,
  approved_by_kind text generated always as (case when approved_by is not null then 'human' end) stored,
  -- 변경 요청을 승인해 생긴 버전이면 그 요청을 올린 AI.
  requested_by bigint references mandu.users (id) on delete restrict,
  -- 결정 요청에 답하며 등록한 결정 기록이면 그 요청.
  decision_request_id bigint references mandu.decision_requests (id) on delete set null,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  constraint documents_owner_fkey foreign key (owner_id, owner_kind) references mandu.users (id, kind) on delete restrict,
  constraint documents_approver_fkey foreign key (approved_by, approved_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint documents_scope_check check (case when kind = 'common' then owner_id is not null and project_id is null else project_id is not null and owner_id is null end),
  constraint documents_approved_check check (kind = 'reference' or approved_by is not null),
  constraint documents_decision_length_check check (kind <> 'decision' or length(title) + length(body) <= 500)
);
create index documents_project_idx on mandu.documents (project_id, kind, changed_at desc) where project_id is not null;
create index documents_owner_idx on mandu.documents (owner_id) where owner_id is not null;
create index documents_written_by_idx on mandu.documents (written_by);
create index documents_approved_by_idx on mandu.documents (approved_by) where approved_by is not null;
create index documents_requested_by_idx on mandu.documents (requested_by) where requested_by is not null;
create index documents_decision_request_idx on mandu.documents (decision_request_id) where decision_request_id is not null;
alter table mandu.documents enable row level security;

create table mandu.document_versions (
  document_id bigint not null references mandu.documents (id) on delete cascade,
  version bigint not null,
  title text not null,
  body text not null,
  retired boolean not null,
  change text not null,
  restored_from bigint,
  reason text not null,
  written_by bigint not null references mandu.users (id) on delete restrict,
  approved_by bigint references mandu.users (id) on delete restrict,
  requested_by bigint references mandu.users (id) on delete restrict,
  -- 워커 주소로 온 변경이면 그 요청을 보낸 서버(021과 같은 방법).
  device_id bigint default nullif(current_setting('mandu.device_id', true), '')::bigint references mandu.agent_devices (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (document_id, version)
);
create index document_versions_written_by_idx on mandu.document_versions (written_by);
create index document_versions_approved_by_idx on mandu.document_versions (approved_by) where approved_by is not null;
create index document_versions_requested_by_idx on mandu.document_versions (requested_by) where requested_by is not null;
create index document_versions_device_id_idx on mandu.document_versions (device_id) where device_id is not null;
alter table mandu.document_versions enable row level security;

create table mandu.document_requests (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  action text not null check (action in ('create', 'edit', 'retire')),
  kind text not null check (kind in ('rule', 'decision', 'reference', 'common')),
  project_id bigint references mandu.projects (id) on delete restrict,
  -- 공통 규칙의 요청이면 올릴 때 그 AI를 책임지던 사람. 책임지는 사람이 바뀌면 이 요청은 누구의 처리할 것도 아니다.
  owner_id bigint,
  owner_kind text generated always as (case when owner_id is not null then 'human' end) stored,
  -- 고치거나 폐지할 문서. 새 문서의 요청이면 승인할 때 등록한 문서로 채운다.
  document_id bigint references mandu.documents (id) on delete cascade,
  -- 요청한 AI가 읽은 버전. 새 문서의 요청이면 비운다.
  base_version bigint,
  -- 바꿀 제목과 내용. 폐지 요청이면 비운다.
  title text check (length(title) between 1 and 120),
  body text check (length(body) between 1 and 20000),
  reason text not null check (length(reason) between 1 and 1000),
  requested_by bigint not null,
  requested_by_kind text generated always as ('agent'::text) stored,
  state text not null default 'open' check (state in ('open', 'approved', 'rejected', 'withdrawn')),
  decided_by bigint,
  decided_by_kind text generated always as (case when decided_by is not null then 'human' end) stored,
  decision_note text check (length(decision_note) between 1 and 1000),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint document_requests_owner_fkey foreign key (owner_id, owner_kind) references mandu.users (id, kind) on delete restrict,
  constraint document_requests_agent_fkey foreign key (requested_by, requested_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint document_requests_person_fkey foreign key (decided_by, decided_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint document_requests_scope_check check (case when kind = 'common' then owner_id is not null and project_id is null else project_id is not null and owner_id is null end),
  constraint document_requests_base_check check ((action = 'create') = (base_version is null) and (action = 'create' or document_id is not null)),
  constraint document_requests_content_check check (num_nonnulls(title, body) = case when action = 'retire' then 0 else 2 end),
  constraint document_requests_decided_check check ((state in ('approved', 'rejected')) = (decided_by is not null)),
  constraint document_requests_closed_check check ((state = 'open') = (closed_at is null))
);
-- 열린 요청은 전체의 일부다. 결정함의 개수는 화면을 옮길 때마다 세므로 열린 것만 담은 색인으로 찾는다.
create index document_requests_open_project_idx on mandu.document_requests (project_id) where state = 'open' and project_id is not null;
create index document_requests_open_owner_idx on mandu.document_requests (owner_id) where state = 'open' and owner_id is not null;
create index document_requests_project_idx on mandu.document_requests (project_id) where project_id is not null;
create index document_requests_owner_idx on mandu.document_requests (owner_id) where owner_id is not null;
create index document_requests_document_idx on mandu.document_requests (document_id) where document_id is not null;
create index document_requests_requested_by_idx on mandu.document_requests (requested_by, id);
create index document_requests_decided_by_idx on mandu.document_requests (decided_by) where decided_by is not null;
alter table mandu.document_requests enable row level security;

-- ---------------------------------------------------------------------------
-- 어느 경로로 바꾸든 지키는 규칙
-- ---------------------------------------------------------------------------

-- 문서의 종류와 범위는 바뀌지 않고, 내용이나 상태가 바뀌면 버전이 하나 오른다. 버전을 올리지 않고 고쳐 이력을 건너뛰지 못하게 한다.
create function mandu_private.guard_document() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.kind, new.project_id, new.owner_id, new.created_at) is distinct from (old.kind, old.project_id, old.owner_id, old.created_at)
     or (new.version is distinct from old.version and new.version is distinct from old.version + 1)
     or (new.version = old.version
       and (new.title, new.body, new.retired, new.change, new.reason, new.written_by, new.approved_by, new.requested_by)
         is distinct from (old.title, old.body, old.retired, old.change, old.reason, old.written_by, old.approved_by, old.requested_by)) then
    perform mandu_private.reject('document.version_invalid');
  end if;
  return new;
end $$;

create trigger documents_guard
  before update on mandu.documents
  for each row execute function mandu_private.guard_document();

create function mandu_private.log_document_version() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into mandu.document_versions (document_id, version, title, body, retired, change, restored_from, reason, written_by, approved_by, requested_by)
  values (new.id, new.version, new.title, new.body, new.retired, new.change, new.restored_from, new.reason, new.written_by, new.approved_by, new.requested_by);
  return null;
end $$;

create trigger documents_log_create
  after insert on mandu.documents
  for each row execute function mandu_private.log_document_version();
create trigger documents_log_change
  after update on mandu.documents
  for each row when (old.version is distinct from new.version)
  execute function mandu_private.log_document_version();

-- 사람이 본 내용과 다른 내용이 승인되지 않게, 요청의 내용은 올린 뒤 바꾸지 못하고 끝난 요청은 아무것도 바꾸지 못한다.
create function mandu_private.lock_document_request_content() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.state <> 'open'
     or (new.action, new.kind, new.project_id, new.owner_id, new.base_version, new.title, new.body, new.reason, new.requested_by)
        is distinct from (old.action, old.kind, old.project_id, old.owner_id, old.base_version, old.title, old.body, old.reason, old.requested_by)
     or (old.action <> 'create' and new.document_id is distinct from old.document_id) then
    perform mandu_private.reject('document.request_closed');
  end if;
  return new;
end $$;

create trigger document_requests_lock_content
  before update on mandu.document_requests
  for each row execute function mandu_private.lock_document_request_content();

-- ---------------------------------------------------------------------------
-- 내부 도우미
-- ---------------------------------------------------------------------------

-- 줄바꿈을 하나로 맞추고, 폭이 없거나 방향을 바꾸거나 화면에 보이지 않는 문자를 뺀다.
-- 그림 글자를 잇고 꾸미는 문자(200D, FE0F)는 그림 글자 바로 뒤에서만 남긴다(FE0F는 숫자를 네모에 넣는 20E3 앞에서도 남긴다).
-- 화면도 같은 목록으로 뺀다(apps/web/src/lib/visible.ts). 함께 고친다. 두 곳이 같은지 인수 시험이 문자마다 대조한다.
create function mandu_private.strip_hidden(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select regexp_replace(regexp_replace(coalesce(p_text, ''), E'\r\n?', E'\n', 'g'),
    '[\u0001-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]'
    || '|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\U0001F000-\U0001FAFF]\ufe0f?)\u200d'
    || '|(?<![\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299\U0001F000-\U0001FAFF])\ufe0f(?!\u20e3)', '', 'g')
$$;

-- 저장할 글. 보이지 않는 문자와 앞뒤의 빈칸을 뺀다.
create function mandu_private.visible_text(p_text text) returns text
language sql immutable
set search_path = ''
as $$ select btrim(mandu_private.strip_hidden(p_text), E' \t\n') $$;

-- 사람이 화면에서 보고 보낸 글에 보이지 않는 문자가 있으면 거절한다. 조용히 빼면 방향을 바꾸는 문자 때문에 본 글과 저장되는 글의 어순이 달라질 수 있다.
-- AI가 보낸 글은 저장하기 전에 빼고, 사람은 뺀 뒤의 글을 보고 승인한다.
create function mandu_private.require_visible(p_text text) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if mandu_private.strip_hidden(p_text) <> regexp_replace(coalesce(p_text, ''), E'\r\n?', E'\n', 'g') then perform mandu_private.reject('document.hidden_characters'); end if;
end $$;

-- 결정 요청의 질문, 배경, 선택지와 사유, 설명, AI가 정한 사항, 직접 입력한 답변의 글. 024의 정의에서 보이지 않는 문자를 함께 뺀다.
create or replace function mandu_private.decision_text(p_text text, p_max int) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := mandu_private.visible_text(p_text);
begin
  if v_text = '' then perform mandu_private.reject('decision.text_required'); end if;
  if length(v_text) > p_max then perform mandu_private.reject('decision.text_too_long'); end if;
  return v_text;
end $$;

create function mandu_private.document_title(p_text text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := btrim(regexp_replace(mandu_private.visible_text(p_text), '\s+', ' ', 'g'));
begin
  if v_text = '' then perform mandu_private.reject('document.title_required'); end if;
  if length(v_text) > 120 then perform mandu_private.reject('document.title_too_long'); end if;
  return v_text;
end $$;

create function mandu_private.document_body(p_text text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := mandu_private.visible_text(p_text);
begin
  if v_text = '' then perform mandu_private.reject('document.body_required'); end if;
  if length(v_text) > 20000 then perform mandu_private.reject('document.body_too_long'); end if;
  return v_text;
end $$;

create function mandu_private.document_reason(p_text text, p_required boolean) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := mandu_private.visible_text(p_text);
begin
  if v_text = '' and p_required then perform mandu_private.reject('document.reason_required'); end if;
  if length(v_text) > 1000 then perform mandu_private.reject('document.reason_too_long'); end if;
  return v_text;
end $$;

-- 규칙 전체의 합계 한도(글자 수). 화면이 남은 양을 보일 때도 이 값을 읽는다.
create function mandu_private.rules_limit(p_kind text) returns int
language sql immutable
set search_path = ''
as $$ select case p_kind when 'rule' then 8000 when 'common' then 4000 end $$;

-- 적용 중인 규칙의 합계(제목과 내용의 글자 수).
create function mandu_private.rules_used(p_kind text, p_project_id bigint, p_owner_id bigint, p_except bigint) returns int
language sql stable
set search_path = ''
as $$
  select coalesce(sum(length(d.title) + length(d.body)), 0)::int
  from mandu.documents d
  where d.kind = p_kind and not d.retired and d.id is distinct from p_except
    and case when p_kind = 'common' then d.owner_id = p_owner_id else d.project_id = p_project_id end
$$;

-- 이 제목과 내용을 담을 자리가 있는지. p_except는 고치거나 복원하는 문서다. 부르는 쪽이 범위를 먼저 잠근다.
create function mandu_private.require_document_room(p_kind text, p_project_id bigint, p_owner_id bigint, p_except bigint, p_title text, p_body text) returns void
language plpgsql stable
set search_path = ''
as $$
declare
  v_count int;
  v_max int := case p_kind when 'rule' then 20 when 'common' then 10 else 200 end;
begin
  if p_kind = 'decision' then
    if length(p_title) + length(p_body) > 500 then perform mandu_private.reject('document.decision_too_long'); end if;
    return;
  end if;
  select count(*) into v_count from mandu.documents d
  where d.kind = p_kind and not d.retired and d.id is distinct from p_except
    and case when p_kind = 'common' then d.owner_id = p_owner_id else d.project_id = p_project_id end;
  if v_count >= v_max then perform mandu_private.reject('document.too_many'); end if;
  if p_kind in ('rule', 'common')
     and mandu_private.rules_used(p_kind, p_project_id, p_owner_id, p_except) + length(p_title) + length(p_body) > mandu_private.rules_limit(p_kind) then
    perform mandu_private.reject(case p_kind when 'rule' then 'document.rules_too_long' else 'document.common_too_long' end);
  end if;
end $$;

-- 한 프로젝트의 문서, 한 사람의 공통 규칙을 바꾸는 일을 하나씩 처리한다. 합계 한도를 동시에 넘기지 못하게 한다.
create function mandu_private.lock_document_scope(p_project_id bigint, p_owner_id bigint) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    case when p_owner_id is not null then 'mandu.documents:person:' || p_owner_id else 'mandu.documents:project:' || p_project_id end, 0));
end $$;

-- 읽을 수 있는지. 프로젝트 문서는 활성 구성원, 공통 규칙은 본인과 그 사람이 지금 책임지는 AI다.
create function mandu_private.can_read_document(p_project_id bigint, p_owner_id bigint, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select case when p_owner_id is not null
    then p_owner_id = p_user or exists (select 1 from mandu.users a where a.id = p_user and a.kind = 'agent' and a.managed_by = p_owner_id)
    else mandu_private.role_of(p_project_id, p_user) is not null end
$$;

-- 직접 바꾸고 변경 요청을 결정할 수 있는지. AI 계정은 역할이 'agent'이고 공통 규칙의 주인이 될 수 없어 언제나 거짓이다.
create function mandu_private.can_manage_document(p_project_id bigint, p_owner_id bigint, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(case when p_owner_id is not null then p_owner_id = p_user
    else mandu_private.role_of(p_project_id, p_user) in ('owner', 'admin') end, false)
$$;

-- 문서를 범위와 함께 잠그고 돌려준다. 없거나 읽을 수 없으면 같은 사유로 거절한다. 보관한 프로젝트의 문서는 바꾸지 못한다.
create function mandu_private.lock_document(p_document uuid, p_user bigint) returns mandu.documents
language plpgsql volatile
set search_path = ''
as $$
declare
  v_document mandu.documents;
begin
  select * into v_document from mandu.documents d where d.public_id = p_document;
  if not found or not mandu_private.can_read_document(v_document.project_id, v_document.owner_id, p_user) then perform mandu_private.deny(); end if;
  perform mandu_private.lock_document_scope(v_document.project_id, v_document.owner_id);
  select * into v_document from mandu.documents d where d.public_id = p_document for update;
  if not found then perform mandu_private.deny(); end if;
  if v_document.project_id is not null then perform mandu_private.require_active_project(v_document.project_id); end if;
  return v_document;
end $$;

create function mandu_private.require_document_version(p_document mandu.documents, p_expected_version bigint) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_document.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The document changed since it was read';
  end if;
end $$;

-- 문서를 넣는다. 허용 여부를 확인하고 범위를 잠근 뒤에 부른다(결정 기록은 잠그지 않아도 된다).
create function mandu_private.insert_document(p_kind text, p_project_id bigint, p_owner_id bigint, p_title text, p_body text,
  p_reason text, p_written_by bigint, p_approved_by bigint, p_requested_by bigint, p_decision_request bigint) returns mandu.documents
language plpgsql volatile
set search_path = ''
as $$
declare
  v_document mandu.documents;
  v_title text := mandu_private.document_title(p_title);
  v_body text := mandu_private.document_body(p_body);
begin
  perform mandu_private.require_document_room(p_kind, p_project_id, p_owner_id, null, v_title, v_body);
  insert into mandu.documents (kind, project_id, owner_id, title, body, reason, written_by, approved_by, requested_by, decision_request_id)
  values (p_kind, p_project_id, p_owner_id, v_title, v_body, p_reason, p_written_by, p_approved_by, p_requested_by, p_decision_request)
  returning * into v_document;
  return v_document;
end $$;

-- 잠근 문서의 새 버전을 만든다. p_change가 retire이면 내용은 그대로 두고 폐지한다.
create function mandu_private.change_document(p_document mandu.documents, p_change text, p_title text, p_body text, p_restored_from bigint,
  p_reason text, p_written_by bigint, p_approved_by bigint, p_requested_by bigint) returns bigint
language plpgsql volatile
set search_path = ''
as $$
declare
  v_title text := case when p_change = 'retire' then p_document.title else mandu_private.document_title(p_title) end;
  v_body text := case when p_change = 'retire' then p_document.body else mandu_private.document_body(p_body) end;
begin
  if p_document.retired and p_change <> 'restore' then perform mandu_private.reject('document.retired'); end if;
  if p_change <> 'retire' then
    if not p_document.retired and v_title = p_document.title and v_body = p_document.body then perform mandu_private.reject('document.no_changes'); end if;
    perform mandu_private.require_document_room(p_document.kind, p_document.project_id, p_document.owner_id, p_document.id, v_title, v_body);
  end if;
  update mandu.documents set
    title = v_title, body = v_body, retired = p_change = 'retire', change = p_change, restored_from = p_restored_from, reason = p_reason,
    written_by = p_written_by, approved_by = p_approved_by, requested_by = p_requested_by, version = version + 1, changed_at = now()
  where id = p_document.id;
  return p_document.version + 1;
end $$;

-- ---------------------------------------------------------------------------
-- 등록과 수정: 사람은 바로 적용하고, AI는 참고 문서만
-- ---------------------------------------------------------------------------

-- 문서를 등록한다. 공통 규칙이면 p_project를 비운다. AI는 참고 문서만 등록할 수 있고 승인한 사람이 없는 것으로 남는다.
create function mandu.create_document(p_project uuid, p_kind text, p_title text, p_body text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_agent boolean := mandu_private.is_agent(v_user);
  v_project_id bigint;
  v_owner bigint;
begin
  if p_kind = 'common' then
    if v_agent or p_project is not null then perform mandu_private.deny(); end if;
    v_owner := v_user;
  else
    select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
    if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
    if p_kind is null or p_kind not in ('rule', 'decision', 'reference') then perform mandu_private.reject('document.kind_invalid'); end if;
    if not (mandu_private.can_manage_document(v_project_id, null, v_user) or (v_agent and p_kind = 'reference')) then perform mandu_private.deny(); end if;
    perform mandu_private.require_active_project(v_project_id);
  end if;
  if not v_agent then perform mandu_private.require_visible(p_title), mandu_private.require_visible(p_body); end if;
  perform mandu_private.lock_document_scope(v_project_id, v_owner);
  return (mandu_private.insert_document(p_kind, v_project_id, v_owner, p_title, p_body, '', v_user, case when not v_agent then v_user end, null, null)).public_id;
end $$;

-- 제목과 내용을 바꾼다. AI는 사람이 쓰거나 승인하지 않은 참고 문서만 직접 고친다. 나머지는 변경 요청으로 한다. 새 버전을 돌려준다.
create function mandu.update_document(p_document uuid, p_expected_version bigint, p_title text, p_body text, p_reason text) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_agent boolean := mandu_private.is_agent(v_user);
  v_document mandu.documents := mandu_private.lock_document(p_document, v_user);
begin
  if v_agent then
    if v_document.kind <> 'reference' or v_document.approved_by is not null then perform mandu_private.reject('document.request_required'); end if;
  elsif not mandu_private.can_manage_document(v_document.project_id, v_document.owner_id, v_user) then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_document_version(v_document, p_expected_version);
  if not v_agent then perform mandu_private.require_visible(p_title), mandu_private.require_visible(p_body), mandu_private.require_visible(p_reason); end if;
  return mandu_private.change_document(v_document, 'edit', p_title, p_body, null, mandu_private.document_reason(p_reason, false), v_user, case when not v_agent then v_user end, null);
end $$;

-- 폐지한다. AI에게 더 전달되지 않고 이력은 남는다. 사람만 한다.
create function mandu.retire_document(p_document uuid, p_expected_version bigint, p_reason text) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_document mandu.documents := mandu_private.lock_document(p_document, v_user);
begin
  if not mandu_private.can_manage_document(v_document.project_id, v_document.owner_id, v_user) then perform mandu_private.deny(); end if;
  perform mandu_private.require_document_version(v_document, p_expected_version);
  perform mandu_private.require_visible(p_reason);
  return mandu_private.change_document(v_document, 'retire', null, null, null, mandu_private.document_reason(p_reason, false), v_document.written_by, v_user, null);
end $$;

-- 이전 버전의 제목과 내용을 새 버전으로 되살린다. 폐지한 문서면 다시 적용된다. 사람만 한다.
create function mandu.restore_document(p_document uuid, p_expected_version bigint, p_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_document mandu.documents := mandu_private.lock_document(p_document, v_user);
  v_old mandu.document_versions;
begin
  if not mandu_private.can_manage_document(v_document.project_id, v_document.owner_id, v_user) then perform mandu_private.deny(); end if;
  perform mandu_private.require_document_version(v_document, p_expected_version);
  select * into v_old from mandu.document_versions v where v.document_id = v_document.id and v.version = p_version;
  if not found then perform mandu_private.reject('document.version_invalid'); end if;
  return mandu_private.change_document(v_document, 'restore', v_old.title, v_old.body, p_version, '', v_old.written_by, v_user, null);
end $$;

-- ---------------------------------------------------------------------------
-- 변경 요청: AI가 올리고 거둔다
-- ---------------------------------------------------------------------------

-- AI마다 프로젝트 하나에(공통 규칙은 따로) 열린 변경 요청은 다섯까지다. 지금 책임지는 사람의 것이 아닌 공통 규칙 요청은 세지 않는다.
create function mandu_private.require_request_room(p_agent bigint, p_project_id bigint, p_owner_id bigint) returns void
language plpgsql stable
set search_path = ''
as $$
begin
  if (select count(*) from mandu.document_requests r
      where r.requested_by = p_agent and r.state = 'open' and r.project_id is not distinct from p_project_id and r.owner_id is not distinct from p_owner_id) >= 5 then
    perform mandu_private.reject('document.request_too_many');
  end if;
end $$;

-- 새 문서를 요청한다. 공통 규칙이면 p_project를 비우고, 받는 사람은 지금 책임지는 사람으로만 정해진다. 참고 문서는 직접 등록하므로 받지 않는다.
create function mandu.request_new_document(p_project uuid, p_kind text, p_title text, p_body text, p_reason text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_owner bigint;
  v_title text;
  v_body text;
  v_request uuid;
begin
  if not mandu_private.is_agent(v_user) then perform mandu_private.deny(); end if;
  if p_kind = 'common' then
    if p_project is not null then perform mandu_private.deny(); end if;
    select a.managed_by into v_owner from mandu.users a where a.id = v_user;
  else
    select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
    if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
    perform mandu_private.require_active_project(v_project_id);
    if p_kind = 'reference' then perform mandu_private.reject('document.request_not_needed'); end if;
    if p_kind is null or p_kind not in ('rule', 'decision') then perform mandu_private.reject('document.kind_invalid'); end if;
  end if;
  perform mandu_private.lock_document_scope(v_project_id, v_owner);
  perform mandu_private.require_request_room(v_user, v_project_id, v_owner);
  v_title := mandu_private.document_title(p_title);
  v_body := mandu_private.document_body(p_body);
  perform mandu_private.require_document_room(p_kind, v_project_id, v_owner, null, v_title, v_body);
  insert into mandu.document_requests (action, kind, project_id, owner_id, title, body, reason, requested_by)
  values ('create', p_kind, v_project_id, v_owner, v_title, v_body, mandu_private.document_reason(p_reason, true), v_user)
  returning public_id into v_request;
  return v_request;
end $$;

-- 있는 문서의 변경(edit)이나 폐지(retire)를 요청한다. 변경에서 제목이나 내용을 비우면(null) 그 칸은 지금 것을 그대로 둔다.
create function mandu.request_document_change(p_document uuid, p_expected_version bigint, p_action text, p_title text, p_body text, p_reason text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_document mandu.documents := mandu_private.lock_document(p_document, v_user);
  v_title text;
  v_body text;
  v_request uuid;
begin
  if not mandu_private.is_agent(v_user) then perform mandu_private.deny(); end if;
  if p_action is null or p_action not in ('edit', 'retire') then perform mandu_private.reject('document.kind_invalid'); end if;
  if v_document.retired then perform mandu_private.reject('document.retired'); end if;
  perform mandu_private.require_document_version(v_document, p_expected_version);
  perform mandu_private.require_request_room(v_user, v_document.project_id, v_document.owner_id);
  if p_action = 'edit' then
    if v_document.kind = 'reference' and v_document.approved_by is null then perform mandu_private.reject('document.request_not_needed'); end if;
    v_title := mandu_private.document_title(coalesce(p_title, v_document.title));
    v_body := mandu_private.document_body(coalesce(p_body, v_document.body));
    if v_title = v_document.title and v_body = v_document.body then perform mandu_private.reject('document.no_changes'); end if;
    perform mandu_private.require_document_room(v_document.kind, v_document.project_id, v_document.owner_id, v_document.id, v_title, v_body);
  end if;
  insert into mandu.document_requests (action, kind, project_id, owner_id, document_id, base_version, title, body, reason, requested_by)
  values (p_action, v_document.kind, v_document.project_id, v_document.owner_id, v_document.id, v_document.version, v_title, v_body, mandu_private.document_reason(p_reason, true), v_user)
  returning public_id into v_request;
  return v_request;
end $$;

-- 변경 요청을 범위, 문서, 요청의 순서로 잠그고 돌려준다. 부르기 전에 볼 수 있는지 확인하지 않으므로 부르는 쪽이 바로 확인한다.
create function mandu_private.lock_document_request(p_request uuid) returns mandu.document_requests
language plpgsql volatile
set search_path = ''
as $$
declare
  v_request mandu.document_requests;
begin
  select * into v_request from mandu.document_requests r where r.public_id = p_request;
  if not found then perform mandu_private.deny(); end if;
  perform mandu_private.lock_document_scope(v_request.project_id, v_request.owner_id);
  perform 1 from mandu.documents d where d.id = v_request.document_id for update;
  select * into v_request from mandu.document_requests r where r.public_id = p_request for update;
  if not found then perform mandu_private.deny(); end if;
  return v_request;
end $$;

-- 올린 AI가 답이 오기 전에 자기 요청을 거둔다. 그 프로젝트의 구성원이 아니게 됐으면 없는 요청과 같다.
create function mandu.withdraw_document_request(p_request uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.document_requests := mandu_private.lock_document_request(p_request);
begin
  if v_request.requested_by <> v_user or not mandu_private.can_read_document(v_request.project_id, v_request.owner_id, v_user) then perform mandu_private.deny(); end if;
  if v_request.project_id is not null then perform mandu_private.require_active_project(v_request.project_id); end if;
  if v_request.state <> 'open' then perform mandu_private.reject('document.request_closed'); end if;
  update mandu.document_requests set state = 'withdrawn', closed_at = now() where id = v_request.id;
end $$;

-- 승인하거나 반려한다. 프로젝트 문서는 소유자와 팀장, 공통 규칙은 본인이며 그 AI를 지금도 책임질 때만이다. 반려에는 사유가 필요하다.
-- 승인하면 요청한 내용이 그대로 새 버전이 된다. 요청한 뒤 원문이 바뀌었으면 승인되지 않는다.
create function mandu.decide_document_request(p_request uuid, p_approve boolean, p_note text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.document_requests := mandu_private.lock_document_request(p_request);
  v_document mandu.documents;
  v_note text;
begin
  if not mandu_private.can_manage_document(v_request.project_id, v_request.owner_id, v_user) then perform mandu_private.deny(); end if;
  if v_request.owner_id is not null then
    -- 책임지는 사람을 바꾸는 명령과 동시에 오면 하나씩 처리한다.
    perform 1 from mandu.users a where a.id = v_request.requested_by and a.managed_by = v_user for share;
    if not found then perform mandu_private.deny(); end if;
  else
    perform mandu_private.require_active_project(v_request.project_id);
  end if;
  if p_approve is null then perform mandu_private.reject('document.kind_invalid'); end if;
  if v_request.state <> 'open' then perform mandu_private.reject('document.request_closed'); end if;
  perform mandu_private.require_visible(p_note);
  v_note := mandu_private.document_reason(p_note, not p_approve);

  if p_approve then
    if v_request.action = 'create' then
      v_document := mandu_private.insert_document(v_request.kind, v_request.project_id, v_request.owner_id, v_request.title, v_request.body,
        v_request.reason, v_request.requested_by, v_user, v_request.requested_by, null);
    else
      select * into v_document from mandu.documents d where d.id = v_request.document_id;
      if v_document.version is distinct from v_request.base_version then perform mandu_private.reject('document.request_stale'); end if;
      perform mandu_private.change_document(v_document, v_request.action, v_request.title, v_request.body, null, v_request.reason,
        case when v_request.action = 'retire' then v_document.written_by else v_request.requested_by end, v_user, v_request.requested_by);
    end if;
  end if;
  update mandu.document_requests set
    state = case when p_approve then 'approved' else 'rejected' end, document_id = coalesce(document_id, v_document.id),
    decided_by = v_user, decision_note = nullif(v_note, ''), closed_at = now()
  where id = v_request.id;
end $$;

-- ---------------------------------------------------------------------------
-- 결정 요청에 답하며 결정 기록으로 등록하기
-- ---------------------------------------------------------------------------

-- 024의 정의에 p_record를 더했다. p_record는 {title, body}이고 비우면 등록하지 않는다. 답한 사람이 소유자나 팀장이 아니면 답변까지 함께 거절한다.
-- 받는 값이 늘어 함수를 다시 만든다. 다섯 값으로 부르던 쪽은 그대로 된다.
drop function mandu.answer_decision(uuid, bigint, int, text, text);
create function mandu.answer_decision(p_request uuid, p_expected_version bigint, p_option int, p_text text, p_comment text, p_record jsonb default null) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_request mandu.decision_requests := mandu_private.lock_decision_to_answer(p_request, v_user, p_expected_version);
  v_comment text := nullif(mandu_private.visible_text(p_comment), '');
  v_project_id bigint;
begin
  if num_nonnulls(p_option, p_text) <> 1 or p_option not between 1 and jsonb_array_length(v_request.options) then
    perform mandu_private.reject('decision.answer_invalid');
  end if;
  if length(v_comment) > 2000 then perform mandu_private.reject('decision.text_too_long'); end if;
  if jsonb_typeof(p_record) = 'null' then p_record := null; end if;
  if p_record is not null then
    select k.project_id into v_project_id from mandu.tasks k where k.id = v_request.task_id;
    if not mandu_private.can_manage_document(v_project_id, null, v_user) then perform mandu_private.deny(); end if;
    -- 예전에 저장된 질문을 옮겨 적은 글처럼, 뺐을 때 사람이 본 것과 달라지는 글은 받지 않는다.
    perform mandu_private.require_visible(p_record ->> 'title'), mandu_private.require_visible(p_record ->> 'body');
  end if;
  update mandu.decision_requests set
    state = 'decided', answer_option = p_option,
    answer_text = case when p_option is null then mandu_private.decision_text(p_text, 2000) end,
    answer_comment = v_comment, decided_by = v_user, closed_at = now(), version = version + 1
  where id = v_request.id;
  if p_record is not null then
    perform mandu_private.insert_document('decision', v_project_id, null, p_record ->> 'title', p_record ->> 'body', '', v_user, v_user, null, v_request.id);
  end if;
end $$;

-- 024의 정의에서 이력에도 저장한 글과 같은 글을 남긴다. 받은 글을 그대로 남기면 보이지 않는 문자가 이력으로 들어간다.
create or replace function mandu.record_agent_decision(p_task uuid, p_content text, p_reason text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_content text;
  v_id uuid;
begin
  if v_role is distinct from 'agent' or not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  if (select count(*) from mandu.agent_decisions d where d.task_id = v_task.id) >= 50 then perform mandu_private.reject('decision.record_too_many'); end if;

  v_content := mandu_private.decision_text(p_content, 500);
  insert into mandu.agent_decisions (task_id, decided_by, content, reason)
  values (v_task.id, v_user, v_content, mandu_private.decision_text(p_reason, 1000))
  returning public_id into v_id;
  insert into mandu.task_changes (task_id, version, changed_by, changes)
  values (v_task.id, v_task.version, v_user, jsonb_build_object('agentDecision', jsonb_build_object('from', null, 'to', v_content)));
  return v_id;
end $$;

grant execute on function
  mandu.create_document(uuid, text, text, text),
  mandu.update_document(uuid, bigint, text, text, text),
  mandu.retire_document(uuid, bigint, text),
  mandu.restore_document(uuid, bigint, bigint),
  mandu.request_new_document(uuid, text, text, text, text),
  mandu.request_document_change(uuid, bigint, text, text, text, text),
  mandu.withdraw_document_request(uuid),
  mandu.decide_document_request(uuid, boolean, text),
  mandu.answer_decision(uuid, bigint, int, text, text, jsonb)
to mandu_app;
