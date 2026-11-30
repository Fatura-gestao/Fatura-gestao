/** Verificação de saúde (§60): banco, fila, storage e e-mail. `npm run health` — sai com código ≠ 0 se algo falhar. */
import { getPool } from "../lib/database/pool";
import { emailFromEnv, storageFromEnv } from "../lib/config/runtime";

const results: Record<string, string> = {};
const check = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); results[name] = "OK"; } catch (e) { results[name] = `ERRO: ${(e as Error).message.split("\n")[0]}`; }
};
await check("database", async () => { await getPool().query("select 1"); });
await check("queue", async () => {
  const { rows } = await getPool().query("select to_regproc('claim_next_job') is not null as ok");
  if (!rows[0].ok) throw new Error("função claim_next_job ausente (rode npm run db:migrate)");
});
await check("storage", async () => { await storageFromEnv().ping(); });
await check("email", async () => { await emailFromEnv().provider.ping(); });
console.log(JSON.stringify(results, null, 2));
await getPool().end();
process.exit(Object.values(results).every((v) => v === "OK") ? 0 : 1);
