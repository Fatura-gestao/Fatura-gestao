/**
 * Caminho lógico: <clientId>/<ano>/<MM>/<executionCode>/<arquivo> (§14).
 * Usa o UUID do cliente (não nome/CNPJ: estável e sem dado pessoal no caminho).
 * O nome do arquivo é sanitizado; a identidade real do arquivo é o hash no banco.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^EXEC-\d{4}-\d{6,}$/;

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/\s+/g, " ").trim();
  clean = clean.replace(/^\.+/, "");
  if (clean.length > 150) {
    const dot = clean.lastIndexOf(".");
    const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : "";
    clean = clean.slice(0, 150 - ext.length) + ext;
  }
  return clean === "" ? "arquivo" : clean;
}

/** Evita sobrescrever arquivos de mesmo nome na mesma execução: a.xml, a-2.xml, … */
export function uniqueFilename(name: string, taken: Set<string>): string {
  const safe = sanitizeFilename(name);
  if (!taken.has(safe)) return safe;
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** O Storage rejeita chaves com acento ("Invalid key"): no caminho vai só ASCII; o nome de verdade fica em artifacts.display_name. */
export function storageSafeName(name: string): string {
  const ascii = sanitizeFilename(name).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ._()+,&=@-]/g, "_");
  return ascii.replace(/^\.+/, "") || "arquivo";
}

export function buildStoragePath(p: {
  clientId: string;
  year: number;
  month: number;
  executionCode: string;
  filename: string;
}): string {
  if (!UUID_RE.test(p.clientId)) throw new Error("clientId inválido");
  if (!CODE_RE.test(p.executionCode)) throw new Error("executionCode inválido");
  if (!Number.isInteger(p.year) || p.year < 1900 || p.year > 2200) throw new Error("ano inválido");
  if (!Number.isInteger(p.month) || p.month < 1 || p.month > 12) throw new Error("mês inválido");
  return [p.clientId, String(p.year), String(p.month).padStart(2, "0"), p.executionCode, storageSafeName(p.filename)].join("/");
}

export function formatExecutionCode(year: number, seq: number): string {
  return `EXEC-${year}-${String(seq).padStart(6, "0")}`;
}
