import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { AutomationError } from "@/lib/domain/errors";
import { sanitizeFilename, uniqueFilename } from "@/lib/storage/paths";

export type FileKind = "XML" | "REPORT_PDF";
export type Extracted = { filename: string; path: string; size: number; kind: FileKind };

const isPdf = (b: Uint8Array) => b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d; // %PDF-
const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
/** XML de verdade: começa com `<?xml` ou uma tag, e NÃO é uma página HTML (erro do site no lugar do arquivo). */
const looksLikeXml = (b: Uint8Array) => {
  const head = Buffer.from(b.subarray(0, 512)).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  if (/^<(!doctype\s+html|html|head|body)\b/i.test(head)) return false;
  return /^<(\?xml\b|[A-Za-z_])/.test(head);
};

/**
 * Valida o arquivo recebido do site e o transforma em XMLs individuais em `outDir`.
 *  - tamanho 0            ⇒ DOWNLOAD_EMPTY
 *  - ZIP                  ⇒ extrai *.xml e *.pdf (relatório); nomes sanitizados: sem zip-slip, sem sobrescrever
 *  - PDF avulso           ⇒ relatório
 *  - XML único            ⇒ mantém
 *  - qualquer outra coisa ⇒ DOWNLOAD_FAILED (ex.: página HTML de erro no lugar do arquivo)
 * O ZIP é lido em memória (XMLs são pequenos); para lotes enormes trocar por extração em stream.
 */
export async function materializeDownload(filePath: string, suggestedName: string, outDir: string): Promise<Extracted[]> {
  const size = (await stat(filePath)).size;
  if (size === 0) throw new AutomationError("DOWNLOAD_EMPTY", "Arquivo baixado está vazio (0 bytes)");
  const bytes = new Uint8Array(await readFile(filePath));
  await mkdir(outDir, { recursive: true });
  const taken = new Set<string>();
  const out: Extracted[] = [];

  const save = async (name: string, data: Uint8Array, kind: FileKind) => {
    if (data.length === 0) throw new AutomationError("DOWNLOAD_EMPTY", `Arquivo vazio dentro do download: ${sanitizeFilename(name)}`);
    if (kind === "XML" && !looksLikeXml(data)) throw new AutomationError("DOWNLOAD_FAILED", `Conteúdo não é XML: ${sanitizeFilename(name)}`);
    if (kind === "REPORT_PDF" && !isPdf(data)) throw new AutomationError("DOWNLOAD_FAILED", `Conteúdo não é PDF: ${sanitizeFilename(name)}`);
    const safe = uniqueFilename(name, taken);
    taken.add(safe);
    const path = join(outDir, safe);
    await writeFile(path, data);
    out.push({ filename: safe, path, size: data.length, kind });
  };

  if (isZip(bytes)) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes, { filter: (f) => !f.name.endsWith("/") && /\.(xml|pdf)$/i.test(f.name) });
    } catch (e) {
      throw new AutomationError("DOWNLOAD_FAILED", `ZIP corrompido: ${(e as Error).message}`);
    }
    // save() sanitiza o nome: "../x.xml" vira "x.xml" (sem zip-slip)
    for (const [name, data] of Object.entries(entries)) await save(name, data, /\.pdf$/i.test(name) ? "REPORT_PDF" : "XML");
    if (out.length === 0) {
      // Diagnóstico: o que o ZIP realmente contém (nomes com chaves de 44 dígitos mascaradas).
      const names: string[] = [];
      try {
        unzipSync(bytes, { filter: (f) => { names.push(`${f.name.replace(/\d{20,}/g, "#")} (${f.originalSize} B)`); return false; } });
      } catch { /* só diagnóstico */ }
      const list = names.length ? `${names.length} entrada(s): ${names.slice(0, 8).join("; ")}` : "ZIP vazio (nenhuma entrada)";
      throw new AutomationError("DOWNLOAD_FAILED", `ZIP sem nenhum arquivo .xml/.pdf — ${list}; tamanho do ZIP: ${size} B`);
    }
  } else if (isPdf(bytes)) {
    await save(/\.pdf$/i.test(suggestedName) ? suggestedName : `${suggestedName || "relatorio"}.pdf`, bytes, "REPORT_PDF");
  } else if (looksLikeXml(bytes)) {
    await save(/\.xml$/i.test(suggestedName) ? suggestedName : `${suggestedName || "arquivo"}.xml`, bytes, "XML");
  } else {
    throw new AutomationError("DOWNLOAD_FAILED", "Download não é ZIP, XML nem PDF (provável página de erro)");
  }
  return out;
}
