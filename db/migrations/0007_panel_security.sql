-- 0007 — segurança do PAINEL (site estático que fala direto com o Supabase).
-- Modelo: o navegador usa a chave "anon"/JWT do usuário; quem protege os dados é o banco:
--   • só entra quem tem linha ativa em `users` (papel admin|viewer) ligada ao login do Supabase Auth;
--   • leitura por RLS (viewer lê quase tudo; logs/auditoria/configurações só admin);
--   • NENHUMA política de escrita: toda alteração passa por funções `panel_*` (security definer) que exigem admin e gravam auditoria;
--   • `client_credentials` nunca é legível pelo painel (só a visão sem senha).
-- Requer o schema `auth` do Supabase (auth.uid()). Fora do Supabase o runner cria um stub mínimo (ver scripts/migrate.ts).

alter table client_credentials drop constraint client_credentials_encrypted_password_check;
alter table client_credentials add constraint client_credentials_encrypted_password_check
  check (encrypted_password ~ '^(v[0-9]+|rsa1):');   -- v1: AES (servidor) | rsa1: RSA-OAEP cifrado no navegador (só o worker decifra)

-- ───────────── papéis ─────────────
create or replace function panel_uid() returns uuid language sql stable security definer set search_path = public as $$
  select id from users where auth_user_id = auth.uid() and active limit 1 $$;
create or replace function panel_role() returns text language sql stable security definer set search_path = public as $$
  select role from users where auth_user_id = auth.uid() and active limit 1 $$;
create or replace function panel_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(panel_role() = 'admin', false) $$;
create or replace function panel_can_read() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(panel_role() in ('admin','viewer'), false) $$;

create or replace function panel_require_admin() returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from users where auth_user_id = auth.uid() and active and role = 'admin';
  if v is null then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return v;
end $$;

-- ───────────── leitura (RLS) ─────────────
do $$
declare t text;
begin
  foreach t in array array['clients','client_settings','competencies','executions','execution_steps','jobs','job_attempts',
                           'xml_files','artifacts','email_deliveries','email_delivery_artifacts','holidays'] loop
    execute format('create policy panel_read on %I for select to authenticated using (panel_can_read())', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
  foreach t in array array['logs','audit_log','system_settings'] loop   -- §91: só administrador vê logs/auditoria/configurações
    execute format('create policy panel_read_admin on %I for select to authenticated using (panel_is_admin())', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;
create policy panel_read_users on users for select to authenticated using (panel_is_admin() or auth_user_id = auth.uid());
grant select on users to authenticated;
grant usage on sequence logs_id_seq to authenticated;  -- (leitura de logs usa a sequência apenas em ordenação; inofensivo)

-- credenciais: o painel só vê usuário e resultado do teste — NUNCA a senha (nem cifrada)
create view client_credentials_public with (security_barrier = true) as
  select client_id, username, key_version, last_test_at, last_test_status, last_test_message, updated_at
    from client_credentials where panel_can_read();
revoke all on client_credentials_public from public, anon;
grant select on client_credentials_public to authenticated;

-- ───────────── validação de CNPJ no banco ─────────────
create or replace function is_valid_cnpj(p text) returns boolean language plpgsql immutable as $$
declare c text := regexp_replace(coalesce(p,''), '\D', '', 'g'); w1 int[] := '{5,4,3,2,9,8,7,6,5,4,3,2}'; w2 int[] := '{6,5,4,3,2,9,8,7,6,5,4,3,2}';
        s int; r int; d1 int; d2 int; i int;
begin
  if length(c) <> 14 or c ~ '^(\d)\1{13}$' then return false; end if;
  s := 0; for i in 1..12 loop s := s + substr(c,i,1)::int * w1[i]; end loop;
  r := s % 11; d1 := case when r < 2 then 0 else 11 - r end;
  s := 0; for i in 1..13 loop s := s + substr(c,i,1)::int * w2[i]; end loop;
  r := s % 11; d2 := case when r < 2 then 0 else 11 - r end;
  return d1 = substr(c,13,1)::int and d2 = substr(c,14,1)::int;
end $$;

-- ───────────── escrita: só por funções ─────────────
create or replace function panel_audit(p_user uuid, p_action text, p_entity text, p_id text, p_details jsonb default '{}') returns void
language sql security definer set search_path = public as $$
  insert into audit_log (user_id, action, entity, entity_id, details) values (p_user, p_action, p_entity, p_id, coalesce(p_details, '{}')) $$;
revoke all on function panel_audit(uuid, text, text, text, jsonb) from public, anon, authenticated;

create or replace function panel_save_client(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); v_id uuid := nullif(p->>'id','')::uuid;
begin
  if p ? 'cnpj' and not is_valid_cnpj(p->>'cnpj') then raise exception 'INVALID_CNPJ' using errcode = '22023'; end if;
  if v_id is null then
    if not (p ? 'cnpj') or not (p ? 'name') then raise exception 'MISSING_FIELDS' using errcode = '22023'; end if;
    insert into clients (name, legal_name, cnpj, system_url, accounting_email, extra_emails, recipient_source, active)
    values (p->>'name', nullif(p->>'legal_name',''), regexp_replace(p->>'cnpj','\D','','g'),
            coalesce(nullif(p->>'system_url',''), 'https://app.faturagestao.com.br'), nullif(p->>'accounting_email',''),
            coalesce(array(select jsonb_array_elements_text(p->'extra_emails')), '{}'), coalesce(p->>'recipient_source','REMOTE_PREFERRED'),
            coalesce((p->>'active')::boolean, true))
    returning id into v_id;
    insert into client_settings (client_id) values (v_id);
    perform panel_audit(u, 'client.create', 'client', v_id::text, jsonb_build_object('name', p->>'name'));
  else
    update clients set
      name = case when p ? 'name' then p->>'name' else name end,
      legal_name = case when p ? 'legal_name' then nullif(p->>'legal_name','') else legal_name end,
      cnpj = case when p ? 'cnpj' then regexp_replace(p->>'cnpj','\D','','g') else cnpj end,
      system_url = case when p ? 'system_url' then coalesce(nullif(p->>'system_url',''), system_url) else system_url end,
      accounting_email = case when p ? 'accounting_email' then nullif(p->>'accounting_email','') else accounting_email end,
      extra_emails = case when p ? 'extra_emails' then coalesce(array(select jsonb_array_elements_text(p->'extra_emails')), '{}') else extra_emails end,
      recipient_source = case when p ? 'recipient_source' then p->>'recipient_source' else recipient_source end,
      active = case when p ? 'active' then (p->>'active')::boolean else active end
    where id = v_id;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    perform panel_audit(u, case when p ? 'active' then (case when (p->>'active')::boolean then 'client.activate' else 'client.deactivate' end) else 'client.update' end,
                        'client', v_id::text, p - 'id');
  end if;
  return v_id;
end $$;

create or replace function panel_save_settings(p_client uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin();
begin
  update client_settings set
    collection_day_start = case when p ? 'collection_day_start' then (p->>'collection_day_start')::int else collection_day_start end,
    collection_day_end   = case when p ? 'collection_day_end'   then (p->>'collection_day_end')::int   else collection_day_end end,
    send_day_start       = case when p ? 'send_day_start'       then (p->>'send_day_start')::int       else send_day_start end,
    send_day_end         = case when p ? 'send_day_end'         then (p->>'send_day_end')::int         else send_day_end end,
    send_month_offset    = case when p ? 'send_month_offset'    then (p->>'send_month_offset')::int    else send_month_offset end,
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

-- A senha chega JÁ CIFRADA (rsa1:… no navegador). Texto puro é recusado pelo banco.
create or replace function panel_set_credentials(p_client uuid, p_username text, p_encrypted text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin();
begin
  if coalesce(trim(p_username),'') = '' then raise exception 'MISSING_FIELDS' using errcode = '22023'; end if;
  if p_encrypted is null or p_encrypted !~ '^(v[0-9]+|rsa1):' then raise exception 'PASSWORD_NOT_ENCRYPTED' using errcode = '22023'; end if;
  insert into client_credentials (client_id, username, encrypted_password) values (p_client, trim(p_username), p_encrypted)
  on conflict (client_id) do update set username = excluded.username, encrypted_password = excluded.encrypted_password,
       last_test_at = null, last_test_status = null, last_test_message = null;
  perform panel_audit(u, 'client.credentials', 'client', p_client::text, jsonb_build_object('username', trim(p_username)));  -- nunca a senha
end $$;

create or replace function panel_enqueue(p_client uuid, p_year int, p_month int, p_force boolean default false)
returns table (id uuid, code text) language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); s client_settings; c clients; last_day int; d1 int; d2 int; e executions;
begin
  select * into c from clients where clients.id = p_client;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not c.active then raise exception 'CLIENT_INACTIVE' using errcode = 'P0001'; end if;
  select * into s from client_settings where client_id = p_client;
  last_day := extract(day from (make_date(p_year, p_month, 1) + interval '1 month - 1 day'))::int;
  d1 := least(coalesce(s.collection_day_start, 1), last_day);
  d2 := case when s.collection_day_end is null then last_day else least(s.collection_day_end, last_day) end;
  begin
    select * into e from enqueue_execution(p_client, p_year, p_month, make_date(p_year, p_month, d1), make_date(p_year, p_month, greatest(d1, d2)), 'manual', u, p_force);
  exception when unique_violation then
    raise exception 'DUPLICATE_ACTIVE_EXECUTION' using errcode = '23505';
  end;
  perform panel_audit(u, 'execution.manual_run', 'execution', e.id::text, jsonb_build_object('client_id', p_client, 'year', p_year, 'month', p_month, 'force_resend', p_force));
  return query select e.id, e.code;
end $$;

create or replace function panel_retry(p_execution uuid) returns table (id uuid, code text)
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); o executions; st text := 'PENDING'; n executions;
begin
  select * into o from executions where executions.id = p_execution;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if o.status not in ('FAILED','PARTIAL','CANCELLED') then raise exception 'NOT_RETRYABLE' using errcode = 'P0001'; end if;
  -- falha de e-mail com arquivos ainda guardados: não baixa de novo (§52)
  if o.error_stage = 'EMAIL_ERROR' and exists (select 1 from artifacts a where a.client_id = o.client_id and a.competency_year = o.competency_year
        and a.competency_month = o.competency_month and a.deleted_at is null and a.storage_path is not null and a.status = 'READY') then
    st := 'READY_TO_SEND';
  end if;
  begin
    select * into n from enqueue_execution(o.client_id, o.competency_year, o.competency_month, o.period_start, o.period_end, 'retry', u, false, o.id, st);
  exception when unique_violation then
    raise exception 'DUPLICATE_ACTIVE_EXECUTION' using errcode = '23505';
  end;
  perform panel_audit(u, 'execution.retry', 'execution', n.id::text, jsonb_build_object('parent', o.id, 'start_stage', st));
  return query select n.id, n.code;
end $$;

create or replace function panel_cancel(p_execution uuid) returns text language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); r text := 'NOOP';
begin
  update jobs set status = 'CANCELLED', finished_at = now() where execution_id = p_execution and status in ('PENDING','RETRY');
  if found then
    update executions set status = 'CANCELLED', finished_at = now() where id = p_execution and status in ('PENDING','RETRY');
    r := 'CANCELLED';
  else
    update jobs set cancel_requested = true where execution_id = p_execution and status = 'RUNNING';
    if found then r := 'REQUESTED'; end if;
  end if;
  perform panel_audit(u, 'execution.cancel', 'execution', p_execution::text, jsonb_build_object('result', r));
  return r;
end $$;

create or replace function panel_request_test(p_client uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); j uuid;
begin
  if not exists (select 1 from client_credentials where client_id = p_client) then raise exception 'NO_CREDENTIALS' using errcode = 'P0001'; end if;
  if exists (select 1 from jobs where client_id = p_client and type = 'TEST_ACCESS' and status in ('PENDING','RUNNING','RETRY')) then
    raise exception 'DUPLICATE_ACTIVE_EXECUTION' using errcode = '23505';
  end if;
  insert into jobs (client_id, type, max_attempts) values (p_client, 'TEST_ACCESS', 1) returning id into j;
  perform panel_audit(u, 'client.test_access', 'client', p_client::text);
  return j;
end $$;

-- Autoriza alguém que JÁ tem login no Supabase Auth. Nunca deixa o sistema sem administrador.
create or replace function panel_set_user(p_email text, p_role text, p_active boolean default true) returns uuid
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); a uuid; v uuid; target users;
begin
  if p_role not in ('admin','viewer') then raise exception 'INVALID_ROLE' using errcode = '22023'; end if;
  select id into a from auth.users where lower(email) = lower(trim(p_email));
  if a is null then raise exception 'USER_NOT_FOUND' using errcode = 'P0002'; end if;
  select * into target from users where auth_user_id = a;
  if found and target.role = 'admin' and target.active and (p_role <> 'admin' or not p_active)
     and not exists (select 1 from users x where x.role = 'admin' and x.active and x.id <> target.id) then
    raise exception 'LAST_ADMIN' using errcode = 'P0001';
  end if;
  insert into users (auth_user_id, email, role, active) values (a, lower(trim(p_email)), p_role, p_active)
  on conflict (auth_user_id) do update set role = excluded.role, active = excluded.active
  returning id into v;
  perform panel_audit(u, 'user.set', 'user', v::text, jsonb_build_object('email', lower(trim(p_email)), 'role', p_role, 'active', p_active));
  return v;
end $$;

-- Primeiro administrador: roda com o papel do banco (postgres/service), nunca pelo painel.
create or replace function bootstrap_admin(p_email text) returns uuid language plpgsql security definer set search_path = public as $$
declare a uuid; v uuid;
begin
  select id into a from auth.users where lower(email) = lower(trim(p_email));
  if a is null then raise exception 'USER_NOT_FOUND: crie o login no Supabase Auth (Authentication > Users) antes' using errcode = 'P0002'; end if;
  insert into users (auth_user_id, email, role, active) values (a, lower(trim(p_email)), 'admin', true)
  on conflict (auth_user_id) do update set role = 'admin', active = true returning id into v;
  return v;
end $$;

create or replace function panel_dashboard() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not panel_can_read() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return jsonb_build_object(
    'clients_active', (select count(*) from clients where active),
    'clients_without_rule', (select count(*) from clients c join client_settings s on s.client_id = c.id where c.active and s.send_month_offset is null),
    'queued',     (select count(*) from executions where status in ('PENDING','RETRY')),
    'running',    (select count(*) from executions where status = 'RUNNING'),
    'sent_today', (select count(*) from executions where status = 'SUCCESS' and finished_at >= date_trunc('day', now())),
    'errors',     (select count(*) from executions e where e.status in ('FAILED','PARTIAL') and not exists (
                     select 1 from executions n where n.client_id = e.client_id and n.competency_id = e.competency_id and n.created_at > e.created_at and n.status = 'SUCCESS')),
    'notices',    (select count(*) from executions where remote_notice is not null and created_at > now() - interval '35 days')
  );
end $$;

-- funções: só usuários logados; anônimo nunca
do $$
declare f text;
begin
  foreach f in array array[
    'panel_uid()','panel_role()','panel_is_admin()','panel_can_read()','panel_require_admin()',
    'panel_save_client(jsonb)','panel_save_settings(uuid,jsonb)','panel_set_credentials(uuid,text,text)','panel_enqueue(uuid,int,int,boolean)',
    'panel_retry(uuid)','panel_cancel(uuid)','panel_request_test(uuid)','panel_set_user(text,text,boolean)','panel_dashboard()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  revoke all on function bootstrap_admin(text) from public, anon, authenticated;
  revoke all on function is_valid_cnpj(text) from public, anon;
  grant execute on function is_valid_cnpj(text) to authenticated;
end $$;

-- Download dos arquivos (Supabase Storage): usuário do painel lê o bucket "xmls" ou "fatura_xml" (URL assinada de curta duração).
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute $p$create policy panel_read_artifacts on storage.objects for select to authenticated using (bucket_id in ('xmls','fatura_xml') and public.panel_can_read())$p$;
  end if;
end $$;
