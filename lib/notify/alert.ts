import type { Pool } from "pg";
import type { EmailProvider } from "@/lib/email/types";
import { parseRecipients } from "@/lib/domain/recipient";

/**
 * Aviso ao(s) administrador(es) por e-mail quando algo precisa de atenção (coleta/envio que falhou de vez).
 * Quem recebe: o e-mail em system_settings "notify.admin_email" (se definido) ou, senão, todos os administradores ativos do painel.
 * NUNCA lança: um aviso que falha não pode derrubar o processamento (fica só no log do servidor).
 */
export async function notifyAdmins(deps: { pool: Pool; email: EmailProvider; emailFrom: string }, subject: string, text: string): Promise<boolean> {
  try {
    const cfg = (await deps.pool.query("select value from system_settings where key = 'notify.admin_email'")).rows[0]?.value;
    let to = parseRecipients(typeof cfg === "string" ? cfg : "");
    if (to.length === 0) {
      to = (await deps.pool.query("select email from users where role = 'admin' and active order by created_at")).rows.map((r) => String(r.email).toLowerCase());
    }
    if (to.length === 0) return false;
    const [first, ...cc] = to as [string, ...string[]];
    await deps.email.send({ from: deps.emailFrom, to: first, cc, subject, text, attachments: [] });
    return true;
  } catch (e) {
    console.error("[alerta] não foi possível avisar os administradores:", (e as Error).message.split("\n")[0]);
    return false;
  }
}

export const panelLink = () => (process.env.PANEL_URL ? `\n\nPainel: ${process.env.PANEL_URL}` : "");
