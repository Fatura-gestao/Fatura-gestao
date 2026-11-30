/**
 * Scheduler (§32): a cada "tick" decide quais clientes/competências devem entrar na fila AGORA.
 * Regra (config por cliente): janela de envio + offset de mês + fins de semana/feriados (§3, §33).
 * Confirmada pelo usuário: coleta dia 02 → traz o mês anterior inteiro (02/12/2026 → 01/11 a 30/11).
 * Rode a cada hora (ou a cada 15 min): só enfileira quando já passou do horário do cliente (`process_time`).
 *   npm run scheduler     |     GET /api/cron/tick (protegido por CRON_SECRET)
 */
import type { Pool } from "pg";
import { collectionPeriod, competenciesDueOn, competencyRuleSchema } from "@/lib/dates/competency-rule";
import { formatCompetency, todayInTimezone } from "@/lib/dates/calendar";
import { holidaySet } from "@/lib/dates/holidays";
import { DuplicateActiveExecutionError, enqueueExecution } from "@/lib/queue/jobs";

export type TickResult = {
  enqueued: { clientId: string; competency: string; executionCode: string }[];
  skipped: { clientId: string; reason: string }[];
};

const localHM = (now: Date, tz: string) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return p; // "HH:MM"
};

export async function runSchedulerTick(pool: Pool, now: Date = new Date()): Promise<TickResult> {
  const out: TickResult = { enqueued: [], skipped: [] };
  const { rows: clients } = await pool.query(
    `select c.id, s.* from clients c join client_settings s on s.client_id = c.id
      where c.active and exists (select 1 from client_credentials cr where cr.client_id = c.id)`);
  const extra = (await pool.query("select to_char(date,'YYYY-MM-DD') d from holidays")).rows.map((r) => r.d as string);

  for (const r of clients) {
    const skip = (reason: string) => out.skipped.push({ clientId: r.id, reason });
    if (r.send_month_offset === null) { skip("Regra de envio não definida (send_month_offset)"); continue; }
    const rule = competencyRuleSchema.parse({
      collectionDayStart: r.collection_day_start, collectionDayEnd: r.collection_day_end, sendDayStart: r.send_day_start, sendDayEnd: r.send_day_end,
      sendMonthOffset: r.send_month_offset, processWeekends: r.process_weekends, processHolidays: r.process_holidays, nonBusinessPolicy: r.non_business_policy,
    });
    const today = todayInTimezone(now, r.timezone);
    if (localHM(now, r.timezone) < String(r.process_time).slice(0, 5)) { skip("Ainda não chegou o horário de processamento"); continue; }
    const y = Number(today.slice(0, 4));
    const due = competenciesDueOn(rule, today, holidaySet([y - 1, y, y + 1], extra));
    if (due.length === 0) { skip("Hoje não é dia de envio"); continue; }

    for (const comp of due) {
      const { rows } = await pool.query(
        `select co.status,
                exists (select 1 from executions e join jobs j on j.execution_id = e.id
                         where e.competency_id = co.id and e.trigger = 'scheduled' and j.scheduled_at > $4::timestamptz - interval '20 hours') as recent
           from competencies co where co.client_id=$1 and co.year=$2 and co.month=$3`, [r.id, comp.year, comp.month, now]);
      if (rows[0]?.status === "SENT") { skip(`${formatCompetency(comp)} já enviada`); continue; }
      if (rows[0]?.recent) { skip(`${formatCompetency(comp)} já agendada hoje`); continue; }
      const period = collectionPeriod(rule, comp);
      try {
        const e = await enqueueExecution(pool, { clientId: r.id, year: comp.year, month: comp.month, periodStart: period.start, periodEnd: period.end, trigger: "scheduled", scheduledAt: now });
        out.enqueued.push({ clientId: r.id, competency: formatCompetency(comp), executionCode: e.code });
      } catch (err) {
        if (err instanceof DuplicateActiveExecutionError) skip(`${formatCompetency(comp)} já em andamento`);
        else throw err;
      }
    }
  }
  return out;
}
