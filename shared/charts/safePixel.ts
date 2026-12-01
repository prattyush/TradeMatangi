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

/**
 * Scroll to a time as soon as the chart has the candles. The first view of a tile is set in the same effect that hands the candles to the
 * chart, so at that moment a chart that has just been created (or cleared) still holds none, and `scrollToTimestamp` throws on an empty
 * list. That made the Windows app show "Unable to display this window" on start-up whenever a tile's candles arrived after the tile was
 * drawn empty (2026-12-01). This retries on the next frames (at most `frames`) until the data is there, and stops when `stillCurrent` says
 * the chart was replaced.
 */
export function scrollToTimeWhenLoaded(
  chart: Pick<PixelChart, "getDataList" | "scrollToTimestamp">,
  timestamp: number,
  stillCurrent: () => boolean = () => true,
  animationDuration = 0,
  frames = 30,
): void {
  if (scrollToTime(chart, timestamp, animationDuration) || frames <= 0) return;
  const later = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (callback: () => void) => setTimeout(callback, 16);
  later(() => {
    if (stillCurrent()) scrollToTimeWhenLoaded(chart, timestamp, stillCurrent, animationDuration, frames - 1);
  });
}
