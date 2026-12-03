-- 0009 — Anexos extras (ex.: SPED Fiscal): arquivos que o operador envia pelo painel e que vão junto no e-mail da competência.
-- Reaproveita a tabela artifacts (envio, marcação de "enviado", retenção e download já funcionam): kind = 'EXTRA', sem estado Autorizado/Cancelado.

alter table artifacts alter column document_state drop not null;
alter table artifacts drop constraint artifacts_document_state_check;
alter table artifacts add constraint artifacts_document_state_check check (document_state is null or document_state in ('APROVADO','CANCELADO'));
alter table artifacts drop constraint artifacts_kind_check;
alter table artifacts add constraint artifacts_kind_check check (kind in ('ZIP','REPORT_PDF','EXTRA'));
alter table artifacts add constraint artifacts_state_required check (kind = 'EXTRA' or document_state is not null);
-- o mesmo arquivo (mesmo conteúdo) não entra duas vezes na mesma competência
create unique index artifacts_extra_unique_live on artifacts (client_id, competency_year, competency_month, file_hash)
  where kind = 'EXTRA' and status in ('READY','SENT') and deleted_at is null;

-- Registra um anexo já enviado ao storage pelo navegador (admin). O arquivo fica em <cliente>/<ano>/<mm>/anexos/…
create or replace function panel_add_attachment(p_client uuid, p_year int, p_month int, p_name text, p_path text, p_size bigint, p_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); v_comp competencies; v_exec uuid; v_id uuid; v_name text := left(trim(coalesce(p_name, '')), 150);
begin
  if v_name = '' or p_hash !~ '^[0-9a-f]{64}$' or p_size is null or p_size <= 0 then raise exception 'MISSING_FIELDS' using errcode = '22023'; end if;
  if p_size > 15 * 1024 * 1024 then raise exception 'ATTACHMENT_TOO_LARGE' using errcode = '22023'; end if;
  if lower(v_name) ~ '\.(exe|bat|cmd|com|scr|msi|js|jse|vbs|vbe|wsf|ps1|jar|lnk|dll)$' then raise exception 'ATTACHMENT_TYPE_NOT_ALLOWED' using errcode = '22023'; end if;
  if p_path is null or p_path not like (p_client::text || '/' || p_year::text || '/' || lpad(p_month::text, 2, '0') || '/anexos/%') then raise exception 'INVALID_PATH' using errcode = '22023'; end if;
  select * into v_comp from competencies where client_id = p_client and year = p_year and month = p_month and status in ('COLLECTED','EMPTY');
  if not found then raise exception 'NOTHING_TO_SEND' using errcode = 'P0001'; end if;
  select id into v_exec from executions where competency_id = v_comp.id order by created_at desc limit 1;
  if v_exec is null then raise exception 'NOTHING_TO_SEND' using errcode = 'P0001'; end if;
  begin
    insert into artifacts (execution_id, client_id, competency_year, competency_month, document_state, kind, display_name, xml_count, storage_path, file_size, file_hash, content_signature)
      values (v_exec, p_client, p_year, p_month, null, 'EXTRA', v_name, 0, p_path, p_size, p_hash, p_hash) returning id into v_id;
  exception when unique_violation then
    raise exception 'DUPLICATE_ATTACHMENT' using errcode = '23505';
  end;
  if v_comp.status = 'EMPTY' then update competencies set status = 'COLLECTED' where id = v_comp.id; end if;  -- mês sem XML, mas com anexo ⇒ há o que enviar
  perform panel_audit(u, 'attachment.add', 'client', p_client::text, jsonb_build_object('year', p_year, 'month', p_month, 'name', v_name, 'size', p_size));
  return v_id;
end $$;

-- Remove um anexo ainda não enviado. Devolve o caminho no storage para o navegador apagar o arquivo.
create or replace function panel_remove_attachment(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); a artifacts; v_path text;
begin
  select * into a from artifacts where id = p_id and kind = 'EXTRA' and status = 'READY' and deleted_at is null;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  v_path := a.storage_path;
  update artifacts set deleted_at = now(), storage_path = null where id = p_id;
  -- se era só o anexo que mantinha um mês sem XML na fila, volta para "sem XML"
  update competencies co set status = 'EMPTY'
   where co.client_id = a.client_id and co.year = a.competency_year and co.month = a.competency_month and co.status = 'COLLECTED'
     and exists (select 1 from executions e where e.competency_id = co.id and e.expected_files = 0)
     and not exists (select 1 from client_settings s where s.client_id = co.client_id and s.notify_when_empty)
     and not exists (select 1 from artifacts x where x.client_id = co.client_id and x.competency_year = co.year and x.competency_month = co.month
                      and x.status = 'READY' and x.deleted_at is null and x.storage_path is not null);
  perform panel_audit(u, 'attachment.remove', 'client', a.client_id::text, jsonb_build_object('name', a.display_name));
  return v_path;
end $$;

-- Lista de envios aguardando: agora também mostra os anexos extras.
create or replace function panel_pending_sends() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not panel_can_read() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.client_name, t.year, t.month) from (
      select c.id as client_id, c.name as client_name, c.cnpj, co.year, co.month, co.status as competency_status,
             c.accounting_email, c.extra_emails, c.recipient_source, c.remote_accountant_email,
             coalesce(a.zips, 0) as zip_count, coalesce(a.xmls, 0) as xml_count, coalesce(a.pdfs, 0) as pdf_count, coalesce(a.bytes, 0) as total_bytes,
             a.collected_at,
             coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.display_name, 'size', x.file_size) order by x.created_at)
                         from artifacts x where x.client_id = c.id and x.competency_year = co.year and x.competency_month = co.month
                          and x.kind = 'EXTRA' and x.status = 'READY' and x.deleted_at is null and x.storage_path is not null), '[]'::jsonb) as extras,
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

do $$
declare f text;
begin
  foreach f in array array['panel_add_attachment(uuid,int,int,text,text,bigint,text)','panel_remove_attachment(uuid)','panel_pending_sends()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- Storage: administrador envia/apaga SÓ dentro de <cliente>/<ano>/<mm>/anexos/ (os ZIP/PDF coletados só o worker grava).
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute $p$create policy panel_upload_attachments on storage.objects for insert to authenticated
      with check (bucket_id in ('xmls','fatura_xml') and public.panel_is_admin() and (storage.foldername(name))[4] = 'anexos')$p$;
    execute $p$create policy panel_delete_attachments on storage.objects for delete to authenticated
      using (bucket_id in ('xmls','fatura_xml') and public.panel_is_admin() and (storage.foldername(name))[4] = 'anexos')$p$;
  end if;
end $$;
