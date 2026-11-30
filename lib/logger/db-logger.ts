import type { Db } from "@/lib/clients/repo";
import { redact } from "./redact";

export type LogCtx = { clientId?: string; executionId?: string; executionCode?: string; jobId?: string; secrets?: string[] };

/** Log estruturado no banco (§27). Tudo passa por redact(); falha de log NUNCA derruba a execução. */
export function makeLogger(db: Db, ctx: LogCtx) {
  const write = async (level: "DEBUG" | "INFO" | "WARN" | "ERROR", event: string, message?: string, stage?: string, meta: Record<string, unknown> = {}) => {
    try {
      const safe = redact({ message, meta }, ctx.secrets ?? []);
      await db.query(
        `insert into logs (level, event, client_id, execution_id, execution_code, job_id, stage, message, meta) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [level, event, ctx.clientId ?? null, ctx.executionId ?? null, ctx.executionCode ?? null, ctx.jobId ?? null, stage ?? null, safe.message ?? null, JSON.stringify(safe.meta)],
      );
    } catch (e) {
      console.error("[logger] falha ao gravar log:", (e as Error).message);
    }
    if (process.env.LOG_STDOUT === "1") console.log(JSON.stringify({ ts: new Date().toISOString(), level, event, exec: ctx.executionCode, stage, message }));
  };
  return {
    info: (event: string, message?: string, stage?: string, meta?: Record<string, unknown>) => write("INFO", event, message, stage, meta),
    warn: (event: string, message?: string, stage?: string, meta?: Record<string, unknown>) => write("WARN", event, message, stage, meta),
    error: (event: string, message?: string, stage?: string, meta?: Record<string, unknown>) => write("ERROR", event, message, stage, meta),
  };
}
export type Logger = ReturnType<typeof makeLogger>;
