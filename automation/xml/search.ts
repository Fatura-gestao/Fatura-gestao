import type { Locator, Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { parseDateInput, toBR } from "@/lib/dates/calendar";
import { extractAccessKeys, parseTotalSections, parseTruncationBanner, sumTotals, type TotalSection } from "../parsers";
import { sel } from "../selectors";
import type { DocState } from "../types";

/**
 * Preenche um campo de data e CONFERE o que ficou. Os prints 3 e 4 mostram campos com valor corrompido
 * ("31/10/202", "3/11/0202"), então nunca se confia no preenchimento: lê de volta e só segue se
 * o valor lido == data pedida. Estratégias em ordem: (1) fill "dd/mm/aaaa"; (2) digitar só dígitos
 * (máscaras); (3) fill ISO (input type=date).
 */
export async function setDateField(field: Locator, iso: string, label: string): Promise<void> {
  const readBack = async () => parseDateInput(await field.inputValue().catch(() => ""));
  const strategies: Array<() => Promise<void>> = [
    async () => field.fill(toBR(iso)),
    async () => { await field.click(); await field.fill(""); await field.pressSequentially(toBR(iso).replace(/\//g, ""), { delay: 40 }); },
    async () => field.fill(iso),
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
  const seen = await field.inputValue().catch(() => "?");
  throw new AutomationError("DATE_MISMATCH", `Campo "${label}" não aceitou ${toBR(iso)} (ficou "${seen}")`);
}

export type SearchOutcome =
  | { kind: "EMPTY" }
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
  await setDateField(sel.xml.dateStart(page), input.startIso, "Data Inicial");
  await setDateField(sel.xml.dateEnd(page), input.endIso, "Data Final");

  const select = sel.xml.state(page);
  await select.selectOption({ label: input.state });
  const chosen = await select.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent?.trim() ?? "");
  if (chosen.toUpperCase() !== input.state) throw new AutomationError("DOWNLOAD_FAILED", `Estado selecionado "${chosen}" ≠ "${input.state}"`);
  if (input.state === "CANCELADO") {
    await sel.xml.cancelledBanner(page).waitFor({ state: "visible", timeout: 5_000 }).catch(() => {
      throw new AutomationError("DOWNLOAD_FAILED", 'Filtro "CANCELADO" não foi aplicado (banner ">>Filtrando os documentos cancelados" ausente)');
    });
  }

  // Confere de novo as datas imediatamente antes de buscar (a seleção de estado pode recarregar o formulário).
  for (const [loc, iso, label] of [[sel.xml.dateStart(page), input.startIso, "Data Inicial"], [sel.xml.dateEnd(page), input.endIso, "Data Final"]] as const) {
    if (parseDateInput(await loc.inputValue()) !== iso) await setDateField(loc, iso, label);
  }

  await sel.xml.search(page).click();

  const deadline = Date.now() + input.timeoutMs;
  while (Date.now() < deadline) {
    if (await sel.xml.empty(page).isVisible().catch(() => false)) return { kind: "EMPTY" };
    if (await sel.xml.totals(page).first().isVisible().catch(() => false)) {
      const sections = parseTotalSections(await sel.xml.totals(page).allInnerTexts());
      const total = sumTotals(sections);
      if (sections.length === 0) throw new AutomationError("DOWNLOAD_FAILED", 'Não foi possível ler "Total de arquivos de …"');
      if (total === 0) return { kind: "EMPTY" };
      const keys = extractAccessKeys(await sel.xml.cells(page).allInnerTexts().catch(() => []));
      const banner = await sel.xml.truncationBanner(page).innerText().catch(() => "");
      return { kind: "FOUND", total, sections, keys, truncated: parseTruncationBanner(banner) };
    }
    await page.waitForTimeout(250);
  }
  throw new AutomationError("DOWNLOAD_TIMEOUT", "A busca não retornou resultado nem a mensagem de vazio no prazo");
}
