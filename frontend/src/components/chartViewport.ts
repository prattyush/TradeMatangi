import type { Time } from 'lightweight-charts'
import { defaultViewRange } from '../../../shared/charts/defaultViewport'

/** The part of a Lightweight chart this helper needs. */
interface ViewChart {
  timeScale(): {
    setVisibleRange(range: { from: Time; to: Time }): void
    setVisibleLogicalRange(range: { from: number; to: number }): void
    fitContent(): void
  }
}

/**
 * First view of a chart: the previous trading day from 14:00 to the selected
 * date (see shared/charts/defaultViewport.ts). Daily charts and data without
 * the selected day keep the old view: the last 150 bars, or everything when
 * `fallback` is "fit".
 */
export function applyDefaultView(
  chart: ViewChart | null | undefined,
  times: number[],
  tradingDate: string,
  intervalMinutes: number,
  fallback: 'last150' | 'fit' = 'fit',
) {
  if (!chart || times.length === 0) return
  const timeScale = chart.timeScale()
  const view = defaultViewRange(times, tradingDate, intervalMinutes >= 1440 ? '1D' : `${intervalMinutes}m`)
  if (view) {
    try {
      timeScale.setVisibleRange({ from: view.from as Time, to: view.to as Time })
      return
    } catch {
      // The range can be rejected while the chart has no size yet; use the old view.
    }
  }
  if (fallback === 'fit') timeScale.fitContent()
  else timeScale.setVisibleLogicalRange({ from: Math.max(0, times.length - 150), to: times.length - 1 })
}
