/**
 * Converting a time to a pixel on a chart that has no candles throws in KLineCharts 10
 * ("Cannot read properties of undefined (reading 'timestamp')": its nearest-bar search reads
 * `dataList[-1]`). A tile whose data was cleared (an expired contract, a session that ended, a
 * reload) still has labels, a P&L label and position levels waiting to be placed, so the
 * conversion ran in an effect and took the whole window down. Use these instead of calling the
 * chart directly with a timestamp: with no candles there is nothing to place, so they return
 * `undefined` and the caller skips the label.
 */
interface PixelChart {
  getDataList(): ReadonlyArray<unknown>;
  convertToPixel(points: unknown, filter: { paneId: string }): unknown;
  scrollToTimestamp(timestamp: number, animationDuration?: number): void;
}

/** `chart.convertToPixel` for points that carry a timestamp; `undefined` when the chart has no candles or the conversion fails. */
export function pixelsOf(chart: Pick<PixelChart, "getDataList" | "convertToPixel">, points: unknown, paneId = "candle_pane"): unknown {
  try {
    if (chart.getDataList().length === 0) return undefined;
    return chart.convertToPixel(points, { paneId });
  } catch {
    return undefined;
  }
}

/** `chart.scrollToTimestamp`, skipped when the chart has no candles. Returns whether it scrolled. */
export function scrollToTime(chart: Pick<PixelChart, "getDataList" | "scrollToTimestamp">, timestamp: number, animationDuration = 0): boolean {
  try {
    if (chart.getDataList().length === 0) return false;
    chart.scrollToTimestamp(timestamp, animationDuration);
    return true;
  } catch {
    return false;
  }
}
