import { chromium, type Page } from "playwright";
import type { Timeouts } from "../types";

/**
 * Um navegador + contexto NOVO e isolado por execução/cliente (§63): sem cookies, cache ou
 * sessão compartilhados entre clientes. Sempre fecha no `finally` (sem processos órfãos).
 * Custo: ~1–2 s por abertura — aceitável frente à segurança do isolamento.
 */
export async function withIsolatedPage<T>(
  opts: { headless?: boolean; timeouts: Timeouts },
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  const browser = await chromium.launch({
    headless: opts.headless ?? true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  try {
    const context = await browser.newContext({
      acceptDownloads: true,
      locale: "pt-BR",
      timezoneId: "America/Sao_Paulo",
      viewport: { width: 1366, height: 768 },
    });
    context.setDefaultTimeout(opts.timeouts.pageMs);
    context.setDefaultNavigationTimeout(opts.timeouts.pageMs);
    const page = await context.newPage();
    try {
      return await fn(page);
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}
