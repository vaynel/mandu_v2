-- 화면과 AI에 서로 다른 이름이 전달되지 않게 한다. 제안과 승인에 모두 적용한다.
create or replace function mandu_private.check_flow(k mandu.tasks, steps jsonb) returns void
language plpgsql stable set search_path = '' as $$
begin
  k.step_position := k.flow_locked;
  perform mandu_private.check_flow_prefix(k,steps);
  if exists (select from jsonb_array_elements(steps) s
             where mandu_private.strip_hidden(s->>'label') <> s->>'label') then
    perform mandu_private.reject('task.flow_invalid');
  end if;
end $$;
