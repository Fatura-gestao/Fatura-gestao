export type MailAttachment = { filename: string; path: string; contentType?: string };
export type MailMessage = {
  from: string;
  to: string;
  cc?: string[];
  subject: string;
  text: string;
  /** Versão HTML (negrito etc.). O texto puro segue junto, para clientes de e-mail sem HTML. */
  html?: string;
  attachments: MailAttachment[];
};
export type SendResult = { messageId: string; accepted: string[] };

/** Provedor de e-mail desacoplado (§4). Só devolve sucesso com ID do provedor (§97–99). */
export interface EmailProvider {
  readonly name: string;
  send(msg: MailMessage): Promise<SendResult>;
  ping(): Promise<void>;
}
