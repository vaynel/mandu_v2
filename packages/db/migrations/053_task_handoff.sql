-- 진행 상황 한 건에 대한 선택 정보다. null은 기록하지 않았다는 뜻이며 앞 기록에서 물려받지 않는다.
alter table mandu.task_progress
  add column repository text,
  add column branch text,
  add column unpushed boolean;

create function mandu.record_progress(p_task uuid, p_done text, p_remaining text, p_next text, p_repository text, p_branch text, p_unpushed boolean) returns uuid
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

  -- 슬래시는 흔한 브랜치 분류 뒤 한 번만 허용한다. 주소, 경로, 명령과 토큰 모양의 값은 되돌려 주지도 않는다.
  if (p_repository is not null and p_repository collate "C" !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$')
    or (p_branch is not null and (length(p_branch) > 80 or p_branch = 'HEAD'
      or p_branch collate "C" !~ '^((feat|feature|fix|bugfix|hotfix|release|chore|docs|test|refactor|perf|build|ci|style|revert|codex)/)?[A-Za-z0-9][A-Za-z0-9_-]*$'))
    or concat_ws('/', p_repository, p_branch) collate "C" ~* '(mandu_(agt|enr)_|gh[pousr]_|github_pat_|glpat-|(^|[/_-])sk[-_]|xox[baprs]-|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza|eyJ|npm_|[a-z0-9]{32}|password|secret|api[-_]?key|access[-_]?token)'
  then perform mandu_private.reject('progress.invalid_handoff'); end if;

  insert into mandu.task_progress (task_id, written_by, done, remaining, next, repository, branch, unpushed)
    values (v_task.id, v_user, v_done, v_remaining, v_next, p_repository, p_branch, p_unpushed);
  -- 오래된 것부터 정리하되, 쓴 계정마다 가장 최근 것은 남긴다(agent_worked_on의 근거).
  delete from mandu.task_progress p
  where p.id in (select x.id from mandu.task_progress x where x.task_id = v_task.id order by x.id desc offset 200)
    and exists (select 1 from mandu.task_progress x where x.task_id = p.task_id and x.written_by = p.written_by and x.id > p.id);
  return (select p.public_id from mandu.projects p where p.id = v_task.project_id);
end $$;

grant execute on function mandu.record_progress(uuid, text, text, text, text, text, boolean) to mandu_app;

-- 이전 API의 네 인수 호출도 같은 권한 검사와 저장 절차를 거친다.
create or replace function mandu.record_progress(p_task uuid, p_done text, p_remaining text, p_next text) returns uuid
language sql volatile security invoker
set search_path = ''
as $$
  select mandu.record_progress(p_task, p_done, p_remaining, p_next, null, null, null)
$$;

create or replace function mandu_private.progress_view(p_id bigint) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object('done', p.done, 'remaining', p.remaining, 'next', p.next, 'by', mandu_private.person(p.written_by),
    'repository', p.repository, 'branch', p.branch, 'unpushed', p.unpushed,
    'device', (select d.name from mandu.agent_devices d where d.id = p.device_id), 'at', p.created_at)
  from mandu.task_progress p where p.id = p_id
$$;

-- MCP에는 세션 번호가 없다. 표시 이름 대신 인증된 계정과 서버가 모두 같은지 비교한다.
create or replace function mandu_private.agent_work_view(w mandu.agent_work) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object('id', w.public_id, 'agent', mandu_private.person(w.user_id),
    'device', (select d.name from mandu.agent_devices d where d.id = w.device_id),
    'sameSource', w.user_id = mandu.current_user_id() and w.device_id = nullif(current_setting('mandu.device_id', true), '')::bigint,
    'tool', w.tool, 'state', mandu_private.agent_work_state(w), 'startedAt', w.started_at, 'activeAt', w.active_at, 'endedAt', w.ended_at)
$$;

-- 시작 훅은 세션을 알 수 있다. 자기 대화만 제외하고 작업 중인 대화를 먼저 보인다.
create or replace function mandu.my_active_work(p_session bytea) returns jsonb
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
          'agent', (select u.display_name from mandu.users u where u.id = w.user_id),
          'device', (select d.name from mandu.agent_devices d where d.id = w.device_id)) order by (mandu_private.agent_work_state(w) = 'working') desc, w.active_at desc, w.id desc), '[]'::jsonb)
        from mandu.agent_work w where w.task_id = q.id and w.ended_at is null
          and (w.device_id = v_device and w.session_key = p_session) is not true)) order by q.here desc, q.updated_at desc, q.id desc), '[]'::jsonb))
    from (select * from mine order by here desc, updated_at desc, id desc limit 5) q
  );
end $$;
