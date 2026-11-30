/**
 * Smoke de SELETORES no site real. Somente leitura: faz login, abre /enviarXml e informa se cada seletor
 * encontra exatamente 1 elemento. NÃO busca, NÃO baixa, NÃO clica em nada além de Login.
 *
 *   SMOKE_URL=https://app.faturagestão.com.br SMOKE_USER=... SMOKE_PASS=... npm run smoke
 *   (HEADLESS=false para ver o navegador). Credenciais só por variável de ambiente, nunca no código.
 */
import { withIsolatedPage } from "../automation/browser/context";
import { login } from "../automation/login/login";
import { openXmlPage } from "../automation/navigation/xml-page";
import { sel } from "../automation/selectors";
import { DEFAULT_TIMEOUTS } from "../automation/types";

const { SMOKE_URL: url, SMOKE_USER: user, SMOKE_PASS: pass } = process.env;
if (!url || !user || !pass) {
  console.error("Defina SMOKE_URL, SMOKE_USER e SMOKE_PASS");
  process.exit(1);
}

await withIsolatedPage({ headless: process.env.HEADLESS !== "false", timeouts: DEFAULT_TIMEOUTS }, async (page) => {
  const s = await login(page, { baseUrl: url, username: user, password: pass, timeoutMs: DEFAULT_TIMEOUTS.loginMs });
  console.log("login OK | ambiente:", s.environment, "| empresa:", s.company);
  await openXmlPage(page, url, DEFAULT_TIMEOUTS.pageMs);
  const checks: Record<string, ReturnType<typeof sel.xml.heading>> = {
    heading: sel.xml.heading(page), dateStart: sel.xml.dateStart(page), dateEnd: sel.xml.dateEnd(page),
    state: sel.xml.state(page), search: sel.xml.search(page),
  };
  for (const [name, loc] of Object.entries(checks)) {
    console.log(`${(await loc.count()) === 1 ? "✓" : "✗"} ${name} (${await loc.count()} elemento(s))`);
  }
  console.log("tipo do campo Data Inicial:", await sel.xml.dateStart(page).getAttribute("type"));
  await page.screenshot({ path: ".tmp/smoke-xml-page.png", fullPage: true });
  console.log("screenshot: .tmp/smoke-xml-page.png (sem dados sensíveis? confira antes de compartilhar)");
});
