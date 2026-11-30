import type { Page } from "playwright";
import { parsePlanExpiry } from "../parsers";
import { sel } from "../selectors";

/**
 * Fecha pop-ups que cobrem a tela e bloqueariam os cliques. Hoje: aviso de plano ("faltam N dia(s) para expirar")
 * → clica "Ver depois" (NUNCA "Ir para pagamento"). Devolve avisos para o log/painel: um plano expirando é
 * informação útil para o operador (o cliente pode perder o acesso).
 * `waitMs`: quanto esperar o pop-up aparecer (ele surge um pouco depois do carregamento do dashboard).
 */
export async function dismissBlockingModals(page: Page, opts: { waitMs: number }): Promise<string[]> {
  const notices: string[] = [];
  const warning = sel.modal.planWarning(page);
  const deadline = Date.now() + opts.waitMs;
  do {
    if (await warning.isVisible().catch(() => false)) {
      const info = parsePlanExpiry(await warning.innerText().catch(() => ""));
      notices.push(info?.daysLeft != null ? `Plano do cliente expira em ${info.daysLeft} dia(s)` : "Plano do cliente próximo de expirar");
      await sel.modal.later(page).click({ timeout: 5_000 });
      await warning.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
      break;
    }
    if (opts.waitMs > 0) await page.waitForTimeout(200);
  } while (Date.now() < deadline);
  return notices;
}
