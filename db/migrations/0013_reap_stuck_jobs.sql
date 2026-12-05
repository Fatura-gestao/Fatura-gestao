-- Jobs "presos": worker que morreu/travou deixa o job RUNNING com lease vencido, e um cancelamento pedido nessa hora nunca é concluído
-- (o job fica RETRY com cancel_requested, que a fila não pega mais; a execução fica "Aguardando" e bloqueia novas).
-- reap_stuck_jobs() é chamada a cada "tick" (antes de contar o que há na fila) e resolve os dois casos.
create or replace function reap_stuck_jobs() returns int language plpgsql as $$
declare n int := 0; c int;
begin
  -- 1) lease vencido: mesma regra de claim_next_job
  update job_attempts a set status = 'LEASE_EXPIRED', finished_at = now()
    from jobs x
   where a.job_id = x.id and a.attempt = x.attempts and a.status = 'RUNNING'
     and x.status = 'RUNNING' and x.lease_expires_at < now();
  update jobs
     set status = case when attempts >= max_attempts then 'FAILED' else 'RETRY' end,
         last_error = 'Lease expirado (worker não respondeu)',
         finished_at = case when attempts >= max_attempts then now() else null end,
         locked_by = null, locked_at = null, lease_expires_at = null, scheduled_at = now()
   where status = 'RUNNING' and lease_expires_at < now();
  get diagnostics c = row_count; n := n + c;

  -- 2) cancelamento pedido e ninguém rodando: cancela job e execução
  with cj as (
    update jobs set status = 'CANCELLED', finished_at = now()
     where cancel_requested and status in ('PENDING','RETRY')
    returning execution_id)
  update executions set status = 'CANCELLED', finished_at = now()
   where id in (select execution_id from cj where execution_id is not null) and status in ('PENDING','RETRY','RUNNING');
  get diagnostics c = row_count; n := n + c;

  -- 3) execução ainda "aberta" cujo job já terminou (FAILED por lease esgotado): fecha como erro
  update executions e set status = 'FAILED', finished_at = now()
   where e.status in ('PENDING','RETRY','RUNNING')
     and exists (select 1 from jobs j where j.execution_id = e.id and j.status = 'FAILED')
     and not exists (select 1 from jobs j where j.execution_id = e.id and j.status in ('PENDING','RETRY','RUNNING'));
  get diagnostics c = row_count; n := n + c;
  return n;
end $$;
