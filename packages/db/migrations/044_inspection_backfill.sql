-- 044. 028, 029의 연결은 당시 작업 단계의 책임자 계정만 열 수 있었다.
-- 세션을 먼저 닫은 뒤 재배정된 경우도 시작 당시 업무 상태와 그 다음 책임자 변경을 대조한다.
-- 이름만으로 계정을 연결하거나, 업무를 시작하기 전의 세션만으로 참여를 확정하지 않는다.
update mandu.task_workers w set confirmed=true
where not w.confirmed and exists (
  select from mandu.agent_work a
  where a.task_id=w.task_id and a.user_id=w.user_id
    and (select c.changes #>> '{status,to}' from mandu.task_changes c
      where c.task_id=a.task_id and c.created_at<=a.started_at and c.changes ? 'status'
      order by c.id desc limit 1) in ('active','review')
    and (select c.changes #>> '{owner,from}' from mandu.task_changes c
      where c.task_id=a.task_id and c.created_at>=a.started_at and c.changes ? 'owner'
      order by c.id limit 1) is not null
);

-- 일반과 리뷰 필수의 원래 단계표(007). 취소와 재개 뒤 단계표가 바뀌었어도 당시 전진을 보존한다.
insert into mandu.task_workers(task_id,user_id)
select distinct c.task_id,c.changed_by from mandu.task_changes c
where c.changed_by is not null and c.requested_by is null and c.changes ? 'step'
  and (c.changes #>> '{step,from,key}',c.changes #>> '{step,to,key}') in
    (('req','work'),('work','check'),('req','plan'),('plan','dev'),('dev','review'),('doc','docreview'))
  and not exists(select from mandu.task_workers w where w.task_id=c.task_id and w.user_id=c.changed_by and w.confirmed)
on conflict (task_id,user_id) do update set confirmed=true;
