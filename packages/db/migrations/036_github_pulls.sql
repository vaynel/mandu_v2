-- 서버의 승인 설정은 지문으로만 대조한다. 연결할 때마다 새 번호를 붙여 늦게 온 응답을 구분한다.
create table mandu.github_connections (
  project_id bigint primary key references mandu.projects(id) on delete cascade,
  generation uuid not null default gen_random_uuid(),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  unique (project_id, generation)
);
create table mandu.github_pulls (
  project_id bigint not null,
  generation uuid not null,
  task_id bigint not null,
  link uuid not null default gen_random_uuid() unique,
  number integer not null check (number > 0),
  head text not null check (head ~ '^[0-9a-f]{40}$'),
  checked_at timestamptz not null default clock_timestamp(),
  primary key (project_id, task_id, number),
  foreign key (project_id, generation) references mandu.github_connections(project_id, generation) on delete cascade,
  foreign key (project_id, task_id) references mandu.tasks(project_id, id) on delete cascade
);
create index github_pulls_connection_idx on mandu.github_pulls(project_id, generation, number);
alter table mandu.github_connections enable row level security;
alter table mandu.github_pulls enable row level security;

create function mandu.github_settings(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects;
begin
  select * into p from mandu.projects where public_id = p_project;
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id, actor) is distinct from 'owner'
     or p.state <> 'active' then perform mandu_private.deny(); end if;
  return jsonb_build_object('connected', exists(select from mandu.github_connections where project_id = p.id),
                            'version', p.version);
end $$;

create function mandu.set_github(p_project uuid, expected bigint, approved_owner uuid, fingerprint text) returns bigint
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := mandu_private.lock_project(p_project);
begin
  perform mandu.github_settings(p_project);
  perform mandu_private.require_current(p, expected);
  if fingerprint is null then
    delete from mandu.github_connections where project_id = p.id;
    if not found then return p.version; end if;
  else
    if not exists (select from mandu.users where id = actor and public_id = approved_owner and kind = 'human')
      or exists (select from mandu.github_connections where project_id = p.id) then perform mandu_private.deny(); end if;
    insert into mandu.github_connections(project_id, fingerprint) values (p.id, fingerprint);
  end if;
  update mandu.projects set version = version + 1 where id = p.id;
  return p.version + 1;
end $$;

-- 응답은 서버에서만 사용한다. 화면과 워커에는 지문, 연결 번호, 소유자 코드를 내보내지 않는다.
create function mandu.github_links(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r text;
begin
  select * into k from mandu.tasks where public_id = p_task;
  r := mandu_private.role_of(k.project_id, actor);
  if r is null then perform mandu_private.deny(); end if;
  return (
    select jsonb_build_object('project', p.public_id, 'owner', u.public_id, 'generation', c.generation,
      'fingerprint', c.fingerprint, 'version', k.version,
      'editable', k.status not in ('done', 'canceled') and k.held_at is null
        and mandu_private.can_edit_task(r, k, actor) and (r <> 'agent' or k.owner_id = actor),
      'items', coalesce((select jsonb_agg(jsonb_build_object('link', x.link, 'number', x.number,
        'head', x.head, 'checkedAt', x.checked_at) order by x.number)
        from mandu.github_pulls x where x.project_id = p.id and x.task_id = k.id), '[]'::jsonb))
    from mandu.projects p join mandu.github_connections c on c.project_id = p.id
    join mandu.users u on u.id = p.owner_id and u.disabled_at is null and u.kind = 'human'
    where p.id = k.project_id and p.state = 'active' and mandu_private.role_of(p.id, u.id) = 'owner'
  );
end $$;

create function mandu.set_github_pull(p_task uuid, expected bigint, binding uuid, proof text,
  approved_owner uuid, pr integer, sha text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(p_task, actor);
  info jsonb;
  ref uuid;
begin
  perform 1 from mandu.projects where id = k.project_id for share;
  perform 1 from mandu.users where id = actor for share;
  perform 1 from mandu.memberships where project_id = k.project_id and user_id = actor for share;
  info := mandu.github_links(p_task);
  if info is null or (info->>'editable')::boolean is not true
    or (info->>'generation')::uuid is distinct from binding or info->>'fingerprint' is distinct from proof
    or (info->>'owner')::uuid is distinct from approved_owner then perform mandu_private.deny(); end if;
  if mandu_private.role_of(k.project_id, actor) = 'agent' then perform mandu_private.require_device(actor); end if;
  if k.version is distinct from expected then raise exception using errcode = 'MD409'; end if;
  if pr is null or pr <= 0 then perform mandu_private.reject('github.invalid'); end if;
  select link into ref from mandu.github_pulls where project_id = k.project_id and task_id = k.id and number = pr;
  if (ref is null) = (sha is null) then return jsonb_build_object('version', k.version); end if;
  if sha is null then
    delete from mandu.github_pulls where link = ref;
  else
    if jsonb_array_length(info->'items') >= 10 then perform mandu_private.reject('github.limit'); end if;
    if sha !~ '^[0-9a-f]{40}$' then perform mandu_private.reject('github.invalid'); end if;
    insert into mandu.github_pulls(project_id, generation, task_id, number, head)
      values(k.project_id, binding, k.id, pr, sha) returning link into ref;
  end if;
  update mandu.tasks set version = version + 1, updated_at = now() where id = k.id;
  insert into mandu.task_changes(task_id, version, changed_by, changes)
    values(k.id, k.version + 1, actor, jsonb_build_object('pull', jsonb_build_object(
      'from', case when sha is null then pr end, 'to', case when sha is not null then pr end)));
  return jsonb_build_object('version', k.version + 1, 'link', ref);
end $$;

-- 주기 조회는 서버가 보유한 승인 지문과 현재 소유자가 맞는 프로젝트 한 곳에 한한다.
create function mandu.github_targets(project uuid, approved_owner uuid, proof text)
returns table(link uuid, number integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
begin
  perform mandu.github_settings(project);
  return query
    select x.link, x.number from mandu.projects p
    join mandu.users u on u.id = actor and u.public_id = approved_owner
    join mandu.github_connections c on c.project_id = p.id and c.fingerprint = proof
    join mandu.github_pulls x on x.project_id = p.id and x.generation = c.generation
    where p.public_id = project and p.owner_id = actor;
end $$;

create function mandu.observe_github_pull(project uuid, approved_owner uuid, proof text, ref uuid, sha text)
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
begin
  perform 1 from mandu.projects where public_id = project and owner_id = actor for share;
  if not found then perform mandu_private.deny(); end if;
  perform mandu.github_settings(project);
  update mandu.github_pulls x set head = sha, checked_at = clock_timestamp()
  from mandu.github_connections c join mandu.projects p on p.id = c.project_id
    join mandu.users u on u.id = p.owner_id
  where x.link = ref and x.project_id = c.project_id and x.generation = c.generation
    and c.fingerprint = proof and p.public_id = project and u.public_id = approved_owner;
  return found;
end $$;

grant execute on function mandu.github_settings(uuid), mandu.set_github(uuid,bigint,uuid,text),
  mandu.github_links(uuid), mandu.set_github_pull(uuid,bigint,uuid,text,uuid,integer,text),
  mandu.github_targets(uuid,uuid,text), mandu.observe_github_pull(uuid,uuid,text,uuid,text) to mandu_app;
