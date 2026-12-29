-- 승인 설정이 바뀌면 기존 연결에 새 저장소 이름을 표시하지 않는다.
create or replace function mandu.github_settings(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
  p mandu.projects;
  proof text;
begin
  select * into p from mandu.projects where public_id = p_project;
  if p.owner_id is distinct from actor or mandu_private.role_of(p.id, actor) is distinct from 'owner'
     or p.state <> 'active' then perform mandu_private.deny(); end if;
  select fingerprint into proof from mandu.github_connections where project_id = p.id;
  return jsonb_build_object('connected', proof is not null, 'fingerprint', proof, 'version', p.version);
end $$;

-- 한 회차에 한 번만 전체 목록을 읽는다. 외부 요청 사이에는 해당 연결 한 건만 대조한다.
create function mandu.github_schedule(project uuid, approved_owner uuid, proof text, ref uuid)
returns table(link uuid, number integer, ended boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor bigint := mandu_private.require_user();
begin
  perform mandu.github_settings(project);
  return query
    select x.link, x.number, k.status in ('done', 'canceled') from mandu.projects p
    join mandu.users u on u.id = actor and u.public_id = approved_owner
    join mandu.github_connections c on c.project_id = p.id and c.fingerprint = proof
    join mandu.github_pulls x on x.project_id = p.id and x.generation = c.generation
    join mandu.tasks k on k.project_id = x.project_id and k.id = x.task_id
    where p.public_id = project and p.owner_id = actor and (ref is null or x.link = ref);
end $$;

grant execute on function mandu.github_schedule(uuid,uuid,text,uuid) to mandu_app;
