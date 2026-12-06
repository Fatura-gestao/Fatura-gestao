import type { RemoteEnvironment } from "./types";

export type TotalSection = { label: string; total: number };

/**
 * Seções "Total de arquivos de <tipo>: N" — o tipo varia (NFe, NFCe, Compra fiscal…) e uma conta pode ter várias.
 * Recebe os textos de cada cabeçalho de seção. A soma é o que o ZIP deve conter.
 */
export function parseTotalSections(texts: readonly string[]): TotalSection[] {
  const out: TotalSection[] = [];
  for (const t of texts) {
    const m = /Total de arquivos de\s+(.+?)\s*:\s*(\d[\d.]*)/is.exec(t.replace(/\s+/g, " "));
    if (m) out.push({ label: m[1]!.trim(), total: Number(m[2]!.replace(/\./g, "")) });
  }
  return out;
}
export const sumTotals = (s: readonly TotalSection[]) => s.reduce((n, x) => n + x.total, 0);

/** Aviso "NFCe: Exibindo os primeiros 200 registros de um total de 714…" — a tabela é cortada, o ZIP traz tudo. */
export function parseTruncationBanner(text: string): { shown: number; total: number } | null {
  const m = /Exibindo os primeiros\s+(\d[\d.]*)\s+registros de um total de\s+(\d[\d.]*)/i.exec(text);
  return m ? { shown: Number(m[1]!.replace(/\./g, "")), total: Number(m[2]!.replace(/\./g, "")) } : null;
}

/** Pop-up "Realize o pagamento do plano, faltam 2 dia(s) para expirar." */
export function parsePlanExpiry(text: string): { daysLeft: number | null } | null {
  if (!/pagamento do plano/i.test(text)) return null;
  const m = /faltam\s+(\d+)\s+dia/i.exec(text);
  return { daysLeft: m ? Number(m[1]) : null };
}

/** Nome padrão do download do site: "zip-12345678000195.zip" → CNPJ (conferência da empresa). */
export function cnpjFromZipName(filename: string): string | null {
  return /(?:^|[^\d])(\d{14}|\d{11})(?:[^\d]|$)/.exec(filename)?.[1] ?? null;
}

/** "Ambiente: Produção" / "Ambiente: Homologação" */
export function parseEnvironment(text: string): RemoteEnvironment | null {
  const m = /Ambiente:\s*(Produ[cç][aã]o|Homologa[cç][aã]o)/i.exec(text);
  if (!m) return null;
  return /^produ/i.test(m[1]!) ? "PRODUCAO" : "HOMOLOGACAO";
}

/** "Empresa: EMPRESA EXEMPLO LTDA" → nome */
export function parseCompany(text: string): string | null {
  const m = /Empresa:\s*(.+)/i.exec(text.replace(/\s+/g, " ").trim());
  return m ? m[1]!.trim() : null;
}

/**
 * Coluna CHAVE: a chave de 44 dígitos aparece quebrada em várias linhas dentro da célula.
 * Junta os dígitos e aceita só o que tiver exatamente 44.
 */
export function extractAccessKeys(cellTexts: readonly string[]): string[] {
  const keys: string[] = [];
  for (const t of cellTexts) {
    const digits = t.replace(/\s+/g, "");
    if (/^\d{44}$/.test(digits) && !keys.includes(digits)) keys.push(digits);
  }
  return keys;
}

export type Reconciliation = { ok: boolean; reason?: string; missingKeys: string[]; extra: number };

/**
 * Confere o que foi baixado contra o que o site disse que existe.
 *  - menos arquivos que o total ⇒ falha (algo ficou para trás)
 *  - mais arquivos ⇒ aceita (ex.: ZIP pode trazer XML de evento de cancelamento) e sinaliza `extra`
 *  - se os nomes dos arquivos carregam a chave de 44 dígitos, cada chave da tela precisa ter arquivo
 */
export function reconcile(input: { expected: number; keys: readonly string[]; filenames: readonly string[] }): Reconciliation {
  const { expected, keys, filenames } = input;
  if (filenames.length < expected) {
    return { ok: false, reason: `Site informa ${expected} arquivo(s), mas só ${filenames.length} foram baixados`, missingKeys: [], extra: 0 };
  }
  const namesHaveKeys = filenames.some((n) => /\d{44}/.test(n));
  const missingKeys = namesHaveKeys ? keys.filter((k) => !filenames.some((n) => n.includes(k))) : [];
  if (missingKeys.length > 0) {
    return { ok: false, reason: `${missingKeys.length} chave(s) listada(s) na tela sem arquivo correspondente`, missingKeys, extra: 0 };
  }
  return { ok: true, missingKeys: [], extra: filenames.length - expected };
}

/** O que o robô lê de "Dados do contador": SÓ o e-mail e a chave de envio automático (LGPD: nada além disso). */
export type AccountantInfo = { emailText: string | null; autoSend: boolean | null };
