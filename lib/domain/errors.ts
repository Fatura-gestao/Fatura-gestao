import type { ErrorStage } from "./state-machine";

/**
 * Taxonomia de erros. `retryable=false` evita retentativas que fazem mal
 * (ex.: errar a senha várias vezes pode bloquear a conta do cliente).
 */
export const ERROR_CODES = {
  LOGIN_INVALID_CREDENTIALS: { stage: "LOGIN_ERROR", retryable: false },
  LOGIN_TIMEOUT: { stage: "LOGIN_ERROR", retryable: true },
  LOGIN_FAILED: { stage: "LOGIN_ERROR", retryable: true },
  SITE_UNAVAILABLE: { stage: "LOGIN_ERROR", retryable: true },
  /** "Ambiente: Homologação": XML sem valor fiscal — não coletar/enviar. */
  ENVIRONMENT_HOMOLOGATION: { stage: "LOGIN_ERROR", retryable: false },
  /** O ZIP baixado é de outra empresa (CNPJ no nome do arquivo ≠ CNPJ cadastrado). */
  COMPANY_MISMATCH: { stage: "LOGIN_ERROR", retryable: false },
  MANUAL_AUTH_REQUIRED: { stage: "MANUAL_AUTH_REQUIRED", retryable: false },
  SESSION_EXPIRED: { stage: "DOWNLOAD_ERROR", retryable: true },
  XML_PAGE_NOT_FOUND: { stage: "DOWNLOAD_ERROR", retryable: true },
  /** Data digitada não ficou no campo (ex.: "31/10/202"): nunca buscar com período errado. */
  DATE_MISMATCH: { stage: "DOWNLOAD_ERROR", retryable: true },
  /** Quantidade baixada diverge do "Total de arquivos" mostrado pelo site. */
  RESULT_MISMATCH: { stage: "DOWNLOAD_ERROR", retryable: true },
  DOWNLOAD_FAILED: { stage: "DOWNLOAD_ERROR", retryable: true },
  DOWNLOAD_EMPTY: { stage: "DOWNLOAD_ERROR", retryable: true },
  DOWNLOAD_TIMEOUT: { stage: "DOWNLOAD_ERROR", retryable: true },
  PROCESSING_FAILED: { stage: "PROCESSING_ERROR", retryable: true },
  STORAGE_UNAVAILABLE: { stage: "PROCESSING_ERROR", retryable: true },
  EMAIL_TIMEOUT: { stage: "EMAIL_ERROR", retryable: true },
  EMAIL_PROVIDER_ERROR: { stage: "EMAIL_ERROR", retryable: true },
  /** Nenhum e-mail de destino (nem no sistema do cliente, nem no cadastro). */
  EMAIL_RECIPIENT_MISSING: { stage: "EMAIL_ERROR", retryable: false },
  EMAIL_INVALID_RECIPIENT: { stage: "EMAIL_ERROR", retryable: false },
  EMAIL_ATTACHMENT_TOO_LARGE: { stage: "EMAIL_ERROR", retryable: false },
  UNKNOWN: { stage: "PROCESSING_ERROR", retryable: true },
} as const satisfies Record<string, { stage: ErrorStage; retryable: boolean }>;

export type ErrorCode = keyof typeof ERROR_CODES;

export class AutomationError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AutomationError";
    this.code = code;
  }
  get retryable(): boolean {
    return ERROR_CODES[this.code].retryable;
  }
  get stage(): ErrorStage {
    return ERROR_CODES[this.code].stage;
  }
}

export function classifyError(err: unknown): { code: ErrorCode; message: string; retryable: boolean; stage: ErrorStage } {
  const code: ErrorCode = err instanceof AutomationError ? err.code : "UNKNOWN";
  const message = err instanceof Error ? err.message : String(err);
  return { code, message, retryable: ERROR_CODES[code].retryable, stage: ERROR_CODES[code].stage };
}
