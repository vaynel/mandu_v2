-- 015. 업무를 지울 때 함께 지워진 그림의 저장소 열쇠를 돌려준다
--
-- 업무를 지우면 mandu.task_files의 행은 함께 지워지지만(on delete cascade) 저장소의 내용은 남았다.
-- 지운 뒤에는 어떤 열쇠의 내용이 주인 없는 것인지 DB에서 알 수 없으므로, 지우는 함수가 열쇠를 돌려준다.
-- API는 트랜잭션이 확정된 뒤에 그 열쇠의 내용을 저장소에서 지운다. 저장소의 열쇠는 파일마다 따로 만든 값이라
-- (storage_key는 unique, 내용 지문으로 찾지 않음) 다른 업무가 같은 내용을 가리키는 일은 없다.
-- 권한, 버전 대조와 지우는 범위는 011의 정의와 같다. 돌려주는 값만 더했다. 돌려주는 형식을 바꾸려면 함수를 다시 만들어야 한다.

drop function mandu.delete_task(uuid, bigint);

create function mandu.delete_task(p_task uuid, p_expected_version bigint) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
  v_keys jsonb;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task for update;
  if v_task.id is null or coalesce(mandu_private.role_of(v_task.project_id, v_user), '') not in ('owner', 'admin') then
    perform mandu_private.deny();
  end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if v_task.version is distinct from p_expected_version then
    raise exception using errcode = 'MD409', message = 'The task changed since it was read';
  end if;
  -- 하위 업무도 함께 잠근다.
  perform 1 from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id for update;
  if exists (
    select 1 from mandu.task_dependencies d
    where d.predecessor_id in (select k.id from mandu.tasks k where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id))
      and d.task_id not in (select k.id from mandu.tasks k where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id))
  ) then
    perform mandu_private.reject('task.delete_has_successors');
  end if;

  insert into mandu.deleted_tasks (project_id, task_public_id, deleted_by, snapshot)
  select k.project_id, k.public_id, v_user, jsonb_build_object(
    'task', to_jsonb(k),
    'steps', (select coalesce(jsonb_agg(to_jsonb(s) order by s.position), '[]'::jsonb) from mandu.task_steps s where s.task_id = k.id),
    'changes', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb) from mandu.task_changes c where c.task_id = k.id))
  from mandu.tasks k
  where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id);

  -- 함께 지워질 그림의 저장소 열쇠. 위에서 이 업무와 하위 업무의 행을 잠갔고 그림을 붙이거나 떼는 함수도 같은 행을 잠그므로,
  -- 여기서 읽은 뒤 이 트랜잭션이 끝나기 전에 그림이 더 붙거나 떼어지지 않는다.
  select coalesce(jsonb_agg(f.storage_key order by f.id), '[]'::jsonb) into v_keys
  from mandu.task_files f
  where f.task_id in (select k.id from mandu.tasks k where k.id = v_task.id or (k.project_id = v_task.project_id and k.parent_id = v_task.id));

  delete from mandu.tasks c where c.project_id = v_task.project_id and c.parent_id = v_task.id;
  delete from mandu.tasks k where k.id = v_task.id;
  return v_keys;
end $$;

grant execute on function mandu.delete_task(uuid, bigint) to mandu_app;
