import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { sanitizeFilename } from "@/lib/storage/paths";
import { sha256File } from "@/lib/hash/sha256";
import { sel } from "../selectors";
import type { CollectedFile, DocState, FileInfo } from "../types";
import { materializeDownload } from "./extract";

export type DownloadResult = { archive: FileInfo; /** XMLs extraídos (conferência, hash, chave) */ files: CollectedFile[] };

/**
 * Clica "Baixar todos os arquivos" (link `/enviarXml/downloadAll`) e espera o download de verdade.
 * O site entrega `zip-<CNPJ>.zip`. Mantém o ZIP original (será renomeado e enviado) E extrai os XMLs
 * só para conferir contagem, calcular hash/chave e deduplicar. "Cliquei" ≠ "baixou" (§97).
 */
export async function downloadAll(page: Page, input: { state: DocState; destDir: string; timeoutMs: number }): Promise<DownloadResult> {
  await mkdir(input.destDir, { recursive: true });
  let download;
  try {
    [download] = await Promise.all([page.waitForEvent("download", { timeout: input.timeoutMs }), sel.xml.downloadAll(page).click()]);
  } catch (e) {
    throw new AutomationError("DOWNLOAD_TIMEOUT", "O site não iniciou o download no prazo", { cause: e });
  }
  const suggested = sanitizeFilename(download.suggestedFilename());
  const raw = join(input.destDir, `_zip_${input.state}_${suggested}`);
  try {
    await download.saveAs(raw);
  } catch (e) {
    throw new AutomationError("DOWNLOAD_FAILED", `Download interrompido: ${(e as Error).message.split("\n")[0]}`, { cause: e });
  }
  const failure = await download.failure();
  if (failure) throw new AutomationError("DOWNLOAD_FAILED", `Download falhou: ${failure}`);

  const extracted = (await materializeDownload(raw, suggested, join(input.destDir, input.state))).filter((f) => f.kind === "XML");
  if (extracted.length === 0) throw new AutomationError("DOWNLOAD_FAILED", "O ZIP não trouxe nenhum XML");
  const files: CollectedFile[] = [];
  for (const f of extracted) {
    files.push({ filename: f.filename, path: f.path, size: f.size, hash: await sha256File(f.path), state: input.state, kind: "XML", accessKey: /\d{44}/.exec(f.filename)?.[0] ?? null });
  }
  return { archive: { path: raw, filename: suggested, size: (await stat(raw)).size, hash: await sha256File(raw) }, files };
}
