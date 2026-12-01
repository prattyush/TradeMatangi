import { describe, expect, it } from "vitest";
import { defaultViewRange, isDailyInterval } from "./defaultViewport";

const at = (date: string, hhmm: string) =>
  Date.parse(`${date}T${hhmm}:00Z`) / 1000;

/** One candle every `step` minutes between two IST wall-clock times. */
const day = (date: string, from = "09:15", to = "15:30", step = 3) => {
  const out: number[] = [];
  for (let t = at(date, from); t <= at(date, to); t += step * 60) out.push(t);
  return out;
};

describe("defaultViewRange", () => {
  it("starts at 14:00 of the previous day and ends at the last candle", () => {
    const times = [...day("2026-11-26"), ...day("2026-11-27"), ...day("2026-11-30")];
    const r = defaultViewRange(times, "2026-11-30", "3m")!;
    expect(r.from).toBeGreaterThanOrEqual(at("2026-11-27", "14:00"));
    expect(r.from).toBeLessThan(at("2026-11-27", "14:03"));
    expect(r.to).toBe(at("2026-11-30", "15:30"));
  });

  it("skips weekends and holidays because the data decides the previous day", () => {
    // 2026-11-28/29 are a weekend, 2026-11-27 is missing (holiday).
    const times = [...day("2026-11-25"), ...day("2026-11-30")];
    const r = defaultViewRange(times, "2026-11-30", "3m")!;
    expect(r.from).toBeGreaterThanOrEqual(at("2026-11-25", "14:00"));
    expect(r.from).toBeLessThan(at("2026-11-25", "14:03"));
  });

  it("follows the last candle of a partly loaded (replay or live) selected day", () => {
    const times = [...day("2026-11-27"), ...day("2026-11-30", "09:15", "10:00")];
    const r = defaultViewRange(times, "2026-11-30", "3m")!;
    expect(r.to).toBe(at("2026-11-30", "10:00"));
  });

  it("shows only the selected day when no earlier day is loaded", () => {
    const r = defaultViewRange(day("2026-11-30"), "2026-11-30", "3m")!;
    expect(r.from).toBe(at("2026-11-30", "09:15"));
  });

  it("starts at the selected day's open when the previous day ended before 14:00", () => {
    const times = [...day("2026-11-27", "09:15", "12:30"), ...day("2026-11-30")];
    const r = defaultViewRange(times, "2026-11-30", "3m")!;
    expect(r.from).toBe(at("2026-11-30", "09:15"));
  });

  it("defaults the selected date to the latest candle and ignores a later day", () => {
    const times = [...day("2026-11-27"), ...day("2026-11-30")];
    expect(defaultViewRange(times, undefined, "1m")!.to).toBe(at("2026-11-30", "15:30"));
    // an earlier selected date ends at that date's last candle
    expect(defaultViewRange(times, "2026-11-27", "1m")!.to).toBe(at("2026-11-27", "15:30"));
  });

  it("returns null for daily charts, empty data and a selected day with no candles", () => {
    expect(defaultViewRange(day("2026-11-30"), "2026-11-30", "1D")).toBeNull();
    expect(defaultViewRange([], "2026-11-30", "3m")).toBeNull();
    expect(defaultViewRange(day("2026-11-27"), "2026-11-30", "3m")).toBeNull();
  });

  it("is order independent and ignores non-finite times", () => {
    const times = [...day("2026-11-30"), ...day("2026-11-27"), NaN];
    const r = defaultViewRange(times, "2026-11-30", "3m")!;
    expect(r.to).toBe(at("2026-11-30", "15:30"));
    expect(r.from).toBeGreaterThanOrEqual(at("2026-11-27", "14:00"));
  });
});

describe("isDailyInterval", () => {
  it("matches 1D only", () => {
    expect(isDailyInterval("1D")).toBe(true);
    expect(isDailyInterval("1d")).toBe(true);
    expect(isDailyInterval("3m")).toBe(false);
    expect(isDailyInterval(undefined)).toBe(false);
  });
});
