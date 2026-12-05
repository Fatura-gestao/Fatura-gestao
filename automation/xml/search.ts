import type { Locator, Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { parseDateInput, toBR } from "@/lib/dates/calendar";
import { extractAccessKeys, parseTotalSections, parseTruncationBanner, sumTotals, type TotalSection } from "../parsers";
import { sel } from "../selectors";
import type { DocState } from "../types";

/** Acha o campo de data na página: o primeiro candidato (ver selectors.dateCandidates) que existir. */
export async function resolveDateField(page: Page, which: "start" | "end"): Promise<Locator> {
  const candidates = sel.xml.dateCandidates(page, which);
  for (const c of candidates) if ((await c.count().catch(() => 0)) > 0) return c.first();
  return candidates[2]!.first(); // não achou nada: devolve o do rótulo para o erro dizer o que viu
}

/** O que realmente está no campo (funciona para <input>, e devolve o texto se for outro elemento). */
const valueOf = (field: Locator) =>
  field.evaluate((el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? "").trim())).catch(() => "?");

/** Descrição curta do elemento achado — vai no erro para sabermos como o site realmente monta o campo. */
async function describeField(field: Locator): Promise<string> {
  return field.evaluate((el) => {
    const a = (n: string) => el.getAttribute(n);
    const attrs = ["type", "name", "id", "placeholder", "readonly", "disabled", "class", "inputmode", "data-provide"].map((n) => (a(n) === null ? "" : `${n}="${(a(n) ?? "").slice(0, 40)}"`)).filter(Boolean).join(" ");
    return `<${el.tagName.toLowerCase()} ${attrs}>`;
  }).catch(() => "(elemento não encontrado)");
}

/**
 * Preenche um campo de data e CONFERE o que ficou. Os prints 3 e 4 mostram campos com valor corrompido
 * ("31/10/202", "3/11/0202"), então nunca se confia no preenchimento: lê de volta e só segue se
 * o valor lido == data pedida. Estratégias em ordem: (1) fill "dd/mm/aaaa"; (2) digitar só dígitos
 * (máscaras); (3) fill ISO (input type=date); (4) definir o valor direto pelo navegador (campo só-leitura com calendário,
 * ou escondido) nos dois formatos, avisando o site com os eventos input/change.
 */
export async function setDateField(field: Locator, iso: string, label: string): Promise<void> {
  const readBack = async () => parseDateInput(await valueOf(field));
  const setDirect = (value: string) =>
    field.evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter ? setter.call(input, v) : (input.value = v);
      for (const t of ["input", "change", "blur"]) input.dispatchEvent(new Event(t, { bubbles: true }));
    }, value);
  // campo com calendário costuma ser readonly: fill() esperaria "editável" até o timeout (era ~2 min por tentativa) → vai direto no valor
  const readonly = await field.evaluate((el) => (el as HTMLInputElement).readOnly || (el as HTMLInputElement).disabled).catch(() => false);
  const T = { timeout: 5_000 };
  const typed: Array<() => Promise<void>> = [
    async () => field.fill(toBR(iso), T),
    async () => { await field.click(T); await field.fill("", T); await field.pressSequentially(toBR(iso).replace(/\//g, ""), { delay: 40, ...T }); },
    async () => field.fill(iso, T),
  ];
  const strategies: Array<() => Promise<void>> = [
    ...(readonly ? [] : typed),
    async () => setDirect(toBR(iso)),
    async () => setDirect(iso),
  ];
  for (const apply of strategies) {
    try {
      await apply();
      await field.dispatchEvent("change").catch(() => {});
      if ((await readBack()) === iso) return;
    } catch {
      /* tenta a próxima */
    }
  }
  const seen = await valueOf(field);
  throw new AutomationError("DATE_MISMATCH", `Campo "${label}" não aceitou ${toBR(iso)} (ficou "${seen}"). Elemento: ${await describeField(field)}`);
}

export type SearchOutcome =
  | { kind: "EMPTY"; diag?: string }
  | {
      kind: "FOUND";
      total: number; // soma de todas as seções ("NFe", "NFCe", "Compra fiscal"…) = o que o ZIP deve conter
      sections: TotalSection[];
      keys: string[]; // só as linhas exibidas (a tabela pode vir cortada: "primeiros 200 de 714")
      truncated: { shown: number; total: number } | null;
    };

/** Define período + estado, busca, e interpreta o resultado (vazio × total). */
export async function searchXmls(
  page: Page,
  input: { startIso: string; endIso: string; state: DocState; timeoutMs: number },
): Promise<SearchOutcome> {
  await setDateField(await resolveDateField(page, "start"), input.startIso, "Data Inicial");
  await setDateField(await resolveDateField(page, "end"), input.endIso, "Data Final");

  const select = sel.xml.state(page);
  await select.selectOption({ label: input.state });
  const chosen = await select.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent?.trim() ?? "");
  if (chosen.toUpperCase() !== input.state) throw new AutomationError("DOWNLOAD_FAILED", `Estado selecionado "${chosen}" ≠ "${input.state}"`);
  // O banner ">>Filtrando os documentos cancelados" pode aparecer já ao escolher o estado ou só depois da busca.
  const bannerSeen = async (ms: number) => {
    const end = Date.now() + ms;
    do {
      if (await sel.xml.cancelledBanner(page).isVisible().catch(() => false)) return true;
      const text = await page.locator("body").innerText().catch(() => "");
      if (/filtrando\s+os\s+documentos\s+cancelad/i.test(text)) return true;
      await page.waitForTimeout(250);
    } while (Date.now() < end);
    return false;
  };
  let cancelledOk = input.state !== "CANCELADO" || (await bannerSeen(3_000));

  // Confere de novo as datas imediatamente antes de buscar (a seleção de estado pode recarregar o formulário).
  for (const [which, iso, label] of [["start", input.startIso, "Data Inicial"], ["end", input.endIso, "Data Final"]] as const) {
    const loc = await resolveDateField(page, which);
    if (parseDateInput(await valueOf(loc)) !== iso) await setDateField(loc, iso, label);
  }

  const before = await captureForm(page);
  await submitSearch(page, await resolveDateField(page, "start"));
  if (!cancelledOk) cancelledOk = await bannerSeen(8_000);
  if (!cancelledOk) {
    const text = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 300);
    throw new AutomationError("DOWNLOAD_FAILED", `Filtro "CANCELADO" não foi aplicado (banner ">>Filtrando os documentos cancelados" ausente). Página mostrava: "${text}"`);
  }

  const deadline = Date.now() + input.timeoutMs;
  while (Date.now() < deadline) {
    if (await sel.xml.empty(page).isVisible().catch(() => false)) {
      // Pode ser mensagem transitória (carregando) ou sobra da tela anterior: espera assentar e confere de novo.
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(3_000);
      if (await sel.xml.totals(page).first().isVisible().catch(() => false)) continue;
      if (await sel.xml.empty(page).isVisible().catch(() => false)) return { kind: "EMPTY", diag: await describeEmpty(page, before) };
      continue;
    }
    if (await sel.xml.totals(page).first().isVisible().catch(() => false)) {
      const sections = parseTotalSections(await sel.xml.totals(page).allInnerTexts());
      const total = sumTotals(sections);
      if (sections.length === 0) throw new AutomationError("DOWNLOAD_FAILED", 'Não foi possível ler "Total de arquivos de …"');
      if (total === 0) return { kind: "EMPTY", diag: await describeEmpty(page, before) };
      const keys = extractAccessKeys(await sel.xml.cells(page).allInnerTexts().catch(() => []));
      const banner = await sel.xml.truncationBanner(page).innerText().catch(() => "");
      return { kind: "FOUND", total, sections, keys, truncated: parseTruncationBanner(banner) };
    }
    await page.waitForTimeout(250);
  }
  throw new AutomationError("DOWNLOAD_TIMEOUT", "A busca não retornou resultado nem a mensagem de vazio no prazo");
}

/** Diagnóstico de um resultado vazio: datas/estado que o site tinha no formulário e o texto visível (sem dados pessoais além do que já está na tela de busca). */
async function describeEmpty(page: Page, before: string): Promise<string> {
  const start = await resolveDateField(page, "start").then(valueOf).catch(() => "?");
  const end = await resolveDateField(page, "end").then(valueOf).catch(() => "?");
  const state = await sel.xml.state(page).evaluate((el: HTMLSelectElement) => el.selectedOptions?.[0]?.textContent?.trim() ?? "").catch(() => "?");
  return `datas no formulário após a busca: "${start}" a "${end}"; estado: ${state}; URL: ${page.url()} || ANTES DE BUSCAR: ${before}`;
}

/** Foto do formulário de busca antes de clicar em Buscar: valores lidos, descrição dos campos e HTML do <form> (sem scripts nem valores). */
async function captureForm(page: Page): Promise<string> {
  const start = await resolveDateField(page, "start");
  const end = await resolveDateField(page, "end");
  const vals = `inicial="${await valueOf(start)}" ${await describeField(start)}; final="${await valueOf(end)}" ${await describeField(end)}`;
  const html = await start
    .evaluate((el) => {
      const root = (el.closest("form") ?? el.parentElement?.parentElement ?? document.body).cloneNode(true) as HTMLElement;
      root.querySelectorAll("script,style,svg").forEach((n) => n.remove());
      root.querySelectorAll("[value]").forEach((n) => n.removeAttribute("value"));
      return root.outerHTML.replace(/\s+/g, " ").slice(0, 2500);
    })
    .catch(() => "(sem form)");
  return `${vals}; HTML: ${html}`;
}

/**
 * Dispara a busca. O formulário do site é um GET (/enviarXml/filtro?data_inicial=…&data_final=…&estado=…): quando for assim,
 * monta o endereço com TODOS os campos do formulário (inclusive os escondidos) e abre direto — não depende do clique no botão.
 * Se o formulário não for GET (ou não existir), clica em "Buscar Arquivos".
 */
async function submitSearch(page: Page, anyField: Locator): Promise<void> {
  const url = await anyField
    .evaluate((el) => {
      const form = el.closest("form");
      if (!form || (form.method || "get").toLowerCase() !== "get") return null;
      const target = new URL(form.action || location.href, location.href);
      target.search = new URLSearchParams(new FormData(form) as unknown as Record<string, string>).toString();
      return target.toString();
    })
    .catch(() => null);
  if (url) {
    await page.goto(url, { waitUntil: "load" });
    return;
  }
  await sel.xml.search(page).click();
}
