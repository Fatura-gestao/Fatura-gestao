/**
 * Decisão de duplicidade (§15). Chave principal = hash do conteúdo, dentro de
 * (cliente, competência). Nome e tamanho só reforçam (nome muda, conteúdo não).
 *  - NEW       : nunca visto
 *  - REUSE     : já baixado numa tentativa anterior mas ainda NÃO enviado ⇒ reaproveitar (§52/53)
 *  - DUPLICATE : já enviado antes ⇒ não reenviar, salvo nova execução autorizada (`forceResend`)
 *                (com forceResend: REUSE se o arquivo físico ainda existe, NEW se já foi excluído)
 */
export type KnownFile = { hash: string; size: number; status: string; deletedAt?: Date | null };
export type DedupeDecision = "NEW" | "REUSE" | "DUPLICATE";

export function decideDuplicate(
  candidate: { hash: string; size: number },
  known: readonly KnownFile[],
  opts: { forceResend?: boolean } = {},
): DedupeDecision {
  const same = known.filter((k) => k.hash === candidate.hash && k.size === candidate.size);
  if (same.length === 0) return "NEW";
  const alreadySent = same.some((k) => k.status === "SENT");
  if (alreadySent) {
    if (!opts.forceResend) return "DUPLICATE";
    // Reenvio autorizado: se o arquivo físico ainda existe, reaproveita a MESMA linha (o índice único
    // do banco impede duas linhas vivas iguais); se já foi excluído, precisa de nova coleta.
    return same.some((k) => k.status === "SENT" && !k.deletedAt) ? "REUSE" : "NEW";
  }
  const reusable = same.some((k) => k.status === "DOWNLOADED" && !k.deletedAt);
  return reusable ? "REUSE" : "NEW";
}
