/**
 * Divide anexos em partes (e-mail 1/3, 2/3, 3/3) respeitando o limite do provedor (§19).
 * O limite vale para o tamanho CODIFICADO (base64 ≈ ×1,37 com quebras de linha MIME).
 */
export type Attachment = { id: string; size: number };

export type ChunkOptions = {
  maxBytes: number; // limite do e-mail inteiro (ex.: 20 MB)
  base64Overhead?: number; // padrão 1.37
  reserveBytes?: number; // corpo/cabeçalhos (padrão 64 KB)
  maxFilesPerEmail?: number;
};

export type ChunkResult<T extends Attachment> = {
  parts: T[][];
  /** Arquivos que sozinhos já excedem o limite: não dá para enviar por e-mail. */
  oversize: T[];
};

export function splitIntoParts<T extends Attachment>(files: readonly T[], opts: ChunkOptions): ChunkResult<T> {
  const overhead = opts.base64Overhead ?? 1.37;
  const budget = opts.maxBytes - (opts.reserveBytes ?? 64 * 1024);
  if (budget <= 0) throw new RangeError("maxBytes menor que a reserva de cabeçalho");
  const enc = (f: T) => Math.ceil(f.size * overhead);

  const oversize: T[] = [];
  const fit: { f: T; i: number }[] = [];
  files.forEach((f, i) => (enc(f) > budget ? oversize.push(f) : fit.push({ f, i })));

  // First-fit decreasing; desempate pelo índice original ⇒ resultado determinístico.
  fit.sort((a, b) => enc(b.f) - enc(a.f) || a.i - b.i);
  const bins: { used: number; items: { f: T; i: number }[] }[] = [];
  for (const item of fit) {
    const size = enc(item.f);
    const bin = bins.find(
      (b) => b.used + size <= budget && (!opts.maxFilesPerEmail || b.items.length < opts.maxFilesPerEmail),
    );
    if (bin) {
      bin.used += size;
      bin.items.push(item);
    } else {
      bins.push({ used: size, items: [item] });
    }
  }
  const parts = bins.map((b) => b.items.sort((x, y) => x.i - y.i).map((x) => x.f));
  return { parts, oversize };
}

export function partLabel(part: number, total: number): string {
  return `${part}/${total}`;
}
