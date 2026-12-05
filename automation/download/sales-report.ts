import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Locator, Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { toBR } from "@/lib/dates/calendar";
import { sha256File } from "@/lib/hash/sha256";
import type { FileInfo } from "../types";
import { setDateField } from "../xml/search";

/**
 * Relatório de vendas do mês (pedido do usuário, prints de 05/12/2026):
 *   menu Relatórios → Relatórios → card "Relatório de Vendas" (abre com a setinha) → Data Inicial / Data Final →
 *   "Gerar Relatório" → abre a página "Relatório de vendas" → imprimir em PDF.
 * Aqui o "imprimir em PDF" é o page.pdf() do Chromium (o mesmo "Salvar como PDF").
 * Falhas trazem um diagnóstico (URL + botões/links visíveis) para ajustar ao site real — sem dados de clientes.
 */
export async function generateSalesReport(
  page: Page,
  input: { baseUrl: string; startIso: string; endIso: string; destPath: string; timeoutMs: number },
): Promise<FileInfo> {
  await openReportsPage(page, input.baseUrl, input.timeoutMs);
  const card = await openSalesCard(page, input.timeoutMs);

  await setDateField(dateInput(card, "Data Inicial"), input.startIso, "Data Inicial (relatório de vendas)");
  await setDateField(dateInput(card, "Data Final"), input.endIso, "Data Final (relatório de vendas)");

  const generate = card.getByRole("button", { name: /Gerar\s+Relat[óo]rio/i }).or(card.getByText(/^\s*Gerar\s+Relat[óo]rio\s*$/i)).filter({ visible: true }).first();
  const popupPromise = page.context().waitForEvent("page", { timeout: Math.min(input.timeoutMs, 20_000) }).catch(() => null);
  await generate.click({ timeout: 10_000 }).catch(async (e) => {
    throw new AutomationError("DOWNLOAD_FAILED", `Botão "Gerar Relatório" não clicável. ${await diag(page)}`, { cause: e });
  });
  const popup = await popupPromise;
  const target = popup ?? page;
  try {
    await target.waitForLoadState("domcontentloaded", { timeout: input.timeoutMs }).catch(() => {});
    const heading = target.getByText(/Relat[óo]rio\s+de\s+vendas/i).first();
    if (!(await heading.waitFor({ state: "visible", timeout: input.timeoutMs }).then(() => true, () => false))) {
      throw new AutomationError("DOWNLOAD_FAILED", `A página "Relatório de vendas" não abriu após "Gerar Relatório" (${toBR(input.startIso)} a ${toBR(input.endIso)}). ${await diag(target)}`);
    }
    await target.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    let buf: Buffer;
    try {
      buf = await target.pdf({ format: "A4", printBackground: true, margin: { top: "10mm", bottom: "10mm", left: "8mm", right: "8mm" } });
    } catch (e) {
      throw new AutomationError("DOWNLOAD_FAILED", `Não foi possível gerar o PDF do relatório de vendas: ${(e as Error).message.split("\n")[0]}`, { cause: e });
    }
    await mkdir(dirname(input.destPath), { recursive: true });
    await writeFile(input.destPath, buf);
  } finally {
    if (popup) await popup.close().catch(() => {});
  }
  const size = (await stat(input.destPath)).size;
  if (size === 0 || (await readFile(input.destPath)).subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new AutomationError("DOWNLOAD_FAILED", "O relatório de vendas gerado não é um PDF válido");
  }
  return { path: input.destPath, filename: "relatorio-vendas.pdf", size, hash: await sha256File(input.destPath) };
}

const reportsListVisible = (page: Page) =>
  page.getByText(/Filtro\s+relat[óo]rios/i).first().isVisible().catch(() => false);

/** Tela com os cards de relatórios. Tenta endereços prováveis e, se não der, o menu lateral (Relatórios → Relatórios). */
async function openReportsPage(page: Page, baseUrl: string, timeoutMs: number): Promise<void> {
  const root = baseUrl.replace(/\/+$/, "");
  const waitList = async (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await reportsListVisible(page)) return true; await page.waitForTimeout(300); }
    return false;
  };
  for (const path of ["/relatorios", "/relatorio"]) {
    const res = await page.goto(root + path, { waitUntil: "domcontentloaded" }).catch(() => null);
    if (res && res.status() < 400 && (await waitList(4_000))) return;
  }
  if (/\/login(\?|$|#)/.test(page.url())) throw new AutomationError("SESSION_EXPIRED", "Sessão expirada: o site redirecionou para o login");

  // menu lateral: "Relatórios" (grupo) → "Relatórios" (item)
  await page.goto(root + "/", { waitUntil: "domcontentloaded" }).catch(() => {});
  const menu = (n: number) => page.getByRole("link", { name: /^\s*Relat[óo]rios\s*$/i }).or(page.getByRole("button", { name: /^\s*Relat[óo]rios\s*$/i })).or(page.getByText(/^\s*Relat[óo]rios\s*$/i)).nth(n);
  try {
    await menu(0).click({ timeout: 8_000 });
    await page.waitForTimeout(600);
    if (await waitList(2_000)) return;
    const count = await page.getByText(/^\s*Relat[óo]rios\s*$/i).count();
    for (let i = 1; i < Math.min(count, 4); i++) {
      await menu(i).click({ timeout: 5_000 }).catch(() => {});
      if (await waitList(Math.min(timeoutMs, 8_000))) return;
    }
  } catch { /* cai no erro abaixo */ }
  throw new AutomationError("XML_PAGE_NOT_FOUND", `Tela de relatórios ("Filtro relatórios") não encontrada. ${await diag(page)}`);
}

/** Card "Relatório de Vendas" (não "Somatório de Vendas"), aberto até mostrar "Gerar Relatório". Devolve o escopo onde ficam as datas e o botão. */
async function openSalesCard(page: Page, timeoutMs: number): Promise<Locator> {
  const search = page.getByPlaceholder(/vendas,\s*compras/i).first();
  if (await search.isVisible().catch(() => false)) { await search.fill("Relatório de Vendas").catch(() => {}); await page.waitForTimeout(500); }
  const title = page.getByText(/^\s*Relat[óo]rio\s+de\s+Vendas\s*$/i).filter({ visible: true }).first();
  if (!(await title.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 10_000) }).then(() => true, () => false))) {
    throw new AutomationError("XML_PAGE_NOT_FOUND", `Card "Relatório de Vendas" não encontrado. ${await diag(page)}`);
  }
  // card = o maior ancestral que contém só este título (um h3 de relatório); senão o ancestral com botão mais próximo
  const outer = title.locator("xpath=(ancestor::*[count(.//h3)=1])[1]");
  const card = (await outer.count().catch(() => 0)) > 0 ? outer.first() : title.locator("xpath=ancestor::*[.//button][2]").first();
  const gerarIn = (scope: Locator) => scope.getByRole("button", { name: /Gerar\s+Relat[óo]rio/i }).or(scope.getByText(/^\s*Gerar\s+Relat[óo]rio\s*$/i)).filter({ visible: true }).first();
  const opened = async (ms: number): Promise<Locator | null> => {
    if (await gerarIn(card).waitFor({ state: "visible", timeout: ms }).then(() => true, () => false)) return card;
    // o formulário pode abrir fora do card (painel/modal)
    if (await gerarIn(page.locator("body")).isVisible().catch(() => false)) return page.locator("body");
    return null;
  };
  const already = await opened(300);
  if (already) return already;

  // 1) clica nos controles do card (setinha/ícone/botão), pulando favorito/estrela
  const controls = card.locator("button, [role=button], a, svg, i, [class*=chevron], [class*=arrow], [class*=expand], [class*=toggle], [class*=collapse], [class*=caret], [class*=icon]");
  const n = Math.min(await controls.count().catch(() => 0), 14);
  for (let i = 0; i < n; i++) {
    const c = controls.nth(i);
    if (!(await c.isVisible().catch(() => false))) continue;
    const label = await c.evaluate((el) => `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""} ${String((el.getAttribute("class")) ?? "")} ${el.textContent ?? ""}`).catch(() => "");
    if (/favorit|estrela|star|bookmark/i.test(label)) continue;
    await c.click({ timeout: 3_000, force: true }).catch(() => {});
    const r = await opened(1_500);
    if (r) return r;
  }
  // 2) clica no título e no próprio card
  await title.click({ timeout: 3_000 }).catch(() => {});
  let r = await opened(2_000);
  if (r) return r;
  await card.click({ timeout: 3_000, position: { x: 20, y: 20 } }).catch(() => {});
  r = await opened(2_000);
  if (r) return r;
  throw new AutomationError("XML_PAGE_NOT_FOUND", `Card "Relatório de Vendas" não abriu o formulário (botão "Gerar Relatório" não apareceu). ${await diag(page)} CARD: ${await cardShape(card)}`);
}

/** Estrutura do card (só tags/classes/rótulos, sem textos de dados) para ajustar ao site real. */
async function cardShape(card: Locator): Promise<string> {
  return card.evaluate((root) => {
    const walk = (el: Element, d: number): string => {
      if (d > 6) return "";
      const cls = String((el.getAttribute("class")) ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(".");
      const attrs = ["aria-label", "title", "role", "type", "data-toggle", "data-bs-toggle"].map((a) => (el.getAttribute(a) ? `${a}=${el.getAttribute(a)!.slice(0, 20)}` : "")).filter(Boolean).join(",");
      const kids = Array.from(el.children).map((k) => walk(k, d + 1)).filter(Boolean).join(" ");
      return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${attrs ? "[" + attrs + "]" : ""}${kids ? "(" + kids + ")" : ""}`;
    };
    return walk(root, 0).slice(0, 1400);
  }).catch(() => "?");
}

/** Campo de data pelo rótulo dentro do card. */
function dateInput(card: Locator, label: "Data Inicial" | "Data Final"): Locator {
  return card.getByLabel(label, { exact: false })
    .or(card.locator(`xpath=.//*[normalize-space(text())='${label}']/following::input[1]`))
    .filter({ visible: true })
    .first();
}

/** Diagnóstico curto e sem dados pessoais: URL (sem query) e os textos de botões/links visíveis. */
async function diag(page: Page): Promise<string> {
  const url = (() => { try { return page.url().replace(/[?#].*$/, ""); } catch { return "?"; } })();
  const items = await page
    .evaluate(() => Array.from(document.querySelectorAll("a,button,[role=button],h1,h2,h3,h4,h5,label"))
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => `${el.tagName.toLowerCase()}:${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}`)
      .filter((t) => !/:\s*$/.test(t))
      .slice(0, 60)
      .join(" | "))
    .catch(() => "");
  return `URL: ${url}; elementos: ${items}`.slice(0, 1800);
}
