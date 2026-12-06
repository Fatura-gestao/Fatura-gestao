import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { sanitizeFilename } from "@/lib/storage/paths";
import { sha256File } from "@/lib/hash/sha256";
import { sel } from "../selectors";
import { zipSync } from "fflate";
import { uniqueFilename } from "@/lib/storage/paths";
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


// ───────────────────────── download por tipo de documento ─────────────────────────

export const XML_KINDS = ["NFCE", "NFE", "NFSE", "COMPRA_FISCAL"] as const;
export type XmlKind = (typeof XML_KINDS)[number];

/** O que pode ser baixado em cada estado: APROVADO = NFC-e, NF-e e Compra fiscal; CANCELADO = só NFC-e e NF-e (nunca Compra fiscal). */
export const allowedKinds = (state: DocState): readonly XmlKind[] => (state === "CANCELADO" ? ["NFCE", "NFE", "NFSE"] : XML_KINDS);

/** "NFCe" | "NFe" | "Compra fiscal" (rótulo de "Total de arquivos de …") → tipo. */
export function kindOfSection(label: string): XmlKind | null {
  if (/nfc-?e/i.test(label)) return "NFCE";
  if (/nfs-?e/i.test(label)) return "NFSE";
  if (/\bnf-?e\b/i.test(label)) return "NFE";
  if (/compra/i.test(label)) return "COMPRA_FISCAL";
  return null;
}

/** Rola até o fim da página (a seção "Compra fiscal" fica lá embaixo) até a altura parar de crescer. */
async function revealWholePage(page: Page): Promise<void> {
  let last = -1;
  for (let i = 0; i < 8; i++) {
    const h = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return document.documentElement.scrollHeight; }).catch(() => last);
    if (h === last) break;
    last = h;
    await page.waitForTimeout(350);
  }
}

/** Um ZIP por tipo de documento (NFCe, NFe, Compra fiscal): cada um é entregue/nomeado separadamente. */
export type KindArchive = { kind: XmlKind; archive: FileInfo; files: CollectedFile[] };
export type TypedDownload = DownloadResult & { downloaded: XmlKind[]; missing: XmlKind[]; byKind: KindArchive[] };

/**
 * Baixa, UM A UM, os tipos de XML permitidos para o estado que realmente aparecem na página
 * ("Baixar Arquivos de XML NFCe / NFe / Compra fiscal"). Tipo ausente é só pulado; nunca clica no que não existe; cada botão no máximo 1×.
 * Junta os XMLs num único ZIP limpo (um ZIP por estado, como o resto do fluxo espera).
 * Devolve `null` quando nenhum botão por tipo existe (a tela pode ser a antiga, só com "Baixar todos os arquivos").
 */
export async function downloadByType(page: Page, input: { state: DocState; destDir: string; timeoutMs: number }): Promise<TypedDownload | null> {
  await mkdir(input.destDir, { recursive: true });
  await revealWholePage(page);
  const downloaded: XmlKind[] = [];
  const missing: XmlKind[] = [];
  const collected: Array<{ filename: string; data: Uint8Array }> = [];
  const files: CollectedFile[] = [];
  const taken = new Set<string>();
  const cnpjs = new Set<string>();
  const perKind = new Map<XmlKind, { collected: Array<{ filename: string; data: Uint8Array }>; files: CollectedFile[] }>();

  for (const kind of allowedKinds(input.state)) {
    const button = sel.xml.downloadType(page, kind);
    if ((await button.count().catch(() => 0)) === 0) { missing.push(kind); continue; }
    await button.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
    if (!(await button.isVisible().catch(() => false))) { missing.push(kind); continue; }
    let download;
    try {
      [download] = await Promise.all([page.waitForEvent("download", { timeout: input.timeoutMs }), button.click({ timeout: 10_000 })]);
    } catch (e) {
      throw new AutomationError("DOWNLOAD_TIMEOUT", `O site não iniciou o download de ${kind} no prazo`, { cause: e });
    }
    const suggested = sanitizeFilename(download.suggestedFilename());
    const raw = join(input.destDir, `_zip_${input.state}_${kind}_${suggested}`);
    try { await download.saveAs(raw); } catch (e) {
      throw new AutomationError("DOWNLOAD_FAILED", `Download de ${kind} interrompido: ${(e as Error).message.split("\n")[0]}`, { cause: e });
    }
    const failure = await download.failure();
    if (failure) throw new AutomationError("DOWNLOAD_FAILED", `Download de ${kind} falhou: ${failure}`);
    downloaded.push(kind);
    const cnpj = cnpjFromName(suggested);
    if (cnpj) cnpjs.add(cnpj);

    const mine = { collected: [] as Array<{ filename: string; data: Uint8Array }>, files: [] as CollectedFile[] };
    perKind.set(kind, mine);
    const extracted = (await materializeDownload(raw, suggested, join(input.destDir, input.state, kind))).filter((f) => f.kind === "XML");
    if (extracted.length === 0) throw new AutomationError("DOWNLOAD_FAILED", `O download de ${kind} não trouxe nenhum XML`);
    for (const f of extracted) {
      const name = uniqueFilename(f.filename, taken);
      taken.add(name);
      const data = new Uint8Array(await readFile(f.path));
      const info: CollectedFile = { filename: name, path: f.path, size: f.size, hash: await sha256File(f.path), state: input.state, kind: "XML", accessKey: /\d{44}/.exec(name)?.[0] ?? null };
      collected.push({ filename: name, data });
      files.push(info);
      mine.collected.push({ filename: name, data });
      mine.files.push(info);
    }
  }
  if (downloaded.length === 0) return null;
  if (cnpjs.size > 1) throw new AutomationError("COMPANY_MISMATCH", "Os downloads vieram de CNPJs diferentes");

  const filename = cnpjs.size === 1 ? `zip-${[...cnpjs][0]}.zip` : `xml-${input.state.toLowerCase()}.zip`;
  const archivePath = join(input.destDir, `_zip_${input.state}_${filename}`);
  await writeFile(archivePath, zipSync(Object.fromEntries(collected.map((c) => [c.filename, c.data]))));
  const byKind: KindArchive[] = [];
  for (const kind of downloaded) {
    const k = perKind.get(kind)!;
    const p = join(input.destDir, `_zip_${input.state}_${kind}.zip`);
    await writeFile(p, zipSync(Object.fromEntries(k.collected.map((c) => [c.filename, c.data]))));
    byKind.push({ kind, archive: { path: p, filename: `zip-${kind.toLowerCase()}.zip`, size: (await stat(p)).size, hash: await sha256File(p) }, files: k.files });
  }
  return { archive: { path: archivePath, filename, size: (await stat(archivePath)).size, hash: await sha256File(archivePath) }, files, downloaded, missing, byKind };
}

const cnpjFromName = (name: string) => /(?:^|[^\d])(\d{14}|\d{11})(?:[^\d]|$)/.exec(name)?.[1] ?? null;
