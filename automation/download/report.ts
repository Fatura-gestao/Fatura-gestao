import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { sha256File } from "@/lib/hash/sha256";
import { sel } from "../selectors";
import type { FileInfo } from "../types";

/**
 * Relatório PDF. No site, "Gerar PDF" abre "Relatório de XMLs" (HTML) numa nova aba e a pessoa usa
 * "Imprimir / Salvar como PDF". Aqui: clica "Gerar PDF", espera o relatório abrir (nova aba, ou na mesma aba)
 * e imprime a página para PDF com o próprio Chromium (equivale ao "Salvar como PDF").
 * ⚠ `page.pdf()` só funciona em Chromium headless (é o modo do worker).
 */
export async function generateReportPdf(page: Page, input: { destPath: string; timeoutMs: number }): Promise<FileInfo> {
  const popupPromise = page.context().waitForEvent("page", { timeout: Math.min(input.timeoutMs, 15_000) }).catch(() => null);
  await sel.xml.generatePdf(page).click();
  const popup = await popupPromise;
  const target = popup ?? page; // sem nova aba: o relatório abriu na mesma
  try {
    await target.waitForLoadState("domcontentloaded", { timeout: input.timeoutMs });
    await sel.report.heading(target).waitFor({ state: "visible", timeout: input.timeoutMs }).catch(() => {
      throw new AutomationError("DOWNLOAD_FAILED", 'O relatório ("Relatório de XMLs") não abriu após "Gerar PDF"');
    });
    let buf: Buffer;
    try {
      buf = await target.pdf({ format: "A4", printBackground: true, margin: { top: "12mm", bottom: "12mm", left: "10mm", right: "10mm" } });
    } catch (e) {
      throw new AutomationError("DOWNLOAD_FAILED", `Não foi possível gerar o PDF (exige Chromium headless): ${(e as Error).message.split("\n")[0]}`, { cause: e });
    }
    await mkdir(dirname(input.destPath), { recursive: true });
    await writeFile(input.destPath, buf);
  } finally {
    if (popup) await popup.close().catch(() => {});
  }
  const size = (await stat(input.destPath)).size;
  if (size === 0) throw new AutomationError("DOWNLOAD_EMPTY", "PDF do relatório vazio");
  if ((await readFile(input.destPath)).subarray(0, 5).toString("latin1") !== "%PDF-") throw new AutomationError("DOWNLOAD_FAILED", "O relatório gerado não é um PDF válido");
  return { path: input.destPath, filename: "relatorio.pdf", size, hash: await sha256File(input.destPath) };
}
