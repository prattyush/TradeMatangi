import { useEffect, useMemo, useRef, useState } from 'react'
import { applyDefaultView } from '../chartViewport'
import { createChart, type CandlestickData, type IChartApi, type ISeriesApi, type LineData, type Time } from 'lightweight-charts'
import api, { type OHLCCandle } from '../../services/api'
import { buildMarkers } from '../../../../shared/analysis/patternMarkers'
import TradedPriceMarks from './TradedPriceMarks'
import { useAnalysisEnvironment } from '../../../../shared/analysis/environment'
import type { DiveChartProps } from '../../../../shared/deepdive/ui/host'
import { LightweightChartTools, useLightweightTools } from '../analysis/LightweightChartTools'
import { useLightweightStore } from '../analysis/useLightweightStore'
import { useScrollBack } from '../analysis/useScrollBack'
import { toVolumeCandles } from '../../indicators/volumeStudies'
import { candleBucket, DAY, intervalLabel, isCoarse, WEEK } from '../../../../shared/charts/chartInterval'
import { loadCoarseHistory, makeLoadOlder } from '../../../../shared/browse/underlyingPaging'

const INTERVALS = [1, 2, 3, 5, 15, 30]

function ema(closes: number[], period: number): Array<number | null> {
  const k = 2 / (period + 1)
  const out: Array<number | null> = []
  let previous: number | null = null
  closes.forEach((close, index) => {
    if (index < period - 1) { out.push(null); return }
    previous = previous === null ? closes.slice(0, period).reduce((a, b) => a + b, 0) / period : close * k + previous * (1 - k)
    out.push(previous)
  })
  return out
}

/**
 * The Deep Dive chart for the website's Lightweight renderer: minute candles from the Patterns routes, an EMA 9/21 indicator
 * (the one indicator, on by default), the usual drawing tools (kept per account, instrument and day), the day's pattern marks,
 * and a click that reports the candle and price under it while `pickMode` is on and no drawing tool is active. The candle interval is
 * the shared Analysis interval, so both charts of a day and the saved interval of the day stay in step with the KLine mode.
 */
export default function DeepDiveLightChart({ symbol, date, title, strike, right, expiry, historicalDays, annotations = [], activeStrategy, activeCategory, pickMode, onPick, pickHint, focusTime, dayWeek }: DiveChartProps) {
  const focus = useRef(focusTime)
  focus.current = focusTime
  const env = useAnalysisEnvironment()
  const [coarse, setCoarse] = useState<number | null>(null)
  const coarseOn = Boolean(dayWeek) && !right
  const interval = (coarseOn && coarse) || (env.intervalMinutes ?? 3)
  const coarseView = isCoarse(interval)
  const olderLoader = useMemo(() => makeLoadOlder({ request: env.drawingRequest, symbol, interval, date, enabled: !right && (coarseView || (historicalDays ?? 2) > 0) }), [env.drawingRequest, symbol, interval, date, right, coarseView, historicalDays])
  const rows = useRef<OHLCCandle[]>([])
  const container = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleSeries = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const ema9 = useRef<ISeriesApi<'Line'> | null>(null)
  const ema21 = useRef<ISeriesApi<'Line'> | null>(null)
  // Drawings are saved per instrument, as on the KLine chart (the time of a drawing places it on its day), and shared with it.
  const tools = useLightweightTools(useLightweightStore({ symbol, right, strike, expiry }))
  const attachTools = useRef(tools.attach)
  attachTools.current = tools.attach
  const pick = useRef({ pickMode, onPick, drawing: false, hitsDrawing: tools.hitsDrawing })
  // Day and Week are for viewing: a mark on a daily bar would be saved at midnight.
  pick.current = { pickMode: pickMode && !coarseView, onPick, drawing: tools.state.mode !== 'none', hitsDrawing: tools.hitsDrawing }
  const draw = (candles: OHLCCandle[]) => {
    rows.current = candles
    candleSeries.current?.setData(candles.map(c => ({ time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close }) as CandlestickData))
    const closes = candles.map(c => c.close)
    const toLine = (values: Array<number | null>): LineData[] => values.flatMap((value, index) => (value === null ? [] : [{ time: candles[index].time as Time, value }]))
    ema9.current?.setData(toLine(ema(closes, 9)))
    ema21.current?.setData(toLine(ema(closes, 21)))
    // Volume and VWAP are offered once the candles carry volume (stocks and option contracts; an index has none). VWAP restarts every day: not on Day and Week.
    tools.setVolumeData(coarseView ? [] : toVolumeCandles(candles))
  }
  const scrollBack = useScrollBack({
    chartRef, loader: olderLoader, oldest: () => rows.current[0]?.time,
    prepend: older => { draw([...older, ...rows.current]); if (coarseView) tools.redrawToBars() },
  })
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; empty: boolean } | { status: 'error'; message: string }>({ status: 'loading' })

  useEffect(() => {
    const element = container.current
    if (!element) return
    const chart = createChart(element, {
      width: element.clientWidth || 600, height: element.clientHeight || 300,
      layout: { background: { color: '#0d1117' }, textColor: '#e6edf3' },
      grid: { vertLines: { color: '#1e2732' }, horzLines: { color: '#1e2732' } },
      crosshair: { mode: 0 }, rightPriceScale: { borderColor: '#30363d' },
      timeScale: { borderColor: '#30363d', timeVisible: true, secondsVisible: false },
    })
    candleSeries.current = chart.addCandlestickSeries({ upColor: '#26a641', downColor: '#f85149', borderVisible: false, wickUpColor: '#26a641', wickDownColor: '#f85149' })
    ema9.current = chart.addLineSeries({ color: '#f0883e', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    ema21.current = chart.addLineSeries({ color: '#79c0ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    chartRef.current = chart
    // Registered before the drawing tools' own click handler, so the click that finishes a drawing is never also a mark.
    chart.subscribeClick(param => {
      if (pick.current.drawing || !pick.current.pickMode || !param.point || !param.time || !candleSeries.current) return
      if (pick.current.hitsDrawing(param.point)) return // a click on a drawing picks the drawing, it is not also a mark
      const price = candleSeries.current.coordinateToPrice(param.point.y)
      if (price === null) return
      pick.current.onPick?.({ time: param.time as number, price })
    })
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect
      if (width > 0 && height > 0) chart.applyOptions({ width, height })
    })
    observer.observe(element)
    const detach = attachTools.current(chart, candleSeries.current)
    const unwatch = scrollBack.watch(chart)
    return () => { unwatch(); detach(); observer.disconnect(); chart.remove(); chartRef.current = null; candleSeries.current = null }
  }, [])

  // The Indicators menu's EMA 9/21 switch.
  useEffect(() => {
    ema9.current?.applyOptions({ visible: tools.showEma })
    ema21.current?.applyOptions({ visible: tools.showEma })
  }, [tools.showEma])

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    scrollBack.start(false); rows.current = []
    chartRef.current?.applyOptions({ timeScale: { timeVisible: !coarseView } })
    const request: Promise<{ candles: OHLCCandle[]; more: boolean }> = coarseView && !right
      ? (env.drawingRequest ? loadCoarseHistory(env.drawingRequest, symbol, date, interval) : Promise.reject(new Error('Day and Week candles need the history service')))
      : (right && strike && expiry
        ? api.patternOhlcOptions(symbol, date, strike, expiry, right, interval, historicalDays)
        : api.patternOhlcEquity(symbol, date, interval, historicalDays)).then(response => ({ candles: response.candles ?? [], more: true }))
    request.then(response => {
      if (cancelled || !candleSeries.current || !ema9.current || !ema21.current) return
      const candles: OHLCCandle[] = response.candles
      scrollBack.start(response.more)
      draw(candles)
      if (dayWeek) tools.snapToBars(coarseView)
      // Centre on the trade when there is one (its candle a little left of the middle, room to the right), else show the whole day.
      const at = focus.current === undefined ? -1 : candles.findIndex(c => c.time >= candleBucket(focus.current as number, interval))
      if (at >= 0) chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, at - 25), to: at + 70 })
      else applyDefaultView(chartRef.current, candles.map(c => c.time), date, interval, coarseView ? 'last150' : 'fit')
      setState({ status: 'ready', empty: candles.length === 0 })
    }).catch(error => { if (!cancelled) setState({ status: 'error', message: error instanceof Error ? error.message : String(error) }) })
    return () => { cancelled = true }
  }, [symbol, date, strike, right, expiry, interval, historicalDays, env.drawingRequest])

  useEffect(() => {
    // Marks of real orders (From your trades) are drawn by TradedPriceMarks at the price they were filled; the rest are series markers.
    candleSeries.current?.setMarkers(buildMarkers(annotations.filter(a => a.source !== 'traded'), activeStrategy ?? null, activeCategory ?? null) as never)
  }, [annotations, activeStrategy, activeCategory, state.status])

  return <div className="dd-light" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
    <div className="dd-light-bar">
      <span className="dd-light-title">{title ?? symbol}</span>
      <select aria-label="Candle interval" value={interval} onChange={e => {
        const value = Number(e.target.value)
        if (value >= DAY) { setCoarse(value); return }
        setCoarse(null)
        env.setIntervalMinutes?.(value)
      }}>
        {[...INTERVALS, ...(coarseOn ? [DAY, WEEK] : [])].map(value => <option key={value} value={value}>{intervalLabel(value)}</option>)}
      </select>
      <LightweightChartTools tools={tools} />
      {pickMode && coarseView && <span className="dd-light-hint">Day and Week are for viewing: choose a minute interval to mark</span>}
      {pickMode && !coarseView && pickHint && tools.state.mode === 'none' && <span className="dd-light-hint">{pickHint}</span>}
      {state.status === 'loading' && <span className="dd-light-note" role="status">Loading…</span>}
      {state.status === 'ready' && state.empty && <span className="dd-light-note" role="status">No candles for this day.</span>}
      {state.status === 'error' && <span className="dd-light-error" role="alert">{state.message}</span>}
    </div>
    <div style={{ position: 'relative', isolation: 'isolate', flex: 1, minHeight: 0, display: 'flex' }}>
      <div ref={container} className="dd-light-canvas" style={{ flex: 1, minHeight: 0, minWidth: 0, cursor: (pickMode && !coarseView) || tools.state.mode !== 'none' ? 'crosshair' : 'default' }} />
      <TradedPriceMarks chartRef={chartRef} seriesRef={candleSeries} host={container} marks={annotations} interval={interval} version={`${state.status}:${rows.current.length}:${interval}`} />
    </div>
  </div>
}
