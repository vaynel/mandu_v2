-- 046. 취소나 시작 취소 뒤에도 배정이 그대로라면, 재배정 이력 대신 현재 책임자 계정으로 대조한다.
-- 이관 뒤 다시 열어 다른 계정을 배정해도 이전 담당자의 참여는 남는다.
update mandu.task_workers w set confirmed=true
from mandu.tasks k
where not w.confirmed and w.task_id=k.id and w.user_id=k.owner_id
  and exists(
    select from mandu.agent_work a
    where a.task_id=w.task_id and a.user_id=w.user_id
      and (select c.changes #>> '{status,to}' from mandu.task_changes c
        where c.task_id=a.task_id and c.created_at<=a.started_at and c.changes ? 'status'
        order by c.id desc limit 1) in ('active','review')
      and not exists(select from mandu.task_changes c
        where c.task_id=a.task_id and c.created_at>=a.started_at and c.changes ? 'owner')
  );
