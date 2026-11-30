/**
 * Máquina de estados da execução (briefing §20, §25, §54).
 *  - `status`: estado de fila (o que o operador filtra)
 *  - `stage` : etapa do pipeline (o que permite retomar)
 */

export const EXECUTION_STATUSES = ["PENDING", "RUNNING", "SUCCESS", "PARTIAL", "FAILED", "RETRY", "CANCELLED"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const HAPPY_STAGES = [
  "PENDING", "LOGIN", "XML_PAGE", "COLLECTING", "DOWNLOADED", "PROCESSING",
  "READY_TO_SEND", "SENDING", "SENT", "RETAINED", "DELETED",
] as const;
export type HappyStage = (typeof HAPPY_STAGES)[number];

export const ERROR_STAGES = ["LOGIN_ERROR", "DOWNLOAD_ERROR", "PROCESSING_ERROR", "EMAIL_ERROR", "MANUAL_AUTH_REQUIRED"] as const;
export type ErrorStage = (typeof ERROR_STAGES)[number];

export type Stage = HappyStage | ErrorStage;
export const ALL_STAGES: readonly Stage[] = [...HAPPY_STAGES, ...ERROR_STAGES];

export const isErrorStage = (s: Stage): s is ErrorStage => (ERROR_STAGES as readonly string[]).includes(s);

/** Etapas que ocorrem com o navegador aberto. */
const BROWSER_STAGES: readonly Stage[] = ["LOGIN", "XML_PAGE", "COLLECTING"];

/**
 * Para onde voltar numa retentativa. Download não retoma "no meio da página":
 * a sessão do navegador se perdeu, então refaz login+navegação, mas arquivos já
 * baixados (mesmo hash) são reaproveitados — não baixa nem envia em duplicidade.
 * Falha de e-mail NÃO volta ao navegador (§52): os arquivos já estão no storage.
 */
export const RESUME_STAGE: Record<ErrorStage, HappyStage> = {
  LOGIN_ERROR: "LOGIN",
  DOWNLOAD_ERROR: "LOGIN",
  // os arquivos baixados só existem em disco temporário (apagado a cada tentativa): refaz a coleta;
  // o que já subiu ao storage volta como REUSE pela deduplicação (nada duplica)
  PROCESSING_ERROR: "LOGIN",
  EMAIL_ERROR: "READY_TO_SEND",
  MANUAL_AUTH_REQUIRED: "LOGIN",
};

/** Etapa de erro correspondente a uma falha ocorrida em `stage`. */
export function errorStageFor(stage: Stage): ErrorStage {
  if (isErrorStage(stage)) return stage;
  if (stage === "LOGIN") return "LOGIN_ERROR";
  if (stage === "XML_PAGE" || stage === "COLLECTING") return "DOWNLOAD_ERROR";
  if (stage === "SENDING" || stage === "READY_TO_SEND") return "EMAIL_ERROR";
  return "PROCESSING_ERROR";
}

export function isBrowserStage(stage: Stage): boolean {
  return BROWSER_STAGES.includes(stage);
}

export function canTransition(from: Stage, to: Stage): boolean {
  if (from === to) return false;
  if (isErrorStage(from)) return to === RESUME_STAGE[from]; // erro só sai pela retomada
  const fi = HAPPY_STAGES.indexOf(from);
  const ti = (HAPPY_STAGES as readonly string[]).indexOf(to);
  if (isErrorStage(to)) {
    // qualquer etapa ativa (nem inicial nem final) pode falhar para o seu erro correspondente
    return from !== "PENDING" && !["SENT", "RETAINED", "DELETED"].includes(from) && errorStageFor(from) === to;
  }
  return ti === fi + 1;
}

export function assertTransition(from: Stage, to: Stage): void {
  if (!canTransition(from, to)) throw new Error(`Transição inválida: ${from} → ${to}`);
}

export const TERMINAL_STATUSES: readonly ExecutionStatus[] = ["SUCCESS", "PARTIAL", "FAILED", "CANCELLED"];
export const ACTIVE_STATUSES: readonly ExecutionStatus[] = ["PENDING", "RUNNING", "RETRY"];

/**
 * Status de fila derivado do estágio atual + situação de tentativas.
 * `PARTIAL`: parte dos arquivos foi processada/enviada e parte não.
 */
export function deriveStatus(input: {
  stage: Stage;
  cancelled?: boolean;
  retryable?: boolean;
  attempt?: number;
  maxAttempts?: number;
  sentFiles?: number;
  totalFiles?: number;
}): ExecutionStatus {
  if (input.cancelled) return "CANCELLED";
  const { stage } = input;
  if (stage === "PENDING") return "PENDING";
  if (isErrorStage(stage)) {
    const hasLeft = (input.attempt ?? 1) < (input.maxAttempts ?? 1);
    if (stage !== "MANUAL_AUTH_REQUIRED" && input.retryable !== false && hasLeft) return "RETRY";
    const sent = input.sentFiles ?? 0;
    return sent > 0 && sent < (input.totalFiles ?? 0) ? "PARTIAL" : "FAILED";
  }
  if (stage === "SENT" || stage === "RETAINED" || stage === "DELETED") {
    const total = input.totalFiles ?? 0;
    const sent = input.sentFiles ?? total;
    return total > 0 && sent < total ? "PARTIAL" : "SUCCESS";
  }
  return "RUNNING";
}
