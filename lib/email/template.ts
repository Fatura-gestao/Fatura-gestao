import { formatCompetency } from "@/lib/dates/calendar";

export type TemplateVars = {
  cliente: string;
  cnpj?: string;
  competencia: { year: number; month: number };
  quantidade: number;
  parte?: string; // "1/3"
};

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

/** {{variavel}} → valor. Assunto: quebras de linha removidas (evita injeção de cabeçalho). Variável desconhecida é mantida. */
export function renderTemplate(tpl: string, v: TemplateVars, opts: { singleLine?: boolean } = {}): string {
  const map: Record<string, string> = {
    cliente: v.cliente, cnpj: v.cnpj ?? "", competencia: formatCompetency(v.competencia),
    quantidade: String(v.quantidade), parte: v.parte ?? "",
    mes: MESES[v.competencia.month - 1] ?? String(v.competencia.month), ano: String(v.competencia.year),
    mes_ano: `${MESES[v.competencia.month - 1] ?? v.competencia.month} de ${v.competencia.year}`, // "Outubro de 2026"
  };
  const out = tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (k in map ? map[k]! : m));
  return opts.singleLine ? out.replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim() : out;
}

/** Quando há mais de uma parte, o assunto ganha " (1/3)" se o modelo não usa {{parte}}. */
export function subjectWithPart(rendered: string, tpl: string, part: string | undefined, total: number): string {
  return total > 1 && part && !/\{\{\s*parte\s*\}\}/.test(tpl) ? `${rendered} (${part})` : rendered;
}

/** Negrito no modelo: **texto**. No texto puro os asteriscos saem; no HTML viram <strong>. */
export const stripBold = (t: string) => t.replace(/\*\*(.+?)\*\*/gs, "$1");
const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function renderHtml(t: string): string {
  const body = escapeHtml(t).replace(/\*\*(.+?)\*\*/gs, "<strong>$1</strong>").replace(/\r?\n/g, "<br>\n");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${body}</div>`;
}
