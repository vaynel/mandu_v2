-- 033. 앱 알림. 설치 뒤에 생긴 사건만 같은 트랜잭션에서 기록한다.
-- 제목과 질문은 복사하지 않는다. 종류에 따라 사건 번호는 업무 버전 또는 요청의 내부 번호다.
create table mandu.notifications (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  recipient bigint not null references mandu.users (id),
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  kind text not null check (kind in ('review', 'approval', 'returned', 'decision', 'request')),
  event_id bigint not null,
  -- 추가 설명이 오면 같은 결정 요청에서 다시 답할 차례가 된다.
  event_version bigint not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  closed_at timestamptz,
  unique (task_id, kind, event_id, event_version, recipient)
);
alter table mandu.notifications enable row level security;
create index notifications_unread_idx on mandu.notifications (recipient, id desc)
  where read_at is null and closed_at is null;
create index notifications_recipient_idx on mandu.notifications (recipient);

-- 등록, 개수, 목록과 읽음에 같은 기준을 쓴다. 결정함(027)과 같이 업무의 권한 함수를 따른다.
create function mandu_private.notification_for(p_user bigint, k mandu.tasks, p_kind text, p_event bigint, p_version bigint)
returns boolean language plpgsql stable
set search_path = ''
as $$
declare
  v_role text := mandu_private.role_of(k.project_id, p_user);
begin
  if v_role is null or v_role = 'agent' or k.status in ('done', 'canceled') then return false; end if;
  case p_kind
    when 'decision' then
      return exists (
        select 1 from mandu.decision_requests r join mandu.users a on a.id = r.requested_by
        where r.id = p_event and r.task_id = k.id and r.version = p_version and r.state = 'open'
          and a.managed_by = p_user
      );
    when 'request' then
      return mandu_private.can_edit_task(v_role, k, p_user) and exists (
        select 1 from mandu.task_change_requests r
        where r.id = p_event and r.task_id = k.id and r.state = 'open' and r.requested_by <> p_user
      );
    when 'returned' then
      return k.owner_id = p_user and k.held_at is null and mandu_private.can_edit_task(v_role, k, p_user);
    when 'review', 'approval' then
      return k.owner_id is distinct from p_user and k.submitted_by is distinct from p_user
        and k.held_at is null and mandu_private.move_block(v_role, k, p_user) is null
        and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position
          and s.shape = 'gate' and (s.key = 'approve') = (p_kind = 'approval'));
    else return false;
  end case;
end $$;

create function mandu_private.notify_task(p_task bigint, p_kind text, p_event bigint, p_version bigint)
returns void language sql volatile
set search_path = ''
as $$
  insert into mandu.notifications (recipient, task_id, kind, event_id, event_version)
  select u.id, k.id, p_kind, p_event, p_version
  from mandu.tasks k
  join mandu.memberships m on m.project_id = k.project_id and m.state = 'active'
  join mandu.users u on u.id = m.user_id and u.kind = 'human' and u.disabled_at is null
  where k.id = p_task and mandu_private.notification_for(u.id, k, p_kind, p_event, p_version)
  on conflict (task_id, kind, event_id, event_version, recipient) do nothing
$$;

-- 단계가 바뀌면 지난 차례는 끝난다. 같은 단계로 다시 오더라도 새 버전으로 한 번만 알린다.
create function mandu_private.notify_step() returns trigger language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
begin
  if new.status in ('done', 'canceled') then
    update mandu.notifications set closed_at = now() where task_id = new.id and closed_at is null;
    return new;
  end if;
  if old.step_position is distinct from new.step_position then
    update mandu.notifications set closed_at = now()
      where task_id = new.id and kind in ('review', 'approval', 'returned') and closed_at is null;
    if new.step_position < old.step_position then
      v_kind := 'returned';
    else
      select case when s.key = 'approve' then 'approval' else 'review' end into v_kind
      from mandu.task_steps s where s.task_id = new.id and s.position = new.step_position and s.shape = 'gate';
    end if;
    if v_kind is not null then perform mandu_private.notify_task(new.id, v_kind, new.version, 1); end if;
  elsif old.owner_id is distinct from new.owner_id then
    update mandu.notifications set closed_at = now()
      where task_id = new.id and closed_at is null and
        (kind = 'returned' or (kind in ('review', 'approval') and recipient = new.owner_id)
          or (kind = 'request' and recipient = old.owner_id and not mandu_private.can_edit_task(
            mandu_private.role_of(new.project_id, recipient), new, recipient)));
  end if;
  return new;
end $$;

create trigger tasks_notify after update on mandu.tasks for each row
when (old.step_position is distinct from new.step_position or old.owner_id is distinct from new.owner_id
  or old.status is distinct from new.status)
execute function mandu_private.notify_step();

create function mandu_private.notify_request() returns trigger language plpgsql
set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
  v_version bigint := 1;
begin
  if tg_op = 'UPDATE' then
    update mandu.notifications set closed_at = now()
      where task_id = new.task_id and kind = v_kind and event_id = new.id and closed_at is null;
  end if;
  if new.state = 'open' then
    if v_kind = 'decision' then v_version := new.version; end if;
    perform mandu_private.notify_task(new.task_id, v_kind, new.id, v_version);
  end if;
  return new;
end $$;

create trigger decisions_notify after insert or update of state on mandu.decision_requests
  for each row execute function mandu_private.notify_request('decision');
create trigger changes_notify after insert or update of state on mandu.task_change_requests
  for each row execute function mandu_private.notify_request('request');

-- AI를 책임지는 사람이 바뀌면 이미 알린 결정 요청만 새 담당자에게 잇는다.
create function mandu_private.transfer_notifications() returns trigger language plpgsql
set search_path = ''
as $$
begin
  insert into mandu.notifications (recipient, task_id, kind, event_id, event_version)
  select new.managed_by, k.id, 'decision', r.id, r.version
  from mandu.decision_requests r join mandu.tasks k on k.id = r.task_id
  where r.requested_by = new.id and r.state = 'open'
    and exists (select 1 from mandu.notifications n where n.task_id = k.id and n.kind = 'decision'
      and n.event_id = r.id and n.event_version = r.version)
    and mandu_private.notification_for(new.managed_by, k, 'decision', r.id, r.version)
  on conflict (task_id, kind, event_id, event_version, recipient) do nothing;
  return new;
end $$;
create trigger users_transfer_notifications after update of managed_by on mandu.users
  for each row when (old.managed_by is distinct from new.managed_by and new.managed_by is not null)
  execute function mandu_private.transfer_notifications();

-- 권한이 바뀌거나 프로젝트가 보관되면 개수에서도 뺀다. 위쪽 줄만 갱신할 때는 제목을 읽지 않는다.
create function mandu.my_notifications(p_offset int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
begin
  return (
    with visible as materialized (
      select n.id, n.public_id, n.kind, n.created_at, n.task_id, n.event_id
      from mandu.notifications n
      join mandu.tasks k on k.id = n.task_id
      join mandu.projects p on p.id = k.project_id and p.state = 'active'
      where n.recipient = v_user and n.read_at is null and n.closed_at is null
        and mandu_private.notification_for(v_user, k, n.kind, n.event_id, n.event_version)
    ), page as (
      select * from visible order by id desc limit case when p_offset is null then 0 else 50 end offset greatest(p_offset, 0)
    )
    select jsonb_build_object('count', (select count(*) from visible), 'items',
      coalesce(jsonb_agg(jsonb_build_object(
        'id', n.public_id, 'kind', n.kind, 'at', n.created_at, 'projectId', p.public_id, 'project', p.name,
        'taskId', k.public_id, 'title', coalesce(r.question, k.title), 'decisionId', r.public_id
      ) order by n.id desc), '[]'::jsonb))
    from page n join mandu.tasks k on k.id = n.task_id join mandu.projects p on p.id = k.project_id
    left join mandu.decision_requests r on n.kind = 'decision' and r.id = n.event_id and r.task_id = k.id
  );
end $$;

-- 읽음은 한 방향이다. 여러 탭에서 같은 알림을 열어도 최초의 시각만 남긴다.
create function mandu.read_notification(p_notification uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_person();
  v_notice mandu.notifications;
  v_project uuid;
begin
  select * into v_notice from mandu.notifications
    where public_id = p_notification and recipient = v_user and closed_at is null for update;
  if not found then perform mandu_private.deny(); end if;
  select p.public_id into v_project from mandu.tasks k join mandu.projects p on p.id = k.project_id
    where k.id = v_notice.task_id and p.state = 'active'
      and mandu_private.notification_for(v_user, k, v_notice.kind, v_notice.event_id, v_notice.event_version);
  if not found then perform mandu_private.deny(); end if;
  if v_notice.read_at is null then
    update mandu.notifications set read_at = now() where id = v_notice.id;
  end if;
  return v_project;
end $$;

grant execute on function mandu.my_notifications(int), mandu.read_notification(uuid) to mandu_app;
