/**
 * Worker: consome a fila do Postgres e roda `processJob` com concorrência limitada (§30).
 *   npm run worker
 * Vários workers podem rodar ao mesmo tempo: a fila garante 1 job por cliente (claim_next_job).
 */
import { hostname } from "node:os";
import type { Pool } from "pg";
import { claimNextJob } from "@/lib/queue/jobs";
import { processJob, type PipelineDeps } from "@/lib/pipeline/process-job";

export type WorkerOptions = {
  concurrency: number;
  pollMs: number;
  /** Para testes/execução sob demanda: termina quando a fila esvaziar e nada estiver rodando. */
  exitWhenIdle?: boolean;
  /** Tipos de job a consumir (padrão: todos). O passo barato do workflow usa só SEND_EMAIL (não precisa de navegador). */
  types?: string[];
  signal?: AbortSignal;
};

export async function runWorker(deps: PipelineDeps, opts: WorkerOptions): Promise<{ processed: number }> {
  const running = new Set<Promise<void>>();
  let processed = 0;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const lease = deps.leaseSeconds ?? 300;
  const types = opts.types ?? ["COLLECT", "TEST_ACCESS", "SEND_EMAIL"];

  while (!opts.signal?.aborted) {
    let claimed = false;
    if (running.size < opts.concurrency) {
      const job = await claimNextJob(deps.pool, deps.workerId, lease, types);
      if (job) {
        claimed = true;
        const p: Promise<void> = processJob(deps, job)
          .catch((e) => console.error(`[worker] job ${job.id} lançou exceção não tratada:`, (e as Error).message))
          .finally(() => { running.delete(p); processed++; });
        running.add(p);
      }
    }
    if (!claimed) {
      if (opts.exitWhenIdle && running.size === 0) {
        // ainda há job aguardando (ex.: backoff de retentativa)? então não encerra
        const { rows } = await deps.pool.query("select exists(select 1 from jobs where status in ('PENDING','RETRY') and type = any($1::text[])) as pending", [types]);
        if (!rows[0].pending) break;
      }
      await Promise.race([sleep(opts.pollMs), ...running]);
    }
  }
  await Promise.allSettled(running); // desligamento gracioso: termina o que já começou
  return { processed };
}

export const defaultWorkerId = () => `${hostname()}-${process.pid}`;
export type { Pool };
