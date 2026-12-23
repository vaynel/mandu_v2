-- 014. 그림을 붙일 수 있는지 저장소에 쓰기 전에 확인
--
-- 올리기 경로는 내용을 저장소에 먼저 쓰고 mandu.add_task_file이 권한을 확인했다.
-- 로그인한 사람이면 구성원이 아니어도 거절되기 전까지 서버가 5MB씩 디스크에 쓰게 만들 수 있었다.
-- API가 저장소에 쓰기 전에 아래 함수로 "이 사람이 이 업무에 붙일 수 있는지"를 먼저 묻는다.
-- 판단 기준은 mandu.add_task_file과 같다. 붙이는 순간의 최종 판단은 여전히 mandu.add_task_file이 한다.
-- 두 함수의 조건을 고칠 때는 함께 고친다. 이 함수가 더 느슨하면 거절될 내용이 다시 디스크에 쓰인다.

create function mandu.check_task_attach(p_task uuid) returns void
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_role text;
begin
  -- 읽기 전용 트랜잭션에서 부르므로 행을 잠그지 않는다. 확인과 기록 사이에 바뀐 것은 mandu.add_task_file이 거절한다.
  select * into v_task from mandu.tasks k where k.public_id = p_task;
  v_role := mandu_private.role_of(v_task.project_id, v_user);
  if v_task.id is null or v_role is null then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.can_edit_task(v_role, v_task, v_user) then perform mandu_private.deny(); end if;
  if v_task.status in ('done', 'canceled') then perform mandu_private.reject('task.move_not_allowed'); end if;
  if (select count(*) from mandu.task_files f where f.task_id = v_task.id) >= 20 then perform mandu_private.reject('file.too_many'); end if;
end $$;

grant execute on function mandu.check_task_attach(uuid) to mandu_app;
