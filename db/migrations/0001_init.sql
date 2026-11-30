-- 0001_init.sql — esquema base. Portável: PostgreSQL 14+ (Supabase ou local). Sem dependência do schema `auth`.
-- Acesso: SOMENTE pelo backend (service role). RLS ligado e sem políticas ⇒ chave anônima não lê nada.

create extension if not exists pgcrypto;

-- ───────────────────────── util ─────────────────────────
create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ───────────────────────── usuários ─────────────────────────
create table users (
  id           uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,                       -- liga ao Supabase Auth (Fase 3)
  email        text not null unique,
  name         text,
  role         text not null default 'viewer' check (role in ('admin','viewer')),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ───────────────────────── clientes ─────────────────────────
create table clients (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (length(trim(name)) > 0),
  legal_name       text,
  cnpj             text not null unique check (cnpj ~ '^[0-9]{14}$'),  -- só dígitos; dígito verificador validado na aplicação
  system_url       text not null default 'https://app.faturagestao.com.br' check (system_url ~ '^https://'),
  accounting_email text not null check (accounting_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  extra_emails     text[] not null default '{}',
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index clients_active_idx on clients (active);

create table client_credentials (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null unique references clients(id) on delete cascade,
  username           text not null,
  encrypted_password text not null check (encrypted_password ~ '^v[0-9]+:'),  -- nunca texto puro
  key_version        int  not null default 1,
  last_test_at       timestamptz,
  last_test_status   text check (last_test_status in ('OK','FAILED')),
  last_test_message  text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table client_settings (
  client_id              uuid primary key references clients(id) on delete cascade,
  -- regra de datas (briefing §3) — dados, não código
  collection_day_start   int  not null default 1  check (collection_day_start between 1 and 31),
  collection_day_end     int  check (collection_day_end between 1 and 31),      -- NULL = último dia do mês
  send_day_start         int  not null default 2  check (send_day_start between 1 and 31),
  send_day_end           int  not null default 5  check (send_day_end between 1 and 31),
  send_month_offset      int  check (send_month_offset between -24 and 24),     -- SEM DEFAULT: regra em aberto no briefing
  process_time           time not null default '02:00',
  timezone               text not null default 'America/Sao_Paulo',
  process_weekends       boolean not null default false,
  process_holidays       boolean not null default false,
  non_business_policy    text not null default 'next_business_day' check (non_business_policy in ('skip','next_business_day')),
  -- confiabilidade
  max_attempts           int  not null default 3  check (max_attempts between 1 and 10),
  retention_days         int  not null default 7  check (retention_days >= 0),
  error_retention_days   int  not null default 30 check (error_retention_days >= 0),
  -- e-mail
  email_subject_template text not null default 'XMLs - {{cliente}} - Competência {{competencia}}',
  email_body_template    text not null default E'Segue em anexo os XMLs de {{cliente}} referentes à competência {{competencia}}.\n\nArquivos: {{quantidade}}.',
  max_email_bytes        bigint not null default 20971520 check (max_email_bytes > 262144),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (send_day_start <= send_day_end),
  check (collection_day_end is null or collection_day_start <= collection_day_end)
);

create table system_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

create table holidays (
  date       date primary key,
  name       text not null,
  created_at timestamptz not null default now()
);

-- ───────────────────────── competências / execuções ─────────────────────────
create table competencies (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references clients(id) on delete restrict,
  year         int not null check (year between 1900 and 2200),
  month        int not null check (month between 1 and 12),
  status       text not null default 'OPEN' check (status in ('OPEN','SENT','FAILED')),
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (client_id, year, month)
);

create sequence execution_code_seq;

create table executions (
  id                  uuid primary key default gen_random_uuid(),
  -- correlation ID usado em todos os logs (§72): EXEC-2026-000123
  code                text not null unique
                      default ('EXEC-' || extract(year from now())::int || '-' || lpad(nextval('execution_code_seq')::text, 6, '0')),
  client_id           uuid not null references clients(id) on delete restrict,
  competency_id       uuid not null references competencies(id) on delete restrict,
  competency_month    int  not null check (competency_month between 1 and 12),
  competency_year     int  not null,
  period_start        date not null,
  period_end          date not null check (period_end >= period_start),
  status              text not null default 'PENDING'
                      check (status in ('PENDING','RUNNING','SUCCESS','PARTIAL','FAILED','RETRY','CANCELLED')),
  stage               text not null default 'PENDING'
                      check (stage in ('PENDING','LOGIN','XML_PAGE','COLLECTING','DOWNLOADED','PROCESSING','READY_TO_SEND',
                                       'SENDING','SENT','RETAINED','DELETED',
                                       'LOGIN_ERROR','DOWNLOAD_ERROR','PROCESSING_ERROR','EMAIL_ERROR','MANUAL_AUTH_REQUIRED')),
  trigger             text not null default 'manual' check (trigger in ('scheduled','manual','retry')),
  parent_execution_id uuid references executions(id) on delete set null,   -- "Tentar novamente" preserva a anterior (§22)
  force_resend        boolean not null default false,                       -- nova execução explicitamente autorizada (§15)
  requested_by        uuid references users(id) on delete set null,
  attempt             int not null default 0,
  max_attempts        int not null default 3,
  total_files         int not null default 0,
  downloaded_files    int not null default 0,
  sent_files          int not null default 0,
  error_code          text,
  error_stage         text,
  error_message       text,
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
-- §31/§68: no máximo UMA execução ativa por cliente+competência — garantido pelo banco, não pela esperança.
create unique index executions_one_active_per_client_competency
  on executions (client_id, competency_id) where status in ('PENDING','RUNNING','RETRY');
create index executions_status_idx on executions (status, created_at desc);
create index executions_client_idx on executions (client_id, created_at desc);

create table execution_steps (
  id              uuid primary key default gen_random_uuid(),
  execution_id    uuid not null references executions(id) on delete cascade,
  step            text not null,
  status          text not null check (status in ('STARTED','SUCCESS','FAILED','SKIPPED')),
  attempt         int  not null default 1,
  started_at      timestamptz,
  finished_at     timestamptz,
  message         text,
  screenshot_path text,
  created_at      timestamptz not null default now()
);
create index execution_steps_exec_idx on execution_steps (execution_id, created_at);

-- ───────────────────────── fila ─────────────────────────
create table jobs (
  id               uuid primary key default gen_random_uuid(),
  execution_id     uuid references executions(id) on delete cascade,
  client_id        uuid references clients(id) on delete cascade,   -- permite jobs sem execução (teste de acesso) e exclusão por cliente
  type             text not null check (type in ('COLLECT','SEND_EMAIL','TEST_ACCESS','CLEANUP')),
  status           text not null default 'PENDING' check (status in ('PENDING','RUNNING','SUCCESS','FAILED','RETRY','CANCELLED')),
  payload          jsonb not null default '{}',
  priority         int  not null default 0,
  scheduled_at     timestamptz not null default now(),   -- "não antes de" (usado pelo backoff)
  locked_by        text,
  locked_at        timestamptz,
  lease_expires_at timestamptz,                          -- worker que morre perde o lease ⇒ job é retomado
  started_at       timestamptz,
  finished_at      timestamptz,
  attempts         int  not null default 0,
  max_attempts     int  not null default 3,
  cancel_requested boolean not null default false,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index jobs_claim_idx on jobs (priority desc, scheduled_at) where status in ('PENDING','RETRY');
create index jobs_running_idx on jobs (client_id) where status = 'RUNNING';
create index jobs_execution_idx on jobs (execution_id);

create table job_attempts (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references jobs(id) on delete cascade,
  attempt       int  not null,
  status        text not null check (status in ('RUNNING','SUCCESS','FAILED','CANCELLED','LEASE_EXPIRED')),
  worker_id     text,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  error_code    text,
  error_stage   text,
  error_message text,
  unique (job_id, attempt)
);

-- ───────────────────────── arquivos / e-mails ─────────────────────────
create table xml_files (
  id                uuid primary key default gen_random_uuid(),
  execution_id      uuid not null references executions(id) on delete restrict,
  client_id         uuid not null references clients(id) on delete restrict,
  competency_month  int  not null check (competency_month between 1 and 12),
  competency_year   int  not null,
  original_filename text not null,
  storage_path      text,                 -- NULL = duplicado (não guardado) ou já excluído
  content_type      text,
  file_hash         text not null check (file_hash ~ '^[0-9a-f]{64}$'),   -- sha256
  file_size         bigint not null check (file_size > 0),                -- arquivo vazio nunca é registrado como válido
  status            text not null default 'DOWNLOADED' check (status in ('DOWNLOADED','SENT','DUPLICATE','INVALID')),
  downloaded_at     timestamptz not null default now(),
  sent_at           timestamptz,
  deleted_at        timestamptz,          -- exclusão física; a linha (histórico) permanece
  created_at        timestamptz not null default now()
);
-- §15: um mesmo conteúdo "vivo" por cliente+competência. DUPLICATE/INVALID ficam registrados sem conflitar.
create unique index xml_files_unique_live_content
  on xml_files (client_id, competency_year, competency_month, file_hash)
  where status in ('DOWNLOADED','SENT') and deleted_at is null;
create index xml_files_execution_idx on xml_files (execution_id);
create index xml_files_cleanup_idx on xml_files (sent_at) where deleted_at is null and storage_path is not null;

create table email_deliveries (
  id                    uuid primary key default gen_random_uuid(),
  execution_id          uuid not null references executions(id) on delete restrict,
  client_id             uuid not null references clients(id) on delete restrict,
  part_number           int  not null default 1,
  part_total            int  not null default 1,
  recipient             text not null,
  additional_recipients text[] not null default '{}',
  subject               text not null,
  attachment_count      int  not null default 0,
  attachment_size       bigint not null default 0,
  status                text not null default 'PENDING' check (status in ('PENDING','SENDING','SENT','FAILED')),
  provider              text,
  provider_message_id   text,             -- "chamou a API" ≠ "enviou": só SENT com id do provedor (§97–99)
  idempotency_key       text not null unique,   -- <execução>:<parte> ⇒ job duplicado nunca reenvia (§89)
  attempts              int  not null default 0,
  sent_at               timestamptz,
  error_message         text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (part_number between 1 and part_total),
  check (status <> 'SENT' or (provider_message_id is not null and sent_at is not null))
);
create index email_deliveries_execution_idx on email_deliveries (execution_id);

create table email_delivery_files (
  delivery_id uuid not null references email_deliveries(id) on delete cascade,
  xml_file_id uuid not null references xml_files(id) on delete restrict,
  primary key (delivery_id, xml_file_id)
);

-- ───────────────────────── logs / auditoria ─────────────────────────
create table logs (
  id             bigserial primary key,
  ts             timestamptz not null default now(),
  level          text not null check (level in ('DEBUG','INFO','WARN','ERROR')),
  event          text not null,                    -- LOGIN_STARTED, DOWNLOAD_SUCCESS, ...
  client_id      uuid,
  execution_id   uuid,
  execution_code text,
  job_id         uuid,
  stage          text,
  message        text,
  meta           jsonb not null default '{}'       -- sempre passa por redact() antes de gravar
);
create index logs_execution_idx on logs (execution_id, ts);
create index logs_ts_idx on logs (ts);
create index logs_level_idx on logs (level, ts desc) where level in ('WARN','ERROR');

create table audit_log (
  id         bigserial primary key,
  ts         timestamptz not null default now(),
  user_id    uuid references users(id) on delete set null,
  action     text not null,        -- client.create, client.update_email, execution.manual_run, execution.retry, ...
  entity     text not null,
  entity_id  text,
  details    jsonb not null default '{}'
);
create index audit_log_ts_idx on audit_log (ts desc);

-- ───────────────────────── triggers updated_at ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['users','clients','client_credentials','client_settings','system_settings',
                           'competencies','executions','jobs','email_deliveries']
  loop
    execute format('create trigger %I before update on %I for each row execute function set_updated_at()', t || '_updated_at', t);
  end loop;
end $$;

-- ───────────────────────── segurança: RLS deny-by-default ─────────────────────────
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
  -- Supabase: papéis públicos não tocam nas tabelas (só o backend com service role).
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon';
    execute 'revoke all on all sequences in schema public from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all tables in schema public from authenticated';
    execute 'revoke all on all sequences in schema public from authenticated';
  end if;
end $$;

-- ───────────────────────── configurações globais padrão ─────────────────────────
insert into system_settings (key, value) values
  ('worker.concurrency',        '2'),
  ('worker.lease_seconds',      '300'),
  ('timeout.login_ms',          '60000'),
  ('timeout.page_ms',           '60000'),
  ('timeout.download_ms',       '180000'),
  ('timeout.upload_ms',         '120000'),
  ('timeout.email_ms',          '60000'),
  ('retry.backoff_base_ms',     '60000'),
  ('retry.backoff_factor',      '3'),
  ('retry.backoff_max_ms',      '3600000'),
  ('retention.logs_days',       '90'),
  ('notify.admin_email',        'null');
