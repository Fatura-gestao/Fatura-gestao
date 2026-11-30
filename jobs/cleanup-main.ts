import { storageFromEnv } from "@/lib/config/runtime";
import { getPool } from "@/lib/database/pool";
import { runCleanup } from "./cleanup";

runCleanup(getPool(), storageFromEnv()).then(
  (r) => { console.log("[cleanup]", r); process.exit(0); },
  (e) => { console.error("[cleanup] erro:", e); process.exit(1); },
);
