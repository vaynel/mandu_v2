-- 041. 등록할 때 결과를 작성한 계정과 서버를 옮기기 전의 작업 구간도 참여 기록에 포함한다.
-- 결과가 바뀌었다면 첫 변경 직전의 값이 등록 당시 값이다. 표시 이름만으로 계정을 추측하지 않는다.
insert into mandu.task_workers (task_id,user_id)
select k.id,k.created_by from mandu.tasks k
where k.created_by is not null and mandu_private.visible_text(coalesce((
  select c.changes #>> '{result,from}' from mandu.task_changes c
  where c.task_id=k.id and c.changes ? 'result' order by c.id limit 1
),k.result)) <> ''
union select task_id,user_id from mandu.agent_work
on conflict do nothing;

create function mandu_private.record_initial_worker() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name='tasks' then
    if new.created_by is not null and mandu_private.visible_text(new.result)<>'' then
      insert into mandu.task_workers values (new.id,new.created_by) on conflict do nothing;
    end if;
  else
    insert into mandu.task_workers values (new.task_id,new.user_id) on conflict do nothing;
    perform mandu_private.invalidate_inspection(new.task_id,'participated',new.user_id);
  end if;
  return new;
end $$;
create trigger initial_result_worker after insert on mandu.tasks for each row execute function mandu_private.record_initial_worker();
create trigger session_worker after insert on mandu.agent_work for each row execute function mandu_private.record_initial_worker();

-- 번호 없는 줄도 검수 대상에 포함한다. 빈 문서는 작업 결과 한 건으로 확인한다.
create or replace function mandu_private.criteria_lines(body text) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(btrim(line,E' \t\r') order by n),array[''])
  from regexp_split_to_table(body,E'\n') with ordinality as l(line,n) where line ~ '[^[:space:]]'
$$;

create function mandu_private.inspection_visible_opinion() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.opinion:=mandu_private.visible_text(new.opinion);
  if new.opinion !~ '[^[:space:]]' then
    perform mandu_private.reject(case when new.verdict='exception' then 'inspection.unavailable' else 'inspection.invalid' end);
  end if;
  return new;
end $$;
create trigger inspection_opinion before insert on mandu.inspections for each row execute function mandu_private.inspection_visible_opinion();

-- 현재 연결과 다른 세대의 PR 번호와 커밋은 공개하지 않는다.
create or replace function mandu.inspection_state(target uuid, skip int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r text;
  allowed boolean;
  gate boolean;
begin
  select * into k from mandu.tasks where public_id=target;
  r:=mandu_private.role_of(k.project_id,actor);
  if r is null then perform mandu_private.deny(); end if;
  allowed:=r<>'viewer' and k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.projects where id=k.project_id and state='active')
    and exists(select from mandu.github_pulls where project_id=k.project_id and task_id=k.id);
  gate:=exists(select from mandu.task_steps where task_id=k.id and position=k.step_position and shape='gate');
  return jsonb_build_object('version',k.version,'revision',k.revision,'gate',gate,
    'canMove',allowed and gate and mandu_private.move_block(r,k,actor) is null,
    'canRecord',allowed,'canPass',allowed and not mandu_private.worked_on(k,actor),
    'criteria',mandu_private.criteria_lines(k.criteria),
    'total',(select count(*) from mandu.inspections where task_id=k.id),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'by',mandu_private.person(i.reviewer),'creator',i.reviewer=k.created_by,'at',i.created_at,'step',i.step,
      'revision',i.revision,'verdict',i.verdict,'opinion',i.opinion,'results',i.results,'heads',
      case when exists(select from mandu.github_connections where project_id=k.project_id and generation=i.generation)
        then i.heads else '[]'::jsonb end,
      'criteria',mandu_private.criteria_lines(v.criteria),'reason',d.reason) order by i.id desc)
      from (select * from mandu.inspections where task_id=k.id order by id desc limit 5 offset greatest(skip,0)) i
      join mandu.task_revisions v on v.task_id=i.task_id and v.revision=i.revision
      left join mandu.inspection_invalidations d on d.inspection_id=i.id),'[]'));
end $$;
