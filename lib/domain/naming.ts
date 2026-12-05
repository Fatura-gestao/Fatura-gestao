import type { DocState } from "@/automation/types";

/** O site chama de APROVADO; a contabilidade/usuário chama de "Autorizado". */
export const STATE_LABEL: Record<DocState, string> = { APROVADO: "Autorizado", CANCELADO: "Cancelado" };

/**
 * Nome final dos arquivos entregues (padrão definido pelo usuário):
 *   ZIP:  "XML- <Tipo> - <Mês> - <AAAA> - <EMPRESA> - Autorizadas|Canceladas.zip"
 *         ex.: "XML- NFCe - Novembro - 2026 - MELO UDIA - Autorizadas.zip"
 *         Compras (Compra fiscal) não leva estado: "XML- Compras - Novembro - 2026 - MELO UDIA.zip"
 *   PDF:  "Relatório de XMLs - Vendas e Compras - Novembro - 2026.pdf"
 * ZIP dividido por tamanho ganha " (parte 1 de 3)" antes da extensão.
 */
export const KIND_LABEL = { NFCE: "NFCe", NFE: "NFe", NFSE: "NFSe", COMPRA_FISCAL: "Compras" } as const;
const STATE_PLURAL: Record<DocState, string> = { APROVADO: "Autorizadas", CANCELADO: "Canceladas" };
const MES_TITULO = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

export function artifactFileName(p: {
  company: string; year: number; month: number; state: DocState; ext: "zip" | "pdf"; part?: { n: number; total: number };
  /** Tipo de documento do ZIP (um ZIP por tipo). Sem isso (coleta antiga, "todos os arquivos") o nome não cita o tipo. */
  kinds?: readonly (keyof typeof KIND_LABEL)[];
}): string {
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new RangeError(`Mês inválido: ${p.month}`);
  const company = cleanCompany(p.company).toLocaleUpperCase("pt-BR");
  const mes = MES_TITULO[p.month - 1];
  const part = p.part && p.part.total > 1 ? ` (parte ${p.part.n} de ${p.part.total})` : "";
  if (p.ext === "pdf") return `Relatório de XMLs - Vendas e Compras - ${mes} - ${p.year}${p.state === "CANCELADO" ? " - Canceladas" : ""}${part}.pdf`;
  const kinds = p.kinds ?? [];
  const tipo = kinds.length > 0 ? ` ${kinds.map((k) => KIND_LABEL[k]).join(" + ")} -` : "";
  const onlyCompras = kinds.length > 0 && kinds.every((k) => k === "COMPRA_FISCAL");
  const estado = onlyCompras && p.state === "APROVADO" ? "" : ` - ${STATE_PLURAL[p.state]}`;
  return `XML-${tipo} ${mes} - ${p.year} - ${company}${estado}${part}.zip`;
}

const MES_NOME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** "Relatório de vendas - novembro - 2026 - Melo Udia.xlsx" (nome pedido pelo usuário; extensão = a do arquivo exportado pelo site). */
export function salesReportFileName(p: { company: string; year: number; month: number; ext?: string }): string {
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new RangeError(`Mês inválido: ${p.month}`);
  return `Relatório de vendas - ${MES_NOME[p.month - 1]} - ${p.year} - ${cleanCompany(p.company)}.${(p.ext ?? "xlsx").replace(/[^a-z0-9]/gi, "").toLowerCase() || "xlsx"}`;
}

/** Nome da empresa seguro para arquivo: "/" e "\\" viram "-" (não truncam), proibidos saem, sem pontos/espaços nas pontas. */
function cleanCompany(name: string): string {
  const c = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]+/g, "-")
    .replace(/[:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+/, "")
    .replace(/[.\s]+$/, "")
    .slice(0, 100)
    .trim();
  return c || "Empresa";
}
