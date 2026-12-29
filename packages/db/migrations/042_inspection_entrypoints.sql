-- 042. 위임한 함수의 권한 검사와 별도로 공개 진입점에서 먼저 호출자를 확인한다.
create or replace function mandu.update_task(p_task uuid,p_expected_version bigint,p_changes jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform mandu_private.require_user();
  return mandu.apply_task_change(p_task,p_expected_version,p_changes,'{"status":"unchecked"}');
end $$;

create or replace function mandu.scheduled_pulls(project uuid,approved_owner uuid,proof text,ref uuid)
returns table(link uuid,number integer,ended boolean,checked text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform mandu_private.require_user();
  return query select s.*, x.checked_at::text from mandu.github_schedule(project,approved_owner,proof,ref) s
    join mandu.github_pulls x on x.link=s.link;
end $$;

create or replace function mandu.observe_current_pull(project uuid, approved_owner uuid, proof text, ref uuid, sha text, previous timestamptz)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
begin
  perform mandu.github_settings(project);
  perform 1 from mandu.tasks k join mandu.github_pulls x on x.task_id=k.id
    join mandu.projects p on p.id=k.project_id
    where x.link=ref and p.public_id=project and p.owner_id=actor for update of k;
  if not found then return false; end if;
  perform 1 from mandu.github_pulls where link=ref and checked_at=previous for update;
  if not found then return false; end if;
  return mandu.observe_github_pull(project,approved_owner,proof,ref,sha);
end $$;
