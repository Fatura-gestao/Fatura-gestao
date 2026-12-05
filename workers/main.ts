import { pipelineDepsFromEnv } from "@/lib/config/runtime";
import { createHash, createPublicKey } from "node:crypto";
import { runWorker } from "./worker";

const ac = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { console.log(`[worker] ${sig}: terminando jobs em andamento…`); ac.abort(); });

const deps = pipelineDepsFromEnv();
console.log(`[worker] ${deps.workerId} iniciado (storage=${deps.storage.name}, email=${deps.email.name})`);
// Impressão digital da chave PÚBLICA derivada da RSA_PRIVATE_KEY (pública: não revela nada) — compare com a do painel (VITE_PASSWORD_PUBLIC_KEY)
try {
  const pem = process.env.RSA_PRIVATE_KEY?.trim().replace(/\\n/g, "\n");
  if (pem) {
    const der = createPublicKey(pem).export({ type: "spki", format: "der" });
    console.log(`[worker] RSA: impressão da chave pública = ${createHash("sha256").update(der).digest("hex").slice(0, 16)}`);
  } else console.log("[worker] RSA_PRIVATE_KEY não configurada");
} catch { console.log("[worker] RSA_PRIVATE_KEY inválida (não é uma chave privada PEM legível)"); }
// --once (ou WORKER_ONCE=true): processa o que houver na fila e SAI — modo do GitHub Actions / execução sob demanda
const once = process.argv.includes("--once") || process.env.WORKER_ONCE === "true";
runWorker(deps, { concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2), pollMs: Number(process.env.WORKER_POLL_MS ?? 5000), exitWhenIdle: once, signal: ac.signal })
  .then((r) => { console.log(`[worker] encerrado (${r.processed} job(s))`); process.exit(0); })
  .catch((e) => { console.error("[worker] erro fatal:", e); process.exit(1); });
