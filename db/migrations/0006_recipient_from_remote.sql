-- 0006 — o e-mail da contabilidade pode vir do próprio sistema do cliente (Configurações → Dados do contador, /escritorio).
-- Política por cliente:
--   REMOTE_PREFERRED (padrão): usa o e-mail lido no sistema do cliente; se não conseguir ler, cai no cadastrado aqui.
--   MANUAL_ONLY: ignora o do sistema e usa sempre o cadastrado aqui.
alter table clients alter column accounting_email drop not null;   -- pode ficar vazio se a fonte for o sistema do cliente
alter table clients drop constraint clients_accounting_email_check;
alter table clients add constraint clients_accounting_email_check
  check (accounting_email is null or accounting_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');
alter table clients
  add column recipient_source text not null default 'REMOTE_PREFERRED' check (recipient_source in ('REMOTE_PREFERRED','MANUAL_ONLY')),
  add column remote_accountant_email text,                 -- último e-mail lido em "Dados do contador" (só o e-mail; nada além)
  add column remote_accountant_checked_at timestamptz;

alter table executions
  add column recipient_email text,                         -- para quem este envio foi/será feito
  add column recipient_source text check (recipient_source in ('REMOTE','MANUAL')),   -- de onde veio (o painel mostra)
  add column remote_auto_send boolean;                     -- "Envio Xml automático" ligado no sistema do cliente? (risco de duplicidade)
