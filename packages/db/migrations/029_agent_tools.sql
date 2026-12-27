-- AI 도구를 더한다: Codex와 Antigravity의 작업 과정도 Claude Code와 같은 표에 남긴다.
-- 도구의 이름은 훅이 알려 준 값이다. 화면에 보이는 데만 쓰고 권한의 근거로 쓰지 않는다.

alter table mandu.agent_work
  drop constraint agent_work_tool_check,
  add constraint agent_work_tool_check check (tool in ('claude-code', 'codex', 'antigravity'));

-- 028의 함수와 같고, 받는 도구의 이름만 늘린다. 돌려주는 값과 규칙은 그대로다.
create or replace function mandu.agent_signal(p_session bytea, p_tool text, p_signal text, p_at timestamptz, p_task uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_device bigint := mandu_private.require_device(v_user);
  v_at timestamptz := least(p_at, now() + interval '1 minute');
  v_task mandu.tasks;
  v_work mandu.agent_work;
  v_progress timestamptz;
begin
  if p_session is null or octet_length(p_session) <> 32 or p_at is null or p_tool is null or p_tool not in ('claude-code', 'codex', 'antigravity')
     or p_signal is null or p_signal not in ('link', 'activity', 'stop', 'end') or (p_signal = 'link') <> (p_task is not null) then
    perform mandu_private.reject('activity.invalid');
  end if;
  -- 같은 세션의 신호가 동시에 와도 하나씩 처리한다.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mandu.agent_work:' || v_device || ':' || encode(p_session, 'hex'), 0));

  if p_signal = 'link' then
    -- 떠나는 업무도 함께 번호 순서로 잠근다. 새 업무를 볼 수 있는지는 바로 아래에서 확인한다.
    perform 1 from mandu.tasks k
    where k.public_id = p_task or k.id = (select w.task_id from mandu.agent_work w where w.device_id = v_device and w.session_key = p_session and w.ended_at is null)
    order by k.id for update;
    v_task := mandu_private.lock_task(p_task, v_user);
    if mandu_private.role_of(v_task.project_id, v_user) is distinct from 'agent' or v_task.owner_id is distinct from v_user then perform mandu_private.deny(); end if;
  end if;

  -- 이 세션의 가장 최근 구간. 여기서 행을 잠그지 않는다(뒤에서 업무를 잠글 수 있다). 같은 세션의 신호는 위의 잠금이 줄 세우고,
  -- 그사이 트리거가 끝낸 구간은 아래의 고치기가 ended_at을 다시 보고 건드리지 않는다.
  select * into v_work from mandu.agent_work w
  where w.device_id = v_device and w.session_key = p_session order by w.ended_at is null desc, w.signal_at desc, w.id desc limit 1;

  -- 이미 반영한 신호보다 늦지 않은 것만 반영한다. 늦거나 겹친 신호는 아무것도 바꾸지 않는다.
  if v_work.id is null or v_at > v_work.signal_at then
    if p_signal = 'link' and mandu_private.agent_can_work(v_task, v_user) and (v_work.id is null or v_work.ended_at is not null or v_work.task_id <> v_task.id)
       and mandu_private.lock_agent_scope(v_task.id, v_user, v_device) then
      if v_work.id is not null and v_work.ended_at is null then
        update mandu.agent_work w set state = 'ended', signal_at = v_at, ended_at = now(), end_reason = 'switched' where w.id = v_work.id and w.ended_at is null;
      end if;
      perform mandu_private.open_agent_work(v_task.id, v_user, v_device, p_session, p_tool, v_at);
    elsif v_work.id is not null and v_work.ended_at is null then
      -- 권한은 신호마다 다시 본다. 트리거가 놓친 변경이 있어도 볼 수 없는 업무에 이어져 있지 않게 한다.
      if not (select mandu_private.agent_can_work(k, v_user) from mandu.tasks k where k.id = v_work.task_id) then
        update mandu.agent_work w set state = 'ended', signal_at = v_at, ended_at = now(), end_reason = 'task' where w.id = v_work.id and w.ended_at is null;
      elsif p_signal = 'end' then
        update mandu.agent_work w set state = 'ended', signal_at = v_at, active_at = now(), ended_at = now(), end_reason = 'session' where w.id = v_work.id and w.ended_at is null;
      else
        update mandu.agent_work w set state = case when p_signal = 'stop' then 'waiting' else 'working' end, signal_at = v_at, active_at = now() where w.id = v_work.id and w.ended_at is null;
      end if;
    elsif v_work.id is not null and p_signal = 'activity' and v_work.end_reason = 'session' then
      -- 끝난 대화를 다시 연 것이다. 그 대화가 하던 업무를 아직 할 수 있으면 이어받는다.
      select * into v_task from mandu.tasks k where k.id = v_work.task_id for update;
      if found and mandu_private.agent_can_work(v_task, v_user) and mandu_private.lock_agent_scope(v_task.id, v_user, v_device) then
        perform mandu_private.open_agent_work(v_task.id, v_user, v_device, p_session, p_tool, v_at);
      end if;
    end if;
  end if;

  select * into v_work from mandu.agent_work w where w.device_id = v_device and w.session_key = p_session and w.ended_at is null;
  if v_work.id is null then return jsonb_build_object('taskId', null, 'progressDue', false); end if;
  if p_signal = 'stop' then
    select max(p.created_at) into v_progress from mandu.task_progress p where p.task_id = v_work.task_id;
  end if;
  return jsonb_build_object('taskId', (select k.public_id from mandu.tasks k where k.id = v_work.task_id),
    'progressDue', p_signal = 'stop' and greatest(v_progress, v_work.started_at) <= now() - mandu_private.agent_idle_limit());
end $$;

-- 028의 함수와 같고, 작업 기록의 시작, 이어받음, 종료에 도구를 싣는다. 진행 상황은 훅이 아니라 도구 호출로 적은 것이라 도구를 모른다(null).
create or replace function mandu.task_agent_work(p_task uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks;
begin
  select * into v_task from mandu.tasks k where k.public_id = p_task;
  if v_task.id is null or mandu_private.role_of(v_task.project_id, v_user) is null then perform mandu_private.deny(); end if;
  return (
    with work as materialized (
      select w from mandu.agent_work w where w.task_id = v_task.id
    ), log as materialized (
      -- 같은 시각이면 끝난 것이 먼저 일어난 일이다. 이어받아 끝난 구간은 이어받은 기록 하나로 충분하다.
      select (q.w).started_at as at, 2 as turn, (q.w).id, case when (q.w).resumed then 'resumed' else 'started' end as kind, (q.w).user_id, (q.w).device_id, (q.w).tool from work q
      union all
      select (q.w).ended_at, 1, (q.w).id, 'ended', (q.w).user_id, (q.w).device_id, (q.w).tool from work q where (q.w).ended_at is not null and (q.w).end_reason <> 'taken_over'
      union all
      select p.created_at, 3, p.id, 'progress', p.written_by, p.device_id, null from mandu.task_progress p where p.task_id = v_task.id
    )
    select jsonb_build_object(
      'now', now(),
      'sessions', coalesce(
        (select jsonb_agg(mandu_private.agent_work_view(q.w) order by (q.w).active_at desc, (q.w).id desc) from work q where (q.w).ended_at is null),
        (select jsonb_build_array(mandu_private.agent_work_view(q.w)) from work q order by (q.w).ended_at desc, (q.w).id desc limit 1),
        '[]'::jsonb),
      'progress', mandu_private.latest_progress(v_task.id),
      'log', (select coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'at', l.at, 'by', mandu_private.person(l.user_id),
          'device', (select d.name from mandu.agent_devices d where d.id = l.device_id), 'tool', l.tool) order by l.at desc, l.turn desc, l.id desc), '[]'::jsonb)
        from (select * from log order by at desc, turn desc, id desc limit 50) l),
      'logTotal', (select count(*) from log))
  );
end $$;
