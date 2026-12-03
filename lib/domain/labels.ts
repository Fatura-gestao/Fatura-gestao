import type { ExecutionStatus, Stage } from "./state-machine";
import { isErrorStage } from "./state-machine";

/** Rótulos em português (§25) — apresentação apenas; a lógica usa status/stage. */
export function stageLabel(stage: Stage): string {
  switch (stage) {
    case "PENDING": return "AGUARDANDO";
    case "LOGIN":
    case "XML_PAGE": return "PROCESSANDO";
    case "COLLECTING":
    case "DOWNLOADED": return "DOWNLOAD";
    case "PROCESSING":
    case "READY_TO_SEND": return "PROCESSANDO ARQUIVOS";
    case "SENDING": return "ENVIANDO";
    case "SENT":
    case "RETAINED":
    case "DELETED": return "ENVIADO";
    case "MANUAL_AUTH_REQUIRED": return "AUTENTICAÇÃO MANUAL NECESSÁRIA";
    default: return "ERRO";
  }
}

export function statusLabel(status: ExecutionStatus, stage?: Stage, ctx: { totalFiles?: number } = {}): string {
  if (stage === "MANUAL_AUTH_REQUIRED") return "AUTENTICAÇÃO MANUAL NECESSÁRIA";
  if (status === "SUCCESS" && stage === "READY_TO_SEND") return ctx.totalFiles === 0 ? "SEM ARQUIVOS NO PERÍODO" : "AGUARDANDO ENVIO"; // coletado e guardado no painel
  if (status === "SUCCESS" && ctx.totalFiles === 0) return "SEM ARQUIVOS NO PERÍODO"; // mês sem XML: sucesso, mas nada foi enviado
  switch (status) {
    case "PENDING": return "AGUARDANDO";
    case "RUNNING": return stage ? stageLabel(stage) : "PROCESSANDO";
    case "SUCCESS": return "ENVIADO";
    case "PARTIAL": return "PARCIAL";
    case "FAILED": return "ERRO";
    case "RETRY": return "RETENTATIVA";
    case "CANCELLED": return "CANCELADO";
  }
}

export const isFailureStage = isErrorStage;
