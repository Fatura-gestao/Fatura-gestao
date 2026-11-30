import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getPool } from "@/lib/database/pool";
import { runSchedulerTick } from "@/jobs/scheduler";

export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // sem segredo configurado ⇒ endpoint fechado
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Chamado pelo cron externo (Vercel Cron / GitHub Actions / cron-job.org) com `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const r = await runSchedulerTick(getPool());
  return NextResponse.json({ enqueued: r.enqueued.length, skipped: r.skipped.length });
}
