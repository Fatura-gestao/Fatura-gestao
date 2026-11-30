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
export function artifactFileName(p: {
  company: string; year: number; month: number; state: DocState; ext: "zip" | "pdf"; part?: { n: number; total: number };
}): string {
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new RangeError(`Mês inválido: ${p.month}`);
  const company = cleanCompany(p.company);
  const mm = String(p.month).padStart(2, "0");
  const part = p.part && p.part.total > 1 ? ` (parte ${p.part.n} de ${p.part.total})` : "";
  return `${company} - ${mm}-${p.year} - ${STATE_LABEL[p.state]}${part}.${p.ext}`;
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
