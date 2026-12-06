const TZ = "America/Sao_Paulo";
export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
export function fmtDuration(start: string | null, end: string | null): string {
  if (!start || !end) return "—";
  const s = Math.max(0, Math.round((+new Date(end) - +new Date(start)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`;
}
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
export const fmtCnpj = (c: string) => (c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : c.length === 11 ? c.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : c);
const STEP: [RegExp, string][] = [
  [/^LOGIN$/, "Login"], [/^ACCOUNTANT_PAGE$/, "Leitura do e-mail da contabilidade"], [/^ENVIRONMENT_CHECK$/, "Verificação do ambiente"],
  [/^XML_PAGE_(.*)$/, "Tela Enviar XML"], [/^SEARCH_(.*)$/, "Busca"], [/^DOWNLOAD_(.*)$/, "Download do ZIP"], [/^REPORT_(.*)$/, "Relatório PDF"],
];
export function stepLabel(step: string): string {
  for (const [re, label] of STEP) {
    const m = re.exec(step);
    if (m) return m[1] ? `${label} (${m[1] === "APROVADO" ? "Autorizado" : "Cancelado"})` : label;
  }
  return step;
}
export const STATE_PT = { APROVADO: "Autorizado", CANCELADO: "Cancelado" } as const;
export const previousMonth = (now = new Date()) => (now.getMonth() === 0 ? { year: now.getFullYear() - 1, month: 12 } : { year: now.getFullYear(), month: now.getMonth() });

/** Situação do cliente pela última execução (painel e lista de clientes). */
export type Situation = "sent" | "ready" | "running" | "error" | "empty" | "never";
export function clientSituation(last: { status: string; stage: string; total_files: number } | null): Situation {
  if (!last) return "never";
  if (["PENDING", "RUNNING", "RETRY"].includes(last.status)) return "running";
  if (["FAILED", "PARTIAL"].includes(last.status)) return "error";
  if (last.status === "SUCCESS" && last.total_files === 0) return "empty";
  if (last.status === "SUCCESS" && last.stage === "READY_TO_SEND") return "ready";
  if (last.status === "SUCCESS") return "sent";
  return "never"; // cancelada: conta como sem execução válida
}
export const todayLong = () => { const s = new Date().toLocaleDateString("pt-BR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }); return s.charAt(0).toUpperCase() + s.slice(1); };
