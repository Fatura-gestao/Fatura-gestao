import { AutomationError } from "./errors";

const EMAIL_RE = /^[^\s@;,<>"]+@[^\s@;,<>"]+\.[^\s@;,<>"]+$/;

/** "a@x.com; B@Y.com, lixo" → ["a@x.com","b@y.com"] (válidos, minúsculos, sem repetir). */
export function parseRecipients(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of (text ?? "").split(/[;,\s]+/)) {
    const e = raw.trim().toLowerCase();
    if (EMAIL_RE.test(e) && !out.includes(e)) out.push(e);
  }
  return out;
}

export type RecipientPolicy = "REMOTE_PREFERRED" | "MANUAL_ONLY";
export type ResolvedRecipient = {
  to: string;
  cc: string[];
  source: "REMOTE" | "MANUAL";
  /** O e-mail do sistema do cliente é diferente do cadastrado no painel (aviso para o operador). */
  differsFromRegistered: boolean;
};

/**
 * Decide quem recebe. Regras:
 *  - REMOTE_PREFERRED + e-mail válido no sistema do cliente ⇒ usa o do sistema ("o e-mail correto");
 *    se houver vários, o 1º é o destinatário e os demais vão em cópia.
 *  - senão ⇒ usa o cadastrado no painel.
 *  - nenhum ⇒ EMAIL_INVALID_RECIPIENT? Não: EMAIL_RECIPIENT_MISSING (não adianta retentar).
 * `extraCc` (e-mails adicionais do cadastro) entram sempre em cópia, sem repetir o destinatário.
 */
export function resolveRecipient(input: {
  policy: RecipientPolicy;
  remote: string | null | undefined;
  registered: string | null | undefined;
  extraCc?: readonly string[];
}): ResolvedRecipient {
  const remote = input.policy === "REMOTE_PREFERRED" ? parseRecipients(input.remote) : [];
  const registered = parseRecipients(input.registered)[0] ?? null;
  const fromRemote = remote.length > 0;
  const list = fromRemote ? remote : registered ? [registered] : [];
  if (list.length === 0) {
    throw new AutomationError(
      "EMAIL_RECIPIENT_MISSING",
      input.policy === "MANUAL_ONLY"
        ? "Cliente sem e-mail da contabilidade cadastrado"
        : 'Sem e-mail da contabilidade: não foi possível ler em "Dados do contador" e não há e-mail cadastrado',
    );
  }
  const [to, ...rest] = list as [string, ...string[]];
  const cc = [...new Set([...rest, ...parseRecipients((input.extraCc ?? []).join(";"))])].filter((e) => e !== to);
  return {
    to, cc, source: fromRemote ? "REMOTE" : "MANUAL",
    differsFromRegistered: fromRemote && registered !== null && registered !== remote[0],
  };
}
