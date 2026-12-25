-- 021. AI 팀원이 붙은 서버, 일회용 등록 코드, 이력에 남기는 서버
--
-- 1. 서버(mandu.agent_devices). "이 OS 계정에서 이 AI로 접속하는 설치 하나"다. AI 계정 하나에 서버가 여럿일 수 있다.
--    토큰은 서버에 묶인다(mandu.agent_tokens.device_id). 서버를 끊으면 그 서버의 토큰만 끝나고 다른 서버는 그대로다.
-- 2. 일회용 등록 코드(mandu.agent_enrollments). 책임지는 사람이 만들고, 새 서버의 `mandu enroll`이 그 코드로 서버 행과 토큰을 얻는다.
--    코드의 원문은 저장하지 않고 지문(SHA-256)만 둔다. 10분 뒤 끝나고 한 번만 쓸 수 있다.
--    토큰은 새 서버가 만들고 지문만 보낸다. 등록할 때 토큰의 원문은 통신에 실리지 않는다.
-- 3. 이력에 서버를 남긴다(mandu.task_changes.device_id, mandu.operations.device_id). 화면에 보이는 것은 뒤의 일이다.
-- 4. 이미 있는 토큰은 이름이 dev-host인 서버 행에 붙인다. 토큰의 값과 지문은 그대로라 쓰던 토큰이 끊기지 않는다.
--
-- 이 방식(서버별 토큰과 원격 등록)이 1단계의 정식 방식이다. 019가 "임시"라고 적은 토큰 인증을 대신할 인증서(mTLS)는 두지 않는다.
-- 책임지는 사람이 둘 이상이 되거나, 워커 주소가 사설망 밖으로 열리거나, 자동 실행을 시작하면 서버 행에 공개 키를 더해 키 소유 증명으로 올린다(2단계).

-- ---------------------------------------------------------------------------
-- 서버
-- ---------------------------------------------------------------------------

create table mandu.agent_devices (
  id bigint generated always as identity primary key,
  -- 화면과 명령에서 서버를 가리키는 번호.
  public_id uuid not null default gen_random_uuid() unique,
  user_id bigint not null,
  -- 서버의 주인이 AI 계정임을 아래 외래 키로 보장하려고 두는 칸. 직접 쓰지 않는다(019의 토큰 표와 같은 방식).
  user_kind text generated always as ('agent'::text) stored,
  -- 사람이 정한 서버 이름. 앞뒤 공백이 없는 1자에서 40자이고 제어 문자가 없다.
  name text not null check (name = btrim(name) and length(name) between 1 and 40 and name !~ '[[:cntrl:]]'),
  -- 명령이 알려 준 호스트 이름과 명령의 버전. 서버가 스스로 말한 값이라 보여 주는 데만 쓰고 믿지 않는다.
  reported_host text not null default '' check (length(reported_host) <= 100 and reported_host !~ '[[:cntrl:]]'),
  client_version text not null default '' check (length(client_version) <= 40 and client_version ~ '^[0-9A-Za-z.+-]*$'),
  -- 등록 코드를 만든 사람. 운영자 명령으로 만든 행은 비운다.
  enrolled_by bigint references mandu.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- 마지막으로 쓴 때. 토큰과 함께 한 시간에 한 번만 갱신한다.
  last_seen_at timestamptz not null default now(),
  -- 끊은 때와 끊은 사람. 운영자 명령이나 책임지는 사람의 변경으로 끊겼으면 사람은 비운다. 끊은 서버는 되살리지 않고 새로 붙인다.
  disconnected_at timestamptz,
  disconnected_by bigint references mandu.users (id) on delete set null,
  constraint agent_devices_agent_fkey foreign key (user_id, user_kind) references mandu.users (id, kind) on delete cascade
);
-- 끊지 않은 서버끼리는 한 AI 안에서 이름이 겹치지 않는다(대소문자를 가리지 않는다). 그 AI의 서버를 찾는 조회도 이 인덱스를 쓴다.
create unique index agent_devices_live_name_key on mandu.agent_devices (user_id, lower(name)) where disconnected_at is null;
create index agent_devices_user_id_idx on mandu.agent_devices (user_id);
create index agent_devices_enrolled_by_idx on mandu.agent_devices (enrolled_by) where enrolled_by is not null;
create index agent_devices_disconnected_by_idx on mandu.agent_devices (disconnected_by) where disconnected_by is not null;

-- 정책을 두지 않고 앱 계정에 테이블 권한도 주지 않는다. 앱 계정은 아래 함수로만 닿는다.
alter table mandu.agent_devices enable row level security;

-- ---------------------------------------------------------------------------
-- 토큰을 서버에 묶는다. 이미 있는 토큰은 dev-host 서버로 옮긴다
-- ---------------------------------------------------------------------------

alter table mandu.agent_tokens
  add column device_id bigint references mandu.agent_devices (id) on delete cascade,
  -- 처음 쓴 때. 비어 있으면 아직 한 번도 쓰지 않은 토큰이다. 그런 토큰을 처음 쓰는 순간 그 서버의 다른 토큰이 모두 끝난다.
  add column first_used_at timestamptz;

-- 토큰이 있는 AI 계정마다 서버 행을 하나 만든다. 살아 있는 토큰이 하나도 없는 계정의 서버는 끊은 상태로 둔다.
insert into mandu.agent_devices (user_id, name, enrolled_by, created_at, last_seen_at, disconnected_at)
select u.id, 'dev-host', u.managed_by, min(t.created_at), max(t.last_used_at),
       case when bool_or(t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days') then null else now() end
from mandu.agent_tokens t
join mandu.users u on u.id = t.user_id
group by u.id, u.managed_by;

-- 지금까지의 토큰은 모두 이미 쓰던 토큰으로 본다. 처음 쓸 때의 회수가 걸리지 않는다.
update mandu.agent_tokens t
set device_id = d.id, first_used_at = t.created_at
from mandu.agent_devices d
where d.user_id = t.user_id;

alter table mandu.agent_tokens alter column device_id set not null;
create index agent_tokens_device_id_idx on mandu.agent_tokens (device_id);

-- ---------------------------------------------------------------------------
-- 일회용 등록 코드
-- ---------------------------------------------------------------------------

create table mandu.agent_enrollments (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  -- 코드의 SHA-256 지문. 코드는 256비트 무작위 값이라 토큰과 같은 이유로 빠른 해시가 맞다(019). 원문은 저장하지 않는다.
  code_hash bytea not null unique check (octet_length(code_hash) = 32),
  -- 붙일 AI 계정. 만들 때 고정한다. 쓰는 쪽은 계정을 고르지 못한다.
  user_id bigint not null,
  user_kind text generated always as ('agent'::text) stored,
  -- 코드를 만든 사람. 쓸 때 이 사람이 여전히 그 AI를 책임지는지 다시 확인한다.
  -- 운영자 명령으로 만든 코드는 그때 책임지는 사람을 적고 by_operator를 켠다.
  created_by bigint not null references mandu.users (id) on delete cascade,
  by_operator boolean not null default false,
  device_name text not null check (device_name = btrim(device_name) and length(device_name) between 1 and 40 and device_name !~ '[[:cntrl:]]'),
  -- 다시 붙이기면 대상 서버, 새 서버면 쓴 뒤에 생긴 서버.
  device_id bigint references mandu.agent_devices (id) on delete cascade,
  -- 이 코드로 넣은 토큰. 응답을 잃고 같은 요청을 다시 보냈는지 알아보는 데 쓴다.
  token_id bigint references mandu.agent_tokens (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  canceled_at timestamptz,
  constraint agent_enrollments_agent_fkey foreign key (user_id, user_kind) references mandu.users (id, kind) on delete cascade
);
create index agent_enrollments_user_id_idx on mandu.agent_enrollments (user_id);
create index agent_enrollments_created_by_idx on mandu.agent_enrollments (created_by);
create index agent_enrollments_device_id_idx on mandu.agent_enrollments (device_id) where device_id is not null;
create index agent_enrollments_token_id_idx on mandu.agent_enrollments (token_id) where token_id is not null;

alter table mandu.agent_enrollments enable row level security;

-- ---------------------------------------------------------------------------
-- 이력에 서버를 남긴다
-- ---------------------------------------------------------------------------

-- API는 토큰으로 찾은 서버의 내부 번호를 mandu.device_id에 건다(withScope). 요청에서 온 값이 아니다. 브라우저 세션의 요청에는 빈 값을 건다.
-- 이력을 넣는 트리거(011, 012, 013)는 칸을 적어 넣으므로 고치지 않아도 기본값이 채운다. 011이 mandu.change_requested_by를 같은 방식으로 읽는다.
-- 칸을 먼저 더하고 기본값을 따로 건다. 이미 있는 행은 비워 둔다.
alter table mandu.task_changes add column device_id bigint references mandu.agent_devices (id) on delete set null;
alter table mandu.task_changes alter column device_id set default nullif(current_setting('mandu.device_id', true), '')::bigint;
create index task_changes_device_id_idx on mandu.task_changes (device_id) where device_id is not null;

alter table mandu.operations add column device_id bigint references mandu.agent_devices (id) on delete set null;
alter table mandu.operations alter column device_id set default nullif(current_setting('mandu.device_id', true), '')::bigint;
create index operations_device_id_idx on mandu.operations (device_id) where device_id is not null;

-- ---------------------------------------------------------------------------
-- 토큰으로 계정과 서버를 찾는다
-- ---------------------------------------------------------------------------

-- 019의 함수에 서버의 조건과 돌려주는 칸을 더했다. 돌려주는 칸이 달라져 지우고 다시 만든다(같은 트랜잭션 안이라 빈 틈이 없다).
--   - 서버가 끊겼으면 틀린 토큰과 같은 빈 결과다.
--   - 한 번도 쓰지 않은 토큰이면 처음 쓴 때를 적고 그 서버의 다른 토큰을 모두 회수한다. 새 토큰으로 넘어간 뒤에는 옛 토큰이 남지 않는다.
--   - 마지막으로 쓴 때는 토큰과 서버에 함께, 한 시간에 한 번만 적는다.
-- 사용자 범위가 생기기 전에 부르는 함수다(로그인 전 함수의 예외).
drop function mandu.find_agent_token(bytea);
create function mandu.find_agent_token(p_token_hash bytea)
returns table (user_id bigint, public_id uuid, display_name text, device_id bigint, device_public_id uuid, device_name text, token_expires_at timestamptz)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token_id bigint;
  v_device_id bigint;
  v_used timestamptz;
  v_first timestamptz;
begin
  select t.id, t.last_used_at, t.first_used_at, t.expires_at, u.id, u.public_id, u.display_name, d.id, d.public_id, d.name
  into v_token_id, v_used, v_first, token_expires_at, user_id, public_id, display_name, v_device_id, device_public_id, device_name
  from mandu.agent_tokens t
  join mandu.agent_devices d on d.id = t.device_id
  join mandu.users u on u.id = t.user_id
  where t.token_hash = p_token_hash
    and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
    and d.disconnected_at is null and d.user_id = t.user_id
    and u.kind = 'agent' and u.disabled_at is null
    and exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null);
  if not found then return; end if;
  device_id := v_device_id;
  if v_first is null then
    -- 같은 서버의 쓰지 않은 토큰 둘이 동시에 처음 쓰여도 서로를 끝내지 않게 서버 행을 잠그고, 잠근 뒤에 이 토큰이 아직 살아 있는지 다시 본다.
    perform 1 from mandu.agent_devices d where d.id = v_device_id for update;
    update mandu.agent_tokens t set first_used_at = now() where t.id = v_token_id and t.first_used_at is null and t.revoked_at is null;
    if found then
      update mandu.agent_tokens t set revoked_at = now() where t.device_id = v_device_id and t.id <> v_token_id and t.revoked_at is null;
    elsif exists (select 1 from mandu.agent_tokens t where t.id = v_token_id and t.revoked_at is not null) then
      -- 기다리는 사이 다른 토큰이 먼저 쓰여 이 토큰이 끝났다.
      return;
    end if;
  end if;
  -- 요청마다 행을 고치지 않는다. 한 시간이 지났을 때만 갱신한다.
  if v_used < now() - interval '1 hour' then
    -- 서버 행을 먼저, 토큰 행을 나중에 잠근다. 끊기와 첫 사용의 회수도 같은 순서(서버 다음 토큰)라 서로 엇갈려 교착하지 않는다.
    update mandu.agent_devices d set last_seen_at = now() where d.id = v_device_id and d.last_seen_at < now() - interval '1 hour';
    update mandu.agent_tokens t set last_used_at = now() where t.id = v_token_id and t.last_used_at < now() - interval '1 hour';
  end if;
  return next;
end $$;

grant execute on function mandu.find_agent_token(bytea) to mandu_app;

-- ---------------------------------------------------------------------------
-- 내부 도우미
-- ---------------------------------------------------------------------------

-- 현재 요청의 사용자가 사람 계정일 때만 통과한다. 서버를 붙이고 끊는 일은 사람이 브라우저 세션으로만 한다.
-- AI 계정의 브라우저 세션은 require_user가 쓰기를 거절하고, 워커 주소로 온 AI 계정은 여기서 거절된다.
create function mandu_private.require_person() returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  if not exists (select 1 from mandu.users u where u.id = v_user and u.kind = 'human') then perform mandu_private.deny(); end if;
  return v_user;
end $$;

-- 서버 이름을 다듬어 돌려준다. 받을 수 없는 이름이면 null이다.
create function mandu_private.device_name(p_name text) returns text
language sql immutable
set search_path = ''
as $$
  select case when length(btrim(p_name)) between 1 and 40 and btrim(p_name) !~ '[[:cntrl:]]' then btrim(p_name) end
$$;

-- 열려 있는 코드인지: 쓰지 않았고, 취소하지 않았고, 끝나지 않았다.
create function mandu_private.enrollment_open(p_enrollment mandu.agent_enrollments) returns boolean
language sql stable
set search_path = ''
as $$
  select p_enrollment.used_at is null and p_enrollment.canceled_at is null and p_enrollment.expires_at > now()
$$;

-- 서버를 끊는다. 그 서버의 토큰을 모두 회수하고 열린 코드를 취소한다. 이미 끊은 서버면 아무것도 바꾸지 않는다.
-- 부르는 쪽이 그 AI 계정의 행을 먼저 잠근다.
create function mandu_private.disconnect_device(p_device_id bigint, p_by bigint) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  update mandu.agent_devices d set disconnected_at = now(), disconnected_by = p_by where d.id = p_device_id and d.disconnected_at is null;
  update mandu.agent_tokens t set revoked_at = now() where t.device_id = p_device_id and t.revoked_at is null;
  update mandu.agent_enrollments e set canceled_at = now() where e.device_id = p_device_id and e.used_at is null and e.canceled_at is null;
end $$;

-- 등록 코드를 넣는다. 허용 여부를 확인한 뒤에 부른다. 부르는 쪽이 AI 계정의 행을 먼저 잠근다.
--   p_device  다시 붙일 서버의 번호. 새 서버면 null이고 p_name이 그 이름이다.
-- 한도: 끊지 않은 서버는 AI마다 5대(열린 새 서버 코드를 함께 센다), 열린 코드는 3개.
-- 같은 AI에 같은 이름(또는 같은 서버)의 코드를 새로 만들면 앞의 것은 취소한다.
create function mandu_private.add_agent_enrollment(p_agent mandu.users, p_device uuid, p_name text, p_code_hash bytea, p_by_operator boolean)
returns mandu.agent_enrollments
language plpgsql volatile
set search_path = ''
as $$
declare
  v_device mandu.agent_devices;
  v_name text;
  v_row mandu.agent_enrollments;
begin
  if p_code_hash is null or octet_length(p_code_hash) <> 32 then raise exception 'The code fingerprint must be 32 bytes'; end if;
  if p_agent.disabled_at is not null then perform mandu_private.reject('agent.disabled'); end if;
  if p_agent.managed_by is null then perform mandu_private.deny(); end if;
  if p_device is not null then
    select * into v_device from mandu.agent_devices d where d.public_id = p_device and d.user_id = p_agent.id and d.disconnected_at is null;
    if not found then perform mandu_private.deny(); end if;
    v_name := v_device.name;
  else
    v_name := mandu_private.device_name(p_name);
    if v_name is null then perform mandu_private.reject('agent.device_name'); end if;
    if exists (select 1 from mandu.agent_devices d where d.user_id = p_agent.id and d.disconnected_at is null and lower(d.name) = lower(v_name)) then
      perform mandu_private.reject('agent.device_name_taken');
    end if;
  end if;

  update mandu.agent_enrollments e set canceled_at = now()
  where e.user_id = p_agent.id and e.used_at is null and e.canceled_at is null
    and (lower(e.device_name) = lower(v_name) or (v_device.id is not null and e.device_id = v_device.id));

  if v_device.id is null and (
    (select count(*) from mandu.agent_devices d where d.user_id = p_agent.id and d.disconnected_at is null)
    + (select count(*) from mandu.agent_enrollments e where e.user_id = p_agent.id and e.device_id is null and mandu_private.enrollment_open(e))
  ) >= 5 then
    perform mandu_private.reject('agent.device_limit');
  end if;
  if (select count(*) from mandu.agent_enrollments e where e.user_id = p_agent.id and mandu_private.enrollment_open(e)) >= 3 then
    perform mandu_private.reject('agent.enrollment_limit');
  end if;

  insert into mandu.agent_enrollments (code_hash, user_id, created_by, by_operator, device_name, device_id, expires_at)
  values (p_code_hash, p_agent.id, p_agent.managed_by, p_by_operator, v_name, v_device.id, now() + interval '10 minutes')
  returning * into v_row;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- 등록 코드를 쓴다(사용자 범위 전)
-- ---------------------------------------------------------------------------

-- 새 서버의 `mandu enroll`이 보낸 코드의 지문과 토큰의 지문으로 서버 행과 토큰 행을 만든다. 사용자 범위가 생기기 전에 부르는 함수다.
-- 통과하는 조건: 코드가 있고, 쓰지 않았고, 취소되지 않았고, 10분 안이고, AI 계정이 정지되지 않았고,
--   그 AI를 책임지는 사람이 코드를 만든 사람 그대로이며 정지되지 않았다.
-- 실패는 사유를 가리지 않고 모두 같은 빈 결과다. 밖에서는 어느 경우인지 구분할 수 없다.
-- 이미 쓴 코드에 같은 토큰 지문이 다시 오면(응답을 잃은 재전송) 같은 결과를 돌려주고 아무것도 더 만들지 않는다. 다른 지문이면 실패다.
-- 잠그는 순서는 다른 함수와 같다: AI 계정의 행, 그다음 코드의 행.
create function mandu.redeem_agent_enrollment(p_code_hash bytea, p_token_hash bytea, p_host text, p_client_version text)
returns table (device_id uuid, device_name text, account_id uuid, display_name text, manager_name text, expires_at timestamptz)
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_agent mandu.users;
  v_manager mandu.users;
  v_enrollment mandu.agent_enrollments;
  v_device mandu.agent_devices;
  v_token mandu.agent_tokens;
  v_host text := left(regexp_replace(coalesce(p_host, ''), '[[:cntrl:]]', '', 'g'), 100);
  v_version text := case when coalesce(p_client_version, '') ~ '^[0-9A-Za-z.+-]{0,40}$' then coalesce(p_client_version, '') else '' end;
begin
  if p_code_hash is null or octet_length(p_code_hash) <> 32 or p_token_hash is null or octet_length(p_token_hash) <> 32 then return; end if;
  select u.* into v_agent from mandu.users u
  where u.id = (select e.user_id from mandu.agent_enrollments e where e.code_hash = p_code_hash)
  for no key update;
  if not found then return; end if;
  select * into v_enrollment from mandu.agent_enrollments e where e.code_hash = p_code_hash and e.user_id = v_agent.id for update;
  if not found then return; end if;

  select * into v_manager from mandu.users m where m.id = v_agent.managed_by;
  if v_enrollment.canceled_at is not null or v_enrollment.expires_at <= now()
     or v_agent.kind <> 'agent' or v_agent.disabled_at is not null
     -- 코드를 만든 뒤 책임지는 사람이 바뀌었으면 전 책임자가 만든 코드로 새 책임자의 이름 아래 붙지 못한다.
     or v_agent.managed_by is distinct from v_enrollment.created_by
     or v_manager.id is null or v_manager.kind <> 'human' or v_manager.disabled_at is not null then
    return;
  end if;

  if v_enrollment.used_at is not null then
    select t.* into v_token from mandu.agent_tokens t
    where t.id = v_enrollment.token_id and t.token_hash = p_token_hash and t.revoked_at is null;
    select d.* into v_device from mandu.agent_devices d where d.id = v_enrollment.device_id and d.disconnected_at is null;
    if v_token.id is null or v_device.id is null then return; end if;
  else
    -- 이미 있는 토큰의 지문으로는 붙지 못한다.
    if exists (select 1 from mandu.agent_tokens t where t.token_hash = p_token_hash) then return; end if;
    if v_enrollment.device_id is not null then
      -- 다시 붙이기: 그 서버에 남은 토큰을 모두 끝내고 새 토큰 하나만 둔다.
      update mandu.agent_devices d
      set reported_host = v_host, client_version = v_version, last_seen_at = now(),
          enrolled_by = case when v_enrollment.by_operator then null else v_enrollment.created_by end
      where d.id = v_enrollment.device_id and d.user_id = v_agent.id and d.disconnected_at is null
      returning * into v_device;
      if v_device.id is null then return; end if;
      update mandu.agent_tokens t set revoked_at = now() where t.device_id = v_device.id and t.revoked_at is null;
    else
      -- 만든 뒤에 같은 이름의 서버가 생겼거나 한도가 찼으면 만들지 않는다(운영자 명령이 그사이 서버를 만든 경우).
      if exists (select 1 from mandu.agent_devices d where d.user_id = v_agent.id and d.disconnected_at is null and lower(d.name) = lower(v_enrollment.device_name))
         or (select count(*) from mandu.agent_devices d where d.user_id = v_agent.id and d.disconnected_at is null) >= 5 then
        return;
      end if;
      insert into mandu.agent_devices (user_id, name, reported_host, client_version, enrolled_by)
      values (v_agent.id, v_enrollment.device_name, v_host, v_version, case when v_enrollment.by_operator then null else v_enrollment.created_by end)
      returning * into v_device;
    end if;
    -- 처음 쓴 때는 비워 둔다. 이 토큰을 처음 쓰는 요청이 채운다.
    insert into mandu.agent_tokens (token_hash, user_id, device_id, note, expires_at)
    values (p_token_hash, v_agent.id, v_device.id, 'enroll', now() + interval '30 days')
    returning * into v_token;
    update mandu.agent_enrollments e set used_at = now(), device_id = v_device.id, token_id = v_token.id where e.id = v_enrollment.id;
  end if;

  device_id := v_device.public_id;
  device_name := v_device.name;
  account_id := v_agent.public_id;
  display_name := v_agent.display_name;
  manager_name := v_manager.display_name;
  expires_at := v_token.expires_at;
  return next;
end $$;

grant execute on function mandu.redeem_agent_enrollment(bytea, bytea, text, text) to mandu_app;

-- ---------------------------------------------------------------------------
-- 책임지는 사람이 쓰는 함수(브라우저 세션)
-- ---------------------------------------------------------------------------

-- 내가 책임지는 AI 팀원과 그 서버, 열린 등록 코드. 코드의 원문과 지문, 토큰은 싣지 않는다.
--   서버의 state  live: 쓸 수 있는 토큰이 있음. expired: 끊지는 않았지만 토큰이 끝남(다시 붙여야 함). disconnected: 끊음
-- 끊은 서버는 AI마다 최근 5대만 싣는다. AI 계정이 부르면 빈 목록이다(AI는 누구도 책임지지 않는다).
create function mandu.my_agents() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.public_id, 'displayName', a.display_name, 'disabled', a.disabled_at is not null,
      'devices', (
        select coalesce(jsonb_agg(s.item order by s.disconnected, s.created_at, s.id), '[]'::jsonb) from (
          select d.id, d.created_at, d.disconnected_at is not null as disconnected, jsonb_build_object(
            'id', d.public_id, 'name', d.name, 'reportedHost', d.reported_host, 'clientVersion', d.client_version,
            'createdAt', d.created_at, 'lastSeenAt', d.last_seen_at, 'disconnectedAt', d.disconnected_at,
            'state', case when d.disconnected_at is not null then 'disconnected' when live.expires_at is null then 'expired' else 'live' end,
            'tokenExpiresAt', case when d.disconnected_at is null then live.expires_at end) as item
          from mandu.agent_devices d
          left join lateral (
            select max(t.expires_at) as expires_at from mandu.agent_tokens t
            where t.device_id = d.id and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
          ) live on true
          where d.user_id = a.id
            and (d.disconnected_at is null or d.id in (
              select x.id from mandu.agent_devices x where x.user_id = a.id and x.disconnected_at is not null order by x.disconnected_at desc, x.id desc limit 5))
        ) s),
      'enrollments', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', e.public_id, 'deviceName', e.device_name,
          'deviceId', (select d.public_id from mandu.agent_devices d where d.id = e.device_id),
          'createdAt', e.created_at, 'expiresAt', e.expires_at) order by e.id), '[]'::jsonb)
        -- 지금 책임지는 사람의 코드만 싣는다. 전 책임자가 만든 코드는 쓸 수도 없다.
        from mandu.agent_enrollments e where e.user_id = a.id and e.created_by = a.managed_by and mandu_private.enrollment_open(e))
    ) order by a.created_at, a.id), '[]'::jsonb)
    from mandu.users a
    where a.kind = 'agent' and a.managed_by = v_user
  );
end $$;

-- 등록 코드를 만든다. 원문은 받지 않고 지문만 받는다. 내가 책임지는 AI에만 만들 수 있다.
-- 남이 책임지는 AI는 없는 AI와 같은 거절이다. p_device를 주면 그 서버를 다시 붙이는 코드이고 p_name은 보지 않는다.
create function mandu.create_agent_enrollment(p_agent uuid, p_device uuid, p_name text, p_code_hash bytea) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
  v_agent mandu.users;
  v_row mandu.agent_enrollments;
begin
  -- 같은 AI의 코드 만들기, 코드 쓰기, 끊기, 책임자 바꾸기가 겹치지 않게 AI 계정의 행을 잠그고, 잠근 뒤의 값으로 판단한다.
  select * into v_agent from mandu.users u where u.public_id = p_agent and u.kind = 'agent' for no key update;
  if not found or v_agent.managed_by is distinct from v_user then perform mandu_private.deny(); end if;
  v_row := mandu_private.add_agent_enrollment(v_agent, p_device, p_name, p_code_hash, false);
  return jsonb_build_object('id', v_row.public_id, 'deviceName', v_row.device_name, 'expiresAt', v_row.expires_at);
end $$;

-- 내가 책임지는 AI의 열린 코드를 취소한다. 이미 쓰였거나 취소했거나 끝난 코드면 아무것도 바꾸지 않는다.
create function mandu.cancel_agent_enrollment(p_enrollment uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
  v_agent mandu.users;
begin
  select u.* into v_agent from mandu.users u
  where u.id = (select e.user_id from mandu.agent_enrollments e where e.public_id = p_enrollment)
  for no key update;
  if not found or v_agent.managed_by is distinct from v_user then perform mandu_private.deny(); end if;
  update mandu.agent_enrollments e set canceled_at = now()
  where e.public_id = p_enrollment and e.user_id = v_agent.id and e.used_at is null and e.canceled_at is null;
end $$;

-- 내가 책임지는 AI의 서버를 끊는다. 다음 요청부터 그 서버의 토큰은 거절된다. 두 번 불러도 같은 결과다.
create function mandu.disconnect_agent_device(p_device uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
  v_agent mandu.users;
  v_device_id bigint;
begin
  select u.* into v_agent from mandu.users u
  where u.id = (select d.user_id from mandu.agent_devices d where d.public_id = p_device)
  for no key update;
  if not found or v_agent.managed_by is distinct from v_user then perform mandu_private.deny(); end if;
  select d.id into v_device_id from mandu.agent_devices d where d.public_id = p_device and d.user_id = v_agent.id;
  perform mandu_private.disconnect_device(v_device_id, v_user);
end $$;

grant execute on function
  mandu.my_agents(),
  mandu.create_agent_enrollment(uuid, uuid, text, bytea),
  mandu.cancel_agent_enrollment(uuid),
  mandu.disconnect_agent_device(uuid)
to mandu_app;

-- ---------------------------------------------------------------------------
-- 운영자 명령이 부르는 함수(마이그레이션 계정). 앱 계정에는 실행 권한을 주지 않는다
-- ---------------------------------------------------------------------------

-- 토큰을 발급한다. 019의 함수에 서버 이름을 더했다. 그 이름의 끊지 않은 서버가 없으면 서버 행을 만들어 붙인다.
-- 살아 있는 토큰은 서버마다 둘까지다(교체할 때 겹치는 동안만 둘이다).
-- 운영자가 발급한 토큰은 처음부터 쓰던 토큰으로 본다. 운영자가 겹치는 동안과 회수를 직접 정하므로 처음 쓸 때의 회수가 걸리지 않는다.
drop function mandu_private.issue_agent_token(text, bytea, text);
create function mandu_private.issue_agent_token(p_account text, p_token_hash bytea, p_note text, p_device text)
returns table (token_id uuid, account_id uuid, display_name text, expires_at timestamptz, device_id uuid, device_name text)
language plpgsql volatile
set search_path = ''
as $$
declare
  v_user mandu.users := mandu_private.agent_account(p_account);
  v_name text := mandu_private.device_name(coalesce(p_device, 'dev-host'));
  v_device mandu.agent_devices;
begin
  -- 같은 계정의 발급이 동시에 와도 한도를 넘지 않게 계정 행을 잠근다.
  perform 1 from mandu.users u where u.id = v_user.id for no key update;
  if v_user.disabled_at is not null then raise exception 'This account is disabled'; end if;
  if v_name is null then raise exception 'The server name must be 1 to 40 characters'; end if;
  select * into v_device from mandu.agent_devices d where d.user_id = v_user.id and d.disconnected_at is null and lower(d.name) = lower(v_name);
  if not found then
    if (select count(*) from mandu.agent_devices d where d.user_id = v_user.id and d.disconnected_at is null) >= 5 then
      raise exception 'This account already has five servers; disconnect one first';
    end if;
    insert into mandu.agent_devices (user_id, name) values (v_user.id, v_name) returning * into v_device;
  end if;
  if (
    select count(*) from mandu.agent_tokens t
    where t.device_id = v_device.id and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
  ) >= 2 then
    raise exception 'This server already has two live tokens; revoke one first';
  end if;
  return query
    insert into mandu.agent_tokens as t (token_hash, user_id, device_id, note, expires_at, first_used_at)
    values (p_token_hash, v_user.id, v_device.id, btrim(coalesce(p_note, '')), now() + interval '30 days', now())
    returning t.public_id, v_user.public_id, v_user.display_name, t.expires_at, v_device.public_id, v_device.name;
end $$;

-- 서버 번호나 이름(끊지 않은 것)으로 그 계정의 서버를 끊는다. 끊은 수를 돌려준다. 끊은 사람은 비운다.
create function mandu_private.disconnect_agent_device(p_account text, p_device text) returns int
language plpgsql volatile
set search_path = ''
as $$
declare
  v_user mandu.users := mandu_private.agent_account(p_account);
  v_device_id bigint;
begin
  perform 1 from mandu.users u where u.id = v_user.id for no key update;
  select d.id into v_device_id from mandu.agent_devices d
  where d.user_id = v_user.id and d.disconnected_at is null and (d.public_id::text = p_device or lower(d.name) = lower(btrim(p_device)))
  -- 이름이 다른 서버의 번호와 같게 지어졌어도 번호가 맞는 서버를 고른다.
  order by (d.public_id::text = p_device) desc limit 1;
  if v_device_id is null then return 0; end if;
  perform mandu_private.disconnect_device(v_device_id, null);
  return 1;
end $$;

-- 그 계정의 서버를 모두 끊고 열린 코드를 모두 취소한다. 책임지는 사람이 바뀔 때 부른다(packages/db/src/accounts.ts).
create function mandu_private.disconnect_agent_devices(p_user_id bigint) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  update mandu.agent_devices d set disconnected_at = now(), disconnected_by = null where d.user_id = p_user_id and d.disconnected_at is null;
  update mandu.agent_tokens t set revoked_at = now() where t.user_id = p_user_id and t.revoked_at is null;
  update mandu.agent_enrollments e set canceled_at = now() where e.user_id = p_user_id and e.used_at is null and e.canceled_at is null;
end $$;

-- 화면이 생기기 전의 수단: 운영자 명령으로 등록 코드를 만든다. 코드는 그 AI를 지금 책임지는 사람의 것으로 적는다.
-- p_device는 다시 붙일 서버의 번호나 이름이다. 비우면 p_name의 새 서버다.
create function mandu_private.create_agent_enrollment(p_account text, p_device text, p_name text, p_code_hash bytea)
returns table (enrollment_id uuid, account_id uuid, display_name text, device_name text, expires_at timestamptz)
language plpgsql volatile
set search_path = ''
as $$
declare
  v_user mandu.users := mandu_private.agent_account(p_account);
  v_device uuid;
  v_row mandu.agent_enrollments;
begin
  select * into v_user from mandu.users u where u.id = v_user.id for no key update;
  if not exists (select 1 from mandu.users m where m.id = v_user.managed_by and m.kind = 'human' and m.disabled_at is null) then
    raise exception 'This account has no active manager';
  end if;
  if p_device is not null then
    select d.public_id into v_device from mandu.agent_devices d
    where d.user_id = v_user.id and d.disconnected_at is null and (d.public_id::text = p_device or lower(d.name) = lower(btrim(p_device)))
  -- 이름이 다른 서버의 번호와 같게 지어졌어도 번호가 맞는 서버를 고른다.
  order by (d.public_id::text = p_device) desc limit 1;
    if v_device is null then raise exception 'No such connected server'; end if;
  end if;
  v_row := mandu_private.add_agent_enrollment(v_user, v_device, p_name, p_code_hash, true);
  return query select v_row.public_id, v_user.public_id, v_user.display_name, v_row.device_name, v_row.expires_at;
end $$;

-- ---------------------------------------------------------------------------
-- 요청 번호 기록의 서버 칸은 그 사용자의 서버만 받는다
-- ---------------------------------------------------------------------------

-- 앱 계정은 mandu.operations에 직접 넣는다(003). 서버 칸에 남의 서버나 없는 서버를 적어 이력의 출처를 흐리지 못하게 정책에 조건을 더한다.
-- 앱 계정은 서버 표를 읽지 못하므로 테이블 소유자 권한의 함수로 확인한다.
create function mandu_private.is_own_device(p_device bigint) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_device is null
    or exists (select 1 from mandu.agent_devices d where d.id = p_device and d.user_id = mandu.current_user_id())
$$;
revoke all on function mandu_private.is_own_device(bigint) from public;
grant execute on function mandu_private.is_own_device(bigint) to mandu_app;

drop policy operations_insert_own on mandu.operations;
create policy operations_insert_own on mandu.operations
  for insert to mandu_app
  with check (
    user_id = (select mandu.current_user_id())
    and (select mandu_private.may_write_here())
    and mandu_private.is_own_device(device_id)
  );
