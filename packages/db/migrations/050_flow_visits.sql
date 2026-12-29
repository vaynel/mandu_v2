-- 첫 단계로 반려해도 이미 거친 판단을 시작 취소나 단계 편집으로 지울 수 없다.
-- 카드마다 전체 이력을 읽지 않도록 이번 회차의 마지막 도달 위치를 이동할 때 갱신한다.
alter table mandu.tasks add column flow_locked int not null default 0 check (flow_locked between 0 and 50);

update mandu.tasks k set flow_locked = greatest(k.step_position, (
  select max(s.position) from mandu.task_changes c
    join mandu.task_steps s on s.task_id=c.task_id and s.key=c.changes #>> '{step,to,key}'
  where c.task_id=k.id and c.id > coalesce((
    select max(h.id) from mandu.task_changes h where h.task_id=k.id and h.changes #>> '{status,to}'='todo'
  ),0)
)) where k.step_position is not null;

create function mandu_private.keep_flow_visits() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status='todo' then
    if old.status in ('active','review') and old.flow_locked > 1 then
      perform mandu_private.reject('task.flow_locked');
    end if;
    new.flow_locked := 0;
  else
    new.flow_locked := greatest(old.flow_locked,new.step_position);
  end if;
  return new;
end $$;

create trigger tasks_flow_visits before update of step_position,status on mandu.tasks
  for each row execute function mandu_private.keep_flow_visits();

alter function mandu_private.check_flow(mandu.tasks,jsonb) rename to check_flow_prefix;
create function mandu_private.check_flow(k mandu.tasks, steps jsonb) returns void
language plpgsql stable set search_path = '' as $$
begin
  -- 비교할 앞부분의 길이만 바꾼 복사본을 전달한다. 실제 업무의 현재 단계는 유지한다.
  k.step_position := k.flow_locked;
  perform mandu_private.check_flow_prefix(k,steps);
end $$;

alter function mandu_private.task_card(mandu.tasks) rename to task_card_before_visits;
create function mandu_private.task_card(k mandu.tasks) returns jsonb
language sql stable set search_path = '' as $$
  select mandu_private.task_card_before_visits(k) || jsonb_build_object('flowLocked',k.flow_locked)
$$;
