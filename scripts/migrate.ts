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

export async function migrate(databaseUrl: string, log: (m: string) => void = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString: databaseUrl, ssl: dbSslFromEnv(process.env) });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("select pg_advisory_lock(727274)");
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
