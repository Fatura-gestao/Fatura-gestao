import type { ErrorCode } from "@/lib/domain/errors";
export type { ErrorCode };

/** Valores do filtro "Estado" da tela (prints 3–5). */
export const DOC_STATES = ["APROVADO", "CANCELADO"] as const;
export type DocState = (typeof DOC_STATES)[number];

/** Texto "Ambiente: Produção|Homologação" do cabeçalho. */
export type RemoteEnvironment = "PRODUCAO" | "HOMOLOGACAO";

export type Timeouts = { loginMs: number; pageMs: number; downloadMs: number };
export const DEFAULT_TIMEOUTS: Timeouts = { loginMs: 60_000, pageMs: 60_000, downloadMs: 180_000 };

export type StepEvent = {
  step: string;
  status: "STARTED" | "SUCCESS" | "FAILED" | "SKIPPED";
  message?: string;
  screenshotPath?: string;
  meta?: Record<string, unknown>;
};

/** Arquivo físico local (ZIP baixado ou PDF gerado). */
export type FileInfo = { path: string; filename: string; size: number; hash: string };

export type CollectedFile = {
  filename: string;
  path: string;
  size: number;
  hash: string;
  state: DocState;
  accessKey: string | null;
  /** XML da nota ou relatório PDF que o site entrega junto. */
  kind: "XML" | "REPORT_PDF";
};
