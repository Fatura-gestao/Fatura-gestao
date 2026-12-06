-- "Coletar todos": coloca na fila a coleta de uma competência para todos os clientes ativos com credenciais.
-- Pula quem já tem execução ativa e quem já tem essa competência coletada/enviada/sem XML (evita abrir o navegador à toa).
create or replace function panel_enqueue_all(p_year int, p_month int) returns jsonb language plpgsql security definer set search_path = public as $$
declare u uuid := panel_require_admin(); r record; n int := 0; skipped int := 0;
begin
  for r in
    select c.id from clients c
     where c.active and exists (select 1 from client_credentials k where k.client_id = c.id)
     order by c.name
  loop
    if exists (select 1 from competencies co where co.client_id = r.id and co.year = p_year and co.month = p_month and co.status in ('COLLECTED','SENT','EMPTY'))
       or exists (select 1 from executions e where e.client_id = r.id and e.competency_year = p_year and e.competency_month = p_month and e.status in ('PENDING','RUNNING','RETRY')) then
      skipped := skipped + 1; continue;
    end if;
    begin
      perform panel_enqueue(r.id, p_year, p_month, false);
      n := n + 1;
    exception when others then skipped := skipped + 1;
    end;
  end loop;
  perform panel_audit(u, 'execution.enqueue_all', 'system', 'all', jsonb_build_object('year', p_year, 'month', p_month, 'queued', n, 'skipped', skipped));
  return jsonb_build_object('queued', n, 'skipped', skipped);
end $$;
revoke all on function panel_enqueue_all(int, int) from public, anon;
grant execute on function panel_enqueue_all(int, int) to authenticated;
