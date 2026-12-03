/** Traduz os códigos que as funções do banco devolvem em mensagens que o operador entende. */
const MAP: Record<string, string> = {
  FORBIDDEN: "Você não tem permissão para esta ação.",
  DUPLICATE_ACTIVE_EXECUTION: "Já existe uma execução em andamento (ou na fila) para este cliente e competência.",
  INVALID_CNPJ: "CNPJ inválido.",
  CLIENT_INACTIVE: "O cliente está inativo. Ative-o antes de executar.",
  NOT_RETRYABLE: "Só é possível tentar novamente uma execução que terminou com erro ou foi cancelada.",
  NO_CREDENTIALS: "Cadastre o usuário e a senha do cliente antes de testar o acesso.",
  LAST_ADMIN: "Não é possível remover o último administrador.",
  USER_NOT_FOUND: "Esse e-mail ainda não tem login. Crie-o antes em Supabase → Authentication → Users.",
  PASSWORD_NOT_ENCRYPTED: "A senha não foi cifrada. Recarregue a página e tente de novo.",
  MISSING_FIELDS: "Preencha todos os campos obrigatórios.",
  NOT_FOUND: "Registro não encontrado.",
  NOTHING_TO_SEND: "Não há arquivos aguardando envio para este cliente e competência (talvez já tenham sido enviados).",
  INVALID_RECIPIENT: "E-mail do destinatário inválido.",
  INVALID_SEND_MODE: "Modo de envio inválido.",
  ATTACHMENT_TOO_LARGE: "O anexo passa de 15 MB (limite do e-mail).",
  ATTACHMENT_TYPE_NOT_ALLOWED: "Esse tipo de arquivo (executável/script) não pode ser enviado por e-mail.",
  DUPLICATE_ATTACHMENT: "Esse mesmo arquivo já está anexado a este envio.",
  INVALID_PATH: "Caminho do anexo inválido. Recarregue a página e tente de novo.",
  INVALID_ROLE: "Papel inválido.",
};

export function friendlyError(e: unknown): string {
  const raw = (e as { message?: string } | null)?.message ?? String(e);
  for (const [code, text] of Object.entries(MAP)) if (raw.includes(code)) return text;
  if (/duplicate key value.*cnpj/i.test(raw)) return "Já existe um cliente com este CNPJ.";
  if (/Invalid login credentials/i.test(raw)) return "E-mail ou senha incorretos.";
  if (/violates check constraint/i.test(raw)) return "Algum valor está fora do permitido. Confira os campos.";
  return raw;
}
