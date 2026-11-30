import { addDays, toISO } from "./calendar";

/** Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano). */
export function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toISO(year, month, day);
}

/**
 * Feriados NACIONAIS: Confraternização, Sexta-feira Santa, Tiradentes, Trabalho, Independência,
 * N. Sra. Aparecida, Finados, República, Consciência Negra (nacional desde 2024) e Natal.
 * Carnaval/Corpus Christi são "ponto facultativo" e ficam de fora — use a tabela `holidays`
 * para feriados estaduais/municipais ou facultativos.
 */
export function nationalHolidays(year: number): Map<string, string> {
  const h = new Map<string, string>([
    [toISO(year, 1, 1), "Confraternização Universal"],
    [addDays(easterSunday(year), -2), "Sexta-feira Santa"],
    [toISO(year, 4, 21), "Tiradentes"],
    [toISO(year, 5, 1), "Dia do Trabalho"],
    [toISO(year, 9, 7), "Independência"],
    [toISO(year, 10, 12), "Nossa Senhora Aparecida"],
    [toISO(year, 11, 2), "Finados"],
    [toISO(year, 11, 15), "Proclamação da República"],
    [toISO(year, 12, 25), "Natal"],
  ]);
  if (year >= 2024) h.set(toISO(year, 11, 20), "Consciência Negra");
  return h;
}

/** Conjunto de feriados (nacionais + extras da tabela) cobrindo os anos pedidos. */
export function holidaySet(years: readonly number[], extra: Iterable<string> = []): Set<string> {
  const out = new Set<string>(extra);
  for (const y of years) for (const d of nationalHolidays(y).keys()) out.add(d);
  return out;
}
