import { describe, expect, it } from "vitest";
import {
  collectionDays, collectionPeriod, competenciesDueOn, competencyRuleSchema, sendRunDates, sendWindow,
} from "@/lib/dates/competency-rule";

const rule = (over: Record<string, unknown> = {}) =>
  competencyRuleSchema.parse({ sendDayStart: 2, sendDayEnd: 5, sendMonthOffset: 1, ...over });
const none = new Set<string>();

describe("schema", () => {
  it("não inventa o mês de envio: offset é obrigatório (pode ser null, nunca default)", () => {
    expect(() => competencyRuleSchema.parse({ sendDayStart: 2, sendDayEnd: 5 })).toThrow();
    expect(rule({ sendMonthOffset: null }).sendMonthOffset).toBeNull();
  });
  it("valida limites", () => {
    expect(() => rule({ sendDayStart: 6 })).toThrow();
    expect(() => rule({ collectionDayStart: 10, collectionDayEnd: 5 })).toThrow();
  });
});

describe("período de coleta", () => {
  it("padrão = mês inteiro, 28/29/30/31 automático", () => {
    expect(collectionPeriod(rule(), { year: 2026, month: 10 })).toEqual({ start: "2026-10-01", end: "2026-10-31" });
    expect(collectionPeriod(rule(), { year: 2024, month: 2 }).end).toBe("2024-02-29");
    expect(collectionPeriod(rule(), { year: 2025, month: 2 }).end).toBe("2025-02-28");
    expect(collectionPeriod(rule(), { year: 2026, month: 4 }).end).toBe("2026-04-30");
  });
  it("collectionDays gera exatamente o nº de dias do mês", () => {
    expect(collectionDays(rule(), { year: 2024, month: 2 })).toHaveLength(29);
    expect(collectionDays(rule(), { year: 2025, month: 2 })).toHaveLength(28);
    expect(collectionDays(rule(), { year: 2026, month: 5 })).toHaveLength(31);
    expect(collectionDays(rule(), { year: 2026, month: 6 })).toHaveLength(30);
  });
  it("dia final configurado acima do mês é ajustado (31 em fevereiro)", () => {
    expect(collectionPeriod(rule({ collectionDayEnd: 31 }), { year: 2025, month: 2 }).end).toBe("2025-02-28");
  });
  it("janela parcial", () => {
    expect(collectionPeriod(rule({ collectionDayStart: 5, collectionDayEnd: 20 }), { year: 2026, month: 10 }))
      .toEqual({ start: "2026-10-05", end: "2026-10-20" });
  });
});

describe("janela de envio — offset configurável (§3)", () => {
  const oct = { year: 2026, month: 10 };
  it("offset +1 → novembro; 0 → outubro; -1 → setembro (literal do briefing)", () => {
    expect(sendWindow(rule({ sendMonthOffset: 1 }), oct)).toEqual({ start: "2026-11-02", end: "2026-11-05" });
    expect(sendWindow(rule({ sendMonthOffset: 0 }), oct)).toEqual({ start: "2026-10-02", end: "2026-10-05" });
    expect(sendWindow(rule({ sendMonthOffset: -1 }), oct)).toEqual({ start: "2026-09-02", end: "2026-09-05" });
  });
  it("offset indefinido ⇒ sem janela e nada agendado", () => {
    const r = rule({ sendMonthOffset: null });
    expect(sendWindow(r, oct)).toBeNull();
    expect(competenciesDueOn(r, "2026-11-03", none)).toEqual([]);
  });
  it("virada de ano", () => {
    expect(sendWindow(rule({ sendMonthOffset: 1 }), { year: 2026, month: 12 })).toEqual({ start: "2027-01-02", end: "2027-01-05" });
  });
});

describe("dias de execução (fins de semana / feriados — §33)", () => {
  // nov/2026: 02=seg 03=ter 04=qua 05=qui
  it("todos úteis → 2,3,4,5", () => {
    expect(sendRunDates(rule(), { year: 2026, month: 10 }, none)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]);
  });
  // out/2026: 02=sex 03=sáb 04=dom 05=seg
  it("skip: sábado e domingo ficam de fora", () => {
    const r = rule({ sendMonthOffset: 0, nonBusinessPolicy: "skip" });
    expect(sendRunDates(r, { year: 2026, month: 10 }, none)).toEqual(["2026-10-02", "2026-10-05"]);
  });
  it("next_business_day: sáb/dom deslocam para segunda", () => {
    const r = rule({ sendMonthOffset: 0, nonBusinessPolicy: "next_business_day" });
    expect(sendRunDates(r, { year: 2026, month: 10 }, none)).toEqual(["2026-10-02", "2026-10-05"]);
  });
  it("processWeekends=true roda sábado e domingo", () => {
    const r = rule({ sendMonthOffset: 0, processWeekends: true });
    expect(sendRunDates(r, { year: 2026, month: 10 }, none)).toHaveLength(4);
  });
  it("feriado é respeitado quando processHolidays=false", () => {
    const r = rule({ sendMonthOffset: 1, nonBusinessPolicy: "skip" });
    expect(sendRunDates(r, { year: 2026, month: 10 }, new Set(["2026-11-02"]))).toEqual(["2026-11-03", "2026-11-04", "2026-11-05"]);
  });
  it("deslocamento pode ultrapassar o fim da janela (último dia cai no sábado)", () => {
    // janela 2..4 em out/2026 → 4 é domingo → vai para segunda 5
    const r = rule({ sendMonthOffset: 0, sendDayStart: 4, sendDayEnd: 4 });
    expect(sendRunDates(r, { year: 2026, month: 10 }, none)).toEqual(["2026-10-05"]);
  });
});

describe("competenciesDueOn", () => {
  it("em 03/11/2026 com offset 1 → competência 10/2026", () => {
    expect(competenciesDueOn(rule(), "2026-11-03", none)).toEqual([{ year: 2026, month: 10 }]);
  });
  it("fora da janela → nada", () => {
    expect(competenciesDueOn(rule(), "2026-11-10", none)).toEqual([]);
    expect(competenciesDueOn(rule(), "2026-11-01", none)).toEqual([]);
  });
  it("offset 0 e -1", () => {
    expect(competenciesDueOn(rule({ sendMonthOffset: 0 }), "2026-10-02", none)).toEqual([{ year: 2026, month: 10 }]);
    expect(competenciesDueOn(rule({ sendMonthOffset: -1 }), "2026-09-03", none)).toEqual([{ year: 2026, month: 10 }]);
  });
  it("virada de ano: 03/01/2027 → competência 12/2026", () => {
    expect(competenciesDueOn(rule(), "2027-01-04", none)).toEqual([{ year: 2026, month: 12 }]);
  });
  it("deslocamento que cruza o mês ainda encontra a competência certa", () => {
    // janela dia 30..31 em nov/2026 (comp 10, offset 1): 30/11 seg, ok. Usar janela 31 em mês com 31 que cai no sábado:
    // comp 2026-07, offset 1 → ago/2026, dia 29..31: 29=sáb 30=dom 31=seg → tudo cai em 31
    const r = rule({ sendDayStart: 29, sendDayEnd: 31, sendMonthOffset: 1 });
    expect(competenciesDueOn(r, "2026-08-31", none)).toEqual([{ year: 2026, month: 7 }]);
    // janela que termina no sábado último dia do mês: comp 2027-02 offset 0? 
    // out/2026 termina sábado 31 → desloca p/ segunda 02/11 (mês seguinte)
    const r2 = rule({ sendDayStart: 31, sendDayEnd: 31, sendMonthOffset: 0 });
    expect(competenciesDueOn(r2, "2026-11-02", none)).toEqual([{ year: 2026, month: 10 }]);
  });
  it("dia 31 em mês curto é ajustado para o último dia", () => {
    const r = rule({ sendDayStart: 31, sendDayEnd: 31, sendMonthOffset: 0, processWeekends: true });
    expect(competenciesDueOn(r, "2026-02-28", none)).toEqual([{ year: 2026, month: 2 }]);
  });
});
