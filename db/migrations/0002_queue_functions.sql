-- 0002_queue_functions.sql — operações atômicas da fila.

-- Cria execução + job na mesma transação. A garantia anti-duplicidade (§31) vem do índice
-- executions_one_active_per_client_competency: se já existe PENDING/RUNNING/RETRY para o par
-- cliente+competência, o INSERT falha com unique_violation (23505) e a aplicação mostra "já em andamento".
create or replace function enqueue_execution(
  p_client_id     uuid,
  p_year          int,
  p_month         int,
  p_period_start  date,
  p_period_end    date,
  p_trigger       text    default 'manual',
  p_requested_by  uuid    default null,
  p_force_resend  boolean default false,
  p_parent_id     uuid    default null,
  p_start_stage   text    default 'PENDING',
  p_scheduled_at  timestamptz default now()
) returns executions language plpgsql as $$
declare
  v_comp_id uuid;
  v_max     int;
  e         executions;
begin
  select coalesce(max_attempts, 3) into v_max from client_settings where client_id = p_client_id;
  if not found then v_max := 3; end if;

  insert into competencies (client_id, year, month) values (p_client_id, p_year, p_month)
    on conflict (client_id, year, month) do nothing;
  select id into v_comp_id from competencies where client_id = p_client_id and year = p_year and month = p_month;

  insert into executions (client_id, competency_id, competency_year, competency_month, period_start, period_end,
                          trigger, requested_by, force_resend, parent_execution_id, stage, max_attempts)
  values (p_client_id, v_comp_id, p_year, p_month, p_period_start, p_period_end,
          p_trigger, p_requested_by, p_force_resend, p_parent_id, p_start_stage, v_max)
  returning * into e;

  insert into jobs (execution_id, client_id, type, scheduled_at, max_attempts)
  values (e.id, p_client_id, 'COLLECT', p_scheduled_at, v_max);

  return e;
end $$;

-- Reivindica o próximo job elegível. Seguro com N workers simultâneos:
--   • FOR UPDATE SKIP LOCKED  — dois workers nunca pegam o mesmo job
--   • advisory lock por cliente + reconferência — dois workers nunca rodam o MESMO cliente ao mesmo tempo
--   • lease                   — job de worker morto volta para a fila
create or replace function claim_next_job(
  p_worker        text,
  p_lease_seconds int    default 300,
  p_types         text[] default null
) returns setof jobs language plpgsql as $$
declare
  j jobs;
begin
  -- 1) recupera leases vencidos (worker morreu/travou)
  update job_attempts a set status = 'LEASE_EXPIRED', finished_at = now()
    from jobs x
   where a.job_id = x.id and a.attempt = x.attempts and a.status = 'RUNNING'
     and x.status = 'RUNNING' and x.lease_expires_at < now();

  update jobs
     set status = case when attempts >= max_attempts then 'FAILED' else 'RETRY' end,
         last_error = 'Lease expirado (worker não respondeu)',
         finished_at = case when attempts >= max_attempts then now() else null end,
         locked_by = null, locked_at = null, lease_expires_at = null,
         scheduled_at = now()
   where status = 'RUNNING' and lease_expires_at < now();

  -- 2) escolhe candidato
  for j in
    select * from jobs
     where status in ('PENDING','RETRY')
       and scheduled_at <= now()
       and not cancel_requested
       and (p_types is null or type = any (p_types))
     order by priority desc, scheduled_at, created_at
       for update skip locked
     limit 25
  loop
    if j.client_id is not null then
      if not pg_try_advisory_xact_lock(hashtextextended('client:' || j.client_id::text, 0)) then
        continue;
      end if;
      if exists (select 1 from jobs r where r.client_id = j.client_id and r.status = 'RUNNING' and r.id <> j.id) then
        continue;
      end if;
    end if;

    update jobs
       set status = 'RUNNING', locked_by = p_worker, locked_at = now(),
           lease_expires_at = now() + make_interval(secs => p_lease_seconds),
           started_at = coalesce(started_at, now()), attempts = attempts + 1
     where id = j.id
     returning * into j;

    insert into job_attempts (job_id, attempt, status, worker_id) values (j.id, j.attempts, 'RUNNING', p_worker);
    return next j;
    return;
  end loop;
  return;
end $$;

-- Renova o lease. Retorna false se o worker perdeu o job (lease tomado) — deve abortar.
create or replace function heartbeat_job(p_job_id uuid, p_worker text, p_lease_seconds int default 300)
returns boolean language plpgsql as $$
declare n int;
begin
  update jobs set lease_expires_at = now() + make_interval(secs => p_lease_seconds)
   where id = p_job_id and status = 'RUNNING' and locked_by = p_worker;
  get diagnostics n = row_count;
  return n = 1;
end $$;
