-- 002. 로그인 시도와 세션
--
-- 앱 계정은 두 테이블을 직접 읽거나 쓸 수 없고 아래 함수로만 다룬다. 세션 목록을 조회할 방법이 없다.
-- 저장하는 값은 쿠키 값 자체가 아니라 API의 비밀값으로 만든 지문(HMAC-SHA-256)이다.
-- DB에 행을 직접 넣을 수 있게 되더라도 비밀값 없이는 그 행에 맞는 쿠키 값을 만들 수 없다.

-- 로그인을 시작한 브라우저가 Keycloak에서 돌아올 때까지 보관하는 값. 한 번 쓰면 지운다.
create table mandu.login_attempts (
  id_hash bytea primary key check (octet_length(id_hash) = 32),
  state text not null check (length(state) between 16 and 512),
  nonce text not null check (length(nonce) between 16 and 512),
  code_verifier text not null check (length(code_verifier) between 43 and 128),
  return_to text not null check (length(return_to) between 1 and 2048),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index login_attempts_expires_at_idx on mandu.login_attempts (expires_at);

create table mandu.sessions (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  user_id bigint not null references mandu.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_id_idx on mandu.sessions (user_id);
create index sessions_expires_at_idx on mandu.sessions (expires_at);

-- 정책을 두지 않는다: 앱 계정에는 어떤 행도 보이지 않는다.
alter table mandu.login_attempts enable row level security;
alter table mandu.sessions enable row level security;

create function mandu.begin_login(p_id_hash bytea, p_state text, p_nonce text, p_code_verifier text, p_return_to text)
returns void
language sql volatile security definer
set search_path = ''
as $$
  -- 끝내지 않은 시도가 쌓이지 않게 지난 것을 조금씩 치운다.
  delete from mandu.login_attempts
  where id_hash in (select a.id_hash from mandu.login_attempts a where a.expires_at < now() limit 100 for update skip locked);

  insert into mandu.login_attempts (id_hash, state, nonce, code_verifier, return_to, expires_at)
  values (p_id_hash, p_state, p_nonce, p_code_verifier, p_return_to, now() + interval '10 minutes');
$$;

-- 시도를 꺼내면서 지운다. 같은 시도는 두 번 쓸 수 없다.
create function mandu.take_login(p_id_hash bytea)
returns table (state text, nonce text, code_verifier text, return_to text)
language sql volatile security definer
set search_path = ''
as $$
  delete from mandu.login_attempts a
  where a.id_hash = p_id_hash and a.expires_at > now()
  returning a.state, a.nonce, a.code_verifier, a.return_to
$$;

-- 세션 유효 시간은 길어도 24시간으로 제한한다.
create function mandu.create_session(p_token_hash bytea, p_user_id bigint, p_ttl interval)
returns timestamptz
language sql volatile security definer
set search_path = ''
as $$
  delete from mandu.sessions
  where token_hash in (select s.token_hash from mandu.sessions s where s.expires_at < now() limit 100 for update skip locked);

  insert into mandu.sessions (token_hash, user_id, expires_at)
  values (p_token_hash, p_user_id, now() + least(greatest(p_ttl, interval '1 minute'), interval '24 hours'))
  returning expires_at
$$;

create function mandu.find_session(p_token_hash bytea)
returns table (user_id bigint, public_id uuid, display_name text, is_install_admin boolean, can_create_projects boolean)
language sql stable security definer
set search_path = ''
as $$
  select u.id, u.public_id, u.display_name, u.is_install_admin, u.can_create_projects
  from mandu.sessions s
  join mandu.users u on u.id = s.user_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.disabled_at is null
$$;

create function mandu.end_session(p_token_hash bytea)
returns void
language sql volatile security definer
set search_path = ''
as $$
  delete from mandu.sessions where token_hash = p_token_hash
$$;

grant execute on function
  mandu.begin_login(bytea, text, text, text, text),
  mandu.take_login(bytea),
  mandu.create_session(bytea, bigint, interval),
  mandu.find_session(bytea),
  mandu.end_session(bytea)
to mandu_app;
