/**
 * Limpeza ÚNICA do histórico (a pedido): apaga execuções já terminadas criadas ANTES de PURGE_BEFORE,
 * junto com arquivos no storage, e-mails registrados, XMLs do livro-razão, etapas, jobs e logs delas.
 * Nunca apaga: execução ativa (PENDING/RUNNING/RETRY), nem a que ainda tem arquivo aguardando envio (READY).
 * PURGE_DRY_RUN=1 (padrão) só conta. Para apagar de verdade: PURGE_DRY_RUN=0.
 */
import { storageFromEnv } from "@/lib/config/runtime";
import { getPool } from "@/lib/database/pool";

const before = process.env.PURGE_BEFORE ?? "";
const dry = process.env.PURGE_DRY_RUN !== "0";
if (!/^\d{4}-\d{2}-\d{2}T[\d:]+(Z|[+-]\d{2}:\d{2})$/.test(before)) { console.error("[purge] PURGE_BEFORE inválido"); process.exit(1); }

const WHERE = `e.created_at < $1::timestamptz and e.status in ('SUCCESS','PARTIAL','FAILED','CANCELLED')
  and not exists (select 1 from artifacts a where a.execution_id = e.id and a.status = 'READY' and a.deleted_at is null)`;

async function main() {
  const pool = getPool();
  const ids = (await pool.query(`select e.id from executions e where ${WHERE}`, [before])).rows.map((r) => r.id as string);
  const kept = (await pool.query("select count(*)::int n from executions e where e.created_at < $1::timestamptz", [before])).rows[0].n - ids.length;
  const files = (await pool.query("select id, storage_path from artifacts where execution_id = any($1) and storage_path is not null", [ids])).rows;
  console.log(`[purge] corte=${before} dry=${dry} execuções a apagar=${ids.length} mantidas (ativas/aguardando envio)=${kept} arquivos no storage=${files.length}`);
  if (dry || ids.length === 0) return;
  const storage = storageFromEnv();
  let failed = 0;
  for (const f of files) { try { await storage.delete(f.storage_path); } catch { failed++; } }
  if (failed) throw new Error(`${failed} arquivo(s) não puderam ser apagados do storage; nada foi removido do banco`);
  const c = await pool.connect();
  try {
    await c.query("begin");
    const del = async (label: string, sql: string) => console.log(`[purge] ${label}: ${(await c.query(sql, [ids])).rowCount}`);
    await del("e-mails (vínculos)", "delete from email_delivery_artifacts where delivery_id in (select id from email_deliveries where execution_id = any($1))
      or artifact_id in (select id from artifacts where execution_id = any($1))");
    await del("e-mails", "delete from email_deliveries where execution_id = any($1)");
    await del("XMLs (livro-razão)", "delete from xml_files where execution_id = any($1)");
    await del("arquivos", "delete from artifacts where execution_id = any($1)");
    await del("logs", "delete from logs where execution_id = any($1)");
    await del("execuções", "delete from executions where id = any($1)");
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}
main().then(() => process.exit(0), (e) => { console.error("[purge] erro:", e); process.exit(1); });
