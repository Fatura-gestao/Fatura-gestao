-- 0008 — Regras confirmadas (dez/2026):
--   • coleta no dia 1 (traz o mês anterior inteiro); se falhar, avisa e tenta de novo no dia 2;
--   • os arquivos ficam no painel aguardando o comando de envio (todos de uma vez OU um por vez, podendo informar outro e-mail).

-- Modo de envio por cliente: MANUAL (padrão) = coleta e guarda; AUTO = comportamento antigo (coleta e envia).
alter table client_settings add column send_mode text not null default 'MANUAL' check (send_mode in ('MANUAL','AUTO'));

-- Janela de coleta: dias 1 a 2 (o dia 2 só roda se o dia 1 não concluiu).
alter table client_settings alter column send_day_start set default 1;
alter table client_settings alter column send_day_end   set default 2;
update client_settings set send_day_start = 1 where send_day_start = 2 and send_day_end = 2;

-- Competência: COLLECTED = arquivos guardados aguardando envio; EMPTY = mês sem XML (nada a enviar).
alter table competencies drop constraint competencies_status_check;
alter table competencies add constraint competencies_status_check check (status in ('OPEN','COLLECTED','EMPTY','SENT','FAILED'));

-- ───────────────────────── painel ─────────────────────────

-- Lista do que está aguardando envio (uma linha por cliente+competência), com o necessário para o painel mostrar o destinatário.
create or replace function panel_pending_sends() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not panel_can_read() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.client_name, t.year, t.month) from (
      select c.id as client_id, c.name as client_name, c.cnpj, co.year, co.month, co.status as competency_status,
             c.accounting_email, c.extra_emails, c.recipient_source, c.remote_accountant_email,
             coalesce(a.zips, 0) as zip_count, coalesce(a.xmls, 0) as xml_count, coalesce(a.pdfs, 0) as pdf_count, coalesce(a.bytes, 0) as total_bytes,
             a.collected_at,
             exists (select 1 from jobs j where j.client_id = c.id and j.type = 'SEND_EMAIL' and j.status in ('PENDING','RUNNING','RETRY')
                      and (j.payload->>'year')::int = co.year and (j.payload->>'month')::int = co.month) as send_queued,
             (select e.error_message from executions e where e.competency_id = co.id and e.error_stage = 'EMAIL_ERROR' and e.status in ('FAILED','PARTIAL')
               order by e.created_at desc limit 1) as last_send_error
        from competencies co
        join clients c on c.id = co.client_id
        left join lateral (
          select count(*) filter (where kind = 'ZIP') zips, coalesce(sum(xml_count) filter (where kind = 'ZIP'), 0) xmls,
                 count(*) filter (where kind = 'REPORT_PDF') pdfs, coalesce(sum(file_size), 0) bytes, max(created_at) collected_at
            from artifacts x where x.client_id = c.id and x.competency_year = co.year and x.competency_month = co.month
             and x.status = 'READY' and x.deleted_at is null and x.storage_path is not null) a on true
       where c.active and co.status = 'COLLECTED') t), '[]'::jsonb);
end $$;

-- Pede o envio de UMA competência. p_recipient (opcional) troca o destinatário só desta vez (ex.: e-mail do contador mudou/não foi lido).
create or replace function panel_request_send(p_client uuid, p_year int, p_month int, p_recipient text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); j uuid; rcpt text := nullif(lower(trim(coalesce(p_recipient, ''))), '');
begin
  if rcpt is not null and rcpt !~ '^[^\s@;,<>"]+@[^\s@;,<>"]+\.[^\s@;,<>"]+$' then raise exception 'INVALID_RECIPIENT' using errcode = '22023'; end if;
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

-- Pede o envio de TODAS as competências aguardando (um job por cliente). Retorna quantas foram colocadas na fila.
create or replace function panel_request_send_all() returns int language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); n int := 0; r record;
begin
  for r in
    select co.client_id, co.year, co.month from competencies co join clients c on c.id = co.client_id
     where c.active and co.status = 'COLLECTED'
       and (exists (select 1 from artifacts a where a.client_id = co.client_id and a.competency_year = co.year and a.competency_month = co.month
                    and a.status = 'READY' and a.deleted_at is null and a.storage_path is not null)
            or exists (select 1 from client_settings s where s.client_id = co.client_id and s.notify_when_empty))
       and not exists (select 1 from jobs j where j.client_id = co.client_id and j.type = 'SEND_EMAIL' and j.status in ('PENDING','RUNNING','RETRY')
                        and (j.payload->>'year')::int = co.year and (j.payload->>'month')::int = co.month)
  loop
    insert into jobs (client_id, type, max_attempts, payload)
      values (r.client_id, 'SEND_EMAIL', 3, jsonb_build_object('year', r.year, 'month', r.month, 'requested_by', u));
    n := n + 1;
  end loop;
  perform panel_audit(u, 'send.request_all', 'system', 'all', jsonb_build_object('count', n));
  return n;
end $$;

-- Painel: novo contador "aguardando envio".
create or replace function panel_dashboard() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not panel_can_read() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return jsonb_build_object(
    'clients_active', (select count(*) from clients where active),
    'clients_without_rule', (select count(*) from clients c join client_settings s on s.client_id = c.id where c.active and s.send_month_offset is null),
    'queued',     (select count(*) from executions where status in ('PENDING','RETRY')),
    'running',    (select count(*) from executions where status = 'RUNNING'),
    'sent_today', (select count(*) from email_deliveries where status = 'SENT' and sent_at >= date_trunc('day', now())),
    'pending_send', (select count(*) from competencies co join clients c on c.id = co.client_id where c.active and co.status = 'COLLECTED'),
    'errors',     (select count(*) from executions e where e.status in ('FAILED','PARTIAL') and not exists (
                     select 1 from executions n where n.client_id = e.client_id and n.competency_id = e.competency_id and n.created_at > e.created_at and n.status = 'SUCCESS')),
    'notices',    (select count(*) from executions where remote_notice is not null and created_at > now() - interval '35 days')
  );
end $$;

-- Configuração por cliente: inclui o modo de envio.
create or replace function panel_save_settings(p_client uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin();
begin
  if p ? 'send_mode' and (p->>'send_mode') not in ('MANUAL','AUTO') then raise exception 'INVALID_SEND_MODE' using errcode = '22023'; end if;
  update client_settings set
    collection_day_start = case when p ? 'collection_day_start' then (p->>'collection_day_start')::int else collection_day_start end,
    collection_day_end   = case when p ? 'collection_day_end'   then (p->>'collection_day_end')::int   else collection_day_end end,
    send_day_start       = case when p ? 'send_day_start'       then (p->>'send_day_start')::int       else send_day_start end,
    send_day_end         = case when p ? 'send_day_end'         then (p->>'send_day_end')::int         else send_day_end end,
    send_month_offset    = case when p ? 'send_month_offset'    then (p->>'send_month_offset')::int    else send_month_offset end,
    send_mode            = case when p ? 'send_mode'            then p->>'send_mode'                   else send_mode end,
    process_time         = case when p ? 'process_time'         then (p->>'process_time')::time        else process_time end,
    timezone             = case when p ? 'timezone'             then p->>'timezone'                    else timezone end,
    process_weekends     = case when p ? 'process_weekends'     then (p->>'process_weekends')::boolean else process_weekends end,
    process_holidays     = case when p ? 'process_holidays'     then (p->>'process_holidays')::boolean else process_holidays end,
    non_business_policy  = case when p ? 'non_business_policy'  then p->>'non_business_policy'         else non_business_policy end,
    max_attempts         = case when p ? 'max_attempts'         then (p->>'max_attempts')::int         else max_attempts end,
    retention_days       = case when p ? 'retention_days'       then (p->>'retention_days')::int       else retention_days end,
    error_retention_days = case when p ? 'error_retention_days' then (p->>'error_retention_days')::int else error_retention_days end,
    states_to_collect    = case when p ? 'states_to_collect'    then array(select jsonb_array_elements_text(p->'states_to_collect')) else states_to_collect end,
    allow_homologation   = case when p ? 'allow_homologation'   then (p->>'allow_homologation')::boolean else allow_homologation end,
    notify_when_empty    = case when p ? 'notify_when_empty'    then (p->>'notify_when_empty')::boolean else notify_when_empty end,
    attach_report_pdf    = case when p ? 'attach_report_pdf'    then (p->>'attach_report_pdf')::boolean else attach_report_pdf end,
    email_subject_template = case when p ? 'email_subject_template' then p->>'email_subject_template' else email_subject_template end,
    email_body_template  = case when p ? 'email_body_template'  then p->>'email_body_template'         else email_body_template end,
    max_email_bytes      = case when p ? 'max_email_bytes'      then (p->>'max_email_bytes')::bigint   else max_email_bytes end
  where client_id = p_client;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform panel_audit(u, 'client.settings', 'client', p_client::text, p);
end $$;

do $$
declare f text;
begin
  foreach f in array array['panel_pending_sends()','panel_request_send(uuid,int,int,text)','panel_request_send_all()','panel_dashboard()','panel_save_settings(uuid,jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
