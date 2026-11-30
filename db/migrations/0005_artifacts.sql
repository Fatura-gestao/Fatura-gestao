-- 0005 — o que é ENTREGUE é o ZIP + o relatório PDF por estado, com nome "Empresa - MM-AAAA - Autorizado|Cancelado".
-- xml_files passa a ser o LIVRO-RAZÃO de cada XML (hash, chave, estado) — sem arquivo físico próprio.
-- artifacts guarda os arquivos físicos (no storage) que o painel exibe, baixa e envia por e-mail.

create table artifacts (
  id                uuid primary key default gen_random_uuid(),
  execution_id      uuid not null references executions(id) on delete restrict,
  client_id         uuid not null references clients(id) on delete restrict,
  competency_year   int  not null,
  competency_month int  not null check (competency_month between 1 and 12),
  document_state    text not null check (document_state in ('APROVADO','CANCELADO')),
  kind              text not null check (kind in ('ZIP','REPORT_PDF')),
  display_name      text not null,                 -- nome final (o que a contabilidade recebe)
  part_number       int  not null default 1,
  part_total        int  not null default 1,
  xml_count         int  not null default 0,       -- XMLs dentro do ZIP (0 para o PDF)
  storage_path      text,                          -- NULL depois da exclusão por retenção
  file_size         bigint not null check (file_size > 0),
  file_hash         text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  content_signature text not null,                 -- sha256 dos hashes dos XMLs ordenados: estável mesmo se o ZIP mudar de bytes
  status            text not null default 'READY' check (status in ('READY','SENT','DUPLICATE')),
  created_at        timestamptz not null default now(),
  sent_at           timestamptz,
  deleted_at        timestamptz,
  check (part_number between 1 and part_total)
);
-- mesmo conteúdo, mesma competência/estado/tipo/parte: uma só linha "viva"
create unique index artifacts_unique_live
  on artifacts (client_id, competency_year, competency_month, document_state, kind, part_number, content_signature)
  where status in ('READY','SENT') and deleted_at is null;
create index artifacts_execution_idx on artifacts (execution_id);
create index artifacts_client_comp_idx on artifacts (client_id, competency_year, competency_month);
create index artifacts_cleanup_idx on artifacts (sent_at) where deleted_at is null and storage_path is not null;

alter table artifacts enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on artifacts from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on artifacts from authenticated'; end if;
end $$;

create table email_delivery_artifacts (
  delivery_id uuid not null references email_deliveries(id) on delete cascade,
  artifact_id uuid not null references artifacts(id) on delete restrict,
  primary key (delivery_id, artifact_id)
);
alter table email_delivery_artifacts enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on email_delivery_artifacts from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on email_delivery_artifacts from authenticated'; end if;
end $$;
drop table email_delivery_files;   -- substituída (nada em produção usa)

alter table xml_files add column artifact_id uuid references artifacts(id) on delete set null;  -- ZIP (parte) que carrega este XML
alter table executions
  add column remote_notice text,               -- avisos do site (ex.: "plano expira em 2 dia(s)")
  add column archive_cnpj text;                -- CNPJ lido do nome do ZIP baixado (conferência da empresa)
