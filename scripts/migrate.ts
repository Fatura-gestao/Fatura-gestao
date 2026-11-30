/**
 * Runner de migrations: aplica db/migrations/*.sql em ordem, cada uma em transação,
 * com advisory lock (dois deploys simultâneos não colidem) e checksum (migration já
 * aplicada não pode ser editada silenciosamente).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { dbSslFromEnv } from "../lib/database/ssl";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

/**
 * Fora do Supabase (banco local/CI) não existe o schema `auth`. Cria o mínimo que as migrations do painel usam:
 * papéis anon/authenticated, auth.users e auth.uid() (lê o claim "sub" como o Supabase faz). No Supabase real: nada é criado.
 */
async function ensureAuthStub(client: pg.Client, log: (m: string) => void) {
  const { rows } = await client.query("select to_regnamespace('auth') is not null as ok");
  if (rows[0].ok) return;
  log("schema auth ausente (banco fora do Supabase): criando stub mínimo");
  await client.query(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    end $$;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text unique);
    create function auth.uid() returns uuid language sql stable as $f$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
    grant usage on schema auth to anon, authenticated;
    grant usage on schema public to anon, authenticated;`);
}

export async function migrate(databaseUrl: string, log: (m: string) => void = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString: databaseUrl, ssl: dbSslFromEnv(process.env) });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("select pg_advisory_lock(727274)");
    await ensureAuthStub(client, log);
    await client.query(`create table if not exists schema_migrations (
      name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const done = new Map<string, string>(
      (await client.query("select name, checksum from schema_migrations")).rows.map((r) => [r.name, r.checksum]),
    );
    for (const file of readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(DIR, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const prev = done.get(file);
      if (prev) {
        if (prev !== checksum) throw new Error(`Migration ${file} foi alterada depois de aplicada. Crie uma nova migration.`);
        continue;
      }
      log(`aplicando ${file}`);
      try {
        await client.query("begin");
        await client.query(sql);
        await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [file, checksum]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw new Error(`Falha em ${file}: ${(err as Error).message}`);
      }
      applied.push(file);
    }
  } finally {
    await client.query("select pg_advisory_unlock(727274)").catch(() => {});
    await client.end();
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL não configurada");
    process.exit(1);
  }
  migrate(url).then(
    (a) => console.log(a.length ? `ok: ${a.length} migration(s) aplicada(s)` : "nada a aplicar"),
    (e) => { console.error(e.message); process.exit(1); },
  );
}
