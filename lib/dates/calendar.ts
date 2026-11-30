/**
 * Calendário puro em datas ISO "YYYY-MM-DD" (sem fuso, sem Date local).
 * Toda aritmética usa UTC apenas como calculadora de calendário.
 */

export type YearMonth = { year: number; month: number }; // month: 1..12

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Último dia do mês (28/29/30/31). month: 1..12. */
export function getLastDayOfMonth(year: number, month: number): number {
  assertYearMonth(year, month);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function assertYearMonth(year: number, month: number): void {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    throw new RangeError(`Ano inválido: ${year}`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Mês inválido: ${month}`);
  }
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

export function toISO(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Valida estritamente (rejeita 2025-02-30, 2025-13-01, etc.). */
export function parseISO(iso: string): { year: number; month: number; day: number } {
  const m = ISO_RE.exec(iso);
  if (!m) throw new RangeError(`Data inválida (esperado YYYY-MM-DD): ${iso}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  assertYearMonth(year, month);
  if (day < 1 || day > getLastDayOfMonth(year, month)) {
    throw new RangeError(`Data inexistente: ${iso}`);
  }
  return { year, month, day };
}

export function addDays(iso: string, n: number): string {
  const { year, month, day } = parseISO(iso);
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return toISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** 0 = domingo … 6 = sábado. */
export function dayOfWeek(iso: string): number {
  const { year, month, day } = parseISO(iso);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function isWeekend(iso: string): boolean {
  const d = dayOfWeek(iso);
  return d === 0 || d === 6;
}

export function addMonths(ym: YearMonth, n: number): YearMonth {
  assertYearMonth(ym.year, ym.month);
  const total = ym.year * 12 + (ym.month - 1) + n;
  return { year: Math.floor(total / 12), month: (((total % 12) + 12) % 12) + 1 };
}

export function compareYearMonth(a: YearMonth, b: YearMonth): number {
  return a.year * 12 + a.month - (b.year * 12 + b.month);
}

/** Data de "hoje" no fuso informado (ex.: America/Sao_Paulo) como YYYY-MM-DD. */
export function todayInTimezone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  // en-CA => YYYY-MM-DD
  parseISO(parts);
  return parts;
}

/** Formata competência como "MM/YYYY". */
export function formatCompetency(ym: YearMonth): string {
  assertYearMonth(ym.year, ym.month);
  return `${pad(ym.month)}/${ym.year}`;
}

/** ISO → "dd/mm/yyyy" (formato dos campos da tela). */
export function toBR(iso: string): string {
  const { year, month, day } = parseISO(iso);
  return `${pad(day)}/${pad(month)}/${pad(year, 4)}`;
}

/**
 * Lê o valor de um campo de data ("dd/mm/yyyy", "d/m/yyyy" ou "yyyy-mm-dd") como ISO.
 * Devolve null para valores truncados/corrompidos ("31/10/202", "3/11/0202") — usado para
 * conferir o que ficou no campo antes de clicar em "Buscar Arquivos".
 */
export function parseDateInput(value: string): string | null {
  const v = value.trim();
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v))) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  try {
    if (d < 1 || d > getLastDayOfMonth(y, m)) return null;
    return toISO(y, m, d);
  } catch {
    return null; // ano fora de 1900..2200, mês inválido…
  }
}
