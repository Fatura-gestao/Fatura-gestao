import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { runSchedulerTick } from "@/jobs/scheduler";
import { createTestDb, insertClient } from "./helpers/db";

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: pg.Pool;
beforeAll(async () => { db = await createTestDb(); pool = db.pool; });
afterAll(async () => { await db.drop(); });

const at = (iso: string) => new Date(iso);
// America/Sao_Paulo = UTC-3 (sem horário de verão desde 2019): 02:00 local = 05:00Z

describe("scheduler: coleta dia 02 → mês anterior inteiro (regra do usuário)", () => {
  it("02/12/2026 às 02:00 ⇒ enfileira 11/2026 com período 01/11 a 30/11/2026", async () => {
    const c = await insertClient(pool, { credentials: true });
    const r = await runSchedulerTick(pool, at("2026-12-02T05:00:00Z"));
    expect(r.enqueued.filter((e) => e.clientId === c)).toEqual([{ clientId: c, competency: "11/2026", executionCode: expect.stringMatching(/^EXEC-/) }]);
    const e = (await pool.query("select to_char(period_start,'YYYY-MM-DD') s, to_char(period_end,'YYYY-MM-DD') e, trigger, status from executions where client_id=$1", [c])).rows;
    expect(e).toEqual([{ s: "2026-11-01", e: "2026-11-30", trigger: "scheduled", status: "PENDING" }]);
    // rodar de novo no mesmo dia não duplica
    const again = await runSchedulerTick(pool, at("2026-12-02T09:00:00Z"));
    expect(again.enqueued.filter((x) => x.clientId === c)).toEqual([]);
    expect(again.skipped.find((s) => s.clientId === c)?.reason).toMatch(/já agendada/);
  });

  it("antes do horário de processamento (01:59 local) e fora do dia 02 não enfileira", async () => {
    const c = await insertClient(pool, { credentials: true });
    const early = await runSchedulerTick(pool, at("2027-02-02T04:59:00Z"));
    expect(early.skipped.find((s) => s.clientId === c)?.reason).toMatch(/horário/);
    const other = await runSchedulerTick(pool, at("2027-02-03T10:00:00Z"));
    expect(other.skipped.find((s) => s.clientId === c)?.reason).toMatch(/não é dia/);
    expect((await pool.query("select count(*)::int n from executions where client_id=$1", [c])).rows[0].n).toBe(0);
  });

  it("dia 02/11 é Finados (feriado): desloca para 03/11 e coleta outubro (31 dias)", async () => {
    const c = await insertClient(pool, { credentials: true });
    expect((await runSchedulerTick(pool, at("2027-11-02T10:00:00Z"))).enqueued.filter((e) => e.clientId === c)).toEqual([]);
    const r = await runSchedulerTick(pool, at("2027-11-03T10:00:00Z"));
    expect(r.enqueued.find((e) => e.clientId === c)?.competency).toBe("10/2027");
    const p = (await pool.query("select to_char(period_end,'YYYY-MM-DD') e from executions where client_id=$1", [c])).rows[0];
    expect(p.e).toBe("2027-10-31");
  });

  it("fevereiro: 02/03/2028 (bissexto) traz até o dia 29", async () => {
    const c = await insertClient(pool, { credentials: true });
    await runSchedulerTick(pool, at("2028-03-02T10:00:00Z"));
    const p = (await pool.query("select to_char(period_end,'YYYY-MM-DD') e from executions where client_id=$1", [c])).rows[0];
    expect(p.e).toBe("2028-02-29");
  });

  it("cliente inativo, sem regra de envio ou já enviado: não enfileira", async () => {
    const inactive = await insertClient(pool);
    await pool.query("update clients set active=false where id=$1", [inactive]);
    const noRule = await insertClient(pool);
    await pool.query("update client_settings set send_month_offset=null where client_id=$1", [noRule]);
    const done = await insertClient(pool);
    await pool.query("insert into client_credentials (client_id, username, encrypted_password) values ($1,'u','v1:a:b:c'), ($2,'u','v1:a:b:c'), ($3,'u','v1:a:b:c')", [inactive, noRule, done]);
    await pool.query("insert into competencies (client_id, year, month, status) values ($1, 2029, 5, 'SENT')", [done]);
    const r = await runSchedulerTick(pool, at("2029-06-04T10:00:00Z")); // 02/06/2029 é sábado → 04/06 segunda
    const ids = r.enqueued.map((e) => e.clientId);
    expect(ids).not.toContain(inactive);
    expect(ids).not.toContain(noRule);
    expect(ids).not.toContain(done);
    expect(r.skipped.find((s) => s.clientId === noRule)?.reason).toMatch(/não definida/);
    expect(r.skipped.find((s) => s.clientId === done)?.reason).toMatch(/já enviada/);
  });
});
