export type BackoffConfig = {
  baseMs: number; // espera antes da 2ª tentativa
  factor: number;
  maxMs: number;
  jitter: number; // 0..1 (fração ±)
};

/** 1 min → 3 min → 9 min → … (teto 1h), com jitter para não sincronizar clientes. */
export const DEFAULT_BACKOFF: BackoffConfig = { baseMs: 60_000, factor: 3, maxMs: 3_600_000, jitter: 0.2 };

/** Espera após a tentativa `failedAttempt` (1-based) ter falhado. */
export function computeBackoffMs(
  failedAttempt: number,
  cfg: BackoffConfig = DEFAULT_BACKOFF,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(failedAttempt) || failedAttempt < 1) throw new RangeError("failedAttempt deve ser >= 1");
  const raw = Math.min(cfg.maxMs, cfg.baseMs * cfg.factor ** (failedAttempt - 1));
  const delta = raw * cfg.jitter * (random() * 2 - 1);
  return Math.max(0, Math.round(raw + delta));
}

/** Nunca entra em loop infinito: respeita limite e erros não-retentáveis. */
export function shouldRetry(input: { attempt: number; maxAttempts: number; retryable: boolean }): boolean {
  return input.retryable && input.attempt < input.maxAttempts;
}
