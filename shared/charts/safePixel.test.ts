import { describe, expect, it, vi } from "vitest";
import { pixelsOf, scrollToTime, scrollToTimeWhenLoaded } from "./safePixel";

// KLineCharts 10 searches its candle list for the nearest bar; with no candles it reads `dataList[-1].timestamp`.
const nearest = (list: Array<{ timestamp: number }>, target: number) => {
  let left = 0;
  let right = list.length - 1;
  while (left !== right) {
    const mid = Math.floor((right + left) / 2);
    if (target === list[left].timestamp) return left;
    if (target === list[right].timestamp) return right;
    if (target > list[mid].timestamp) left = mid;
    else right = mid;
    if (right - left <= 2) break;
  }
  return left;
};

const chartWith = (list: Array<{ timestamp: number }>) => ({
  getDataList: () => list,
  convertToPixel: (points: unknown) => { nearest(list, (points as Array<{ timestamp: number }>)[0].timestamp); return [{ x: 10, y: 20 }]; },
  scrollToTimestamp: (timestamp: number) => { nearest(list, timestamp); },
});

describe("pixelsOf / scrollToTime", () => {
  it("the unguarded chart really throws without candles", () => {
    expect(() => chartWith([]).convertToPixel([{ timestamp: 1000, value: 5 }])).toThrow(/timestamp/);
    expect(() => chartWith([]).scrollToTimestamp(1000)).toThrow(/timestamp/);
  });
  it("returns nothing, and does not throw, when the chart has no candles", () => {
    const empty = chartWith([]);
    expect(pixelsOf(empty, [{ timestamp: 1000, value: 5 }])).toBeUndefined();
    expect(scrollToTime(empty, 1000)).toBe(false);
  });
  it("converts and scrolls when there are candles", () => {
    const chart = chartWith([{ timestamp: 1000 }, { timestamp: 2000 }, { timestamp: 3000 }]);
    expect(pixelsOf(chart, [{ timestamp: 2000, value: 5 }])).toEqual([{ x: 10, y: 20 }]);
    expect(scrollToTime(chart, 2000)).toBe(true);
  });
  it("swallows a conversion error of a chart that has candles", () => {
    const broken = { getDataList: () => [{ timestamp: 1 }], convertToPixel: () => { throw new Error("boom"); }, scrollToTimestamp: () => { throw new Error("boom"); } };
    expect(pixelsOf(broken, [])).toBeUndefined();
    expect(scrollToTime(broken, 1)).toBe(false);
  });
});

describe("scrollToTimeWhenLoaded", () => {
  it("scrolls at once when the chart already has candles", () => {
    const list = [{ timestamp: 1000 }, { timestamp: 2000 }];
    const chart = chartWith(list);
    const spy = vi.spyOn(chart, "scrollToTimestamp");
    scrollToTimeWhenLoaded(chart, 2000);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("waits for the candles of a chart that is still empty, then scrolls once", () => {
    vi.useFakeTimers();
    try {
      const list: Array<{ timestamp: number }> = [];
      const chart = chartWith(list);
      const spy = vi.spyOn(chart, "scrollToTimestamp");
      scrollToTimeWhenLoaded(chart, 2000);
      vi.advanceTimersByTime(40);
      expect(spy).not.toHaveBeenCalled();
      list.push({ timestamp: 1000 }, { timestamp: 2000 });
      vi.advanceTimersByTime(40);
      expect(spy).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("gives up when the chart was replaced, and after the frames are used", () => {
    vi.useFakeTimers();
    try {
      const chart = chartWith([]);
      const spy = vi.spyOn(chart, "scrollToTimestamp");
      scrollToTimeWhenLoaded(chart, 2000, () => false);
      vi.advanceTimersByTime(1000);
      expect(spy).not.toHaveBeenCalled();
      scrollToTimeWhenLoaded(chart, 2000, () => true, 0, 3);
      vi.advanceTimersByTime(2000);
      expect(spy).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
