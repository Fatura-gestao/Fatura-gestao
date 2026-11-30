import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { dismissBlockingModals } from "../browser/modal";
import { sel } from "../selectors";

/**
 * Abre "Enviar XML para o escritório". Rota principal: URL direta /enviarXml (vista no print 2).
 * Fallback: menu Configurações → Enviar XML. Se o site mandar de volta ao /login ⇒ SESSION_EXPIRED (§29).
 */
export async function openXmlPage(page: Page, baseUrl: string, timeoutMs: number): Promise<string[]> {
  const url = baseUrl.replace(/\/+$/, "") + sel.xml.path;
  const arrived = async () => sel.xml.heading(page).waitFor({ state: "visible", timeout: timeoutMs }).then(() => true, () => false);

  await page.goto(url, { waitUntil: "domcontentloaded" }).catch((e) => {
    throw new AutomationError("SITE_UNAVAILABLE", `Falha ao abrir ${sel.xml.path}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
  });
  if (/\/login(\?|$|#)/.test(page.url())) throw new AutomationError("SESSION_EXPIRED", "Sessão expirada: o site redirecionou para o login");
  if (await arrived()) return dismissBlockingModals(page, { waitMs: 0 });

  // fallback pelo menu
  try {
    await sel.menu.settings(page).click({ timeout: 5_000 });
    await sel.menu.sendXml(page).click({ timeout: 5_000 });
    if (await arrived()) return dismissBlockingModals(page, { waitMs: 0 });
  } catch {
    /* cai no erro abaixo */
  }
  throw new AutomationError("XML_PAGE_NOT_FOUND", 'Tela "Enviar XML para o escritório" não foi encontrada');
}
