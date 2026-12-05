import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import type { AccountantInfo } from "../parsers";
import { dismissBlockingModals } from "../browser/modal";
import { sel } from "../selectors";

/**
 * Lê, em "Dados do contador" (`/escritorio`), o e-mail da contabilidade e se "Envio Xml automático" está ligado.
 * SOMENTE leitura. Lê apenas esses dois campos — a tela tem CPF, endereço e telefone do contador que não são
 * necessários (LGPD: mínimo de dados). Por isso o chamador NÃO tira screenshot desta etapa.
 */
export async function readAccountantInfo(page: Page, baseUrl: string, timeoutMs: number): Promise<AccountantInfo> {
  await page.goto(baseUrl.replace(/\/+$/, "") + sel.accountant.path, { waitUntil: "domcontentloaded" }).catch((e) => {
    throw new AutomationError("SITE_UNAVAILABLE", `Falha ao abrir ${sel.accountant.path}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
  });
  if (/\/login(\?|$|#)/.test(page.url())) throw new AutomationError("SESSION_EXPIRED", "Sessão expirada ao abrir Dados do contador");
  await dismissBlockingModals(page, { waitMs: 0 });
  const shown = (ms: number) => sel.accountant.anchor(page).waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);
  if (!(await shown(Math.min(timeoutMs, 10_000)))) {
    // plano B: pelo menu (Configurações → Dados do contador)
    if (!(await sel.accountant.menuItem(page).isVisible().catch(() => false))) await sel.menu.settings(page).click({ timeout: 5_000 }).catch(() => {});
    await sel.accountant.menuItem(page).click({ timeout: 5_000 }).catch(() => {});
    if (!(await shown(Math.min(timeoutMs, 10_000)))) throw new AutomationError("XML_PAGE_NOT_FOUND", `Tela "Dados do contador" não foi encontrada (URL: ${page.url().replace(/[?#].*$/, "")})`);
  }
  const emailText = await sel.accountant.email(page).inputValue().catch(() => null);
  const autoSend = await sel.accountant.autoSend(page).isChecked().catch(() => null);
  return { emailText: emailText?.trim() || null, autoSend };
}
