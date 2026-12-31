-- 현재 차례의 지정만 보관한다. 단계표를 다시 저장해도 이미 도달한 순번은 바뀌지 않는다(050).
create table mandu.task_reviewers (
  task_id bigint not null references mandu.tasks(id) on delete cascade,
  position int not null check (position between 1 and 50),
  reviewer_id bigint not null references mandu.users(id),
  primary key (task_id,position)
);
alter table mandu.task_reviewers enable row level security;
create index task_reviewers_user_idx on mandu.task_reviewers(reviewer_id,task_id);

-- 결정함, 대시보드, 알림, 단독 진행, 통과와 되돌림이 같은 조건을 본다.
alter function mandu_private.move_block(text,mandu.tasks,bigint) rename to move_block_without_reviewer;
create function mandu_private.move_block(p_role text,p_task mandu.tasks,p_user bigint) returns text
language sql stable set search_path = '' as $$
  select coalesce(mandu_private.move_block_without_reviewer(p_role,p_task,p_user),
    case when exists(select from mandu.task_reviewers r where r.task_id=p_task.id
      and r.position=p_task.step_position and r.reviewer_id<>p_user) then 'task.other_reviewer' end)
$$;

-- 처음 지정할 때와 현재 리뷰를 다시 맡길 때 같은 자격을 확인한다.
create function mandu_private.eligible_reviewer(k mandu.tasks, actor bigint, candidate bigint, advancing boolean) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  r text := mandu_private.role_of(k.project_id,candidate);
begin
  if r is null or candidate=actor or candidate is not distinct from k.owner_id
     or not exists(select from mandu.users u where u.id=candidate and u.disabled_at is null
       and (u.kind='human' or exists(select from mandu.users m where m.id=u.managed_by and m.disabled_at is null)))
     or (r='agent' and mandu_private.worked_on(k,candidate)) then return false; end if;
  if advancing then
    k.step_position:=k.step_position+1;
    k.submitted_by:=actor;
  elsif candidate is not distinct from k.submitted_by then
    return false;
  end if;
  return mandu_private.move_block_without_reviewer(r,k,candidate) is null;
end $$;

create function mandu_private.next_review(k mandu.tasks, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.task_steps s where s.task_id=k.id and s.position=k.step_position+1
      and s.shape='gate' and s.key<>'approve')
    and (not mandu_private.is_agent(actor) or (actor=k.owner_id and exists(
      select from mandu.task_steps s where s.task_id=k.id and s.position=k.step_position and s.shape='step')))
    and mandu_private.move_block(mandu_private.role_of(k.project_id,actor),k,actor) is null
$$;

-- 리뷰할 사람을 정할 권한과 판단 권한은 별개다. 작업을 만든 것만으로는 지정할 수 없다.
create function mandu_private.can_set_reviewer(k mandu.tasks, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.projects p where p.id=k.project_id and p.state='active')
    and exists(select from mandu.task_steps s where s.task_id=k.id and s.position=k.step_position
      and s.shape='gate' and s.key<>'approve')
    and case mandu_private.role_of(k.project_id,actor)
      when 'owner' then true when 'admin' then true
      when 'member' then actor=k.owner_id when 'agent' then actor=k.owner_id else false end
$$;

-- 호출한 쪽이 업무를 잠그고 권한과 자격을 확인한다. 현재 차례만 갱신하고 단계는 유지한다.
create function mandu_private.replace_reviewer(k mandu.tasks, candidate bigint, automatic boolean) returns bigint
language plpgsql volatile set search_path = '' as $$
declare
  previous bigint;
begin
  select reviewer_id into previous from mandu.task_reviewers where task_id=k.id and position=k.step_position;
  if previous is not distinct from candidate then return k.version; end if;
  if candidate is null then
    delete from mandu.task_reviewers where task_id=k.id and position=k.step_position;
  else
    insert into mandu.task_reviewers(task_id,position,reviewer_id) values(k.id,k.step_position,candidate)
      on conflict(task_id,position) do update set reviewer_id=excluded.reviewer_id;
  end if;
  update mandu.tasks set version=version+1,updated_at=now() where id=k.id returning * into k;
  insert into mandu.task_changes(task_id,version,changed_by,changes)
    values(k.id,k.version,mandu.current_user_id(),jsonb_build_object('reviewer',jsonb_build_object(
      'from',(select display_name from mandu.users where id=previous),
      'to',(select display_name from mandu.users where id=candidate))));
  update mandu.notifications set closed_at=now() where task_id=k.id and closed_at is null
    and kind in ('review','agentReview','reviewerLeft');
  if automatic then
    -- AI 업무 책임자의 알림을 만드는 동안 알림을 받을 관리자가 바뀌지 않게 한다.
    perform 1 from mandu.users where id=k.owner_id and kind='agent' for share;
    perform mandu_private.notify_task(k.id,'reviewerLeft',k.version,1);
  end if;
  if k.held_at is not null then
    -- 보류 중 자동 해제도 수신자를 정하되 실제 열람과 개수는 보류를 푼 뒤에만 허용한다.
    k.held_at:=null;
    insert into mandu.notifications(recipient,task_id,kind,event_id,event_version)
      select u.id,k.id,'review',k.version,1
      from mandu.memberships m join mandu.users u on u.id=m.user_id
      where m.project_id=k.project_id and m.state='active' and u.kind='human' and u.disabled_at is null
        and mandu_private.notification_for(u.id,k,'review',k.version,1);
  else
    perform mandu_private.notify_task(k.id,case when mandu_private.is_agent(candidate) then 'agentReview' else 'review' end,k.version,1);
  end if;
  return k.version;
end $$;

-- 검수와 단계 이동은 기존 입구에서 그대로 처리한다. 새 지정은 같은 트랜잭션 안에서
-- 다음 순번에만 보이므로 현재 단계의 권한에 영향을 주지 않고 이동이 거절되면 함께 취소된다.
revoke execute on function mandu.apply_task_change(uuid,bigint,jsonb,jsonb) from mandu_app;
alter function mandu.apply_task_change(uuid,bigint,jsonb,jsonb) set schema mandu_private;
create function mandu.apply_task_change(target uuid, expected bigint, changes jsonb, verification jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  candidate bigint;
  manager bigint;
  advancing boolean := changes ? 'step';
begin
  if not (changes ? 'reviewerId') then
    return mandu_private.apply_task_change(target,expected,changes,verification);
  end if;
  -- 탈퇴와 같은 순서로 프로젝트를 먼저 잠근다.
  perform 1 from mandu.projects p join mandu.tasks t on t.project_id=p.id
    where t.public_id=target and p.state='active' and mandu_private.role_of(p.id,actor) is not null for share of p;
  if not found then perform mandu_private.deny(); end if;
  k:=mandu_private.lock_task(target,actor);
  perform 1 from mandu.users where id=actor for share;
  if mandu_private.is_agent(actor) then
    perform 1 from mandu.agent_devices where id=mandu_private.require_device(actor) for share;
    perform mandu_private.require_device(actor);
  end if;
  perform mandu_private.require_user();
  if k.version is distinct from expected then raise exception using errcode='MD409'; end if;
  if advancing then
    if mandu_private.next_review(k,actor) is not true then perform mandu_private.deny(); end if;
    if changes->>'step' is distinct from 'next' or changes ?| array['ownerId','status'] then
      perform mandu_private.reject('task.reviewer_invalid');
    end if;
  else
    if mandu_private.can_set_reviewer(k,actor) is not true then perform mandu_private.deny(); end if;
    if changes-'reviewerId'<>'{}'::jsonb then perform mandu_private.reject('task.reviewer_invalid'); end if;
    if changes->'reviewerId'='null'::jsonb then return mandu_private.replace_reviewer(k,null,false); end if;
  end if;
  select u.id,u.managed_by into candidate,manager from mandu.users u join mandu.memberships m on m.user_id=u.id
    where u.public_id=(changes->>'reviewerId')::uuid and m.project_id=k.project_id and m.state='active'
    for share of u,m;
  if manager is not null then perform 1 from mandu.users where id=manager for share; end if;
  if candidate is null or mandu_private.eligible_reviewer(k,actor,candidate,advancing) is not true then
    perform mandu_private.reject('task.reviewer_invalid');
  end if;
  if not advancing then return mandu_private.replace_reviewer(k,candidate,false); end if;
  insert into mandu.task_reviewers(task_id,position,reviewer_id) values(k.id,k.step_position+1,candidate);
  return mandu_private.apply_task_change(target,expected,changes-'reviewerId',verification);
end $$;
grant execute on function mandu.apply_task_change(uuid,bigint,jsonb,jsonb) to mandu_app;

create or replace function mandu_private.task_card(k mandu.tasks) returns jsonb
language sql stable set search_path = '' as $$
  select mandu_private.task_card_before_visits(k) || jsonb_build_object('flowLocked',k.flow_locked,
    'reviewer',(select mandu_private.person(r.reviewer_id) from mandu.task_reviewers r
      where r.task_id=k.id and r.position=k.step_position))
$$;

-- 후보는 실제로 넘길 수 있는 업무 상세에서만 계산한다. 목록에는 현재 지정만 싣는다.
revoke execute on function mandu.task_detail(uuid) from mandu_app;
alter function mandu.task_detail(uuid) set schema mandu_private;
create function mandu.task_detail(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  detail jsonb := mandu_private.task_detail(p_task);
  k mandu.tasks;
begin
  select * into k from mandu.tasks where public_id=p_task;
  if (detail->>'canAdvance')::boolean and mandu_private.next_review(k,actor) then
    detail:=detail || jsonb_build_object('reviewerOptions',array(
      select u.public_id from mandu.memberships m join mandu.users u on u.id=m.user_id
      where m.project_id=k.project_id and m.state='active' and mandu_private.eligible_reviewer(k,actor,u.id,true)));
  end if;
  if mandu_private.can_set_reviewer(k,actor) then
    detail:=detail || jsonb_build_object('currentReviewerOptions',array(
      select u.public_id from mandu.memberships m join mandu.users u on u.id=m.user_id
      where m.project_id=k.project_id and m.state='active' and mandu_private.eligible_reviewer(k,actor,u.id,false)));
  end if;
  return detail;
end $$;
grant execute on function mandu.task_detail(uuid) to mandu_app;

-- 사람은 종에서 직접 확인하고 AI는 내 차례에서 확인한다. AI의 종 알림은 책임지는 사람이 받는다.
alter table mandu.notifications drop constraint notifications_kind_check,
  add check (kind in ('review','approval','returned','decision','request','reinspect','agentReview','reviewerLeft'));
alter function mandu_private.notification_for(bigint,mandu.tasks,text,bigint,bigint) rename to notification_before_reviewer;
create function mandu_private.notification_for(p_user bigint,k mandu.tasks,p_kind text,p_event bigint,p_version bigint)
returns boolean language sql stable set search_path = '' as $$
  select case when p_kind in ('agentReview','reviewerLeft') then
    k.status in ('active','review') and mandu_private.role_of(k.project_id,p_user) in ('owner','admin','member')
    and case when p_kind='agentReview' then k.held_at is null and exists(
      select from mandu.task_reviewers r join mandu.users u on u.id=r.reviewer_id
      where r.task_id=k.id and r.position=k.step_position and u.kind='agent' and u.managed_by=p_user
        and mandu_private.move_block('agent',k,u.id) is null)
    else exists(select from mandu.users u where u.id=k.owner_id
      and (u.id=p_user or (u.kind='agent' and u.managed_by=p_user))) end
  else mandu_private.notification_before_reviewer(p_user,k,p_kind,p_event,p_version) end
$$;

-- 한 번의 단계 이동을 하나의 이력으로 읽을 수 있도록 지정한 이름을 함께 보관한다.
create function mandu_private.log_reviewer() returns trigger
language plpgsql set search_path = '' as $$
declare
  chosen text;
begin
  select u.display_name into chosen from mandu.task_reviewers r join mandu.users u on u.id=r.reviewer_id
    join mandu.task_steps s on s.task_id=r.task_id and s.position=r.position
    where r.task_id=new.task_id and s.key=new.changes #>> '{step,to,key}';
  if found then
    new.changes:=new.changes || jsonb_build_object('reviewer',jsonb_build_object('from',null,'to',chosen));
  end if;
  return new;
end $$;
create trigger changes_reviewer before insert on mandu.task_changes for each row
  when (new.changes ? 'step') execute function mandu_private.log_reviewer();

create function mandu_private.end_review_turn() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status in ('done','canceled') or new.step_position is distinct from old.step_position then
    delete from mandu.task_reviewers where task_id=new.id and position=old.step_position;
    update mandu.notifications set closed_at=now() where task_id=new.id and closed_at is null
      and kind in ('agentReview','reviewerLeft');
    if exists(select from mandu.task_reviewers r where r.task_id=new.id and r.position=new.step_position
      and mandu_private.is_agent(r.reviewer_id)) then
      perform mandu_private.notify_task(new.id,'agentReview',new.version,1);
    end if;
  elsif new.owner_id is distinct from old.owner_id and exists(
    select from mandu.task_reviewers where task_id=new.id and reviewer_id=new.owner_id) then
    perform mandu_private.reject('task.reviewer_invalid');
  end if;
  return new;
end $$;
create trigger tasks_review_turn after update of step_position,status,owner_id on mandu.tasks for each row
  when (old.step_position is distinct from new.step_position or old.status is distinct from new.status
    or old.owner_id is distinct from new.owner_id) execute function mandu_private.end_review_turn();

-- 참여 자격을 잃은 프로젝트만 해제한다. 계정이 정지되면 그 사람이 책임지는 AI도 판단할 수 없다.
create function mandu_private.release_reviewer() returns trigger
language plpgsql set search_path = '' as $$
declare
  k mandu.tasks;
  project bigint;
  account bigint;
begin
  if tg_table_name='memberships' then
    project:=new.project_id;
    account:=new.user_id;
  else
    account:=new.id;
  end if;
  for k in select t.* from mandu.tasks t join mandu.task_reviewers r
    on r.task_id=t.id and r.position=t.step_position
    where (project is null or t.project_id=project)
      and (r.reviewer_id=account or (project is null and r.reviewer_id in
        (select id from mandu.users where managed_by=account)))
    order by t.id for update of t nowait
  loop
    -- 여러 업무를 해제하는 사이에 이미 교체된 리뷰어는 건드리지 않는다.
    if exists(select from mandu.task_reviewers r join mandu.users u on u.id=r.reviewer_id
      where r.task_id=k.id and r.position=k.step_position
        and (u.id=account or (project is null and u.managed_by=account))) then
      perform mandu_private.replace_reviewer(k,null,true);
    end if;
  end loop;
  return new;
exception when lock_not_available then
  -- 검수는 업무를 먼저 잠근다. 서로 기다리지 않고 구성원 변경 전체를 취소한다.
  raise exception using errcode='MD409';
end $$;
create trigger memberships_release_reviewer after update of state,role on mandu.memberships for each row
  when (old.state='active' and (new.state<>'active' or (old.role<>'viewer' and new.role='viewer')))
  execute function mandu_private.release_reviewer();
create trigger users_release_reviewer after update of disabled_at on mandu.users for each row
  when (old.disabled_at is null and new.disabled_at is not null) execute function mandu_private.release_reviewer();

-- 034와 같이 열린 알림의 수신자와 공개 번호를 바꾼다. 열람 시 프로젝트 참여 여부를 다시 검사한다.
create function mandu_private.transfer_review_notifications() returns trigger
language plpgsql set search_path = '' as $$
begin
  update mandu.notifications n
     set recipient=new.managed_by, public_id=gen_random_uuid(), read_at=null, created_at=now()
    from mandu.tasks k
   where k.id=n.task_id and n.recipient=old.managed_by and n.closed_at is null
     and ((n.kind='reviewerLeft' and k.owner_id=new.id)
       or (n.kind='agentReview' and exists(select from mandu.task_reviewers r
         where r.task_id=k.id and r.position=k.step_position and r.reviewer_id=new.id)));
  return new;
end $$;
create trigger users_transfer_review_notifications after update of managed_by on mandu.users
  for each row when (old.managed_by is distinct from new.managed_by and new.managed_by is not null)
  execute function mandu_private.transfer_review_notifications();

-- 019의 내 업무 목록에 지금 리뷰를 맡은 업무를 포함한다.
create or replace function mandu.project_task_page(p_project uuid, p_mine boolean, p_status text, p_query text, p_limit int, p_offset int) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint;
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_query text := nullif(lower(btrim(coalesce(p_query, ''))), '');
begin
  select p.id into v_project_id from mandu.projects p where p.public_id = p_project;
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  if p_status is not null and p_status not in ('todo', 'active', 'review', 'done', 'canceled') then perform mandu_private.reject('task.status_invalid'); end if;
  return (
    with found as materialized (
      select k from mandu.tasks k
      where k.project_id = v_project_id
        and (not coalesce(p_mine, true) or k.owner_id = v_user or exists (select from mandu.task_reviewers r
          where r.task_id=k.id and r.position=k.step_position and r.reviewer_id=v_user))
        and case when p_status is null then k.status <> 'canceled' else k.status = p_status end
        -- 값을 패턴으로 쓰지 않는다(%, _가 든 글도 그대로 찾는다).
        and (v_query is null or position(v_query in lower(k.title)) > 0)
    ), page as (
      select f.k from found f
      order by array_position(array['todo', 'active', 'review', 'done', 'canceled'], (f.k).status), (f.k).position, (f.k).id
      limit v_limit offset v_offset
    )
    select jsonb_build_object(
      'total', (select count(*) from found),
      'limit', v_limit,
      'offset', v_offset,
      'items', (
        select coalesce(jsonb_agg(mandu_private.task_card(g.k)
          order by array_position(array['todo', 'active', 'review', 'done', 'canceled'], (g.k).status), (g.k).position, (g.k).id), '[]'::jsonb)
        from page g))
  );
end $$;
