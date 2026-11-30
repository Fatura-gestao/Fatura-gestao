import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync, zipSync } from "fflate";
import { AutomationError } from "@/lib/domain/errors";

export type XmlInput = { path: string; filename: string; hash: string };
export type ZipPart = { path: string; xmlCount: number; size: number; hashes: string[] };

const ENTRY_OVERHEAD = 160; // cabeçalho local + diretório central por entrada (folga)

/**
 * Reempacota XMLs em vários ZIPs, cada um com no máximo `maxBytes` (já comprimido).
 * Usado só quando o ZIP original do site não cabe num e-mail — o conteúdo (cada XML) permanece intacto.
 * Um único XML maior que o limite não tem como ser dividido ⇒ EMAIL_ATTACHMENT_TOO_LARGE.
 */
export async function repackIntoParts(files: readonly XmlInput[], opts: { maxBytes: number; outDir: string; prefix: string }): Promise<ZipPart[]> {
  const groups: { items: { f: XmlInput; data: Uint8Array }[]; est: number }[] = [];
  let cur = { items: [] as { f: XmlInput; data: Uint8Array }[], est: 22 };
  for (const f of [...files].sort((a, b) => a.filename.localeCompare(b.filename))) {
    const data = new Uint8Array(await readFile(f.path));
    const est = deflateSync(data).length + ENTRY_OVERHEAD + f.filename.length * 2;
    if (est + 22 > opts.maxBytes) throw new AutomationError("EMAIL_ATTACHMENT_TOO_LARGE", `O XML ${f.filename} sozinho excede o limite de e-mail`);
    if (cur.est + est > opts.maxBytes && cur.items.length) { groups.push(cur); cur = { items: [], est: 22 }; }
    cur.items.push({ f, data });
    cur.est += est;
  }
  if (cur.items.length) groups.push(cur);

  const parts: ZipPart[] = [];
  await mkdir(opts.outDir, { recursive: true });
  for (const [i, g] of groups.entries()) {
    const zip = zipSync(Object.fromEntries(g.items.map(({ f, data }) => [f.filename, data])), { level: 6 });
    if (zip.length > opts.maxBytes) throw new AutomationError("EMAIL_ATTACHMENT_TOO_LARGE", `Parte ${i + 1} do ZIP excedeu o limite (${zip.length} > ${opts.maxBytes})`);
    const path = join(opts.outDir, `${opts.prefix}-${i + 1}.zip`);
    await writeFile(path, zip);
    parts.push({ path, xmlCount: g.items.length, size: zip.length, hashes: g.items.map(({ f }) => f.hash) });
  }
  return parts;
}
