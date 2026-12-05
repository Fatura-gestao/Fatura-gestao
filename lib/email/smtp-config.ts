import type { SmtpConfig } from "./smtp";

/** "Nome <a@b.com>" ou "a@b.com" → "a@b.com" (minúsculas). */
export function parseAddress(from: string): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from) ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(from);
  return m ? m[1]!.toLowerCase() : null;
}

/** Nome que aparece na caixa de entrada no lugar do endereço (vale quando EMAIL_FROM_NAME não é definido e EMAIL_FROM não traz nome). */
export const DEFAULT_FROM_NAME = "Fatura | Gestão e Serviços";

/** "Nome" + a@b.com → `"Nome" <a@b.com>` (aspas escapadas; sem quebra de linha — evita injeção de cabeçalho). Sem nome ⇒ só o endereço. */
export function formatFrom(address: string, name: string | null | undefined): string {
  const clean = (name ?? "").replace(/[\r\n]+/g, " ").replace(/["\\]/g, "").trim();
  return clean ? `"${clean}" <${address}>` : address;
}

/** Nome de exibição já presente em `Nome <a@b.com>` (ou null). */
function nameIn(from: string): string | null {
  const m = /^\s*"?([^"<>]*?)"?\s*<[^<>\s]+@[^<>\s]+>\s*$/.exec(from);
  return m && m[1]!.trim() ? m[1]!.trim() : null;
}

export type SmtpEnvResult = { config: SmtpConfig; from: string; warnings: string[] };

/**
 * Lê SMTP_* / EMAIL_FROM do ambiente (lógica pura, testada).
 *   465 ⇒ SSL implícito (secure=true) — ex.: Zoho smtp.zoho.com:465 (como no print do sistema)
 *   587 ⇒ STARTTLS (secure=false; com usuário/senha o TLS é OBRIGATÓRIO: nunca envia senha em texto puro)
 * Combinações incoerentes (porta 465 sem SSL, 587 com SSL implícito) falham com mensagem clara em vez de travar.
 */
export function smtpConfigFromEnv(env: Record<string, string | undefined>): SmtpEnvResult {
  const need = (k: string) => { const v = env[k]?.trim(); if (!v) throw new Error(`Variável de ambiente ${k} não configurada`); return v; };
  const host = need("SMTP_HOST");
  const from = need("EMAIL_FROM");
  const port = Number(env.SMTP_PORT ?? (env.SMTP_SECURE === "true" ? 465 : 587));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`SMTP_PORT inválida: ${env.SMTP_PORT}`);
  const secure = env.SMTP_SECURE === undefined || env.SMTP_SECURE === "" ? port === 465 : env.SMTP_SECURE === "true";
  if (port === 465 && !secure) throw new Error("Porta 465 usa SSL implícito: defina SMTP_SECURE=true (ou omita a variável)");
  if (port === 587 && secure) throw new Error("Porta 587 usa STARTTLS: defina SMTP_SECURE=false (ou omita a variável)");
  const user = env.SMTP_USER?.trim() || undefined;
  if (user && !env.SMTP_PASS) throw new Error("SMTP_USER definido sem SMTP_PASS");

  const warnings: string[] = [];
  const fromAddr = parseAddress(from);
  if (!fromAddr) throw new Error(`EMAIL_FROM inválido: ${from}`);
  if (user && user.includes("@") && fromAddr !== user.toLowerCase()) {
    warnings.push(`EMAIL_FROM (${fromAddr}) é diferente de SMTP_USER (${user.toLowerCase()}). Zoho e a maioria dos provedores só aceitam remetente igual à conta autenticada ou a um alias cadastrado; senão rejeitam o envio.`);
  }
  // Nome de exibição: EMAIL_FROM_NAME (se definido; vazio = sem nome) > nome já presente em EMAIL_FROM > padrão.
  const display = env.EMAIL_FROM_NAME !== undefined ? env.EMAIL_FROM_NAME : (nameIn(from) ?? DEFAULT_FROM_NAME);
  return { config: { host, port, secure, user, pass: env.SMTP_PASS }, from: formatFrom(fromAddr, display), warnings };
}
