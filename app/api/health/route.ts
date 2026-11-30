import { NextResponse } from "next/server";
import { getPool } from "@/lib/database/pool";

export const dynamic = "force-dynamic";

type Check = "OK" | "ERROR" | "NOT_CONFIGURED";

/**
 * Health check (§60). Só reporta OK para o que realmente foi verificado.
 * storage/email/queue ainda não existem (Fases 5, 6, 12) ⇒ NOT_CONFIGURED, nunca "OK" fingido.
 * Não expõe detalhes internos nem mensagens de erro.
 */
export async function GET() {
  const checks: Record<string, Check> = { database: "NOT_CONFIGURED", storage: "NOT_CONFIGURED", queue: "NOT_CONFIGURED", email: "NOT_CONFIGURED" };
  if (process.env.DATABASE_URL) {
    try {
      const pool = getPool();
      await pool.query("select 1");
      checks.database = "OK";
      // fila: tabela e função de claim existem?
      const q = await pool.query("select to_regproc('claim_next_job') is not null as ok");
      checks.queue = q.rows[0]?.ok ? "OK" : "ERROR";
    } catch {
      checks.database = "ERROR";
      checks.queue = "ERROR";
    }
  }
  const healthy = checks.database === "OK";
  return NextResponse.json({ status: healthy ? "ok" : "degraded", checks }, { status: healthy ? 200 : 503 });
}
