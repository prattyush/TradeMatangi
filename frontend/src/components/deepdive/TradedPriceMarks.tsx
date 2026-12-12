import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { IChartApi, ISeriesApi, Time } from 'lightweight-charts'
import { tradedPlacement, tradedSegments } from '../../../../shared/analysis/patternMarkers'
import type { PatternAnnotation } from '../../services/api'
import { candleBucket } from '../../../../shared/charts/chartInterval'

interface Placed { id: string; x: number; y: number; buy: boolean; color: string; text: string; price: number }
interface Line { id: string; x1: number; y1: number; x2: number; y2: number }

/**
 * The marks of real orders (From your trades) on the Lightweight chart, drawn at the price each order was filled instead of on the
 * bar's low or high. Lightweight Charts 4 can only put a marker above or below a bar, so they are an overlay laid over the chart: each
 * one is placed from `priceToCoordinate` and `timeToCoordinate` and follows the chart as it is panned, zoomed or resized. A BUY's arrow
 * sits below its price and points up at it, a SELL's sits above and points down; a thin dashed line joins a trade's entry to its exit.
 * The layer ignores the mouse, so the chart's own tools and picking work through it.
 */
export default function TradedPriceMarks({ chartRef, seriesRef, host, marks, interval, version }: {
  chartRef: RefObject<IChartApi | null>
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>
  /** The element the chart is in: its size and its wheel / pointer events say when the price scale may have moved. */
  host: RefObject<HTMLDivElement | null>
  marks: PatternAnnotation[]
  interval: number
  /** Changes when the candles do (loaded, interval changed), so the marks are placed again. */
  version: string
}) {
  const [placed, setPlaced] = useState<{ marks: Placed[]; lines: Line[] }>({ marks: [], lines: [] })
  const traded = useMemo(() => marks.filter(m => m.source === 'traded'), [marks])

  const place = useCallback(() => {
    const chart = chartRef.current, series = seriesRef.current
    if (!chart || !series || traded.length === 0) { setPlaced(prev => (prev.marks.length || prev.lines.length ? { marks: [], lines: [] } : prev)); return }
    const scale = chart.timeScale()
    const at = (time: number, price: number) => {
      const x = scale.timeToCoordinate(candleBucket(time, interval) as Time), y = series.priceToCoordinate(price)
      return x === null || y === null ? null : { x: Number(x), y: Number(y) }
    }
    const next: Placed[] = []
    for (const mark of traded) {
      const where = at(mark.time, mark.price)
      if (!where) continue
      const style = tradedPlacement(mark)
      next.push({ id: mark.id, ...where, buy: style.position === 'belowBar', color: style.color, text: style.text, price: mark.price })
    }
    const lines: Line[] = []
    for (const segment of tradedSegments(traded)) {
      const a = at(segment.from.time, segment.from.price), b = at(segment.to.time, segment.to.price)
      if (a && b) lines.push({ id: segment.id, x1: a.x, y1: a.y, x2: b.x, y2: b.y })
    }
    // Only change what is drawn when a position moved (this runs on every mouse move over the chart).
    setPlaced(prev => (JSON.stringify(prev) === JSON.stringify({ marks: next, lines }) ? prev : { marks: next, lines }))
  }, [chartRef, seriesRef, traded, interval])

  useEffect(() => {
    place()
    const chart = chartRef.current, element = host.current
    if (!chart) return
    const scale = chart.timeScale()
    scale.subscribeVisibleLogicalRangeChange(place)
    scale.subscribeSizeChange(place)
    // The price scale rescales by itself with the visible bars, and the user can drag or wheel it; look again when the mouse is done.
    let frame = 0
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
    element?.addEventListener('wheel', later, { passive: true })
    element?.addEventListener('pointerup', later)
    element?.addEventListener('pointermove', later)
    const observer = typeof ResizeObserver === 'undefined' || !element ? null : new ResizeObserver(later)
    if (element) observer?.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      scale.unsubscribeVisibleLogicalRangeChange(place)
      scale.unsubscribeSizeChange(place)
      element?.removeEventListener('wheel', later)
      element?.removeEventListener('pointerup', later)
      element?.removeEventListener('pointermove', later)
      observer?.disconnect()
    }
  }, [place, chartRef, host, version])

  if (traded.length === 0) return null
  return <div className="td-price-marks" aria-hidden="true" data-testid="td-price-marks" style={{ position: 'absolute', inset: 0, zIndex: 5, pointerEvents: 'none', overflow: 'hidden' }}>
    <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
      {placed.lines.map(l => <line key={l.id} data-testid="td-price-line" x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="#d29922" strokeWidth={1} strokeDasharray="4 3" />)}
    </svg>
    {placed.marks.map(m => (
      <div key={m.id} data-testid="td-price-mark" data-side={m.buy ? 'BUY' : 'SELL'} data-price={m.price} data-x={Math.round(m.x)} data-y={Math.round(m.y)}
        style={{ position: 'absolute', left: m.x, top: m.y, transform: m.buy ? 'translate(-50%, 3px)' : 'translate(-50%, calc(-100% - 3px))',
          display: 'flex', flexDirection: m.buy ? 'column' : 'column-reverse', alignItems: 'center', color: m.color, font: 'bold 11px sans-serif', whiteSpace: 'nowrap', textShadow: '0 0 3px #0d1117' }}>
        <svg width="14" height="16" viewBox="0 0 14 16" style={{ display: 'block' }}>
          <polygon fill={m.color} points={m.buy ? '7,0 14,8 9.5,8 9.5,16 4.5,16 4.5,8 0,8' : '7,16 14,8 9.5,8 9.5,0 4.5,0 4.5,8 0,8'} />
        </svg>
        <span>{m.text}</span>
      </div>
    ))}
  </div>
}
