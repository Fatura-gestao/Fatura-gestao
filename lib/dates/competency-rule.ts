import { z } from "zod";
import {
  type YearMonth,
  addDays,
  addMonths,
  getLastDayOfMonth,
  isWeekend,
  toISO,
  parseISO,
} from "./calendar";

/**
 * Regra de competência / coleta / janela de envio — 100% configurável (briefing §3).
 *
 * `sendMonthOffset` NÃO tem valor padrão de propósito: o briefing deixa em aberto se
 * XMLs de outubro são enviados em outubro, novembro ou setembro. Enquanto for null,
 * o agendamento automático fica desligado para o cliente (execução manual segue valendo).
 */
export const competencyRuleSchema = z
  .object({
    /** Primeiro dia da coleta dentro do mês da competência. */
    collectionDayStart: z.number().int().min(1).max(31).default(1),
    /** Último dia da coleta; null = último dia do mês (28/29/30/31 automático). */
    collectionDayEnd: z.number().int().min(1).max(31).nullable().default(null),
    sendDayStart: z.number().int().min(1).max(31),
    sendDayEnd: z.number().int().min(1).max(31),
    /** Mês do envio = mês da competência + offset. 0 mesmo mês, 1 seguinte, -1 anterior. */
    sendMonthOffset: z.number().int().min(-24).max(24).nullable(),
    processWeekends: z.boolean().default(false),
    processHolidays: z.boolean().default(false),
    /** O que fazer com um dia de envio que cai em dia não permitido. */
    nonBusinessPolicy: z.enum(["skip", "next_business_day"]).default("next_business_day"),
  })
  .superRefine((r, ctx) => {
    if (r.sendDayStart > r.sendDayEnd) {
      ctx.addIssue({ code: "custom", message: "sendDayStart deve ser <= sendDayEnd", path: ["sendDayStart"] });
    }
    if (r.collectionDayEnd !== null && r.collectionDayStart > r.collectionDayEnd) {
      ctx.addIssue({ code: "custom", message: "collectionDayStart deve ser <= collectionDayEnd", path: ["collectionDayStart"] });
    }
  });

export type CompetencyRule = z.infer<typeof competencyRuleSchema>;
export type CompetencyRuleInput = z.input<typeof competencyRuleSchema>;

export type DateRange = { start: string; end: string };

/** Período de coleta (datas reais), com dias ajustados ao tamanho do mês. */
export function collectionPeriod(rule: CompetencyRule, comp: YearMonth): DateRange {
  const last = getLastDayOfMonth(comp.year, comp.month);
  const startDay = Math.min(rule.collectionDayStart, last);
  const endDay = rule.collectionDayEnd === null ? last : Math.min(rule.collectionDayEnd, last);
  return {
    start: toISO(comp.year, comp.month, startDay),
    end: toISO(comp.year, comp.month, Math.max(startDay, endDay)),
  };
}

/** Todas as datas do período de coleta (para sistemas que exigem um dia por vez). */
export function collectionDays(rule: CompetencyRule, comp: YearMonth): string[] {
  const { start, end } = collectionPeriod(rule, comp);
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Mês em que a janela de envio ocorre, ou null se a regra ainda não foi definida. */
export function sendMonth(rule: CompetencyRule, comp: YearMonth): YearMonth | null {
  return rule.sendMonthOffset === null ? null : addMonths(comp, rule.sendMonthOffset);
}

/** Janela de envio bruta (antes de fins de semana/feriados); null se offset indefinido. */
export function sendWindow(rule: CompetencyRule, comp: YearMonth): DateRange | null {
  const sm = sendMonth(rule, comp);
  if (!sm) return null;
  const last = getLastDayOfMonth(sm.year, sm.month);
  const startDay = Math.min(rule.sendDayStart, last);
  const endDay = Math.min(rule.sendDayEnd, last);
  return { start: toISO(sm.year, sm.month, startDay), end: toISO(sm.year, sm.month, Math.max(startDay, endDay)) };
}

export type HolidaySet = ReadonlySet<string>; // ISO dates

/** Dia permitido para rodar segundo as flags de fim de semana/feriado. */
export function isAllowedDay(rule: CompetencyRule, iso: string, holidays: HolidaySet): boolean {
  if (!rule.processWeekends && isWeekend(iso)) return false;
  if (!rule.processHolidays && holidays.has(iso)) return false;
  return true;
}

const MAX_SHIFT_DAYS = 14;

/**
 * Datas em que o scheduler deve tentar rodar esta competência.
 * Dia não permitido: `skip` descarta; `next_business_day` desloca para o próximo dia permitido
 * (pode ultrapassar o fim da janela — é o comportamento pedido em §33).
 */
export function sendRunDates(rule: CompetencyRule, comp: YearMonth, holidays: HolidaySet): string[] {
  const win = sendWindow(rule, comp);
  if (!win) return [];
  const out = new Set<string>();
  for (let d = win.start; d <= win.end; d = addDays(d, 1)) {
    if (isAllowedDay(rule, d, holidays)) {
      out.add(d);
      continue;
    }
    if (rule.nonBusinessPolicy === "next_business_day") {
      let n = addDays(d, 1);
      for (let i = 0; i < MAX_SHIFT_DAYS && !isAllowedDay(rule, n, holidays); i++) n = addDays(n, 1);
      out.add(n);
    }
  }
  return [...out].sort();
}

/**
 * Quais competências devem ser processadas em `today`? (normalmente 0 ou 1.)
 * Considera também a competência do mês anterior ao candidato, pois um deslocamento
 * para o próximo dia útil pode empurrar a execução para o mês seguinte.
 */
export function competenciesDueOn(rule: CompetencyRule, today: string, holidays: HolidaySet): YearMonth[] {
  if (rule.sendMonthOffset === null) return [];
  const t = parseISO(today);
  const base = addMonths({ year: t.year, month: t.month }, -rule.sendMonthOffset);
  const candidates = [base, addMonths(base, -1)];
  return candidates.filter((c) => sendRunDates(rule, c, holidays).includes(today));
}
