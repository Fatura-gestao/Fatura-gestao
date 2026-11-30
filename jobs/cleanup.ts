/**
 * Cleanup (§47): exclui o ARQUIVO FÍSICO (ZIP/PDF) cujo prazo de retenção venceu, mantendo o registro (histórico).
 * Só exclui: enviado + retenção vencida, ou (não enviado) prazo específico de erros vencido; nunca de execução ativa (§17).
 * Idempotente: pode rodar 2× sem efeito colateral. Também apaga logs antigos.
 */
import type { Pool } from "pg";
import { canDeleteFile } from "@/lib/domain/retention";
import type { StorageProvider } from "@/lib/storage/types";

export type CleanupResult = { deleted: number; kept: number; failed: number; logsDeleted: number };

export async function runCleanup(pool: Pool, storage: StorageProvider, now: Date = new Date()): Promise<CleanupResult> {
  const res: CleanupResult = { deleted: 0, kept: 0, failed: 0, logsDeleted: 0 };
  const { rows } = await pool.query(
    `select a.id, a.status, a.storage_path, a.created_at, a.sent_at, a.deleted_at, a.execution_id, e.status as exec_status,
            s.retention_days, s.error_retention_days
       from artifacts a join executions e on e.id = a.execution_id join client_settings s on s.client_id = a.client_id
      where a.deleted_at is null and a.storage_path is not null`);
  const touched = new Set<string>();
  for (const r of rows) {
    const verdict = canDeleteFile(
      // READY (não enviado) segue a regra de erro/retensão específica; SENT segue a retenção normal
      { status: r.status === "SENT" ? "SENT" : "DOWNLOADED", storagePath: r.storage_path, downloadedAt: r.created_at, sentAt: r.sent_at, deletedAt: r.deleted_at },
      { status: r.exec_status }, now, { retentionDays: r.retention_days, errorRetentionDays: r.error_retention_days });
    if (!verdict.eligible) { res.kept++; continue; }
    try {
      await storage.delete(r.storage_path); // inexistente não é erro
      await pool.query("update artifacts set deleted_at=$2, storage_path=null where id=$1", [r.id, now]);
      touched.add(r.execution_id);
      res.deleted++;
    } catch {
      res.failed++; // fica para a próxima rodada
    }
  }
  // execução bem-sucedida cujos arquivos todos foram excluídos ⇒ estágio DELETED
  for (const id of touched) {
    await pool.query(
      `update executions set stage='DELETED' where id=$1 and status='SUCCESS' and stage in ('SENT','RETAINED')
         and not exists (select 1 from artifacts where execution_id=$1 and deleted_at is null and storage_path is not null)`, [id]);
  }
  const days = Number((await pool.query("select value from system_settings where key='retention.logs_days'")).rows[0]?.value ?? 90);
  res.logsDeleted = (await pool.query("delete from logs where ts < $1::timestamptz - make_interval(days => $2)", [now, days])).rowCount ?? 0;
  return res;
}
