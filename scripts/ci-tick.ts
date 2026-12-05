/**
 * "Tick" do workflow agendado: (1) aplica migrations, (2) roda o scheduler (enfileira o que é do dia),
 * (3) informa quantos jobs estão esperando. O passo seguinte do workflow só instala o Chromium e roda o worker
 * se houver trabalho — assim 99% das execuções custam ~1 minuto (importante para o limite de minutos grátis).
 * A consulta ao banco a cada tick também evita que o projeto Supabase gratuito seja pausado por inatividade.
 */
import { appendFileSync } from "node:fs";
import { getPool } from "../lib/database/pool";
import { runSchedulerTick } from "../jobs/scheduler";
import { migrate } from "./migrate";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL não configurada"); process.exit(1); }

await migrate(url, (m) => console.log(`[migrate] ${m}`));
const pool = getPool();
const reaped = (await pool.query("select reap_stuck_jobs() n")).rows[0].n as number;
if (reaped > 0) console.log(`[tick] ${reaped} item(ns) preso(s) resolvido(s) (lease vencido / cancelamento pendente)`);
const tick = await runSchedulerTick(pool);
for (const e of tick.enqueued) console.log(`[scheduler] enfileirada: cliente ${e.clientId} competência ${e.competency} (${e.executionCode})`);
const { rows } = await pool.query(
  "select count(*)::int n from jobs where type in ('COLLECT','TEST_ACCESS') and status in ('PENDING','RETRY') and scheduled_at <= now() + interval '5 minutes'");
const pending: number = rows[0].n;
console.log(`[tick] enfileirados agora: ${tick.enqueued.length} | pendentes: ${pending}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${pending}\n`);
await pool.end();
