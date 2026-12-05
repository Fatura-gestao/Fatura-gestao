import type { DocState } from "@/automation/types";

/** O site chama de APROVADO; a contabilidade/usuário chama de "Autorizado". */
export const STATE_LABEL: Record<DocState, string> = { APROVADO: "Autorizado", CANCELADO: "Cancelado" };

/**
 * Nome final dos arquivos entregues (pedido do usuário):
 *   "<Empresa> - <MM-AAAA> - Autorizado|Cancelado"   (+ ".zip" / ".pdf")
 * Ex.: "SUPERMERCADO EXEMPLO LTDA - 10-2026 - Autorizado.zip"
 * Barra "/" não pode existir em nome de arquivo, por isso o mês é MM-AAAA.
 * ZIP dividido por tamanho ganha " (parte 1 de 3)".
 */
export const KIND_LABEL = { NFCE: "NFCe", NFE: "NFe", COMPRA_FISCAL: "Compra fiscal" } as const;

export function artifactFileName(p: {
  company: string; year: number; month: number; state: DocState; ext: "zip" | "pdf"; part?: { n: number; total: number };
  /** Tipos de documento dentro do ZIP ("NFCe", "NFe + Compra fiscal"…). Sem isso o nome não cita o tipo (coleta antiga). */
  kinds?: readonly (keyof typeof KIND_LABEL)[];
}): string {
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new RangeError(`Mês inválido: ${p.month}`);
  const company = cleanCompany(p.company);
  const mm = String(p.month).padStart(2, "0");
  const part = p.part && p.part.total > 1 ? ` (parte ${p.part.n} de ${p.part.total})` : "";
  const kinds = p.kinds && p.kinds.length > 0 && p.ext === "zip" ? ` - ${p.kinds.map((k) => KIND_LABEL[k]).join(" + ")}` : "";
  // PDF do site ("Gerar PDF → Relatório de XMLs": compras e vendas) se identifica como relatório; ZIP traz o tipo (NFCe/NFe/Compra fiscal)
  if (p.ext === "pdf") return `Relatório de arquivos de compras e vendas - ${company} - ${mm}-${p.year} - ${STATE_LABEL[p.state]}${part}.pdf`;
  return `${company} - ${mm}-${p.year}${kinds} - ${STATE_LABEL[p.state]}${part}.${p.ext}`;
}

const MES_NOME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** "Relatório de vendas - novembro - 2026 - Melo Udia.pdf" (nome pedido pelo usuário). */
export function salesReportFileName(p: { company: string; year: number; month: number }): string {
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new RangeError(`Mês inválido: ${p.month}`);
  return `Relatório de vendas - ${MES_NOME[p.month - 1]} - ${p.year} - ${cleanCompany(p.company)}.pdf`;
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
