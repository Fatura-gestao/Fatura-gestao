import { pipelineDepsFromEnv } from "@/lib/config/runtime";
import { runWorker } from "./worker";

const ac = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { console.log(`[worker] ${sig}: terminando jobs em andamento…`); ac.abort(); });

const deps = pipelineDepsFromEnv();
console.log(`[worker] ${deps.workerId} iniciado (storage=${deps.storage.name}, email=${deps.email.name})`);
// --once (ou WORKER_ONCE=true): processa o que houver na fila e SAI — modo do GitHub Actions / execução sob demanda
const once = process.argv.includes("--once") || process.env.WORKER_ONCE === "true";
runWorker(deps, { concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2), pollMs: Number(process.env.WORKER_POLL_MS ?? 5000), exitWhenIdle: once, signal: ac.signal })
  .then((r) => { console.log(`[worker] encerrado (${r.processed} job(s))`); process.exit(0); })
  .catch((e) => { console.error("[worker] erro fatal:", e); process.exit(1); });
