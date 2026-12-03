/**
 * Passo barato do workflow (sem navegador): manda os e-mails pedidos no painel ("Enviar" / "Enviar todos").
 * Roda dentro do job "tick": não precisa instalar o Chromium, então um pedido de envio sai em ~1–2 minutos
 * (no máximo no próximo ciclo do agendador).
 */
import { getPool } from "../lib/database/pool";
import { pipelineDepsFromEnv } from "../lib/config/runtime";
import { runWorker } from "../workers/worker";

const pool = getPool();
const { rows } = await pool.query("select count(*)::int n from jobs where type = 'SEND_EMAIL' and status in ('PENDING','RETRY') and scheduled_at <= now() + interval '5 minutes'");
if (rows[0].n === 0) { console.log("[envio] nenhum envio pedido no painel"); await pool.end(); process.exit(0); }
console.log(`[envio] ${rows[0].n} envio(s) pedido(s) no painel`);
const deps = pipelineDepsFromEnv();
const r = await runWorker(deps, { concurrency: 2, pollMs: 2000, exitWhenIdle: true, types: ["SEND_EMAIL"] });
console.log(`[envio] processados: ${r.processed}`);
await pool.end();
