/** Redação de segredos — nenhuma senha/token pode chegar ao banco de logs (§9, §27). */
const SENSITIVE_KEY = /(pass(word)?|senha|secret|token|api[_-]?key|authorization|cookie|credential|encrypted)/i;
export const REDACTED = "[REDACTED]";

export function redact<T>(value: T, knownSecrets: readonly string[] = []): T {
  const secrets = knownSecrets.filter((s) => s.length >= 3);
  const walk = (v: unknown, key?: string, depth = 0): unknown => {
    if (depth > 8) return REDACTED;
    if (key && SENSITIVE_KEY.test(key)) return REDACTED;
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join(REDACTED);
      return out;
    }
    if (v instanceof Error) return { name: v.name, message: walk(v.message, undefined, depth + 1) };
    if (Array.isArray(v)) return v.map((x) => walk(x, undefined, depth + 1));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, depth + 1)]));
    }
    return v;
  };
  return walk(value) as T;
}
