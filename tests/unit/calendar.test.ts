import { describe, expect, it } from "vitest";
import { addDays, addMonths, dayOfWeek, getLastDayOfMonth, isLeapYear, parseISO, todayInTimezone } from "@/lib/dates/calendar";

describe("getLastDayOfMonth", () => {
  it("ano bissexto (§67)", () => {
    expect(getLastDayOfMonth(2024, 2)).toBe(29);
    expect(getLastDayOfMonth(2025, 2)).toBe(28);
    expect(getLastDayOfMonth(2000, 2)).toBe(29); // divisível por 400
    expect(getLastDayOfMonth(1900, 2)).toBe(28); // divisível por 100, não por 400
  });
  it("todos os meses de 2026", () => {
    const expected = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    expected.forEach((d, i) => expect(getLastDayOfMonth(2026, i + 1)).toBe(d));
  });
  it("rejeita mês inválido", () => {
    expect(() => getLastDayOfMonth(2026, 0)).toThrow();
    expect(() => getLastDayOfMonth(2026, 13)).toThrow();
  });
  it("isLeapYear", () => {
    expect([2024, 2000].every(isLeapYear)).toBe(true);
    expect([2025, 1900, 2100].some(isLeapYear)).toBe(false);
  });
});

describe("parseISO / addDays / addMonths", () => {
  it("valida estritamente", () => {
    expect(() => parseISO("2025-02-30")).toThrow();
    expect(() => parseISO("2025-2-3")).toThrow();
    expect(parseISO("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
  });
  it("addDays atravessa mês/ano", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2025-02-28", 1)).toBe("2025-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("addMonths", () => {
    expect(addMonths({ year: 2026, month: 10 }, 1)).toEqual({ year: 2026, month: 11 });
    expect(addMonths({ year: 2026, month: 10 }, 3)).toEqual({ year: 2027, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(addMonths({ year: 2026, month: 1 }, -13)).toEqual({ year: 2024, month: 12 });
  });
  it("dayOfWeek", () => {
    expect(dayOfWeek("2026-11-18")).toBe(3); // quarta
    expect(dayOfWeek("2026-11-22")).toBe(0); // domingo
  });
});

describe("todayInTimezone", () => {
  it("23h em São Paulo ainda é o mesmo dia, mesmo já sendo o dia seguinte em UTC", () => {
    const now = new Date("2026-11-19T02:30:00Z"); // 23:30 de 18/11 em SP (UTC-3)
    expect(todayInTimezone(now, "America/Sao_Paulo")).toBe("2026-11-18");
    expect(todayInTimezone(now, "UTC")).toBe("2026-11-19");
  });
});
