-- 019. AI 팀원 전용 토큰, 워커 주소가 쓰는 조회, 읽기만 되는 AI의 브라우저 세션
--
-- 1. AI 팀원 토큰(mandu.agent_tokens). AI 팀원은 브라우저 쿠키 대신 이 토큰을 Authorization 헤더로 보내 워커 주소(/worker/v1)를 쓴다.
--    워커의 등록 인증서(mTLS)가 생기기 전까지의 임시 인증이다. 인증서가 생기면 이 표와 발급 명령은 없앤다.
--    - AI 계정에만 발급한다(외래 키가 계정의 종류를 함께 참조한다). 발급과 회수는 테이블을 소유한 마이그레이션 계정의 운영자 명령으로만 한다.
--    - 원문은 저장하지 않고 지문(SHA-256)만 둔다. 30일 뒤 끝나고, 14일 동안 쓰지 않아도 끝난다. 계정마다 살아 있는 토큰은 둘까지다.
-- 2. 요청이 들어온 길(mandu.channel). API는 워커 주소의 요청에만 'worker'를 건다.
--    AI 계정은 워커 주소가 아닌 길(브라우저 세션)로는 읽기 전용 트랜잭션에서만 DB 함수를 부를 수 있다.
--    AI의 브라우저 세션은 화면을 열어 확인하고 그림을 찍는 데만 쓰고, 쓰기는 토큰과 워커 주소로만 한다.
-- 3. 워커 주소가 쓰는 조회: 내 계정과 책임지는 사람, 쪽을 나눈 업무 목록, 내가 기다리는 것.
-- 4. 018의 리뷰가 남긴 것: AI 팀원이 승인할 수 없는 수정 요청(시작한 업무의 책임자 바꾸기)을 승인할 수 있다고 알리지 않고,
--    그 거절의 사유를 사람의 리뷰 필수 잠금과 구분하며, 프로젝트를 나갈 수 있는지를 서버가 알려 준다.

-- ---------------------------------------------------------------------------
-- AI 팀원 토큰
-- ---------------------------------------------------------------------------

-- 저장하는 값은 토큰의 SHA-256 지문이다.
--   토큰은 서버가 만든 256비트 무작위 값이라, 지문에서 원문을 찾으려면 2^256가지를 다 해 봐야 한다.
--   사람이 고른 비밀번호가 아니므로 느린 해시(bcrypt, argon2)나 소금이 필요 없고, 요청마다 한 번 계산하는 빠른 해시가 맞다.
--   세션은 API의 비밀값으로 만든 HMAC을 쓰지만(002), 토큰은 API의 비밀값을 모르는 운영자 명령(마이그레이션 계정)이 발급한다.
--   이 표에 행을 넣을 수 있는 계정은 테이블 소유자뿐이고, 그 계정은 어차피 모든 자료를 고칠 수 있으므로 HMAC으로 더 막는 것이 없다.
-- 지문으로 찾는 것은 고유 인덱스 조회다. 비교 시간이 값에 따라 달라도, 공격자는 원하는 지문이 나오는 토큰을 만들 수 없어 얻는 것이 없다.
create table mandu.agent_tokens (
  id bigint generated always as identity primary key,
  -- 목록과 회수에서 토큰을 가리키는 번호. 토큰의 값과 무관하다.
  public_id uuid not null default gen_random_uuid() unique,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  user_id bigint not null,
  -- 토큰의 주인이 AI 계정임을 아래 외래 키로 보장하려고 두는 칸. 직접 쓰지 않는다.
  user_kind text generated always as ('agent'::text) stored,
  -- 발급한 DB 계정과 운영자가 남긴 메모(어디에 쓰는 토큰인지).
  issued_by text not null default session_user,
  note text not null default '' check (length(note) <= 200),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- 마지막으로 쓴 때. 요청마다 쓰지 않도록 한 시간에 한 번만 갱신한다. 14일 동안 쓰지 않은 토큰은 끝난다.
  last_used_at timestamptz not null default now(),
  revoked_at timestamptz,
  -- 사람 계정에는 토큰을 만들 수 없다. 계정을 지우면 토큰도 함께 지운다.
  constraint agent_tokens_agent_fkey foreign key (user_id, user_kind) references mandu.users (id, kind) on delete cascade
);
create index agent_tokens_user_id_idx on mandu.agent_tokens (user_id);

-- 정책을 두지 않고 앱 계정에 테이블 권한도 주지 않는다. 앱 계정은 아래 mandu.find_agent_token으로만 읽는다.
alter table mandu.agent_tokens enable row level security;

-- 토큰의 지문으로 AI 계정을 찾는다. 사용자 범위가 생기기 전에 부르는 함수다(로그인 전 함수의 예외에 더한다).
-- 틀린 토큰, 끝난 토큰, 쓰지 않아 끝난 토큰, 회수한 토큰, 정지된 계정, 책임지는 사람이 없거나 정지된 계정은 모두 같은 빈 결과다.
-- 밖에서는 어느 경우인지 구분할 수 없다. 계정의 조건은 mandu_private.require_user와 같다.
create function mandu.find_agent_token(p_token_hash bytea)
returns table (user_id bigint, public_id uuid, display_name text)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token_id bigint;
  v_used timestamptz;
begin
  select t.id, t.last_used_at, u.id, u.public_id, u.display_name
  into v_token_id, v_used, user_id, public_id, display_name
  from mandu.agent_tokens t
  join mandu.users u on u.id = t.user_id
  where t.token_hash = p_token_hash
    and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
    and u.kind = 'agent' and u.disabled_at is null
    and exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null);
  if not found then return; end if;
  -- 요청마다 행을 고치지 않는다. 한 시간이 지났을 때만 갱신한다.
  if v_used < now() - interval '1 hour' then
    update mandu.agent_tokens t set last_used_at = now() where t.id = v_token_id and t.last_used_at < now() - interval '1 hour';
  end if;
  return next;
end $$;

grant execute on function mandu.find_agent_token(bytea) to mandu_app;

-- 운영자 명령이 부르는 함수. 앱 계정에는 실행 권한을 주지 않는다(테이블 권한도 없다). packages/db/src/tokens.ts가 마이그레이션 계정으로 부른다.

-- 계정 코드나 개발 서버에서 만든 이름(agent-session의 이름)으로 AI 계정을 찾는다. 없거나 사람 계정이면 오류다.
create function mandu_private.agent_account(p_account text) returns mandu.users
language plpgsql stable
set search_path = ''
as $$
declare
  v_user mandu.users;
  v_count int;
begin
  select count(*) into v_count from mandu.users u
  where u.kind = 'agent' and (u.public_id::text = p_account or (u.issuer = 'urn:mandu:dev-host:agent' and u.subject = p_account));
  if v_count <> 1 then raise exception 'No such AI teammate account'; end if;
  select u.* into v_user from mandu.users u
  where u.kind = 'agent' and (u.public_id::text = p_account or (u.issuer = 'urn:mandu:dev-host:agent' and u.subject = p_account));
  return v_user;
end $$;

-- 토큰을 발급한다. 원문은 받지 않고 지문만 받는다. 30일 뒤 끝난다. 살아 있는 토큰이 이미 둘이면 거절한다(교체할 때 겹치는 동안만 둘이다).
create function mandu_private.issue_agent_token(p_account text, p_token_hash bytea, p_note text)
returns table (token_id uuid, account_id uuid, display_name text, expires_at timestamptz)
language plpgsql volatile
set search_path = ''
as $$
declare
  v_user mandu.users := mandu_private.agent_account(p_account);
begin
  -- 같은 계정의 발급이 동시에 와도 한도를 넘지 않게 계정 행을 잠근다.
  perform 1 from mandu.users u where u.id = v_user.id for update;
  if v_user.disabled_at is not null then raise exception 'This account is disabled'; end if;
  if (
    select count(*) from mandu.agent_tokens t
    where t.user_id = v_user.id and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
  ) >= 2 then
    raise exception 'This account already has two live tokens; revoke one first';
  end if;
  return query
    insert into mandu.agent_tokens as t (token_hash, user_id, note, expires_at)
    values (p_token_hash, v_user.id, btrim(coalesce(p_note, '')), now() + interval '30 days')
    returning t.public_id, v_user.public_id, v_user.display_name, t.expires_at;
end $$;

-- 토큰을 회수한다. 토큰 번호를 주면 그 하나만, 비우면 그 계정의 살아 있는 토큰을 모두 끝낸다. 회수한 수를 돌려준다.
create function mandu_private.revoke_agent_tokens(p_account text, p_token uuid) returns int
language plpgsql volatile
set search_path = ''
as $$
declare
  v_user mandu.users := mandu_private.agent_account(p_account);
  v_count int;
begin
  update mandu.agent_tokens t set revoked_at = now()
  where t.user_id = v_user.id and t.revoked_at is null and (p_token is null or t.public_id = p_token);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- 요청이 들어온 길: AI의 브라우저 세션은 읽기만 한다
-- ---------------------------------------------------------------------------

-- 현재 요청의 사용자. 018의 조건에 하나를 더한다.
-- AI 계정은 워커 주소로 온 요청(mandu.channel = 'worker')이 아니면 읽기 전용 트랜잭션에서만 통과한다.
--   - 모든 DB 함수가 이 함수를 첫 줄에서 부르므로, 새 쓰기 함수나 새 경로가 생겨도 AI의 브라우저 세션으로는 쓸 수 없다.
--     함수를 지나지 않는 쓰기는 요청 번호 기록(mandu.operations) 하나이고, 이 파일의 끝에서 그 정책에 같은 조건을 건다.
--   - 읽기 전용 트랜잭션에서는 PostgreSQL이 쓰기를 거절한다. 그래서 "읽기 전용이 아니면 거절"만으로 쓰기가 모두 막힌다.
--   - 길을 걸지 않은 요청은 워커 주소가 아닌 것으로 본다(좁은 쪽이 기본).
-- 사람 계정은 그대로다.
create or replace function mandu_private.require_user() returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_user bigint;
  v_kind text;
begin
  select u.id, u.kind into v_user, v_kind
  from mandu.users u
  where u.id = mandu.current_user_id() and u.disabled_at is null
    and (u.kind = 'human' or exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null));
  if v_user is null then perform mandu_private.deny(); end if;
  if v_kind = 'agent'
     and coalesce(current_setting('mandu.channel', true), '') <> 'worker'
     and current_setting('transaction_read_only') <> 'on' then
    perform mandu_private.reject('session.read_only');
  end if;
  return v_user;
end $$;

-- ---------------------------------------------------------------------------
-- 워커 주소가 쓰는 조회
-- ---------------------------------------------------------------------------

-- 내 계정. AI 팀원이면 책임지는 사람의 이름을 함께 싣는다(행 보안으로는 그 사람의 행을 읽을 수 없다). 이름만 싣고 계정 코드는 싣지 않는다.
create function mandu.my_account() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (
    select jsonb_build_object(
      'id', u.public_id, 'displayName', u.display_name, 'kind', u.kind,
      'managedBy', (select jsonb_build_object('displayName', g.display_name) from mandu.users g where g.id = u.managed_by))
    from mandu.users u where u.id = v_user
  );
end $$;

-- 프로젝트의 업무를 쪽으로 나눠 준다. 구성원에게만 준다. 한 번에 많아야 50건이고 전체 건수를 함께 알린다.
--   p_mine    참이면 내가 책임자인 업무만(기본)
--   p_status  그 상태의 업무만. 비우면 취소한 업무를 뺀 전부
--   p_query   제목에 이 글이 든 업무만(대소문자를 가리지 않는다)
create function mandu.project_task_page(p_project uuid, p_mine boolean, p_status text, p_query text, p_limit int, p_offset int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_query text := nullif(lower(btrim(coalesce(p_query, ''))), '');
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  if p_status is not null and p_status not in ('todo', 'active', 'review', 'done', 'canceled') then perform mandu_private.reject('task.status_invalid'); end if;
  return (
    with found as materialized (
      select k from mandu.tasks k
      where k.project_id = v_project_id
        and (not coalesce(p_mine, true) or k.owner_id = v_user)
        and case when p_status is null then k.status <> 'canceled' else k.status = p_status end
        -- 값을 패턴으로 쓰지 않는다(%, _가 든 글도 그대로 찾는다).
        and (v_query is null or position(v_query in lower(k.title)) > 0)
    ), page as (
      select f.k from found f
      order by array_position(array['todo', 'active', 'review', 'done', 'canceled'], (f.k).status), (f.k).position, (f.k).id
      limit v_limit offset v_offset
    )
    select jsonb_build_object(
      'total', (select count(*) from found),
      'limit', v_limit,
      'offset', v_offset,
      'items', (
        select coalesce(jsonb_agg(mandu_private.task_card(g.k)
          order by array_position(array['todo', 'active', 'review', 'done', 'canceled'], (g.k).status), (g.k).position, (g.k).id), '[]'::jsonb)
        from page g))
  );
end $$;

-- 내가 기다리는 것. 내 결정함(mandu.my_decisions)이 주지 않는 것을 모은다.
--   submitted  내가 판단 단계로 넘겨 남의 판단을 기다리는 업무
--   answered   내가 올린 수정 요청 가운데 최근 7일에 승인되거나 반려된 것(결정한 사람과 남긴 글)
--   reviewed   내가 맡았거나 만든 업무의 판단 단계를 최근 7일에 남이 통과시키거나 되돌린 것
-- 내가 활성 구성원인, 보관하지 않은 프로젝트의 것만 준다. 묶음마다 많아야 p_limit(1에서 50)건이고 전체 건수를 함께 알린다.
create function mandu.my_waiting(p_limit int) returns jsonb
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
        'step', c.changes #> '{step,from}',
        'by', mandu_private.person(c.changed_by),
        'at', c.created_at) as item
      from mine
      join mandu.tasks k on k.project_id = mine.project_id and (k.owner_id = v_user or k.created_by = v_user)
      join mandu.task_changes c on c.task_id = k.id
      where c.created_at > now() - interval '7 days' and c.changed_by is distinct from v_user
        and c.changes ? 'step'
        and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate')
    )
    select jsonb_build_object(
      'submitted', jsonb_build_object('total', (select count(*) from submitted),
        'items', (select coalesce(jsonb_agg(q.item order by q.since, q.id), '[]'::jsonb) from (select * from submitted order by since, id limit v_limit) q)),
      'answered', jsonb_build_object('total', (select count(*) from answered),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from answered order by since desc, id desc limit v_limit) q)),
      'reviewed', jsonb_build_object('total', (select count(*) from reviewed),
        'items', (select coalesce(jsonb_agg(q.item order by q.since desc, q.id desc), '[]'::jsonb) from (select * from reviewed order by since desc, id desc limit v_limit) q)))
  );
end $$;

-- 이 프로젝트를 스스로 나갈 수 있는지. mandu.leave_project의 조건과 함께 고친다: 소유자와 AI 팀원은 나갈 수 없고 보관 중에는 나가지 못한다.
-- 화면은 이 값으로만 나가기 단추를 보인다.
create function mandu.can_leave_project(p_project uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects;
  v_role text;
begin
  select * into v_project from mandu.projects p where p.public_id = p_project;
  v_role := mandu_private.role_of(v_project.id, v_user);
  if v_project.id is null or v_role is null then perform mandu_private.deny(); end if;
  return v_role in ('admin', 'member') and v_project.state = 'active';
end $$;

grant execute on function
  mandu.my_account(),
  mandu.project_task_page(uuid, boolean, text, text, int, int),
  mandu.my_waiting(int),
  mandu.can_leave_project(uuid)
to mandu_app;

-- ---------------------------------------------------------------------------
-- 018의 리뷰가 남긴 것: AI 팀원이 승인할 수 없는 수정 요청
-- ---------------------------------------------------------------------------

-- AI 팀원이 승인해도 반영되지 않는 요청인지: 시작한 업무의 책임자를 다른 사람으로 바꾸자는 요청이다.
-- mandu.update_task의 'task.owner_by_person' 조건과 함께 고친다. 승인할 수 있다고 알린 요청이 승인에서 실패하지 않게 한다.
create function mandu_private.agent_cannot_apply(p_role text, p_task mandu.tasks, p_changes jsonb) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(p_role = 'agent' and p_task.status <> 'todo' and p_changes ? 'ownerId'
    and (p_changes ->> 'ownerId') is distinct from (select u.public_id::text from mandu.users u where u.id = p_task.owner_id), false)
$$;

-- 업무 수정. 018의 정의에서 AI 팀원의 책임자 잠금을 사람의 리뷰 필수 잠금보다 먼저 보고 사유를 따로 둔다('task.owner_by_person').
-- 그 밖의 조건은 그대로다.
create or replace function mandu.update_task(p_task uuid, p_expected_version bigint, p_changes jsonb) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_role text := mandu_private.role_of(v_task.project_id, v_user);
  v_new mandu.tasks := v_task;
  v_status text := p_changes ->> 'status';
  v_move text := p_changes ->> 'step';
  v_fields jsonb := case when jsonb_typeof(p_changes) = 'object' then p_changes - 'status' - 'step' else '{}'::jsonb end;
  v_step mandu.task_steps;
  v_block text;
  v_before mandu.tasks;
  v_previous double precision;
begin
  if v_role = 'viewer' then perform mandu_private.deny(); end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb then perform mandu_private.reject('task.no_changes'); end if;
  -- 항목을 고치거나 시작과 시작 취소를 하려면 고칠 수 있는 업무여야 한다.
  -- 단계만 넘기는 요청(step)은 아래에서 단계별 규칙으로 따로 확인한다.
  if (v_fields <> '{}'::jsonb or p_changes ? 'status') and not mandu_private.can_edit_task(v_role, v_task, v_user) then
    perform mandu_private.deny();
  end if;
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  -- 완료했거나 취소한 업무는 다시 열기 전에는 바꿀 수 없다.
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;

  if p_changes ? 'title' then
    v_new.title := btrim(coalesce(p_changes ->> 'title', ''));
    if length(v_new.title) not between 1 and 200 then perform mandu_private.reject('task.title_invalid'); end if;
  end if;
  if p_changes ? 'goal' then v_new.goal := coalesce(p_changes ->> 'goal', ''); end if;
  if p_changes ? 'criteria' then v_new.criteria := coalesce(p_changes ->> 'criteria', ''); end if;
  if p_changes ? 'result' then v_new.result := coalesce(p_changes ->> 'result', ''); end if;
  if length(v_new.goal) > 10000 or length(v_new.criteria) > 10000 or length(v_new.result) > 20000 then perform mandu_private.reject('task.text_too_long'); end if;
  if p_changes ? 'priority' then
    v_new.priority := p_changes ->> 'priority';
    if v_new.priority is null or v_new.priority not in ('urgent', 'high', 'normal', 'low') then perform mandu_private.reject('task.priority_invalid'); end if;
  end if;
  if p_changes ? 'ownerId' then
    v_new.owner_id := case when p_changes ->> 'ownerId' is null then null else mandu_private.task_owner(v_task.project_id, p_changes ->> 'ownerId') end;
    -- AI 팀원은 시작한 업무의 책임자를 바꿀 수 없다(일반 업무도). 리뷰로 넘어간 뒤 책임자에서 빠져 스스로 통과시키는 길을 막는다.
    -- 수정 요청의 승인도 이 함수를 지나므로 승인으로도 바꾸지 못한다. 사람의 리뷰 필수 잠금과 사유가 달라 코드를 따로 둔다.
    if v_new.owner_id is distinct from v_task.owner_id and v_task.status <> 'todo' and v_role = 'agent' then
      perform mandu_private.reject('task.owner_by_person');
    end if;
    -- 시작한 리뷰 필수 업무의 책임자는 소유자와 관리자만 바꾼다. 책임자를 바꿔 자기 리뷰를 통과시키는 길을 막는다.
    if v_new.owner_id is distinct from v_task.owner_id and v_task.review_required and v_task.status <> 'todo' and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.owner_locked');
    end if;
  end if;
  if p_changes ? 'start' then
    v_new.start_date := case when p_changes ->> 'start' is null then null else mandu_private.task_date(p_changes ->> 'start') end;
  end if;
  if p_changes ? 'due' then
    v_new.due_date := case when p_changes ->> 'due' is null then null else mandu_private.task_date(p_changes ->> 'due') end;
  end if;
  if v_new.start_date > v_new.due_date then perform mandu_private.reject('task.dates_out_of_order'); end if;
  if p_changes ? 'docsRequired' then v_new.docs_required := mandu_private.task_flag(p_changes, 'docsRequired', false); end if;
  if p_changes ? 'reviewRequired' then
    v_new.review_required := mandu_private.task_flag(p_changes, 'reviewRequired', false);
    -- 시작한 뒤에는 누구도 바꿀 수 없다. 흐름도가 달라져 이미 정한 리뷰를 건너뛰는 길이 된다.
    if v_new.review_required <> v_task.review_required and v_task.status <> 'todo' then
      perform mandu_private.reject('task.review_locked');
    end if;
    -- 시작 전에 리뷰 필수를 끄는 것은 소유자와 관리자만 한다. 리뷰를 받아야 하는 사람이 스스로 끌 수 없다.
    if v_task.review_required and not v_new.review_required and v_role not in ('owner', 'admin') then
      perform mandu_private.reject('task.review_off_by_admin');
    end if;
  end if;

  if v_status is not null and v_move is not null then perform mandu_private.reject('task.move_not_allowed'); end if;

  if v_status is not null and v_status <> v_task.status then
    -- status로는 시작과 시작 취소만 한다. 그 밖의 이동은 단계를 넘겨서 한다.
    if v_task.status = 'todo' and v_status = 'active' then
      if v_new.owner_id is null then perform mandu_private.reject('task.owner_required'); end if;
      v_new.step_position := 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = 1;
    elsif v_status = 'todo' and v_task.step_position = 1 then
      v_new.step_position := null;
      v_new.status := 'todo';
    else
      perform mandu_private.reject('task.move_not_allowed');
    end if;
  end if;

  if v_move is not null then
    if v_move not in ('next', 'back') or v_task.status not in ('active', 'review') then perform mandu_private.reject('task.move_not_allowed'); end if;
    -- 이 요청으로 바꾸려는 값이 아니라 지금 저장된 책임자를 기준으로 판단한다.
    v_block := mandu_private.move_block(v_role, v_task, v_user);
    if v_block = 'forbidden' then perform mandu_private.deny(); end if;
    if v_block is not null then perform mandu_private.reject(v_block); end if;
    select * into v_step from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position;

    if v_move = 'back' then
      if v_step.shape <> 'gate' or v_step.back_to is null then perform mandu_private.reject('task.move_not_allowed'); end if;
      v_new.step_position := v_step.back_to;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_step.back_to;
    elsif exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_task.step_position + 1) then
      v_new.step_position := v_task.step_position + 1;
      select s.stage into v_new.status from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position;
      -- 판단 단계로 넘긴 사람을 남긴다. 리뷰를 요청한 사람이 그 리뷰를 통과시킬 수 없게 한다.
      if exists (select 1 from mandu.task_steps s where s.task_id = v_task.id and s.position = v_new.step_position and s.shape = 'gate') then
        -- 리뷰하는 사람이 무엇을 봐야 하는지 알 수 있게, 작업 결과를 적어야 판단 단계로 넘길 수 있다.
        if btrim(v_new.result) = '' then perform mandu_private.reject('task.result_required'); end if;
        v_new.submitted_by := v_user;
      end if;
    else
      -- 마지막 단계를 넘기면 완료다.
      if exists (
        select 1 from mandu.tasks c
        where c.project_id = v_task.project_id and c.parent_id = v_task.id and c.required and c.status not in ('done', 'canceled')
      ) then
        perform mandu_private.reject('task.subtasks_open');
      end if;
      v_new.status := 'done';
      v_new.closed_at := now();
    end if;
  end if;

  if v_new.status <> v_task.status then v_new.position := mandu_private.last_position(v_task.project_id, v_new.status); end if;

  if p_changes ? 'before' then
    if p_changes ->> 'before' is null then
      v_new.position := coalesce((
        select max(k.position) from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id
      ), 0) + 1024;
    else
      select * into v_before from mandu.tasks k
      where k.public_id::text = p_changes ->> 'before' and k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id;
      if v_before.id is null then perform mandu_private.reject('task.before_not_found'); end if;
      select max(k.position) into v_previous from mandu.tasks k
      where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      -- 두 자리 사이가 너무 좁아졌으면 그 열의 자리 값을 다시 넓게 매긴 뒤 계산한다.
      if v_previous is not null and v_before.position - v_previous < 0.001 then
        perform mandu_private.renumber_column(v_task.project_id, v_new.status, v_task.id);
        select k.position into v_before.position from mandu.tasks k where k.id = v_before.id;
        select max(k.position) into v_previous from mandu.tasks k
        where k.project_id = v_task.project_id and k.status = v_new.status and k.id <> v_task.id and k.position < v_before.position;
      end if;
      v_new.position := case when v_previous is null then v_before.position - 1024 else (v_previous + v_before.position) / 2 end;
    end if;
  end if;

  -- 바뀌는 것이 없으면 저장하지 않는다. 버전만 올려 다른 사람의 저장을 막는 일이 없게 한다.
  if v_new is not distinct from v_task and not (p_changes ? 'before') then perform mandu_private.reject('task.no_changes'); end if;

  if v_new.goal <> v_task.goal or v_new.criteria <> v_task.criteria then
    v_new.revision := v_task.revision + 1;
    insert into mandu.task_revisions (project_id, task_id, revision, goal, criteria, created_by)
    values (v_task.project_id, v_task.id, v_new.revision, v_new.goal, v_new.criteria, v_user);
  end if;

  update mandu.tasks set
    title = v_new.title, goal = v_new.goal, criteria = v_new.criteria, result = v_new.result, revision = v_new.revision,
    owner_id = v_new.owner_id, priority = v_new.priority, start_date = v_new.start_date, due_date = v_new.due_date,
    review_required = v_new.review_required, docs_required = v_new.docs_required,
    status = v_new.status, position = v_new.position, step_position = v_new.step_position, closed_at = v_new.closed_at,
    submitted_by = v_new.submitted_by,
    version = version + 1, updated_at = now()
  where id = v_task.id;
  -- 시작 전에 리뷰 필수 여부가 바뀌면 흐름도를 그에 맞게 다시 만든다.
  if v_new.review_required <> v_task.review_required then
    perform mandu_private.set_default_steps(v_task.id, v_task.project_id, v_new.review_required);
  end if;
  return v_task.version + 1;
end $$;

-- 업무 상세. 018의 정의에서 수정 요청의 canDecide에 AI 팀원이 승인할 수 없는 요청을 빼는 조건 하나만 더했다.
create or replace function mandu.task_detail(p_task uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  return mandu_private.task_card(v_task) || jsonb_build_object(
    'projectId', (select p.public_id from mandu.projects p where p.id = v_task.project_id),
    'goal', v_task.goal,
    'criteria', v_task.criteria,
    'result', v_task.result,
    'statusReason', v_task.status_reason,
    'createdBy', mandu_private.person(v_task.created_by),
    'createdAt', v_task.created_at,
    'updatedAt', v_task.updated_at,
    'parent', (select jsonb_build_object('id', p.public_id, 'title', p.title) from mandu.tasks p where p.id = v_task.parent_id),
    'children', (
      select coalesce(jsonb_agg(mandu_private.task_card(c) order by c.created_at, c.id), '[]'::jsonb)
      from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id
    ),
    'predecessors', (
      select coalesce(jsonb_agg(jsonb_build_object('id', b.public_id, 'title', b.title, 'status', b.status) order by d.created_at, b.id), '[]'::jsonb)
      from mandu.task_dependencies d join mandu.tasks b on b.id = d.predecessor_id where d.task_id = v_task.id
    ),
    'successors', (
      select coalesce(jsonb_agg(jsonb_build_object('id', a.public_id, 'title', a.title, 'status', a.status) order by d.created_at, a.id), '[]'::jsonb)
      from mandu.task_dependencies d join mandu.tasks a on a.id = d.task_id where d.predecessor_id = v_task.id
    ),
    'hold', case when v_task.held_at is null then null else jsonb_build_object(
      'reason', v_task.hold_reason, 'at', v_task.held_at,
      'by', (select u.display_name from mandu.users u where u.id = v_task.held_by),
      'byKind', (select u.kind from mandu.users u where u.id = v_task.held_by)) end,
    -- 수정 이력. 최근 것부터 100건.
    'history', (
      select coalesce(jsonb_agg(h.item order by h.id desc), '[]'::jsonb) from (
        select c.id, jsonb_build_object(
          'version', c.version, 'at', c.created_at, 'changes', c.changes,
          'by', (select u.display_name from mandu.users u where u.id = c.changed_by),
          'byKind', (select u.kind from mandu.users u where u.id = c.changed_by),
          'requestedBy', (select u.display_name from mandu.users u where u.id = c.requested_by),
          'requestedByKind', (select u.kind from mandu.users u where u.id = c.requested_by)) as item
        from mandu.task_changes c where c.task_id = v_task.id order by c.id desc limit 100
      ) h
    ),
    -- 수정 요청. 열려 있는 것이 먼저, 그다음 최근 것부터 30건.
    'changeRequests', (
      select coalesce(jsonb_agg(q.item order by q.open desc, q.id desc), '[]'::jsonb) from (
        select r.id, r.state = 'open' as open, jsonb_build_object(
          'id', r.public_id, 'state', r.state, 'note', r.note, 'changes', r.changes, 'createdAt', r.created_at,
          'ownerName', (select u.display_name from mandu.users u where u.public_id::text = r.changes ->> 'ownerId'),
          'ownerKind', (select u.kind from mandu.users u where u.public_id::text = r.changes ->> 'ownerId'),
          'requestedBy', mandu_private.person(r.requested_by),
          'decidedBy', (select u.display_name from mandu.users u where u.id = r.decided_by),
          'decidedByKind', (select u.kind from mandu.users u where u.id = r.decided_by),
          'decisionNote', r.decision_note, 'decidedAt', r.decided_at,
          'canDecide', r.state = 'open' and r.requested_by <> v_user and v_task.status not in ('done', 'canceled')
            and mandu_private.can_edit_task(v_role, v_task, v_user)
            and not mandu_private.agent_cannot_apply(v_role, v_task, r.changes)
            and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
          -- mandu.decide_task_change의 반려 조건과 함께 고친다.
          'canReject', r.state = 'open' and r.requested_by <> v_user and v_task.status not in ('done', 'canceled')
            and v_role <> 'agent' and mandu_private.can_edit_task(v_role, v_task, v_user)
            and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
          'canCancel', r.state = 'open' and r.requested_by = v_user) as item
        from mandu.task_change_requests r where r.task_id = v_task.id
        order by (r.state = 'open') desc, r.id desc limit 30
      ) q
    ),
    -- 고칠 수 없는 구성원은 수정을 요청할 수 있다.
    'canRequest', v_task.status not in ('done', 'canceled') and not mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    -- 작업 결과에 붙인 화면 그림. 올린 순서대로.
    'files', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.public_id, 'name', f.name, 'contentType', f.content_type, 'size', f.size, 'createdAt', f.created_at,
        'uploadedBy', (select u.display_name from mandu.users u where u.id = f.uploaded_by),
        'uploadedByKind', (select u.kind from mandu.users u where u.id = f.uploaded_by),
        'canRemove', v_task.status not in ('done', 'canceled')
          and (f.uploaded_by = v_user or mandu_private.can_edit_task(v_role, v_task, v_user))
          and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
      ) order by f.id), '[]'::jsonb)
      from mandu.task_files f where f.task_id = v_task.id
    ),
    'canAttach', v_task.status not in ('done', 'canceled') and mandu_private.can_edit_task(v_role, v_task, v_user)
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active'),
    'canManage', v_role in ('owner', 'admin')
      and exists (select 1 from mandu.projects p where p.id = v_task.project_id and p.state = 'active')
  );
end $$;

-- 내 결정함. 018의 정의에서 승인할 수 있는 요청 묶음에 같은 조건 하나만 더했다. 개수(mandu.my_decision_count)도 이 함수를 부른다.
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
$$;

-- ---------------------------------------------------------------------------
-- 요청 번호 기록(mandu.operations)에도 같은 길의 조건을 건다
-- ---------------------------------------------------------------------------

-- 앱 계정이 DB 함수를 지나지 않고 직접 쓰는 표는 mandu.operations 하나다(003). require_user의 확인이 닿지 않는 곳이라 정책에 같은 조건을 둔다.
-- AI 계정은 워커 주소로 온 요청에서만 요청 번호를 남길 수 있다. 사람 계정은 그대로다.
-- 정책은 앱 계정의 권한으로 평가되고 앱 계정은 남의 계정 행을 읽지 못하므로, 계정의 종류는 테이블 소유자 권한의 함수로 읽는다.
create function mandu_private.may_write_here() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(current_setting('mandu.channel', true), '') = 'worker'
    or not exists (select 1 from mandu.users u where u.id = mandu.current_user_id() and u.kind = 'agent')
$$;
revoke all on function mandu_private.may_write_here() from public;
grant execute on function mandu_private.may_write_here() to mandu_app;

drop policy operations_insert_own on mandu.operations;
create policy operations_insert_own on mandu.operations
  for insert to mandu_app
  with check (user_id = (select mandu.current_user_id()) and (select mandu_private.may_write_here()));
