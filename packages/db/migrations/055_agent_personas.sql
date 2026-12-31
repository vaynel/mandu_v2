-- 프로젝트 버전으로 구성원 변경과 페르소나 저장을 함께 직렬화한다.
alter table mandu.projects add column persona_restricted boolean not null default false;
alter table mandu.memberships add column persona_editor boolean not null default false;

-- 재가입해도 이전에 받은 지정 권한이 되살아나지 않는다.
create function mandu_private.clear_persona_editor() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.persona_editor := false;
  return new;
end $$;
create trigger memberships_clear_persona_editor before update of state on mandu.memberships
  for each row when (new.state <> 'active') execute function mandu_private.clear_persona_editor();

-- AI가 있으면 지정한 전체 내용 또는 해제(null)를, AI가 없으면 소유자가 저장한 권한 범위를 보관한다.
create table mandu.persona_revisions (
  project_id bigint not null,
  version bigint not null,
  agent_id bigint,
  actor_id bigint not null,
  device_id bigint references mandu.agent_devices(id) on delete set null,
  changed_at timestamptz not null default clock_timestamp(),
  persona jsonb,
  restricted boolean,
  editors jsonb,
  primary key (project_id, version),
  foreign key (project_id, actor_id) references mandu.memberships(project_id, user_id),
  foreign key (project_id, agent_id) references mandu.memberships(project_id, user_id),
  check ((agent_id is null and persona is null and restricted is not null and editors is not null)
      or (agent_id is not null and restricted is null and editors is null))
);
alter table mandu.persona_revisions enable row level security;
create index persona_agent_idx on mandu.persona_revisions(project_id, agent_id, version desc);
create index persona_actor_idx on mandu.persona_revisions(project_id, actor_id);
create index persona_device_idx on mandu.persona_revisions(device_id) where device_id is not null;

create function mandu_private.can_set_persona(p mandu.projects, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select p.state = 'active' and exists (
    select 1 from mandu.memberships m join mandu.users u on u.id = m.user_id
    where m.project_id = p.id and m.user_id = actor and m.state = 'active'
      and case when p.persona_restricted then m.persona_editor else u.kind = 'human' end
  )
$$;

create function mandu_private.persona_editors(pid bigint) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(mandu_private.person(m.user_id) order by m.user_id), '[]')
  from mandu.memberships m where m.project_id = pid and m.state = 'active' and m.persona_editor
$$;

create function mandu.configure_personas(target uuid, expected bigint, restricted boolean, editors uuid[]) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := mandu_private.lock_project(target);
begin
  if mandu_private.role_of(p.id, actor) is distinct from 'owner' or p.owner_id <> actor then perform mandu_private.deny(); end if;
  perform mandu_private.require_current(p, expected);
  if restricted is null or editors is null or (not restricted and cardinality(editors) <> 0)
    or cardinality(editors) <> (select count(*) from mandu.memberships m join mandu.users u on u.id = m.user_id
      where m.project_id = p.id and m.state = 'active' and u.public_id = any(editors))
    then perform mandu_private.deny(); end if;

  update mandu.memberships m set persona_editor = (u.public_id = any(editors))
    from mandu.users u where u.id = m.user_id and m.project_id = p.id and m.state = 'active'
      and m.persona_editor <> (u.public_id = any(editors));
  update mandu.projects set persona_restricted = restricted, version = version + 1, access_version = access_version + 1 where id = p.id;
  insert into mandu.persona_revisions(project_id, version, actor_id, restricted, editors)
    values (p.id, p.version + 1, actor, restricted, mandu_private.persona_editors(p.id));
  return p.version + 1;
end $$;

create function mandu.set_persona(target uuid, agent uuid, expected bigint, persona_name text, duties text,
  approach text, decide text, ask text, clear_assignment boolean) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := mandu_private.lock_project(target);
  actor_role text := mandu_private.role_of(p.id, actor);
  device bigint;
  recipient bigint;
  field text;
  content jsonb;
begin
  if actor_role is null or not mandu_private.can_set_persona(p, actor) then perform mandu_private.deny(); end if;
  if actor_role = 'agent' then device := mandu_private.require_device(actor); end if;
  perform mandu_private.require_current(p, expected);
  select u.id into recipient from mandu.users u where u.public_id = agent and u.kind = 'agent'
    and mandu_private.role_of(p.id, u.id) = 'agent';
  if not found then perform mandu_private.deny(); end if;

  if clear_assignment then
    if num_nonnulls(persona_name, duties, approach, decide, ask) <> 0 or
      (select r.persona from mandu.persona_revisions r where r.project_id = p.id and r.agent_id = recipient
        order by r.version desc limit 1) is null then perform mandu_private.reject('persona.unassigned'); end if;
  else
    if clear_assignment is null or num_nulls(persona_name, duties, approach, decide, ask) > 0
      then perform mandu_private.reject('persona.required'); end if;
    foreach field in array array[persona_name, duties, approach, decide, ask] loop
      if actor_role <> 'agent' then perform mandu_private.require_visible(field); end if;
      if mandu_private.visible_text(field) = '' then perform mandu_private.reject('persona.required'); end if;
    end loop;
    if length(persona_name) > 60 or length(duties) > 200 or length(approach) > 500
      or length(decide) > 300 or length(ask) > 300 then perform mandu_private.reject('persona.length'); end if;
    content := jsonb_build_object(
      'name', mandu_private.visible_text(persona_name), 'role', mandu_private.visible_text(duties),
      'approach', mandu_private.visible_text(approach), 'decide', mandu_private.visible_text(decide), 'ask', mandu_private.visible_text(ask));
  end if;
  insert into mandu.persona_revisions(project_id, version, agent_id, actor_id, device_id, persona)
    values (p.id, p.version + 1, recipient, actor, device, content);
  update mandu.projects set version = version + 1 where id = p.id;
  return p.version + 1;
end $$;

-- 업무와 대화에 넣을 역할은 조회자의 계정으로만 찾는다. 지정자와 책임 관계는 글에서 읽지 않는다.
create function mandu.my_persona(target uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  pid bigint := (select id from mandu.projects where public_id = target);
begin
  if mandu_private.role_of(pid, actor) is distinct from 'agent' then perform mandu_private.deny(); end if;
  -- 최신 행을 먼저 고른다. 해제 행을 건너뛰면 이전 역할이 다시 전달된다.
  return (select case when r.persona is not null then jsonb_build_object('fields', r.persona, 'by', mandu_private.person(r.actor_id),
    'byManager', u.managed_by = r.actor_id, 'at', r.changed_at, 'version', r.version) end
    from mandu.persona_revisions r join mandu.users u on u.id = r.agent_id
    where r.project_id = pid and r.agent_id = actor order by r.version desc limit 1);
end $$;

-- 프로젝트 구성원용 화면. AI의 확인용 브라우저에서는 자기 역할과 프로젝트의 권한 설정, 각각의 이력을 읽는다.
create function mandu.persona_settings(target uuid, agent uuid, before_version bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := (select x from mandu.projects x where x.public_id = target);
  actor_role text := mandu_private.role_of(p.id, actor);
  recipient bigint;
begin
  if actor_role is null then perform mandu_private.deny(); end if;
  if agent is not null then
    select u.id into recipient from mandu.users u where u.public_id = agent and u.kind = 'agent'
      and mandu_private.role_of(p.id, u.id) = 'agent';
    if not found or (actor_role = 'agent' and actor <> recipient) then perform mandu_private.deny(); end if;
  end if;
  return jsonb_build_object(
    'version', p.version, 'canEdit', actor_role <> 'agent' and mandu_private.can_set_persona(p, actor),
    'canConfigure', actor_role = 'owner' and p.state = 'active',
    'restricted', p.persona_restricted, 'editors', mandu_private.persona_editors(p.id),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('version', h.version, 'by', mandu_private.person(h.actor_id),
      'at', h.changed_at, 'fields', h.persona, 'restricted', h.restricted, 'editors', h.editors) order by h.version desc), '[]')
      from (select r.* from mandu.persona_revisions r where r.project_id = p.id
        and (r.agent_id = recipient or (recipient is null and r.agent_id is null))
        and (before_version is null or r.version < before_version) order by r.version desc limit 11) h));
end $$;

grant execute on function mandu.configure_personas(uuid,bigint,boolean,uuid[]),
  mandu.set_persona(uuid,uuid,bigint,text,text,text,text,text,boolean), mandu.my_persona(uuid),
  mandu.persona_settings(uuid,uuid,bigint) to mandu_app;

-- 053의 진행 중 업무 조회. 연결된 업무가 먼저다. 새 대화에서는 진행 중인 프로젝트가
-- 하나일 때만 역할을 싣는다. 다섯 건 밖의 업무까지 세어 다른 프로젝트를 추측하지 않는다.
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
      'persona', case when q.here or (not exists (select 1 from mine where here) and (select count(distinct project_id) from mine) = 1)
        then mandu.my_persona((select p.public_id from mandu.projects p where p.id = q.project_id)) end,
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
