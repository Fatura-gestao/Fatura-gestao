import pg from "pg";
import { dbSslFromEnv } from "./ssl";

let pool: pg.Pool | undefined;

/** Pool único por processo. Lança erro claro se DATABASE_URL não estiver configurada. */
export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL não configurada");
    pool = new pg.Pool({
      connectionString: url,
      ssl: dbSslFromEnv(process.env),
      max: Number(process.env.DB_POOL_MAX ?? 5),
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000, // nenhuma query trava o worker indefinidamente (§61)
    });
    pool.on("error", (err) => console.error("[db] erro em conexão ociosa:", err.message));
  }
  return pool;
}
