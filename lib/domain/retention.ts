/**
 * Elegibilidade para exclusão física (§16, §17).
 * Regra de ouro: nunca excluir logo após o download; só após envio confirmado + prazo.
 * Arquivos de execuções com erro ficam até resolver ou até o prazo específico de erros.
 */
export type RetentionFile = {
  status: string; // DOWNLOADED | SENT | DUPLICATE | INVALID | DELETED
  storagePath: string | null;
  downloadedAt: Date | null;
  sentAt: Date | null;
  deletedAt: Date | null;
};
export type RetentionExecution = { status: string };
export type RetentionPolicy = { retentionDays: number; errorRetentionDays: number };

const DAY_MS = 86_400_000;

export function canDeleteFile(
  file: RetentionFile,
  execution: RetentionExecution,
  now: Date,
  policy: RetentionPolicy,
): { eligible: boolean; reason: string } {
  if (file.deletedAt) return { eligible: false, reason: "já excluído" };
  if (!file.storagePath) return { eligible: false, reason: "sem arquivo físico" };
  if (["PENDING", "RUNNING", "RETRY"].includes(execution.status)) {
    return { eligible: false, reason: "execução ainda ativa" };
  }
  if (file.status === "SENT" && file.sentAt) {
    const due = file.sentAt.getTime() + policy.retentionDays * DAY_MS;
    return now.getTime() >= due
      ? { eligible: true, reason: "enviado e retenção vencida" }
      : { eligible: false, reason: "dentro do prazo de retenção" };
  }
  // não enviado (erro/cancelado/parcial): só pelo prazo específico de erros, contado do download
  if (file.downloadedAt) {
    const due = file.downloadedAt.getTime() + policy.errorRetentionDays * DAY_MS;
    return now.getTime() >= due
      ? { eligible: true, reason: "não enviado e prazo de erro vencido" }
      : { eligible: false, reason: "aguardando resolução/prazo de erro" };
  }
  return { eligible: false, reason: "sem data de referência" };
}
