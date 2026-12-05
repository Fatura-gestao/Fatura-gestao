import nodemailer, { type Transporter } from "nodemailer";
import { AutomationError } from "@/lib/domain/errors";
import type { EmailProvider, MailMessage, SendResult } from "./types";

export type SmtpConfig = {
  host: string; port: number; secure?: boolean; user?: string; pass?: string; timeoutMs?: number;
  /** Só para testes com certificado autoassinado. Em produção NÃO definir (validação do certificado fica ligada). */
  tls?: { rejectUnauthorized?: boolean };
};

/** SMTP autenticado — funciona com Gmail, Brevo, Resend (SMTP), Amazon SES, servidor da contabilidade etc. */
export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp";
  private readonly transport: Transporter;
  constructor(cfg: SmtpConfig) {
    const t = cfg.timeoutMs ?? 60_000;
    const secure = cfg.secure ?? cfg.port === 465;
    this.transport = nodemailer.createTransport({
      host: cfg.host, port: cfg.port, secure,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      // com credenciais, sem SSL implícito: exige STARTTLS — se o servidor não oferecer, NÃO envia a senha em texto puro
      requireTLS: !secure && !!cfg.user,
      tls: cfg.tls,
      connectionTimeout: t, greetingTimeout: t, socketTimeout: t,
    });
  }
  async send(msg: MailMessage): Promise<SendResult> {
    try {
      const info = await this.transport.sendMail({
        from: msg.from, to: msg.to, cc: msg.cc, subject: msg.subject, text: msg.text, html: msg.html,
        attachments: msg.attachments.map((a) => ({ filename: a.filename, path: a.path, contentType: a.contentType })),
      });
      const accepted = (info.accepted as string[]) ?? [];
      // "chamou o provedor" ≠ "enviou": exige ID e destinatário aceito
      if (!info.messageId || accepted.length === 0) throw new AutomationError("EMAIL_PROVIDER_ERROR", "Provedor não confirmou o envio (sem messageId/aceitos)");
      return { messageId: String(info.messageId), accepted };
    } catch (e) {
      throw classifySmtpError(e);
    }
  }
  async ping(): Promise<void> { await this.transport.verify(); }
}

export function classifySmtpError(e: unknown): AutomationError {
  if (e instanceof AutomationError) return e;
  const err = e as { code?: string; responseCode?: number; message?: string };
  const msg = (err.message ?? String(e)).split("\n")[0]!;
  if (err.code === "EENVELOPE" || (err.responseCode && [550, 551, 553, 501].includes(err.responseCode) && /recipient|rcpt|mailbox|address|user/i.test(msg))) {
    return new AutomationError("EMAIL_INVALID_RECIPIENT", `Destinatário recusado: ${msg}`, { cause: e });
  }
  if (err.responseCode === 552 || /size|too large|message exceeds/i.test(msg)) {
    return new AutomationError("EMAIL_ATTACHMENT_TOO_LARGE", `Mensagem maior que o limite do servidor: ${msg}`, { cause: e });
  }
  if (["ETIMEDOUT", "ESOCKET", "ECONNECTION", "ECONNREFUSED", "ECONNRESET", "EDNS"].includes(err.code ?? "") || /timeout/i.test(msg)) {
    return new AutomationError("EMAIL_TIMEOUT", `SMTP indisponível/timeout: ${msg}`, { cause: e });
  }
  return new AutomationError("EMAIL_PROVIDER_ERROR", `Erro SMTP: ${msg}`, { cause: e });
}
