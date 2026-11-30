import { getPool } from "@/lib/database/pool";
import { runSchedulerTick } from "./scheduler";

runSchedulerTick(getPool()).then(
  (r) => { console.log(`[scheduler] ${r.enqueued.length} enfileirada(s)`, r.enqueued, `| ${r.skipped.length} ignorada(s)`); process.exit(0); },
  (e) => { console.error("[scheduler] erro:", e); process.exit(1); },
);
