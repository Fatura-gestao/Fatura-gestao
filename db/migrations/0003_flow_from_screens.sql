-- 0003 — campos que a tela real "Enviar XML para o escritório" exige (prints do fluxo).

alter table client_settings
  -- a tela filtra por Estado: APROVADO | CANCELADO (uma busca para cada). Padrão: ambos (contador costuma precisar dos cancelados) — CONFIRMAR.
  add column states_to_collect text[] not null default array['APROVADO','CANCELADO']::text[]
      check (cardinality(states_to_collect) > 0 and states_to_collect <@ array['APROVADO','CANCELADO']::text[]),
  -- "Ambiente: Homologação" gera XML sem valor fiscal ⇒ por padrão NÃO coletar/enviar
  add column allow_homologation boolean not null default false,
  -- "Nenhum arquivo encontrado" é resultado válido (0 XMLs). Avisar a contabilidade por e-mail? — CONFIRMAR.
  add column notify_when_empty boolean not null default false;

alter table executions
  add column remote_environment text check (remote_environment in ('PRODUCAO','HOMOLOGACAO')),
  add column remote_company text,       -- texto do cabeçalho "Empresa: …" (conferência com o cliente cadastrado)
  add column expected_files int check (expected_files >= 0);  -- "Total de arquivos de NFe: N" exibido pelo site

alter table xml_files
  add column document_state text check (document_state in ('APROVADO','CANCELADO')),
  add column access_key text check (access_key ~ '^[0-9]{44}$');   -- coluna CHAVE da tela
create index xml_files_access_key_idx on xml_files (client_id, access_key) where access_key is not null;
