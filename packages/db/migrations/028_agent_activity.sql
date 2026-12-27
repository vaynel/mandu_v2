-- 028. AI의 작업 과정: 세션과 업무의 연결, 활동 신호, 진행 상황
--
-- 1. 작업 구간(mandu.agent_work). AI 도구의 대화(세션) 하나가 업무 하나를 붙잡고 일한 동안이다. 훅이 보낸 신호로 만들고 고친다.
--    - 활동은 행을 더하지 않고 고친다. 남는 기록은 시작, 이어받음, 종료(이 표)와 진행 상황(mandu.task_progress)뿐이다.
--    - 한 세션은 한 번에 업무 하나에만 이어진다. 다른 업무에 쓰기를 하면 앞의 구간이 끝난다.
--    - 세션을 구분하는 값은 AI 도구의 세션 번호가 아니라, 그 서버에만 있는 열쇠로 만든 되돌릴 수 없는 값(32바이트)이다.
--    - 신호의 값은 권한의 근거가 아니다. 계정과 서버는 토큰 인증이 찾은 값이고, 이을 수 있는지는 책임자, 구성원, 단계로 여기서 다시 판단한다.
-- 2. 상태는 작업 중(working), 입력 대기(waiting), 종료(ended)를 저장한다. 확인 필요(attention)는 저장하지 않고 조회할 때
--    마지막 활동에서 30분이 지났는지로 계산한다(mandu_private.agent_work_state).
-- 3. 늦거나 겹친 신호는 상태와 시각을 과거로 되돌리지 않는다. 같은 세션의 신호끼리 보낸 쪽의 시각(signal_at)으로 견준다.
--    화면에 보이는 시각은 서버의 시각이다. 보낸 쪽의 시계가 앞서 있어도 뒤의 신호가 막히지 않게 1분보다 앞선 시각은 줄인다.
-- 4. 연결이 끝나는 때: 대화가 끝남, 다른 업무로 옮김, 업무가 작업 단계를 벗어남(리뷰로 넘김, 완료, 취소, 시작 취소), 책임자가 바뀜,
--    다른 대화가 이어받음, 서버를 끊음, 프로젝트에서 빠짐, 프로젝트를 보관함, 계정을 정지함.
-- 5. 진행 상황(mandu.task_progress)은 완료한 작업, 남은 작업, 다음 작업이다. 업무의 작업 결과와 다른 칸이고 업무의 버전을 올리지 않는다.
--    적은 것은 작업한 것으로 센다(agent_worked_on). 진행 상황만 적고 책임자가 바뀐 AI가 그 업무를 스스로 통과시키지 못한다.
-- 6. 한도: 끝나지 않은 구간은 계정마다 50개, 구간과 진행 상황의 기록은 업무마다 200건. 넘으면 오래된 것부터 정리한다.
--    정리해도 진행 상황은 쓴 계정마다 가장 최근 것 하나를 남긴다. 5의 근거가 사라지지 않게 하려는 것이다.
--
-- 잠금 순서: 세션의 자문 잠금, 업무 행(여럿이면 번호 순서), 범위 행(AI 계정, 프로젝트, 구성원, 서버의 순서로 for share), 작업 구간 행(번호 순서).
--    - 다른 업무로 옮길 때는 떠나는 업무와 새 업무를 함께 잠근다. 두 대화가 서로의 업무로 옮기거나 책임자 변경과 겹쳐도 엇갈리지 않는다.
--    - 구간을 새로 열기 전에 범위 행을 잠그고 다시 확인한다. 서버 끊기, 구성원 제외, 보관, 정지와 겹쳐 열린 구간이 남지 않는다.
--      그 일을 하는 함수들은 범위 행을 잠근 채 구간만 고치고 업무를 잠그지 않는다. 범위 행이나 구간을 잠근 채 업무를 잠그는 함수를 만들지 않는다.
--    - 한도를 넘어 정리할 때는 잠긴 행을 건너뛴다.

create table mandu.agent_work (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  user_id bigint not null,
  user_kind text generated always as ('agent'::text) stored,
  device_id bigint not null references mandu.agent_devices (id) on delete cascade,
  -- AI 도구의 종류. 다른 도구를 더할 때 이 제약에 이름을 더한다.
  tool text not null check (tool in ('claude-code')),
  session_key bytea not null check (octet_length(session_key) = 32),
  -- 앞서 일한 구간이 있는 업무를 이어받았는지. 거짓이면 이 업무의 첫 구간이다.
  resumed boolean not null,
  state text not null default 'working' check (state in ('working', 'waiting', 'ended')),
  -- 마지막으로 반영한 신호의 시각(보낸 쪽의 시계). 같은 세션의 신호의 앞뒤를 가리는 데만 쓴다.
  signal_at timestamptz not null,
  -- 마지막 활동의 시각(서버의 시계).
  active_at timestamptz not null default now(),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  -- session: 대화가 끝남, switched: 다른 업무로 옮김, task: 업무의 단계나 책임자가 바뀜, taken_over: 다른 대화가 이어받음
  -- disconnected: 서버를 끊거나 계정을 정지함, left: 프로젝트에서 빠지거나 보관함, limit: 한도를 넘어 정리함
  end_reason text check (end_reason in ('session', 'switched', 'task', 'taken_over', 'disconnected', 'left', 'limit')),
  constraint agent_work_agent_fkey foreign key (user_id, user_kind) references mandu.users (id, kind) on delete cascade,
  constraint agent_work_ended_check check ((state = 'ended') = (ended_at is not null) and (ended_at is null) = (end_reason is null))
);
-- 한 세션은 한 번에 업무 하나에만 이어진다.
create unique index agent_work_live_session_key on mandu.agent_work (device_id, session_key) where ended_at is null;
create index agent_work_session_idx on mandu.agent_work (device_id, session_key, id desc);
create index agent_work_task_idx on mandu.agent_work (task_id, id desc);
create index agent_work_user_idx on mandu.agent_work (user_id, active_at) where ended_at is null;
create index agent_work_user_id_idx on mandu.agent_work (user_id);
-- 현황은 업무마다 끝나지 않은 구간과 마지막에 끝난 구간만 읽는다. 업무마다 200건까지 쌓이는 끝난 구간을 훑지 않는다.
create index agent_work_live_task_idx on mandu.agent_work (task_id, id) where ended_at is null;
create index agent_work_ended_task_idx on mandu.agent_work (task_id, ended_at desc, id desc) where ended_at is not null;
-- 정책을 두지 않고 앱 계정에 테이블 권한도 주지 않는다. 앱 계정은 아래 함수로만 닿는다.
alter table mandu.agent_work enable row level security;

create table mandu.task_progress (
  id bigint generated always as identity primary key,
  task_id bigint not null references mandu.tasks (id) on delete cascade,
  written_by bigint not null,
  written_by_kind text generated always as ('agent'::text) stored,
  device_id bigint default nullif(current_setting('mandu.device_id', true), '')::bigint references mandu.agent_devices (id) on delete set null,
  done text not null check (length(done) <= 2000),
  remaining text not null check (length(remaining) <= 2000),
  next text not null check (length(next) <= 1000),
  created_at timestamptz not null default now(),
  constraint task_progress_agent_fkey foreign key (written_by, written_by_kind) references mandu.users (id, kind) on delete restrict,
  constraint task_progress_text_check check (done <> '' or remaining <> '' or next <> '')
);
create index task_progress_task_idx on mandu.task_progress (task_id, id desc);
create index task_progress_written_by_idx on mandu.task_progress (written_by, task_id, id desc);
create index task_progress_device_id_idx on mandu.task_progress (device_id) where device_id is not null;
alter table mandu.task_progress enable row level security;

-- ---------------------------------------------------------------------------
-- 내부 도우미
-- ---------------------------------------------------------------------------

-- 활동이 없으면 확인이 필요하다고 보는 시간. 진행 상황을 다시 청하는 간격도 같다.
create function mandu_private.agent_idle_limit() returns interval
language sql immutable
set search_path = ''
as $$ select interval '30 minutes' $$;

-- 보여 줄 상태. 확인 필요는 작업 중에 활동이 없을 때만이다. 입력 대기는 사람의 답을 기다리는 것이라 오래돼도 그대로다.
create function mandu_private.agent_work_state(w mandu.agent_work) returns text
language sql stable
set search_path = ''
as $$
  select case when w.state = 'working' and w.active_at <= now() - mandu_private.agent_idle_limit() then 'attention' else w.state end
$$;

-- 그 AI가 지금 이 업무의 작업을 하고 있을 수 있는지: 활성 프로젝트의 구성원이고, 책임자이고, 지금 단계가 작업 단계다.
-- 판단 단계로 넘긴 업무는 작업을 마친 것으로 본다. 되돌아오면 다시 이을 수 있다.
create function mandu_private.agent_can_work(k mandu.tasks, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select k.owner_id is not distinct from p_user and k.status in ('active', 'review')
    and mandu_private.role_of(k.project_id, p_user) is not distinct from 'agent'
    and exists (select 1 from mandu.projects p where p.id = k.project_id and p.state = 'active')
    and exists (select 1 from mandu.task_steps s where s.task_id = k.id and s.position = k.step_position and s.shape = 'step')
$$;

-- 이 요청을 보낸 서버. 토큰 인증이 찾아 범위에 건 값이고, 이 계정의 끊지 않은 서버일 때만 통과한다.
create function mandu_private.require_device(p_user bigint) returns bigint
language plpgsql stable
set search_path = ''
as $$
declare
  v_device bigint := nullif(current_setting('mandu.device_id', true), '')::bigint;
begin
  if v_device is null or not exists (select 1 from mandu.agent_devices d where d.id = v_device and d.user_id = p_user and d.disconnected_at is null) then
    perform mandu_private.deny();
  end if;
  return v_device;
end $$;

-- 024의 정의에 진행 상황을 더했다. 진행 상황은 업무 이력(mandu.task_changes)에 넣지 않으므로 여기서 따로 센다.
create or replace function mandu_private.agent_worked_on(p_task_id bigint, p_user bigint) returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from mandu.task_changes c
    where c.task_id = p_task_id and c.changed_by = p_user
      -- 자동으로 닫힌 결정 요청의 기록에는 이 칸 하나만 있다. 업무를 옮긴 사람이 적히지만 그 사람이 업무를 고친 것은 아니다.
      and not c.changes ? 'decisionClosed'
      and not coalesce(
        case when c.changes ? 'step' then exists (
          select 1 from mandu.task_steps s
          where s.task_id = c.task_id and s.key = c.changes #>> '{step,from,key}' and s.shape = 'gate')
        else c.changes #>> '{status,to}' = 'done' end, false)
  ) or exists (select 1 from mandu.task_progress p where p.task_id = p_task_id and p.written_by = p_user)
$$;

-- ---------------------------------------------------------------------------
-- 연결이 끝나는 때. 어느 경로로 바꾸든 같게 트리거로 끝낸다
-- ---------------------------------------------------------------------------

-- 고른 구간을 끝낸다. 여러 개를 언제나 번호 순서로 잠가, 동시에 끝내는 다른 요청과 엇갈리지 않게 한다. 그사이 끝난 것은 건드리지 않는다.
create function mandu_private.end_agent_work(p_ids bigint[], p_reason text) returns void
language plpgsql volatile
set search_path = ''
as $$
begin
  perform 1 from mandu.agent_work w where w.id = any (p_ids) order by w.id for update;
  update mandu.agent_work w set state = 'ended', ended_at = now(), end_reason = p_reason where w.id = any (p_ids) and w.ended_at is null;
end $$;

create function mandu_private.end_task_agent_work() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.end_agent_work(array(
    select w.id from mandu.agent_work w where w.task_id = new.id and w.ended_at is null and not mandu_private.agent_can_work(new, w.user_id)), 'task');
  return null;
end $$;

create trigger tasks_end_agent_work
  after update of status, step_position, owner_id on mandu.tasks
  for each row
  when (old.status is distinct from new.status or old.step_position is distinct from new.step_position or old.owner_id is distinct from new.owner_id)
  execute function mandu_private.end_task_agent_work();

create function mandu_private.end_device_agent_work() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.end_agent_work(array(select w.id from mandu.agent_work w where w.device_id = new.id and w.ended_at is null), 'disconnected');
  return null;
end $$;

create trigger agent_devices_end_agent_work
  after update of disconnected_at on mandu.agent_devices
  for each row when (old.disconnected_at is null and new.disconnected_at is not null)
  execute function mandu_private.end_device_agent_work();

create function mandu_private.end_account_agent_work() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.end_agent_work(array(select w.id from mandu.agent_work w where w.user_id = new.id and w.ended_at is null), 'disconnected');
  return null;
end $$;

create trigger users_end_agent_work
  after update of disabled_at on mandu.users
  for each row when (old.disabled_at is null and new.disabled_at is not null and new.kind = 'agent')
  execute function mandu_private.end_account_agent_work();

create function mandu_private.end_member_agent_work() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.end_agent_work(array(
    select w.id from mandu.agent_work w join mandu.tasks k on k.id = w.task_id where w.user_id = new.user_id and w.ended_at is null and k.project_id = new.project_id), 'left');
  return null;
end $$;

create trigger memberships_end_agent_work
  after update of state on mandu.memberships
  for each row when (old.state = 'active' and new.state <> 'active')
  execute function mandu_private.end_member_agent_work();

create function mandu_private.end_project_agent_work() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform mandu_private.end_agent_work(array(
    select w.id from mandu.agent_work w join mandu.tasks k on k.id = w.task_id where w.ended_at is null and k.project_id = new.id), 'left');
  return null;
end $$;

create trigger projects_end_agent_work
  after update of state on mandu.projects
  for each row when (old.state = 'active' and new.state <> 'active')
  execute function mandu_private.end_project_agent_work();

-- ---------------------------------------------------------------------------
-- AI가 하는 일: 신호 보내기, 진행 상황 적기
-- ---------------------------------------------------------------------------

-- 구간을 열기 전에 계정, 프로젝트, 구성원, 서버의 지금 상태를 잠그고 확인한다. 부르는 쪽이 업무를 먼저 잠근다.
-- 서버 끊기나 구성원 제외가 먼저 끝났으면 거짓이고, 이쪽이 먼저면 그쪽이 기다렸다가 방금 연 구간까지 끝낸다.
create function mandu_private.lock_agent_scope(p_task_id bigint, p_user bigint, p_device bigint) returns boolean
language plpgsql volatile
set search_path = ''
as $$
declare
  v_project_id bigint := (select k.project_id from mandu.tasks k where k.id = p_task_id);
begin
  perform 1 from mandu.users u where u.id = p_user and u.disabled_at is null for share;
  if not found then return false; end if;
  perform 1 from mandu.projects p where p.id = v_project_id and p.state = 'active' for share;
  if not found then return false; end if;
  perform 1 from mandu.memberships m where m.project_id = v_project_id and m.user_id = p_user and m.state = 'active' for share;
  if not found then return false; end if;
  perform 1 from mandu.agent_devices d where d.id = p_device and d.user_id = p_user and d.disconnected_at is null for share;
  return found;
end $$;

-- 이 세션의 새 구간을 연다. 부르는 쪽이 세션, 업무, 범위 행을 잠그고 agent_can_work를 확인한 뒤에 부른다.
--   - 같은 세션이 이 업무를 떠난 지 10분 안이고 그사이 다른 구간이 없었으면 그 구간을 되살린다. 잠깐 다른 업무를 고치고 온 것을 종료와 이어받음으로 남기지 않는다.
--   - 답을 기다리거나 활동이 끊긴 다른 대화의 구간은 끝낸다(이어받음). 지금 활동 중인 다른 대화의 구간은 그대로 두어, 둘이 겹친 것이 화면에 보이게 한다.
create function mandu_private.open_agent_work(p_task_id bigint, p_user bigint, p_device bigint, p_session bytea, p_tool text, p_at timestamptz) returns void
language plpgsql volatile
set search_path = ''
as $$
declare
  v_last mandu.agent_work;
begin
  select * into v_last from mandu.agent_work w where w.task_id = p_task_id order by w.id desc limit 1;
  if v_last.device_id = p_device and v_last.session_key = p_session and v_last.ended_at > now() - interval '10 minutes'
     and v_last.end_reason in ('session', 'switched') then
    update mandu.agent_work w set state = 'working', signal_at = p_at, active_at = now(), ended_at = null, end_reason = null where w.id = v_last.id;
    return;
  end if;
  perform mandu_private.end_agent_work(array(
    select w.id from mandu.agent_work w where w.task_id = p_task_id and w.ended_at is null and mandu_private.agent_work_state(w) in ('waiting', 'attention')), 'taken_over');
  insert into mandu.agent_work (task_id, user_id, device_id, tool, session_key, resumed, signal_at)
  values (p_task_id, p_user, p_device, p_tool, p_session, v_last.id is not null, p_at);

  -- 한도. 이 업무의 오래된 끝난 구간을 지우고, 이 계정의 끝나지 않은 구간이 너무 많으면 활동이 오래된 것부터 끝낸다.
  delete from mandu.agent_work w where w.id in (
    select x.id from mandu.agent_work x where x.task_id = p_task_id and x.ended_at is not null order by x.id desc offset 199 for update skip locked);
  update mandu.agent_work w set state = 'ended', ended_at = now(), end_reason = 'limit' where w.id in (
    select x.id from mandu.agent_work x where x.user_id = p_user and x.ended_at is null order by x.active_at desc, x.id desc offset 50 for update skip locked);
end $$;

-- 훅이 보낸 신호 하나를 반영한다.
--   link      자기 업무에 쓰기를 했다. p_task가 그 업무다. 이 신호만 세션을 업무에 잇는다
--   activity  도구를 썼다
--   stop      답을 마치고 사용자의 입력을 기다린다
--   end       대화가 끝났다
-- 남의 업무, 없는 업무, 구성원이 아닌 프로젝트의 업무에 이으려는 신호는 같은 거절이다. 자기 업무여도 작업 단계가 아니면 잇지 않는다.
-- 돌려주는 값: taskId는 이 세션이 지금 이어져 있는 업무(없으면 null). 이으려던 업무와 다를 수 있다. progressDue는 진행 상황을 청할 때가 됐는지(stop에만 참일 수 있다).
create function mandu.agent_signal(p_session bytea, p_tool text, p_signal text, p_at timestamptz, p_task uuid) returns jsonb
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
  if p_session is null or octet_length(p_session) <> 32 or p_at is null or p_tool is distinct from 'claude-code'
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

-- 진행 상황의 칸 하나. 보이지 않는 문자와 앞뒤의 빈칸을 뺀다(026).
create function mandu_private.progress_text(p_text text, p_max int) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := mandu_private.visible_text(p_text);
begin
  if length(v_text) > p_max then perform mandu_private.reject('progress.text_too_long'); end if;
  return v_text;
end $$;

-- 책임자인 AI가 작업 단계의 자기 업무에 진행 상황을 남긴다. 앞의 것을 고치지 않고 새로 쌓는다. 업무의 버전은 올리지 않는다.
-- 업무가 속한 프로젝트의 식별자를 돌려준다.
create function mandu.record_progress(p_task uuid, p_done text, p_remaining text, p_next text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_task mandu.tasks := mandu_private.lock_task(p_task, v_user);
  v_done text := mandu_private.progress_text(p_done, 2000);
  v_remaining text := mandu_private.progress_text(p_remaining, 2000);
  v_next text := mandu_private.progress_text(p_next, 1000);
begin
  if mandu_private.role_of(v_task.project_id, v_user) is distinct from 'agent' or v_task.owner_id is distinct from v_user then perform mandu_private.deny(); end if;
  perform mandu_private.require_active_project(v_task.project_id);
  if not mandu_private.agent_can_work(v_task, v_user) then perform mandu_private.reject('progress.task_not_active'); end if;
  if v_done = '' and v_remaining = '' and v_next = '' then perform mandu_private.reject('progress.text_required'); end if;

  insert into mandu.task_progress (task_id, written_by, done, remaining, next) values (v_task.id, v_user, v_done, v_remaining, v_next);
  -- 오래된 것부터 정리하되, 쓴 계정마다 가장 최근 것은 남긴다(agent_worked_on의 근거).
  delete from mandu.task_progress p
  where p.id in (select x.id from mandu.task_progress x where x.task_id = v_task.id order by x.id desc offset 200)
    and exists (select 1 from mandu.task_progress x where x.task_id = p.task_id and x.written_by = p.written_by and x.id > p.id);
  return (select p.public_id from mandu.projects p where p.id = v_task.project_id);
end $$;

-- ---------------------------------------------------------------------------
-- 조회
-- ---------------------------------------------------------------------------

create function mandu_private.progress_view(p_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object('done', p.done, 'remaining', p.remaining, 'next', p.next, 'by', mandu_private.person(p.written_by),
    'device', (select d.name from mandu.agent_devices d where d.id = p.device_id), 'at', p.created_at)
  from mandu.task_progress p where p.id = p_id
$$;

-- 이 업무의 가장 최근 진행 상황. 없으면 null.
create function mandu_private.latest_progress(p_task_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select mandu_private.progress_view((select p.id from mandu.task_progress p where p.task_id = p_task_id order by p.id desc limit 1))
$$;

-- 구간 하나. 세션을 구분하는 값은 싣지 않는다. 서버는 책임지는 사람이 정한 이름만 싣는다.
create function mandu_private.agent_work_view(w mandu.agent_work) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object('id', w.public_id, 'agent', mandu_private.person(w.user_id),
    'device', (select d.name from mandu.agent_devices d where d.id = w.device_id),
    'tool', w.tool, 'state', mandu_private.agent_work_state(w), 'startedAt', w.started_at, 'activeAt', w.active_at, 'endedAt', w.ended_at)
$$;

-- 프로젝트의 AI 작업 현황. 끝나지 않은 구간 전부와, 다른 구간이 없는 업무의 최근 하루에 끝난 마지막 구간. 확인 필요가 먼저다.
create function mandu.project_agent_work(p_project uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_project_id bigint := (select p.id from mandu.projects p where p.public_id = p_project);
begin
  if v_project_id is null or mandu_private.role_of(v_project_id, v_user) is null then perform mandu_private.deny(); end if;
  return (
    with found as materialized (
      select live.w, k.public_id as task, k.title
      from mandu.tasks k
      cross join lateral (select w from mandu.agent_work w where w.task_id = k.id and w.ended_at is null) live
      where k.project_id = v_project_id
      union all
      select last.w, k.public_id, k.title
      from mandu.tasks k
      cross join lateral (select w from mandu.agent_work w where w.task_id = k.id and w.ended_at is not null order by w.ended_at desc, w.id desc limit 1) last
      where k.project_id = v_project_id and (last.w).ended_at > now() - interval '1 day'
        and not exists (select 1 from mandu.agent_work x where x.task_id = k.id and x.ended_at is null)
    ), placed as (
      select f.*, row_number() over (order by array_position(array['attention', 'working', 'waiting', 'ended'], mandu_private.agent_work_state(f.w)), (f.w).active_at desc, (f.w).id desc) as place from found f
    )
    -- now는 화면이 지난 시간과 확인 필요를 스스로 다시 계산할 때의 기준이다. 보는 쪽의 시계가 어긋나 있어도 맞는다.
    select jsonb_build_object('now', now(), 'total', (select count(*) from found),
      'items', coalesce((select jsonb_agg(mandu_private.agent_work_view(p.w) || jsonb_build_object(
        'task', jsonb_build_object('id', p.task, 'title', p.title), 'progress', mandu_private.latest_progress((p.w).task_id)) order by p.place)
        from placed p where p.place <= 50), '[]'::jsonb))
  );
end $$;

-- 업무 하나의 AI 작업: 지금의 구간(없으면 마지막에 끝난 구간), 최근 진행 상황, 작업 기록(최근 것부터 50건).
create function mandu.task_agent_work(p_task uuid) returns jsonb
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
      select (q.w).started_at as at, 2 as turn, (q.w).id, case when (q.w).resumed then 'resumed' else 'started' end as kind, (q.w).user_id, (q.w).device_id from work q
      union all
      select (q.w).ended_at, 1, (q.w).id, 'ended', (q.w).user_id, (q.w).device_id from work q where (q.w).ended_at is not null and (q.w).end_reason <> 'taken_over'
      union all
      select p.created_at, 3, p.id, 'progress', p.written_by, p.device_id from mandu.task_progress p where p.task_id = v_task.id
    )
    select jsonb_build_object(
      'now', now(),
      'sessions', coalesce(
        (select jsonb_agg(mandu_private.agent_work_view(q.w) order by (q.w).active_at desc, (q.w).id desc) from work q where (q.w).ended_at is null),
        (select jsonb_build_array(mandu_private.agent_work_view(q.w)) from work q order by (q.w).ended_at desc, (q.w).id desc limit 1),
        '[]'::jsonb),
      'progress', mandu_private.latest_progress(v_task.id),
      'log', (select coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'at', l.at, 'by', mandu_private.person(l.user_id),
          'device', (select d.name from mandu.agent_devices d where d.id = l.device_id)) order by l.at desc, l.turn desc, l.id desc), '[]'::jsonb)
        from (select * from log order by at desc, turn desc, id desc limit 50) l),
      'logTotal', (select count(*) from log))
  );
end $$;

-- 대화를 시작한 AI에게 줄 요약: 내가 책임자이고 작업 단계인 업무와 진행 상황. 이 대화가 하던 업무가 먼저, 그다음 최근에 바뀐 것.
-- p_session이 null이면 이어진 적이 없는 대화다.
-- others는 같은 계정의 다른 대화가 이 업무에 이어져 있는 것이다. 두 AI가 같은 업무를 겹쳐 하지 않게 한다.
create function mandu.my_active_work(p_session bytea) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_user bigint := mandu_private.require_user();
  v_device bigint := mandu_private.require_device(v_user);
begin
  return (
    with mine as materialized (
      select k.id, k.public_id, k.title, k.project_id, k.step_position, k.updated_at,
        exists (select 1 from mandu.agent_work w where w.task_id = k.id and w.ended_at is null and w.device_id = v_device and w.session_key = p_session) as here
      from mandu.memberships m
      join mandu.tasks k on k.project_id = m.project_id and k.owner_id = v_user and k.status in ('active', 'review')
      where m.user_id = v_user and m.state = 'active' and mandu_private.agent_can_work(k, v_user)
    )
    select jsonb_build_object('total', (select count(*) from mine), 'items', coalesce(jsonb_agg(jsonb_build_object(
      'id', q.public_id, 'title', q.title, 'here', q.here,
      'project', (select jsonb_build_object('id', p.public_id, 'name', p.name) from mandu.projects p where p.id = q.project_id),
      'step', (select s.label from mandu.task_steps s where s.task_id = q.id and s.position = q.step_position),
      'progress', mandu_private.latest_progress(q.id),
      'others', (select coalesce(jsonb_agg(jsonb_build_object('state', mandu_private.agent_work_state(w), 'activeAt', w.active_at,
          'device', (select d.name from mandu.agent_devices d where d.id = w.device_id)) order by w.active_at desc, w.id desc), '[]'::jsonb)
        from mandu.agent_work w where w.task_id = q.id and w.ended_at is null and w.user_id = v_user
          and (w.device_id = v_device and w.session_key = p_session) is not true)) order by q.here desc, q.updated_at desc, q.id desc), '[]'::jsonb))
    from (select * from mine order by here desc, updated_at desc, id desc limit 5) q
  );
end $$;

grant execute on function
  mandu.agent_signal(bytea, text, text, timestamptz, uuid),
  mandu.record_progress(uuid, text, text, text),
  mandu.project_agent_work(uuid),
  mandu.task_agent_work(uuid),
  mandu.my_active_work(bytea)
to mandu_app;
