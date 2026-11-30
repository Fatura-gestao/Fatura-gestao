import { describe, expect, it } from "vitest";
import { easterSunday, holidaySet, nationalHolidays } from "@/lib/dates/holidays";
import { collectionPeriod, competenciesDueOn, competencyRuleSchema, sendRunDates } from "@/lib/dates/competency-rule";

describe("feriados nacionais", () => {
  it("Páscoa", () => {
    expect(easterSunday(2024)).toBe("2024-03-31");
    expect(easterSunday(2025)).toBe("2025-04-20");
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
  });
  it("Sexta-feira Santa e fixos", () => {
    const h = nationalHolidays(2026);
    expect(h.get("2026-04-03")).toBe("Sexta-feira Santa");
    expect(h.get("2026-11-02")).toBe("Finados");
    expect(h.get("2026-11-20")).toBe("Consciência Negra");
    expect(h.size).toBe(10);
  });
  it("Consciência Negra só vale como nacional a partir de 2024", () => {
    expect(nationalHolidays(2023).has("2023-11-20")).toBe(false);
    expect(nationalHolidays(2024).has("2024-11-20")).toBe(true);
  });
  it("holidaySet mescla extras da tabela", () => {
    const s = holidaySet([2026], ["2026-12-08"]);
    expect(s.has("2026-12-08") && s.has("2026-12-25")).toBe(true);
  });
});

/** Regra informada pelo usuário: coleta dia 02, mês anterior inteiro. */
const userRule = competencyRuleSchema.parse({ sendDayStart: 2, sendDayEnd: 2, sendMonthOffset: 1 });
const hol = holidaySet([2026, 2027, 2028]);

describe("regra do usuário: coleta dia 02 → traz o mês anterior inteiro", () => {
  it("02/12/2026 ⇒ competência 11/2026, período 01/11 a 30/11/2026", () => {
    const due = competenciesDueOn(userRule, "2026-12-02", hol);
    expect(due).toEqual([{ year: 2026, month: 11 }]);
    expect(collectionPeriod(userRule, due[0]!)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
  });
  it("outros dias do mês não disparam", () => {
    for (const d of ["2026-12-01", "2026-12-03", "2026-12-15", "2026-12-31"]) expect(competenciesDueOn(userRule, d, hol)).toEqual([]);
  });
  it("02/01 ⇒ dezembro do ano anterior (31 dias); 02/03 ⇒ fevereiro 28 ou 29 conforme o ano", () => {
    expect(collectionPeriod(userRule, competenciesDueOn(userRule, "2027-01-04", hol)[0]!)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(collectionPeriod(userRule, competenciesDueOn(userRule, "2027-03-02", hol)[0]!).end).toBe("2027-02-28");
    expect(collectionPeriod(userRule, competenciesDueOn(userRule, "2028-03-02", hol)[0]!).end).toBe("2028-02-29");
  });
  it("dia 02 em fim de semana/feriado desloca para o próximo dia útil (padrão)", () => {
    // 02/01/2027 = sábado → segunda 04/01
    expect(sendRunDates(userRule, { year: 2026, month: 12 }, hol)).toEqual(["2027-01-04"]);
    // 02/11/2026 = segunda e é Finados (feriado nacional) → terça 03/11
    expect(sendRunDates(userRule, { year: 2026, month: 10 }, hol)).toEqual(["2026-11-03"]);
    expect(competenciesDueOn(userRule, "2026-11-02", hol)).toEqual([]);
    expect(competenciesDueOn(userRule, "2026-11-03", hol)).toEqual([{ year: 2026, month: 10 }]);
  });
  it("processHolidays=true roda mesmo em feriado (dia 02/11)", () => {
    const r = competencyRuleSchema.parse({ sendDayStart: 2, sendDayEnd: 2, sendMonthOffset: 1, processHolidays: true });
    expect(competenciesDueOn(r, "2026-11-02", hol)).toEqual([{ year: 2026, month: 10 }]);
  });
});
