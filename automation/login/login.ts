import type { Page } from "playwright";
import { AutomationError } from "@/lib/domain/errors";
import { parseCompany, parseEnvironment } from "../parsers";
import { dismissBlockingModals } from "../browser/modal";
import { sel } from "../selectors";
import type { RemoteEnvironment } from "../types";

export type LoginResult = { environment: RemoteEnvironment | null; company: string | null; notices: string[] };

const joinUrl = (base: string, path: string) => base.replace(/\/+$/, "") + path;

/** Pistas SEM revelar o valor: só diz se há espaço/caractere estranho (comum ao colar a senha). */
function credentialHints(i: { baseUrl: string; username: string; password: string }): string {
  const odd = /[^\x21-\x7E]/; // fora do ASCII visível (sem espaço)
  const h: string[] = [];
  if (i.username !== i.username.trim()) h.push("usuário com espaço no início/fim");
  if (/\s/.test(i.username.trim())) h.push("usuário com espaço no meio");
  if (i.password !== i.password.trim()) h.push("senha com espaço ou quebra de linha no início/fim");
  if (odd.test(i.password.trim())) h.push("senha com espaço no meio ou caractere fora do padrão");
  try { h.push(`endereço usado: ${new URL(i.baseUrl).host}`); } catch { /* ignora */ }
  return h.length ? ` (verifique: ${h.join("; ")})` : "";
}

/**
 * Login (§9). Só considera "logado" quando o cabeçalho autenticado ("Ambiente: …") aparece —
 * clicar em Login não prova nada. Resultados possíveis:
 *   ok                      → devolve ambiente/empresa lidos do cabeçalho
 *   "Credencial(s) incorreta(s)!" → LOGIN_INVALID_CREDENTIALS (NÃO retenta: evita bloquear a conta)
 *   CAPTCHA / 2FA           → MANUAL_AUTH_REQUIRED (nunca tenta burlar)
 *   nada em `timeoutMs`     → LOGIN_TIMEOUT
 * A senha só passa por `fill()`; nunca é logada.
 */
export async function login(
  page: Page,
  input: { baseUrl: string; username: string; password: string; timeoutMs: number },
): Promise<LoginResult> {
  try {
    await page.goto(joinUrl(input.baseUrl, "/login"), { waitUntil: "domcontentloaded" });
  } catch (e) {
    throw new AutomationError("SITE_UNAVAILABLE", `Não foi possível abrir a tela de login: ${(e as Error).message.split("\n")[0]}`, { cause: e });
  }

  const user = sel.login.user(page);
  try {
    await user.waitFor({ state: "visible", timeout: input.timeoutMs });
  } catch {
    // Já havia captcha/bloqueio antes mesmo do formulário?
    if (await sel.login.captcha(page).count()) throw new AutomationError("MANUAL_AUTH_REQUIRED", "CAPTCHA/bloqueio antibot na tela de login");
    throw new AutomationError("LOGIN_TIMEOUT", "Campo de login não apareceu");
  }
  await user.fill(input.username);
  await sel.login.password(page).fill(input.password);

  // "Lembrar-me" nunca deve ficar marcado: o contexto é descartável e não queremos cookies persistentes.
  const remember = sel.login.remember(page);
  if ((await remember.count()) > 0 && (await remember.isChecked().catch(() => false))) await remember.uncheck();

  await sel.login.submit(page).click();

  const deadline = Date.now() + input.timeoutMs;
  while (Date.now() < deadline) {
    if (await sel.login.invalidCredentials(page).isVisible().catch(() => false)) {
      throw new AutomationError("LOGIN_INVALID_CREDENTIALS", `Site informou: credenciais incorretas${credentialHints(input)}`);
    }
    if (await sel.login.captcha(page).isVisible().catch(() => false)) {
      throw new AutomationError("MANUAL_AUTH_REQUIRED", "CAPTCHA detectado após o login");
    }
    if (await sel.login.twoFactor(page).isVisible().catch(() => false)) {
      throw new AutomationError("MANUAL_AUTH_REQUIRED", "Autenticação em dois fatores solicitada");
    }
    if (await sel.header.environment(page).isVisible().catch(() => false)) {
      const envText = (await sel.header.environment(page).innerText().catch(() => "")) ?? "";
      const companyText = (await sel.header.company(page).innerText().catch(() => "")) ?? "";
      const notices = await dismissBlockingModals(page, { waitMs: 1_500 }); // pop-up do plano cobre a tela
      return { environment: parseEnvironment(envText), company: parseCompany(companyText), notices };
    }
    await page.waitForTimeout(250);
  }
  throw new AutomationError("LOGIN_TIMEOUT", "Login não concluiu no prazo (nem sucesso nem erro reconhecido)");
}
