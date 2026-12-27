-- 034. 알림을 넘길 때도 024의 잠금 순서(업무, 요청, AI 계정)를 지킨다.
-- AI 계정을 잠근 채 새 알림을 넣으면 외래 키 검사로 업무 잠금을 기다려 답변과 엇갈린다.
-- 결정 요청에는 답변자가 한 명뿐이므로 업무 참조를 그대로 두고 수신자와 공개 번호만 교체한다.
create or replace function mandu_private.transfer_notifications() returns trigger language plpgsql
set search_path = ''
as $$
begin
  update mandu.notifications n
     set recipient = new.managed_by, public_id = gen_random_uuid(), read_at = null, created_at = now()
    from mandu.decision_requests r
   where r.requested_by = new.id and r.state = 'open' and r.task_id = n.task_id
     and n.kind = 'decision' and n.event_id = r.id and n.event_version = r.version
     and n.recipient = old.managed_by and n.closed_at is null
     and not exists (select 1 from mandu.notifications other
       where other.task_id = n.task_id and other.kind = n.kind and other.event_id = n.event_id
         and other.event_version = n.event_version and other.recipient = new.managed_by);
  return new;
end $$;

-- 새 결정이나 추가 설명을 등록하는 동안에는 답변자가 바뀌지 않게 한다.
create function mandu_private.lock_notification_manager() returns trigger language plpgsql
set search_path = ''
as $$
begin
  perform 1 from mandu.users where id = new.requested_by for share;
  return new;
end $$;
create trigger decisions_lock_notification_manager before insert or update of state on mandu.decision_requests
  for each row when (new.state = 'open') execute function mandu_private.lock_notification_manager();

-- 업무 단계와 책임자를 한 번에 바꿔도 수정 요청은 새 책임자가 확인할 수 있어야 한다.
-- 이미 알림을 만든 요청만 이어 주며, 기존 수신자의 읽음은 그대로 둔다.
create function mandu_private.transfer_change_notifications() returns trigger language plpgsql
set search_path = ''
as $$
begin
  update mandu.notifications set closed_at = now()
   where task_id = new.id and kind = 'request' and recipient = old.owner_id and closed_at is null
     and not mandu_private.can_edit_task(mandu_private.role_of(new.project_id, recipient), new, recipient);

  insert into mandu.notifications (recipient, task_id, kind, event_id, event_version)
  select new.owner_id, new.id, 'request', r.id, 1
  from mandu.task_change_requests r
  where r.task_id = new.id and r.state = 'open'
    and exists (select 1 from mandu.notifications n
      where n.task_id = new.id and n.kind = 'request' and n.event_id = r.id)
    and mandu_private.notification_for(new.owner_id, new, 'request', r.id, 1)
  on conflict (task_id, kind, event_id, event_version, recipient)
    do update set closed_at = null where mandu.notifications.closed_at is not null;
  return new;
end $$;
create trigger tasks_transfer_change_notifications after update of owner_id on mandu.tasks
  for each row when (old.owner_id is distinct from new.owner_id and new.status not in ('done', 'canceled'))
  execute function mandu_private.transfer_change_notifications();
