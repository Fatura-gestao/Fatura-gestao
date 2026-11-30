import type { Db } from "@/lib/clients/repo";

export type JobRow = {
  id: string; execution_id: string | null; client_id: string | null; type: string; status: string;
  attempts: number; max_attempts: number; cancel_requested: boolean; payload: Record<string, unknown>;
};

export class DuplicateActiveExecutionError extends Error {
  constructor() { super("Já existe uma execução ativa (pendente/rodando/retentativa) para este cliente e competência"); this.name = "DuplicateActiveExecutionError"; }
}

export async function claimNextJob(db: Db, workerId: string, leaseSeconds: number, types?: string[]): Promise<JobRow | null> {
  const { rows } = await db.query("select * from claim_next_job($1, $2, $3)", [workerId, leaseSeconds, types ?? null]);
  return (rows[0] as JobRow | undefined) ?? null;
}

export async function heartbeat(db: Db, jobId: string, workerId: string, leaseSeconds: number): Promise<boolean> {
  const { rows } = await db.query("select heartbeat_job($1,$2,$3) ok", [jobId, workerId, leaseSeconds]);
  return rows[0].ok as boolean;
}

/** Fecha o job e a tentativa. Só age se o worker ainda é o dono (evita sobrescrever quem assumiu após lease vencido). */
export async function finishJob(db: Db, job: { id: string; attempts: number }, workerId: string, status: "SUCCESS" | "FAILED" | "CANCELLED", err?: { code: string; stage: string; message: string }): Promise<void> {
  const r = await db.query(
    `update jobs set status=$3, finished_at=now(), locked_by=null, lease_expires_at=null, last_error=$4 where id=$1 and locked_by=$2 and status='RUNNING'`,
    [job.id, workerId, status, err?.message ?? null]);
  if (r.rowCount === 0) return;
  await db.query(
    `update job_attempts set status=$3, finished_at=now(), error_code=$4, error_stage=$5, error_message=$6 where job_id=$1 and attempt=$2`,
    [job.id, job.attempts, status, err?.code ?? null, err?.stage ?? null, err?.message ?? null]);
}

/** Devolve o job à fila para daqui a `delayMs` (backoff). */
export async function retryJob(db: Db, job: { id: string; attempts: number }, workerId: string, delayMs: number, err: { code: string; stage: string; message: string }): Promise<void> {
  const r = await db.query(
    `update jobs set status='RETRY', scheduled_at = now() + make_interval(secs => $3::float8 / 1000), locked_by=null, lease_expires_at=null, last_error=$4
      where id=$1 and locked_by=$2 and status='RUNNING'`, [job.id, workerId, delayMs, err.message]);
  if (r.rowCount === 0) return;
  await db.query(
    `update job_attempts set status='FAILED', finished_at=now(), error_code=$3, error_stage=$4, error_message=$5 where job_id=$1 and attempt=$2`,
    [job.id, job.attempts, err.code, err.stage, err.message]);
}

export type EnqueueInput = {
  clientId: string; year: number; month: number; periodStart: string; periodEnd: string;
  trigger?: "scheduled" | "manual" | "retry"; requestedBy?: string | null; forceResend?: boolean;
  parentId?: string | null; startStage?: string; scheduledAt?: Date;
};

/** Cria execução + job. Duas chamadas simultâneas para o mesmo cliente+competência: só uma passa (índice único). */
export async function enqueueExecution(db: Db, i: EnqueueInput): Promise<{ id: string; code: string }> {
  try {
    const { rows } = await db.query(
      "select id, code from enqueue_execution($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [i.clientId, i.year, i.month, i.periodStart, i.periodEnd, i.trigger ?? "manual", i.requestedBy ?? null, i.forceResend ?? false, i.parentId ?? null, i.startStage ?? "PENDING", i.scheduledAt ?? new Date()]);
    return rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new DuplicateActiveExecutionError();
    throw e;
  }
}

/** PENDING/RETRY: cancela na hora. RUNNING: pede cancelamento (efetivo no próximo ponto seguro). Retorna o que aconteceu. */
export async function cancelExecution(db: Db, executionId: string): Promise<"CANCELLED" | "REQUESTED" | "NOOP"> {
  const c = await db.query(
    `update jobs set status='CANCELLED', finished_at=now() where execution_id=$1 and status in ('PENDING','RETRY') returning id`, [executionId]);
  if (c.rowCount) {
    await db.query(`update executions set status='CANCELLED', finished_at=now() where id=$1 and status in ('PENDING','RETRY')`, [executionId]);
    return "CANCELLED";
  }
  const r = await db.query(`update jobs set cancel_requested=true where execution_id=$1 and status='RUNNING'`, [executionId]);
  return r.rowCount ? "REQUESTED" : "NOOP";
}
