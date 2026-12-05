-- 0011 — Envio avulso com VÁRIOS destinatários: o 1º vai em "Para" e os demais em cópia (até 10, separados por vírgula, ponto e vírgula ou espaço).
create or replace function panel_request_send(p_client uuid, p_year int, p_month int, p_recipient text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); j uuid; rcpt text; item text; items text[] := '{}';
begin
  for item in select lower(trim(x)) from regexp_split_to_table(coalesce(p_recipient, ''), '[;,\s]+') x loop
    if item = '' then continue; end if;
    if item !~ '^[^\s@;,<>"]+@[^\s@;,<>"]+\.[^\s@;,<>"]+$' then raise exception 'INVALID_RECIPIENT' using errcode = '22023'; end if;
    if not item = any(items) then items := items || item; end if;
  end loop;
  if cardinality(items) > 10 then raise exception 'INVALID_RECIPIENT' using errcode = '22023'; end if;
  rcpt := nullif(array_to_string(items, ', '), '');
  if not exists (select 1 from clients where id = p_client and active) then raise exception 'CLIENT_INACTIVE' using errcode = 'P0001'; end if;
  if not exists (select 1 from competencies where client_id = p_client and year = p_year and month = p_month and status = 'COLLECTED') then
    raise exception 'NOTHING_TO_SEND' using errcode = 'P0001';
  end if;
  if exists (select 1 from jobs where client_id = p_client and type = 'SEND_EMAIL' and status in ('PENDING','RUNNING','RETRY')
              and (payload->>'year')::int = p_year and (payload->>'month')::int = p_month) then
    raise exception 'DUPLICATE_ACTIVE_EXECUTION' using errcode = '23505';
  end if;
  insert into jobs (client_id, type, max_attempts, payload)
    values (p_client, 'SEND_EMAIL', 3, jsonb_build_object('year', p_year, 'month', p_month, 'recipient', rcpt, 'requested_by', u))
    returning id into j;
  perform panel_audit(u, 'send.request', 'client', p_client::text, jsonb_build_object('year', p_year, 'month', p_month, 'recipient_override', rcpt));
  return j;
end $$;

revoke all on function panel_request_send(uuid,int,int,text) from public, anon;
grant execute on function panel_request_send(uuid,int,int,text) to authenticated;
