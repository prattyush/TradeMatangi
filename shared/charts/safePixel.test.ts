import { describe, expect, it } from "vitest";
import { pixelsOf, scrollToTime } from "./safePixel";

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
