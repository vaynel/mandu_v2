-- 해제 후 다시 연결하면 소유자가 다시 켜야 한다. 읽기 승인 지문은 그대로 둔다.
alter table mandu.github_connections add column create_pulls boolean not null default false;

create or replace function mandu.github_settings(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects;
  c mandu.github_connections;
begin
  select * into p from mandu.projects where public_id=p_project;
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id,actor) is distinct from 'owner'
     or p.state <> 'active' or not exists(select from mandu.users where id=actor and kind='human')
    then perform mandu_private.deny(); end if;
  select * into c from mandu.github_connections where project_id=p.id;
  return jsonb_build_object('connected',found,'fingerprint',c.fingerprint,'version',p.version,'enabled',c.create_pulls);
end $$;

create function mandu.allow_pull_creation(target uuid, expected bigint, proof text, enabled boolean) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects := mandu_private.lock_project(target);
begin
  perform mandu.github_settings(target);
  perform mandu_private.require_current(p,expected);
  update mandu.github_connections set create_pulls=enabled where project_id=p.id and fingerprint=proof;
  if not found then perform mandu_private.deny(); end if;
  update mandu.projects set version=version+1 where id=p.id;
  return p.version+1;
end $$;

-- 전송 의도를 먼저 확정한다. 응답을 잃거나 연결을 해제해도 전송한 사실은 지우지 않는다.
-- 제목, 본문, 외부 응답 원문을 저장하지 않는다. 같은 요청의 내용 비교는 operations가 맡는다.
create table mandu.pull_requests (
  id uuid primary key default gen_random_uuid(),
  task_id bigint references mandu.tasks(id) on delete set null,
  project_id bigint not null,
  recorder bigint not null,
  generation uuid not null,
  repository bigint not null check(repository>0),
  actor bigint not null references mandu.users(id),
  operation uuid not null,
  source text not null check(length(source) between 1 and 200),
  target text not null check(length(target) between 1 and 200 and source<>target),
  requested_at timestamptz not null default clock_timestamp(),
  dispatch boolean not null,
  number integer check(number>0),
  confirmed_at timestamptz,
  linked_at timestamptz,
  unique(actor,operation),
  unique(task_id,generation,source,target)
);
create unique index pull_dispatch_once on mandu.pull_requests(repository,source) where dispatch;
alter table mandu.pull_requests enable row level security;

-- 기존 PR 편집 권한과 생성 권한은 다르다. 사람의 재확인은 해당 업무를 편집할 수 있을 때만 허용한다.
create function mandu.pull_creation(target_task uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  info jsonb := mandu.github_links(target_task);
  k mandu.tasks;
  binding uuid := (info->>'generation')::uuid;
begin
  if info is null or not exists(select from mandu.github_connections where generation=binding and create_pulls)
    then return null; end if;
  select * into k from mandu.tasks where public_id=target_task;
  return jsonb_build_object(
    'projectVersion',(select version from mandu.projects where id=k.project_id),
    'allowed',coalesce((info->>'editable')::boolean and k.owner_id=actor and k.status in ('active','review')
      and exists(select from mandu.task_steps where task_id=k.id and position=k.step_position and shape='step'),false),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('head',r.source,'base',r.target,'at',r.requested_at,
      'by',mandu_private.person(r.actor),'number',r.number,'linked',r.linked_at is not null) order by r.requested_at desc)
      from mandu.pull_requests r where r.task_id=k.id and r.generation=binding and r.linked_at is null),'[]'::jsonb));
end $$;

create function mandu.reserve_pull(target_task uuid, expected bigint, binding uuid, proof text,
  project_version bigint, repo bigint, op uuid, src text, dest text, lookup_only boolean, existing boolean, worker_hash bytea)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target_task,actor);
  info jsonb;
  previous mandu.pull_requests;
  ref uuid;
  device bigint;
  permitted boolean;
begin
  perform 1 from mandu.projects where id=k.project_id for share;
  perform 1 from mandu.users where id in (actor,(select owner_id from mandu.projects where id=k.project_id),
    (select managed_by from mandu.users where id=actor)) order by id for share;
  perform 1 from mandu.memberships where project_id=k.project_id and user_id=actor for share;
  if mandu_private.role_of(k.project_id,actor)='agent' then
    device:=mandu_private.require_device(actor);
    perform 1 from mandu.agent_devices where id=device and disconnected_at is null for share;
    if not found then perform mandu_private.deny(); end if;
    perform 1 from mandu.agent_tokens where device_id=device and user_id=actor and token_hash=worker_hash
      and revoked_at is null and expires_at>clock_timestamp() for share;
    if not found then perform mandu_private.deny(); end if;
  end if;
  info:=mandu.github_links(target_task);
  permitted:=(mandu.pull_creation(target_task)->>'allowed')::boolean;
  if (info->>'editable')::boolean is not true or (info->>'generation')::uuid is distinct from binding
    or info->>'fingerprint' is distinct from proof or permitted is null
    or (permitted is not true and (lookup_only is not true or device is not null))
    then perform mandu_private.deny(); end if;
  if (select version from mandu.projects where id=k.project_id) is distinct from project_version
    or k.version is distinct from expected then raise exception using errcode='MD409'; end if;
  select * into previous from mandu.pull_requests where task_id=k.id and generation=binding and source=src and target=dest;
  if found then
    if previous.linked_at is not null and not exists(select from mandu.github_pulls where task_id=k.id and number=previous.number)
      then raise exception using errcode='MD409'; end if;
    return jsonb_build_object('id',previous.id,'version',k.version,'send',false);
  end if;
  if lookup_only is not false then perform mandu_private.deny(); end if;
  if jsonb_array_length(info->'items') + (select count(*) from mandu.pull_requests
    where task_id=k.id and generation=binding and linked_at is null) >= 10
    then perform mandu_private.reject('github.limit'); end if;
  insert into mandu.pull_requests(task_id,project_id,recorder,generation,repository,actor,operation,source,target,dispatch)
    values(k.id,k.project_id,(select owner_id from mandu.projects where id=k.project_id),binding,repo,actor,op,src,dest,not existing)
    on conflict do nothing returning id into ref;
  if ref is null then raise exception using errcode='MD409'; end if;
  update mandu.tasks set version=version+1,updated_at=now() where id=k.id;
  insert into mandu.task_changes(task_id,version,changed_by,changes)
    values(k.id,k.version+1,actor,jsonb_build_object('pullRequested',jsonb_build_object('to',src || ' → ' || dest)));
  return jsonb_build_object('id',ref,'version',k.version+1,'send',not existing);
end $$;

-- 발송 뒤 계정 정지와 연결 해제가 겹쳐도 그 발송의 결과만 보존한다. 이 함수로 업무를 수정할 수 없다.
create function mandu.note_pull_result(ref uuid, op uuid, pr integer) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  reporter bigint := mandu_private.require_user();
  r mandu.pull_requests;
begin
  select * into r from mandu.pull_requests where id=ref and operation=op and recorder=reporter and dispatch for update;
  if not found or mandu_private.role_of(r.project_id,reporter) is null then perform mandu_private.deny(); end if;
  update mandu.pull_requests set number=pr,confirmed_at=clock_timestamp() where id=ref and number is null and pr>0;
end $$;

-- 원래 연결, 권한과 작업 단계가 유지될 때만 기존 연결 함수를 거친다. 다시 확인은 조회한 번호로만 연결한다.
create function mandu.link_requested_pull(target_task uuid, ref uuid, proof text, pr integer, sha text, recheck boolean, expected bigint, project_version bigint)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks := mandu_private.lock_task(target_task,actor);
  r mandu.pull_requests;
  info jsonb;
  enabled boolean;
  result jsonb;
begin
  perform 1 from mandu.projects where id=k.project_id for share;
  select * into r from mandu.pull_requests where id=ref and task_id=k.id for update;
  if not found or pr is null or sha is null or (r.number is not null and pr<>r.number)
    then perform mandu_private.deny(); end if;
  info:=mandu.github_links(target_task);
  enabled:=(mandu.pull_creation(target_task)->>'allowed')::boolean;
  if enabled is null or (info->>'generation')::uuid is distinct from r.generation or info->>'fingerprint' is distinct from proof
    or (info->>'editable')::boolean is not true or
    (enabled is not true and (recheck is not true or mandu_private.role_of(k.project_id,actor)='agent'))
    then perform mandu_private.deny(); end if;
  if r.linked_at is not null then
    if not exists(select from mandu.github_pulls where task_id=k.id and number=pr) then raise exception using errcode='MD409'; end if;
    return k.version;
  end if;
  if k.version is distinct from expected or (select version from mandu.projects where id=k.project_id) is distinct from project_version
    then raise exception using errcode='MD409'; end if;
  result:=mandu.set_github_pull(target_task,k.version,r.generation,proof,(info->>'owner')::uuid,pr,sha);
  update mandu.pull_requests set number=pr,confirmed_at=coalesce(confirmed_at,clock_timestamp()),linked_at=clock_timestamp() where id=ref;
  return (result->>'version')::bigint;
end $$;

grant execute on function mandu.allow_pull_creation(uuid,bigint,text,boolean), mandu.pull_creation(uuid),
  mandu.reserve_pull(uuid,bigint,uuid,text,bigint,bigint,uuid,text,text,boolean,boolean,bytea),
  mandu.note_pull_result(uuid,uuid,integer), mandu.link_requested_pull(uuid,uuid,text,integer,text,boolean,bigint,bigint) to mandu_app;
