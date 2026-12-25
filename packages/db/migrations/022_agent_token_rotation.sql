-- 022. AI 팀원 토큰의 교체 발급
--
-- 서버의 `mandu mcp`가 만료가 가까운 토큰을 스스로 다음 토큰으로 바꾼다. 30일마다 사람이 끼지 않게 한다.
--   - 다음 토큰은 그 서버가 만들고 지문만 보낸다(등록과 같다). 원문은 통신에도 DB에도 없다.
--   - 다음 토큰은 한 번도 쓰지 않은 토큰으로 들어간다(first_used_at 비움). 처음 쓰는 순간 그 서버의 옛 토큰이 끝난다(021의 find_agent_token).
--     그래서 응답을 잃거나 파일을 바꾸기 전에 멈춰도 옛 토큰으로 다시 시도할 수 있다.
--   - 서버마다 살아 있는 토큰은 둘까지다(지금 것과 다음 것). 쓰지 않은 다른 다음 토큰은 새 교체가 회수한다.
--   - 훔친 토큰으로 교체하면 진짜 서버가 401을 받고, 진짜 서버가 교체하면 훔친 토큰이 끝난다. 어느 쪽이든 책임지는 사람이 끊고 다시 붙인다.
-- 운영자가 발급한 토큰(021의 issue_agent_token)도 같은 방식으로 교체된다.
--   - 교체로 이어지는 토큰의 수명에는 끝이 있다. 사람이 그 서버를 붙였거나 다시 붙였거나 운영자가 발급한 때에서 180일까지다.
--     끝이 없으면 쓰지 않게 된 서버에서 새어 나간 토큰이 스스로 갱신하며 계속 살 수 있다. 180일이 지나면 책임지는 사람이 다시 붙인다.

-- 교체로 만든 토큰인지. 사람이 끼어 만든 토큰(등록, 다시 붙이기, 운영자 발급)은 false다. 수명의 시작을 찾는 데 쓴다.
alter table mandu.agent_tokens add column via_rotation boolean not null default false;

-- 지금 토큰의 서버에 다음 토큰의 지문을 넣는다. 워커 주소의 요청(mandu.channel = 'worker')에서만 부른다.
--   p_current_hash  이 요청을 인증한 토큰의 지문. API가 Authorization 헤더에서 계산한 값이다. 요청 본문에서 온 값이 아니다.
--   p_next_hash     그 서버가 만든 다음 토큰의 지문.
-- 인증은 이 트랜잭션보다 먼저 끝났다. 그사이 서버가 끊기거나 지금 토큰이 끝났을 수 있으므로(다음 토큰의 첫 사용, 다시 붙이기),
-- 서버 행을 잠근 뒤에 지금 토큰이 아직 살아 있는지 다시 본다. 끝난 토큰으로는 새 토큰을 얻지 못한다.
-- 잠그는 순서는 find_agent_token과 같다: 서버 행, 그다음 토큰 행.
-- 같은 다음 지문이 다시 오면(다른 요청 번호의 재전송) 같은 결과를 돌려주고 아무것도 더 만들지 않는다.
create function mandu.rotate_agent_token(p_current_hash bytea, p_next_hash bytea) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_device_id bigint := nullif(current_setting('mandu.device_id', true), '')::bigint;
  v_current mandu.agent_tokens;
  v_next mandu.agent_tokens;
  v_since timestamptz;
begin
  if coalesce(current_setting('mandu.channel', true), '') <> 'worker' or v_device_id is null
     or p_current_hash is null or octet_length(p_current_hash) <> 32
     or p_next_hash is null or octet_length(p_next_hash) <> 32 then
    perform mandu_private.deny();
  end if;

  -- 계정 행을 먼저 잡는다. 아래의 토큰 넣기가 외래 키로 계정 행을 확인하므로, 계정 행 다음 서버 행의 순서인 책임자 변경(setAgentManager)과 엇갈려 교착하지 않게 한다.
  perform 1 from mandu.users u where u.id = v_user for key share;
  perform 1 from mandu.agent_devices d where d.id = v_device_id and d.user_id = v_user and d.disconnected_at is null for update;
  if not found then perform mandu_private.deny(); end if;

  select t.* into v_current from mandu.agent_tokens t
  where t.token_hash = p_current_hash and t.device_id = v_device_id and t.user_id = v_user
    and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
    -- 인증을 지난 토큰은 이미 쓴 토큰이다. 쓰지 않은 토큰의 지문으로는 교체하지 못한다.
    and t.first_used_at is not null
  for update;
  if not found then perform mandu_private.deny(); end if;

  select t.* into v_next from mandu.agent_tokens t where t.token_hash = p_next_hash;
  if found then
    -- 이미 있는 지문은 이 서버의 쓰지 않은 다음 토큰일 때만 같은 요청으로 본다. 그 밖의 토큰의 지문으로는 교체하지 못한다.
    if v_next.device_id <> v_device_id or v_next.revoked_at is not null or v_next.first_used_at is not null then perform mandu_private.deny(); end if;
    return jsonb_build_object('expiresAt', v_next.expires_at);
  end if;

  -- 앞선 교체가 남긴 쓰지 않은 다음 토큰을 끝낸다(응답을 잃었거나 파일을 바꾸기 전에 멈춘 교체).
  update mandu.agent_tokens t set revoked_at = now()
  where t.device_id = v_device_id and t.id <> v_current.id and t.revoked_at is null and t.first_used_at is null;

  -- 이미 쓰는 토큰이 둘이면(운영자 명령이 교체하는 동안) 셋째를 만들지 않는다. 운영자의 교체가 끝난 뒤의 다음 확인에서 된다.
  if exists (
    select 1 from mandu.agent_tokens t
    where t.device_id = v_device_id and t.id <> v_current.id
      and t.revoked_at is null and t.expires_at > now() and t.last_used_at > now() - interval '14 days'
  ) then
    perform mandu_private.reject('agent.token_limit');
  end if;

  -- 사람이 마지막으로 이 서버에 토큰을 놓은 때. 거기서 180일이 지나면 교체로는 더 잇지 못하고, 다음 토큰의 만료도 그 끝을 넘지 않는다.
  select max(t.created_at) into v_since from mandu.agent_tokens t where t.device_id = v_device_id and not t.via_rotation;
  -- 그 끝이 지금 토큰의 만료보다 하루도 더 늦지 않으면 바꿔도 늘어나는 것이 없다. 만료만 같은 토큰을 되풀이해 만들지 않고 다시 붙이라고 알린다.
  -- 클라이언트는 만료 10일 전부터 교체를 청하므로, 이 안내는 끝나기 열흘쯤 전부터 나온다.
  if v_since is null or v_since + interval '180 days' <= v_current.expires_at + interval '1 day' then
    perform mandu_private.reject('agent.reattach_due');
  end if;

  insert into mandu.agent_tokens (token_hash, user_id, device_id, note, via_rotation, expires_at)
  values (p_next_hash, v_user, v_device_id, 'rotate', true, least(now() + interval '30 days', v_since + interval '180 days'))
  returning * into v_next;
  return jsonb_build_object('expiresAt', v_next.expires_at);
end $$;

grant execute on function mandu.rotate_agent_token(bytea, bytea) to mandu_app;
