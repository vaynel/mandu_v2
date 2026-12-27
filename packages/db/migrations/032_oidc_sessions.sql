-- 032. 사람의 세션에만 Keycloak 재확인 정보를 둔다. 이전 세션은 행을 지우지 않고 재로그인을 요구한다.
alter table mandu.sessions
  add column oidc_refresh bytea check (octet_length(oidc_refresh) between 29 and 32768),
  add column oidc_checked_at timestamptz,
  add column oidc_check_id uuid,
  add column oidc_started_at timestamptz;

-- 세 인자로 부르는 AI 팀원의 세션에는 로그인 서버가 없다.
drop function mandu.create_session(bytea, bigint, interval);
create function mandu.create_session(p_token_hash bytea, p_user_id bigint, p_ttl interval, p_refresh bytea default null)
returns timestamptz
language sql volatile security definer
set search_path = ''
as $$
  delete from mandu.sessions
  where token_hash in (select s.token_hash from mandu.sessions s where s.expires_at < now() limit 100 for update skip locked);

  insert into mandu.sessions (token_hash, user_id, expires_at, oidc_refresh, oidc_checked_at)
  values (p_token_hash, p_user_id, now() + least(greatest(p_ttl, interval '1 minute'), interval '24 hours'),
          p_refresh, case when p_refresh is not null then now() end)
  returning expires_at
$$;

drop function mandu.find_session(bytea);
create function mandu.find_session(p_token_hash bytea)
returns table (user_id bigint, public_id uuid, display_name text, is_install_admin boolean, can_create_projects boolean, kind text,
               refresh_due boolean)
language sql stable security definer
set search_path = ''
as $$
  select u.id, u.public_id, u.display_name, u.is_install_admin, u.can_create_projects, u.kind,
         u.kind = 'human' and s.oidc_checked_at <= statement_timestamp() - interval '1 minute'
  from mandu.sessions s
  join mandu.users u on u.id = s.user_id
  where s.token_hash = p_token_hash and s.expires_at > statement_timestamp() and u.disabled_at is null
    and ((u.kind = 'human' and s.oidc_refresh is not null and s.oidc_checked_at is not null)
      or (u.kind = 'agent' and exists (select 1 from mandu.users m where m.id = u.managed_by and m.kind = 'human' and m.disabled_at is null)))
$$;

-- 같은 세션의 동시 요청 중 한 건만 갱신한다. 외부 통신 중에는 연결과 행 잠금을 놓는다.
-- 서버가 멈추거나 응답을 잃어도 10초가 지나면 다시 시도할 수 있다.
create function mandu.begin_session_refresh(p_hash bytea, p_check uuid)
returns bytea
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_refresh bytea;
begin
  update mandu.sessions s set oidc_check_id = p_check, oidc_started_at = statement_timestamp()
  where s.token_hash = p_hash and s.user_id = v_user and s.expires_at > statement_timestamp()
    and s.oidc_refresh is not null and s.oidc_checked_at <= statement_timestamp() - interval '1 minute'
    and (s.oidc_started_at is null or s.oidc_started_at <= statement_timestamp() - interval '10 seconds')
  returning s.oidc_refresh into v_refresh;
  return v_refresh;
end $$;

-- 시작한 시각을 기준으로 한다. 늦은 답은 새 확인이나 로그아웃을 덮을 수 없다.
-- Keycloak이 거절하면 암호문을 비워 다음 요청부터도 그 세션을 찾지 못하게 한다.
create function mandu.finish_session_refresh(p_hash bytea, p_check uuid, p_refresh bytea)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
begin
  update mandu.sessions s
  set oidc_refresh = p_refresh, oidc_checked_at = case when p_refresh is not null then s.oidc_started_at end,
      oidc_check_id = null, oidc_started_at = null
  where s.token_hash = p_hash and s.user_id = v_user and s.oidc_check_id = p_check
    and s.expires_at > statement_timestamp() and s.oidc_started_at > statement_timestamp() - interval '10 seconds';
end $$;

grant execute on function
  mandu.create_session(bytea, bigint, interval, bytea),
  mandu.find_session(bytea),
  mandu.begin_session_refresh(bytea, uuid),
  mandu.finish_session_refresh(bytea, uuid, bytea)
to mandu_app;
