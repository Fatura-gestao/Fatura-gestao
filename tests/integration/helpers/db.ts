import pg from "pg";
import { migrate } from "../../../scripts/migrate";

/** Cria um banco novo e migrado por arquivo de teste (isolamento total). */
export async function createTestDb(): Promise<{ pool: pg.Pool; url: string; drop: () => Promise<void> }> {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) throw new Error("TEST_DATABASE_URL ausente — rode: npm run test:integration");
  const name = `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  await migrate(url.toString(), () => {});
  const pool = new pg.Pool({ connectionString: url.toString(), max: 20 });
  pool.on("error", () => {}); // teardown com DROP ... FORCE derruba conexões ociosas
  return {
    pool,
    url: url.toString(),
    drop: async () => {
      await pool.end();
      const a = new pg.Client({ connectionString: base });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

export async function insertClient(pool: pg.Pool, over: Partial<{ name: string; cnpj: string; credentials: boolean }> = {}): Promise<string> {
  const cnpj = over.cnpj ?? String(Math.floor(Math.random() * 1e14)).padStart(14, "0");
  const { rows } = await pool.query(
    `insert into clients (name, cnpj, accounting_email) values ($1, $2, 'contabilidade@example.com') returning id`,
    [over.name ?? "Cliente Teste", cnpj],
  );
  await pool.query("insert into client_settings (client_id) values ($1)", [rows[0].id]);
  if (over.credentials) await pool.query("insert into client_credentials (client_id, username, encrypted_password) values ($1,'u','v1:a:b:c')", [rows[0].id]);
  return rows[0].id;
}

export const enqueue = (
  pool: pg.Pool,
  clientId: string,
  year = 2026,
  month = 10,
  opts: { parentId?: string; scheduledAt?: Date; forceResend?: boolean } = {},
) =>
  pool.query(
    "select * from enqueue_execution($1, $2, $3, $4, $5, 'manual', null, $6, $7, 'PENDING', $8)",
    [
      clientId, year, month,
      `${year}-${String(month).padStart(2, "0")}-01`, `${year}-${String(month).padStart(2, "0")}-28`,
      opts.forceResend ?? false, opts.parentId ?? null, opts.scheduledAt ?? new Date(),
    ],
  );
