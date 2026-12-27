-- 031. 소유자와 팀장이 자기가 책임지는 AI 팀원을 바로 추가한다.
-- 초대와 수락을 한 트랜잭션에서 처리해 기존 초대를 닫고, 누가 누구를 추가했는지 남긴다.
create function mandu.add_my_agent(p_project uuid, p_account uuid, p_expected_version bigint) returns bigint
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project mandu.projects := mandu_private.lock_project(p_project);
  v_role text := mandu_private.role_of(v_project.id, v_user);
  v_invitation jsonb;
begin
  if v_role is null or not mandu_private.can_grant(v_role, 'member') then perform mandu_private.deny(); end if;
  perform mandu_private.require_current(v_project, p_expected_version);

  -- 추가가 끝날 때까지 AI 계정의 책임자와 정지 여부가 바뀌지 않게 한다.
  perform 1 from mandu.users u
  where u.public_id = p_account and u.kind = 'agent' and u.managed_by = v_user and u.disabled_at is null
  for share;
  if not found then perform mandu_private.deny(); end if;

  v_invitation := mandu.invite(p_project, p_account, 'member');
  perform mandu.accept_invitation((v_invitation->>'id')::uuid);
  return v_project.version + 1;
end $$;

grant execute on function mandu.add_my_agent(uuid, uuid, bigint) to mandu_app;
