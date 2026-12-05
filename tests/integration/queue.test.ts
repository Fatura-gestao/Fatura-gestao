import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createTestDb, enqueue, insertClient } from "./helpers/db";

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: pg.Pool;
beforeAll(async () => { db = await createTestDb(); pool = db.pool; });
afterAll(async () => { await db.drop(); });

const claim = async (worker: string, lease = 300) =>
  (await pool.query("select * from claim_next_job($1, $2)", [worker, lease])).rows[0] as { id: string; client_id: string; attempts: number; status: string } | undefined;

describe("claim_next_job", () => {
  it("fila vazia ⇒ nenhuma linha", async () => {
    expect(await claim("w1")).toBeUndefined();
  });

  it("20 workers simultâneos, 5 clientes ⇒ no máximo 1 job RUNNING por cliente e nenhum job reivindicado 2×", async () => {
    const clients = await Promise.all(Array.from({ length: 5 }, () => insertClient(pool)));
    // 3 competências por cliente = 15 jobs; só 5 podem rodar ao mesmo tempo (um por cliente)
    for (const c of clients) for (const m of [1, 2, 3]) await enqueue(pool, c, 2026, m);

    const got = (await Promise.all(Array.from({ length: 20 }, (_, i) => claim(`w${i}`)))).filter(Boolean) as { id: string; client_id: string }[];
    expect(new Set(got.map((j) => j.id)).size).toBe(got.length); // sem job repetido
    expect(new Set(got.map((j) => j.client_id)).size).toBe(got.length); // um por cliente
    expect(got.length).toBeLessThanOrEqual(5);
    expect(got.length).toBeGreaterThan(0);

    const { rows } = await pool.query(
      "select client_id, count(*)::int n from jobs where status='RUNNING' group by client_id having count(*) > 1");
    expect(rows).toEqual([]);
  });

  it("cliente ocupado libera o próximo job só depois que o atual termina", async () => {
    const c = await insertClient(pool);
    await enqueue(pool, c, 2025, 1);
    await enqueue(pool, c, 2025, 2);
    const a = await claim("wa");
    expect(a?.client_id).toBe(c);
    expect(await claim("wb")).toBeUndefined();
    await pool.query("update jobs set status='SUCCESS', finished_at=now() where id=$1", [a!.id]);
    const b = await claim("wb");
    expect(b?.client_id).toBe(c);
    expect(b!.id).not.toBe(a!.id);
  });

  it("respeita scheduled_at (backoff): job no futuro não é entregue", async () => {
    const c = await insertClient(pool);
    await enqueue(pool, c, 2024, 1, { scheduledAt: new Date(Date.now() + 3_600_000) });
    expect(await claim("w")).toBeUndefined();
  });

  it("job com cancel_requested não é entregue", async () => {
    const c = await insertClient(pool);
    const e = (await enqueue(pool, c, 2023, 1)).rows[0];
    await pool.query("update jobs set cancel_requested=true where execution_id=$1", [e.id]);
    expect(await claim("w")).toBeUndefined();
  });
});

describe("lease / worker morto (§61)", () => {
  it("lease vencido volta para a fila e outro worker retoma; attempts conta", async () => {
    const c = await insertClient(pool);
    await enqueue(pool, c, 2022, 1);
    const first = await claim("morto", 1);
    expect(first?.attempts).toBe(1);
    await pool.query("update jobs set lease_expires_at = now() - interval '1 second' where id=$1", [first!.id]);
    const second = await claim("vivo");
    expect(second?.id).toBe(first!.id);
    expect(second?.attempts).toBe(2);
    const { rows } = await pool.query("select attempt, status, worker_id from job_attempts where job_id=$1 order by attempt", [first!.id]);
    expect(rows).toEqual([
      { attempt: 1, status: "LEASE_EXPIRED", worker_id: "morto" },
      { attempt: 2, status: "RUNNING", worker_id: "vivo" },
    ]);
  });

  it("sem tentativas sobrando, lease vencido ⇒ FAILED (não loop infinito)", async () => {
    const c = await insertClient(pool);
    const e = (await enqueue(pool, c, 2021, 1)).rows[0];
    await pool.query("update jobs set max_attempts=1 where execution_id=$1", [e.id]);
    const j = await claim("w", 1);
    await pool.query("update jobs set lease_expires_at = now() - interval '1 second' where id=$1", [j!.id]);
    expect(await claim("w2")).toBeUndefined();
    const { rows } = await pool.query("select status from jobs where id=$1", [j!.id]);
    expect(rows[0].status).toBe("FAILED");
  });

  it("heartbeat renova o lease só para o dono", async () => {
    const c = await insertClient(pool);
    await enqueue(pool, c, 2020, 1);
    const j = await claim("dono", 5);
    const hb = (w: string) => pool.query("select heartbeat_job($1,$2,600) ok", [j!.id, w]).then((r) => r.rows[0].ok);
    expect(await hb("dono")).toBe(true);
    expect(await hb("intruso")).toBe(false);
  });
});

describe("reap_stuck_jobs (job preso após worker morrer)", () => {
  it("lease vencido + cancelamento pedido: a execução é cancelada e libera nova coleta; sem cancelamento volta para a fila", async () => {
    const c = await insertClient(pool);
    const { rows: [ex] } = await enqueue(pool, c, 2026, 7);
    const job = (await claim("w-morto", 1))!;
    expect(job.status).toBe("RUNNING");
    await pool.query("update jobs set cancel_requested=true, lease_expires_at=now() - interval '1 minute' where id=$1", [job.id]);
    expect((await pool.query("select reap_stuck_jobs() n")).rows[0].n).toBeGreaterThan(0);
    expect((await pool.query("select status from jobs where id=$1", [job.id])).rows[0].status).toBe("CANCELLED");
    expect((await pool.query("select status from executions where id=$1", [ex.id])).rows[0].status).toBe("CANCELLED");
    await expect(enqueue(pool, c, 2026, 7)).resolves.toBeDefined(); // não é mais "execução em andamento"

    const { rows: [ex2] } = await enqueue(pool, c, 2026, 8);
    const j2 = (await claim("w-morto-2", 1))!;
    await pool.query("update jobs set lease_expires_at=now() - interval '1 minute' where id=$1", [j2.id]);
    await pool.query("select reap_stuck_jobs()");
    expect((await pool.query("select status from jobs where id=$1", [j2.id])).rows[0].status).toBe("RETRY");
    expect((await pool.query("select status from executions where id=$1", [ex2.id])).rows[0].status).not.toBe("CANCELLED");
  });
});
