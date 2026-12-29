-- 045. 전진할 때의 단계표로 참여를 확정한다. 이후 단계표를 교체해도 참여가 사라지지 않는다.
create or replace function mandu_private.inspection_work_changed() returns trigger
language plpgsql set search_path = '' as $$
declare
  k mandu.tasks;
  actor bigint;
begin
  if tg_table_name='task_progress' then
    actor:=new.written_by;
  else
    actor:=new.changed_by;
    if actor is not null and new.requested_by is null and new.changes ? 'step' and exists(
      select from mandu.task_steps s join mandu.task_steps dest
        on dest.task_id=s.task_id and dest.position=s.position+1
      where s.task_id=new.task_id and s.shape='step' and s.key=new.changes #>> '{step,from,key}'
        and dest.key=new.changes #>> '{step,to,key}'
    ) then
      insert into mandu.task_workers(task_id,user_id) values(new.task_id,actor)
        on conflict (task_id,user_id) do update set confirmed=true where not mandu.task_workers.confirmed;
    end if;
  end if;
  if exists(select from mandu.inspections where task_id=new.task_id and reviewer=actor) then
    select * into k from mandu.tasks where id=new.task_id;
    if mandu_private.worked_on(k,actor) then perform mandu_private.invalidate_inspection(k.id,'participated',actor); end if;
  end if;
  return new;
end $$;

create or replace function mandu_private.worked_on(k mandu.tasks, actor bigint) returns boolean
language sql stable set search_path = '' as $$
  select (k.status in ('active','review') and k.owner_id is not distinct from actor)
    or exists(select from mandu.task_workers w where w.task_id=k.id and w.user_id=actor and w.confirmed)
    or exists(select from mandu.task_progress p where p.task_id=k.id and p.written_by=actor)
    or exists(select from mandu.task_changes c where c.task_id=k.id and c.changed_by=actor
      and c.requested_by is null and c.changes ?| array['result','file','pull'])
$$;

-- 대괄호 한 쌍으로 감싼 제목과 달리 문장 양끝에 서로 다른 표지가 있는 줄은 조건이다.
-- #으로 시작하면 제목이다. 이슈 번호처럼 보이는 제목은 참고에도 남겨 검수자가 볼 수 있게 한다.
alter function mandu_private.inspection_criteria(text) rename to inspection_criteria_043;
create function mandu_private.inspection_criteria(body text) returns table(items text[], notes text)
language plpgsql immutable set search_path = '' as $$
declare
  part text;
  reference_section boolean := false;
begin
  items:='{}';
  notes:='';
  foreach part in array regexp_split_to_array(coalesce(body,''),E'\r\n?|\n') loop
    part:=btrim(part,E' \t');
    if part='' then continue; end if;
    if part like '#%' or (left(part,1)='[' and strpos(part,']')=length(part)) then
      if part ~ '^#[0-9]' then notes:=concat_ws(E'\n',nullif(notes,''),part); end if;
      reference_section:=btrim(part,E' #[]\t')='확인 방법';
    elsif reference_section then
      notes:=concat_ws(E'\n',nullif(notes,''),part);
    else
      items:=array_append(items,part);
    end if;
  end loop;
  if cardinality(items)=0 then items:=array['']; end if;
  return next;
end $$;

-- 항목이 추가된 과거 기록은 저장한 결과와 당시 조건을 맞춰 표시한다.
create or replace function mandu.inspection_state(target uuid, skip int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor bigint := mandu_private.require_user();
  k mandu.tasks;
  r text;
  allowed boolean;
  gate boolean;
  parsed record;
begin
  select * into k from mandu.tasks where public_id=target;
  r:=mandu_private.role_of(k.project_id,actor);
  if r is null then perform mandu_private.deny(); end if;
  allowed:=r<>'viewer' and k.status in ('active','review') and k.held_at is null
    and exists(select from mandu.projects where id=k.project_id and state='active')
    and exists(select from mandu.github_pulls where project_id=k.project_id and task_id=k.id);
  gate:=exists(select from mandu.task_steps where task_id=k.id and position=k.step_position and shape='gate');
  select * into parsed from mandu_private.inspection_criteria(k.criteria);
  return jsonb_build_object('version',k.version,'revision',k.revision,'gate',gate,
    'canMove',allowed and gate and mandu_private.move_block(r,k,actor) is null,
    'canRecord',allowed,'canPass',allowed and not mandu_private.worked_on(k,actor),
    'canSolo',allowed and mandu_private.can_go_solo(k,actor,r),
    'criteria',parsed.items,'reference',parsed.notes,
    'total',(select count(*) from mandu.inspections where task_id=k.id),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'by',mandu_private.person(i.reviewer),'creator',i.reviewer=k.created_by,'at',i.created_at,'step',i.step,
      'revision',i.revision,'verdict',i.verdict,'opinion',i.opinion,'results',i.results,'heads',
      case when exists(select from mandu.github_connections where project_id=k.project_id and generation=i.generation)
        then i.heads else '[]'::jsonb end,
      'criteria',case when i.legacy_lines then mandu_private.legacy_criteria_lines(v.criteria)
        when jsonb_array_length(i.results)<>0 and jsonb_array_length(i.results)<>cardinality(parsed_past.items)
          then (select items from mandu_private.inspection_criteria_043(v.criteria))
        else parsed_past.items end,
      'reference',case when i.legacy_lines then '' else parsed_past.notes end,'reason',d.reason) order by i.id desc)
      from (select * from mandu.inspections where task_id=k.id order by id desc limit 5 offset greatest(skip,0)) i
      join mandu.task_revisions v on v.task_id=i.task_id and v.revision=i.revision
      cross join lateral mandu_private.inspection_criteria(v.criteria) parsed_past
      left join mandu.inspection_invalidations d on d.inspection_id=i.id),'[]'));
end $$;
