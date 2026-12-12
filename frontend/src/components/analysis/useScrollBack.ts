import { useCallback, useRef, type MutableRefObject } from 'react'
import type { IChartApi } from 'lightweight-charts'
import type { Candle } from '../../../../shared/browse/underlyingPaging'

type LoadOlder = (before: number) => Promise<{ candles: Candle[]; more: boolean }>

/**
 * Scroll-back for a Lightweight chart that owns its candles: when the left edge comes into view the candles before the oldest one held
 * are requested (one request at a time) and handed to `prepend`, which must redraw with them in front; the visible range is then shifted by
 * the number of added bars so the chart does not jump. `loader` is `undefined` where scroll-back does not apply (CE / PE, a disabled chart).
 * Call `start(more)` after every fresh load (it also drops a request still in flight for the previous data) and `watch(chart)` once the
 * chart exists (it returns the unsubscribe).
 */
export function useScrollBack(options: {
  chartRef: MutableRefObject<IChartApi | null>
  loader: LoadOlder | undefined
  oldest: () => number | undefined
  prepend: (older: Candle[]) => void
}) {
  const latest = useRef(options)
  latest.current = options
  const more = useRef(false)
  const busy = useRef(false)
  const token = useRef(0)

  const loadMore = useCallback(async () => {
    const { chartRef, loader, oldest, prepend } = latest.current
    const chart = chartRef.current
    const first = oldest()
    if (!loader || !chart || !more.current || busy.current || first === undefined) return
    busy.current = true
    const mine = token.current
    try {
      const page = await loader(first)
      if (chartRef.current !== chart || mine !== token.current) return
      const held = latest.current.oldest() ?? first
      const older = page.candles.filter(candle => candle.time < held)
      more.current = page.more && older.length > 0
      if (!older.length) return
      const range = chart.timeScale().getVisibleLogicalRange()
      prepend(older)
      if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length })
    } catch { /* the user can scroll again to retry */ } finally {
      if (mine === token.current) busy.current = false
    }
  }, [])

  const watch = useCallback((chart: IChartApi) => {
    const onRange = (range: { from: number } | null) => { if (range && range.from < 5) void loadMore() }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange)
    return () => { try { chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange) } catch { /* disposed */ } }
  }, [loadMore])

  const start = useCallback((hasMore: boolean) => { token.current++; busy.current = false; more.current = hasMore }, [])
  return { watch, start }
}
