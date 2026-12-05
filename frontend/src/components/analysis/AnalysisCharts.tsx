import { ChartHistoryStatus, type HistoryState } from '../../../../shared/analysis/ChartHistoryStatus'
import { applyDefaultView } from '../chartViewport'
import { CandleInterval } from '../../../../shared/analysis/CandleInterval'
import { candleBucket, isCoarse } from '../../../../shared/charts/chartInterval'
import { loadCoarseHistory, makeLoadOlder } from '../../../../shared/browse/underlyingPaging'
import { useState, useEffect, useRef, useMemo } from 'react'
import {
  createChart,
  IChartApi,
  ISeriesApi,
  CandlestickData,
  LineData,
  Time,
} from 'lightweight-charts'
import { useAnalysisApi, useAnalysisEnvironment } from '../../../../shared/analysis/environment'
import type { AnalysisTrade, OHLCCandle } from '../../../../shared/analysis/api'
import type { ExtraContract } from '../../../../shared/analysis/kline/analysisContracts'
import { LightweightChartTools, useLightweightTools, type LightweightTools } from './LightweightChartTools'
import { useLightweightStore } from './useLightweightStore'
import { toVolumeCandles } from '../../indicators/volumeStudies'
function effectiveSideForChart(trade: AnalysisTrade): 'BUY' | 'SELL' {
  if (!trade.right) return trade.side
  if (trade.right === 'CE') return trade.side === 'BUY' ? 'BUY' : 'SELL'
  return trade.side === 'BUY' ? 'SELL' : 'BUY'
}
// ── EMA helpers (mirrored from Chart.tsx) ────────────────────────────────────

function nextEMA(prev: number, close: number, k: number): number {
  return close * k + prev * (1 - k)
}

function computeEMA(closes: number[], period: number): (number | null)[] {
  if (closes.length === 0) return []
  const result: (number | null)[] = []
  const k = 2 / (period + 1)
  let ema: number | null = null
  let warmup = 0
  let sum = 0
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i]
    warmup++
    if (warmup < period) {
      result.push(null)
    } else if (warmup === period) {
      ema = sum / period
      result.push(ema)
    } else {
      ema = nextEMA(ema!, closes[i], k)
      result.push(ema)
    }
  }
  return result
}

// ── Chart toolbar ─────────────────────────────────────────────────────────────

function ChartToolbar({ title, isMaximized = false, onMaximize, tools, coarse, onCoarse }: {
  coarse?: number | null
  onCoarse?: (interval: number | null) => void
  title: string
  isMaximized?: boolean
  onMaximize?: () => void
  tools?: LightweightTools
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '3px 8px', background: '#161b22',
      borderBottom: '1px solid #21262d',
    }}>
      <span style={{ fontSize: 11, color: '#8b949e', fontWeight: 600 }}>{title}</span>
      {tools && <LightweightChartTools tools={tools} />}
      <CandleInterval {...(onCoarse ? { coarse, onCoarse } : {})} />
      {onMaximize && (
        <button
          onClick={onMaximize}
          title={isMaximized ? 'Restore' : 'Maximize'}
          style={isMaximized ? {
            background: '#58a6ff', border: '1px solid #58a6ff', color: '#0d1117', borderRadius: 4,
            cursor: 'pointer', fontSize: 12, fontWeight: 800, padding: '1px 8px', lineHeight: 1.4,
          } : {
            background: 'none', border: 'none', color: '#8b949e',
            cursor: 'pointer', fontSize: 14, fontWeight: 700, padding: '0 2px', lineHeight: 1,
          }}
        >
          {isMaximized ? '⤡ Restore' : '⤢'}
        </button>
      )}
    </div>
  )
}

// ── Underlying Chart ──────────────────────────────────────────────────────────

export function WebsiteAnalysisChart({
  symbol, date, trades, historicalDays = 2, title = 'Underlying',
  isMaximized = false, onMaximize,
  getMarkerText, fill = false, focusTime, drawingScope, drawingsReadOnly, dayWeek = false,
}: {
  /** Offer Day and Week in the interval list (a choice local to this chart; Notes and Summary). */
  dayWeek?: boolean
  drawingScope?: string
  drawingsReadOnly?: boolean
  symbol: string
  date: string
  trades: AnalysisTrade[]
  historicalDays?: number
  title?: string
  isMaximized?: boolean
  onMaximize?: () => void
  getMarkerText?: (trade: AnalysisTrade) => string
  fill?: boolean
  focusTime?: number
}) {
  const fillContainer = isMaximized || fill
  const api = useAnalysisApi()
  const environment = useAnalysisEnvironment()
  const [coarse, setCoarse] = useState<number | null>(null)
  const intervalMinutes = (dayWeek && coarse) || (environment.intervalMinutes ?? 3)
  const coarseView = isCoarse(intervalMinutes)
  // Scroll-back like Browse: the candles before the oldest one held, requested once when the left edge is reached (not for a chart set to this day only).
  const olderLoader = useMemo(() => makeLoadOlder({ request: environment.drawingRequest, symbol, interval: intervalMinutes, date, enabled: coarseView || historicalDays > 0 }), [environment.drawingRequest, symbol, intervalMinutes, date, coarseView, historicalDays])
  const olderRef = useRef(olderLoader); olderRef.current = olderLoader
  const rowsRef = useRef<(CandlestickData & { volume?: number | null })[]>([])
  const moreRef = useRef(false)
  const olderBusy = useRef(false)
  const loadToken = useRef(0)
  const [historyState,setHistoryState]=useState<HistoryState>('loading')
  const [historyRetry,setHistoryRetry]=useState(0)
  const [loadedInterval,setLoadedInterval]=useState<number|null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const tradeMarkerPoolRef = useRef<ISeriesApi<'Line'>[]>([])
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const tools = useLightweightTools(useLightweightStore({ symbol, scope: drawingScope, readOnly: drawingsReadOnly }))
  const [candles, setCandles] = useState<CandlestickData[]>([])
  const [markerFilter, setMarkerFilter] = useState<'all' | 'CE' | 'PE'>('all')
  const coarseRef = useRef(coarseView); coarseRef.current = coarseView
  /** Draw these candles (all of them, oldest first) with their EMAs and volume. */
  const render = (rows: (CandlestickData & { volume?: number | null })[]) => {
    rowsRef.current = rows
    seriesRef.current?.setData(rows)
    tools.setVolumeData(coarseRef.current ? [] : toVolumeCandles(rows)) // VWAP restarts every day: not offered on Day and Week
    const closes = rows.map(c => c.close)
    const ema9Vals = computeEMA(closes, 9)
    const ema21Vals = computeEMA(closes, 21)
    ema9Ref.current?.setData(rows.map((c, i) => ({ time: c.time, value: ema9Vals[i] })).filter((d): d is LineData => d.value !== null))
    ema21Ref.current?.setData(rows.map((c, i) => ({ time: c.time, value: ema21Vals[i] })).filter((d): d is LineData => d.value !== null))
    setCandles(rows)
  }
  const loadMore = async () => {
    const loader = olderRef.current
    const chart = chartRef.current
    const held = rowsRef.current
    if (!loader || !chart || !moreRef.current || olderBusy.current || !held.length) return
    olderBusy.current = true
    const token = loadToken.current
    try {
      const page = await loader(held[0].time as number)
      if (chartRef.current !== chart || token !== loadToken.current) return
      const first = rowsRef.current[0].time as number
      const older = page.candles.filter(c => c.time < first).map(c => ({ time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }))
      moreRef.current = page.more && older.length > 0
      if (!older.length) return
      const range = chart.timeScale().getVisibleLogicalRange()
      render([...older, ...rowsRef.current])
      if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length })
      if (coarseRef.current) tools.redrawToBars()
    } catch { /* the user can scroll again to retry */ } finally { olderBusy.current = false }
  }
  const loadMoreRef = useRef(loadMore); loadMoreRef.current = loadMore

  useEffect(() => {
    if (!containerRef.current) return
    const w = containerRef.current.clientWidth
    const h = fillContainer ? (containerRef.current.clientHeight || 300) : Math.max(300, Math.floor(w * 0.6))
    const chart = createChart(containerRef.current, {
      width: w,
      height: h,
      layout: { background: { color: '#0d1117' }, textColor: '#e6edf3' },
      grid: { vertLines: { color: '#1e2732' }, horzLines: { color: '#1e2732' } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#30363d' },
      crosshair: { mode: 0 },
    })
    const series = chart.addCandlestickSeries({
      upColor: '#26a641', downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#26a641', wickDownColor: '#f85149',
    })
    const ema9 = chart.addLineSeries({
      color: '#f0883e', lineWidth: 1,
      lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false,
    })
    const ema21 = chart.addLineSeries({
      color: '#79c0ff', lineWidth: 1,
      lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false,
    })
    const markerSeries = chart.addLineSeries({
      lineVisible: false, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    })

    chartRef.current = chart
    seriesRef.current = series
    ema9Ref.current = ema9
    ema21Ref.current = ema21
    tradeMarkerPoolRef.current = [markerSeries]
    const detachTools = tools.attach(chart, series)
    const onRange = (range: { from: number } | null) => { if (range && range.from < 5) void loadMoreRef.current() }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange)

    const ro = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect
      const newHeight = fillContainer ? height : Math.max(300, Math.floor(width * 0.6))
      chart.applyOptions({ width, height: newHeight })
    })
    ro.observe(containerRef.current)

    return () => {
      try { chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange) } catch { /* disposed */ }
      ro.disconnect()
      for (const s of tradeMarkerPoolRef.current) {
        try { chart.removeSeries(s) } catch { /* disposed */ }
      }
      tradeMarkerPoolRef.current = []
      ema9Ref.current = null
      ema21Ref.current = null
      detachTools()
      chart.remove()
    }
  }, [isMaximized, fill])

  // EMA 9/21 is now toggleable (still on by default). The chart is recreated on maximize, hence isMaximized.
  useEffect(() => {
    ema9Ref.current?.applyOptions({ visible: tools.showEma })
    ema21Ref.current?.applyOptions({ visible: tools.showEma })
  }, [tools.showEma, isMaximized])

  useEffect(() => {
    if (!seriesRef.current || !symbol || !date) return
    let cancelled = false
    setHistoryState('loading');setLoadedInterval(null)
    loadToken.current++; olderBusy.current = false; moreRef.current = false; rowsRef.current = []
    chartRef.current?.applyOptions({ timeScale: { timeVisible: !coarseView } })
    seriesRef.current.setData([]);ema9Ref.current?.setData([]);ema21Ref.current?.setData([]);tools.setVolumeData([])
    tradeMarkerPoolRef.current.forEach(marker=>{try{chartRef.current?.removeSeries(marker)}catch{}});tradeMarkerPoolRef.current=[]
    ;(async () => {
      try {
        const toCandle = (c: OHLCCandle): CandlestickData & { volume?: number | null } => ({
          time: c.time as Time,
          open: c.open, high: c.high, low: c.low, close: c.close,
          volume: c.volume,
        })
        let all: (CandlestickData & { volume?: number | null })[]
        let more = true
        if (coarseView) {
          if (!environment.drawingRequest) throw new Error('Day and Week candles need the history service')
          const page = await loadCoarseHistory(environment.drawingRequest, symbol, date, intervalMinutes)
          all = page.candles.map(toCandle); more = page.more
        } else {
          const [histResp, tradingDayCandles] = await Promise.all([
            api.getHistorical(symbol, date, intervalMinutes, historicalDays),
            api.getPreSession(symbol, date, '15:30:00', intervalMinutes),
          ])
          all = [...histResp.candles.map(toCandle), ...tradingDayCandles.map(toCandle)]
        }
        if (cancelled || !seriesRef.current) return

        const byTime = new Map<number, CandlestickData & { volume?: number | null }>()
        all.forEach(c => byTime.set(c.time as number, c))
        const sorted = Array.from(byTime.values()).sort(
          (a, b) => (a.time as number) - (b.time as number)
        )
        setLoadedInterval(intervalMinutes);setHistoryState(sorted.length?'ready':'empty')
        if (sorted.length > 0) {
          moreRef.current = more
          render(sorted)
          applyDefaultView(chartRef.current, sorted.map(c => c.time as number), date, intervalMinutes, coarseView ? 'last150' : 'fit')
        }
        // Drawings made on another interval sit on the bar that holds their time.
        if (dayWeek) tools.snapToBars(coarseView)
      } catch { if(!cancelled)setHistoryState('error') }
    })()
    return () => { cancelled = true }
  }, [api, symbol, date, historicalDays, intervalMinutes, historyRetry, environment.drawingRequest])

  const hasOptions = trades.some(t => t.right)

  // Centre on the requested time (e.g. the round trip being labeled) once this interval's candles are drawn.
  useEffect(() => {
    if (focusTime == null || historyState !== 'ready' || loadedInterval !== intervalMinutes) return
    const bar = intervalMinutes * 60
    const slot = candleBucket(focusTime, intervalMinutes)
    try { chartRef.current?.timeScale().setVisibleRange({ from: (slot - 45 * bar) as Time, to: (slot + 45 * bar) as Time }) } catch { /* range outside the loaded data */ }
  }, [focusTime, historyState, loadedInterval, intervalMinutes])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return

    for (const s of tradeMarkerPoolRef.current) {
      try { chart.removeSeries(s) } catch { /* disposed */ }
    }
    tradeMarkerPoolRef.current = []

    const displayTrades = markerFilter === 'all'
      ? trades
      : trades.filter(t => !t.right || t.right === markerFilter)

    if (historyState!=='ready'||loadedInterval!==intervalMinutes||displayTrades.length === 0) {
      return
    }

    for (const t of displayTrades) {
      const slot = candleBucket(t.timestamp, intervalMinutes)
      const effectiveSide = effectiveSideForChart(t)
      const defaultText = t.right
        ? `${t.right} ${t.side === 'BUY' ? 'B' : 'S'}`
        : (t.side === 'BUY' ? 'B' : 'S')
      const text = getMarkerText ? getMarkerText(t) : defaultText

      let markerPrice: number | undefined
      if (t.right) {
        // Options trade mirrored on underlying
        markerPrice = t.underlying_price ?? candles.find(c => (c.time as number) === slot)?.close
      } else {
        // Equity trade
        markerPrice = t.price
      }

      if (markerPrice === undefined) continue
      const position = 'inBar'

      try {
        const markerSeries = chart.addLineSeries({
          lineVisible: false,
          crosshairMarkerVisible: false,
          lastValueVisible: false,
          priceLineVisible: false,
        })
        markerSeries.setData([{ time: slot as Time, value: markerPrice }])
        markerSeries.setMarkers([{
          time: slot as Time,
          position,
          color: effectiveSide === 'BUY' ? '#FFFFFF' : '#00AAFF',
          shape: 'circle' as const,
          text,
          size: 0.6,
        }])
        tradeMarkerPoolRef.current.push(markerSeries)
      } catch { /* disposed */ }
    }
  }, [trades, candles, markerFilter, getMarkerText, intervalMinutes, historyState, loadedInterval])

  return (
    <div style={{
      position: 'relative',
      width: '100%',
      height: fillContainer ? '100%' : 'auto',
      display: 'flex',
      flexDirection: 'column',
      borderRadius: 6,
      overflow: 'hidden'
    }}>
      <ChartHistoryStatus state={historyState==='ready'&&loadedInterval!==intervalMinutes?'loading':historyState} interval={intervalMinutes} retry={()=>setHistoryRetry(n=>n+1)}/>
      <ChartToolbar title={title} isMaximized={isMaximized} onMaximize={onMaximize} tools={tools} {...(dayWeek ? { coarse, onCoarse: setCoarse } : {})} />
      {hasOptions && (
        <div style={{ display: 'flex', gap: 4, padding: '4px 8px', background: '#161b22', flexShrink: 0 }}>
          {(['all', 'CE', 'PE'] as const).map(f => (
            <button
              key={f}
              onClick={() => setMarkerFilter(f)}
              style={{
                padding: '2px 10px',
                borderRadius: 4,
                border: `1px solid ${markerFilter === f ? '#388bfd' : '#30363d'}`,
                background: markerFilter === f ? '#1f3a6e' : 'transparent',
                color: markerFilter === f ? '#79c0ff' : '#8b949e',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: markerFilter === f ? 600 : 400,
              }}
            >
              {f === 'all' ? 'All' : f}
            </button>
          ))}
        </div>
      )}
      <div ref={containerRef} style={{ width: '100%', flex: 1, minHeight: 0 }} />
    </div>
  )
}

// ── Options Chart ─────────────────────────────────────────────────────────────

export function WebsiteOptionsChart({
  symbol, date, strike, expiry, right, trades, historicalDays = 2,
  isMaximized = false, onMaximize, getMarkerText, fill = false, focusTime, drawingScope, drawingsReadOnly,
}: {
  drawingScope?: string
  drawingsReadOnly?: boolean
  symbol: string
  date: string
  strike: number
  expiry: string
  right: string
  trades: AnalysisTrade[]
  historicalDays?: number
  isMaximized?: boolean
  onMaximize?: () => void
  getMarkerText?: (trade: AnalysisTrade) => string
  fill?: boolean
  focusTime?: number
}) {
  const fillContainer = isMaximized || fill
  const api = useAnalysisApi()
  const { intervalMinutes = 3 } = useAnalysisEnvironment()
  const [historyState,setHistoryState]=useState<HistoryState>('loading')
  const [historyRetry,setHistoryRetry]=useState(0)
  const [loadedInterval,setLoadedInterval]=useState<number|null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const tradeMarkerPoolRef = useRef<ISeriesApi<'Line'>[]>([])
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const tools = useLightweightTools(useLightweightStore({ symbol, right, strike, expiry, scope: drawingScope, readOnly: drawingsReadOnly }))

  useEffect(() => {
    if (!containerRef.current) return
    const w = containerRef.current.clientWidth
    const h = fillContainer ? (containerRef.current.clientHeight || 300) : Math.max(300, Math.floor(w * 0.6))
    const chart = createChart(containerRef.current, {
      width: w,
      height: h,
      layout: { background: { color: '#0d1117' }, textColor: '#e6edf3' },
      grid: { vertLines: { color: '#1e2732' }, horzLines: { color: '#1e2732' } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#30363d' },
      crosshair: { mode: 0 },
    })
    const series = chart.addCandlestickSeries({
      upColor: '#26a641', downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#26a641', wickDownColor: '#f85149',
    })
    const ema9 = chart.addLineSeries({
      color: '#f0883e', lineWidth: 1,
      lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false,
    })
    const ema21 = chart.addLineSeries({
      color: '#79c0ff', lineWidth: 1,
      lastValueVisible: false, priceLineVisible: false,
      crosshairMarkerVisible: false,
    })
    const markerSeries = chart.addLineSeries({
      lineVisible: false, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    })

    chartRef.current = chart
    seriesRef.current = series
    ema9Ref.current = ema9
    ema21Ref.current = ema21
    tradeMarkerPoolRef.current = [markerSeries]
    const detachTools = tools.attach(chart, series)

    const ro = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect
      const newHeight = fillContainer ? height : Math.max(300, Math.floor(width * 0.6))
      chart.applyOptions({ width, height: newHeight })
    })
    ro.observe(containerRef.current)

    return () => {
      ro.disconnect()
      for (const s of tradeMarkerPoolRef.current) {
        try { chart.removeSeries(s) } catch { /* disposed */ }
      }
      tradeMarkerPoolRef.current = []
      ema9Ref.current = null
      ema21Ref.current = null
      detachTools()
      chart.remove()
    }
  }, [isMaximized, fill])

  // EMA 9/21 is now toggleable (still on by default). The chart is recreated on maximize, hence isMaximized.
  useEffect(() => {
    ema9Ref.current?.applyOptions({ visible: tools.showEma })
    ema21Ref.current?.applyOptions({ visible: tools.showEma })
  }, [tools.showEma, isMaximized])

  useEffect(() => {
    if (!seriesRef.current || !symbol || !date || !strike || !expiry || !right) return
    let cancelled = false
    setHistoryState('loading');setLoadedInterval(null)
    seriesRef.current.setData([]);ema9Ref.current?.setData([]);ema21Ref.current?.setData([]);tools.setVolumeData([])
    tradeMarkerPoolRef.current.forEach(marker=>{try{chartRef.current?.removeSeries(marker)}catch{}});tradeMarkerPoolRef.current=[]
    ;(async () => {
      try {
        const toCandle = (c: OHLCCandle): CandlestickData & { volume?: number | null } => ({
          time: c.time as Time,
          open: c.open, high: c.high, low: c.low, close: c.close,
          volume: c.volume,
        })
        const histResp = await api.getOptionsHistorical(symbol, date, strike, expiry, right, intervalMinutes, historicalDays)
        if (cancelled || !seriesRef.current) return

        const byTime = new Map<number, CandlestickData & { volume?: number | null }>()
        histResp.candles.map(toCandle).forEach(c => byTime.set(c.time as number, c))
        const sorted = Array.from(byTime.values()).sort(
          (a, b) => (a.time as number) - (b.time as number)
        )
        setLoadedInterval(intervalMinutes);setHistoryState(sorted.length?'ready':'empty')
        if (sorted.length > 0) {
          seriesRef.current.setData(sorted)
          tools.setVolumeData(toVolumeCandles(sorted))

          const closes = sorted.map(c => c.close)
          const ema9Vals = computeEMA(closes, 9)
          const ema21Vals = computeEMA(closes, 21)
          const ema9Data = sorted
            .map((c, i) => ({ time: c.time, value: ema9Vals[i] }))
            .filter((d): d is LineData => d.value !== null)
          const ema21Data = sorted
            .map((c, i) => ({ time: c.time, value: ema21Vals[i] }))
            .filter((d): d is LineData => d.value !== null)
          ema9Ref.current?.setData(ema9Data)
          ema21Ref.current?.setData(ema21Data)

          applyDefaultView(chartRef.current, sorted.map(c => c.time as number), date, intervalMinutes)
        }
      } catch { if(!cancelled)setHistoryState('error') }
    })()
    return () => { cancelled = true }
  }, [api, symbol, date, strike, expiry, right, historicalDays, intervalMinutes, historyRetry])

  // Centre on the requested time (e.g. the round trip being labeled) once this interval's candles are drawn.
  useEffect(() => {
    if (focusTime == null || historyState !== 'ready' || loadedInterval !== intervalMinutes) return
    const bar = intervalMinutes * 60
    const slot = Math.floor(focusTime / bar) * bar
    try { chartRef.current?.timeScale().setVisibleRange({ from: (slot - 45 * bar) as Time, to: (slot + 45 * bar) as Time }) } catch { /* range outside the loaded data */ }
  }, [focusTime, historyState, loadedInterval, intervalMinutes])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return

    for (const s of tradeMarkerPoolRef.current) {
      try { chart.removeSeries(s) } catch { /* disposed */ }
    }
    tradeMarkerPoolRef.current = []

    if (historyState!=='ready'||loadedInterval!==intervalMinutes||trades.length === 0) {
      return
    }

    const intervalSecs = intervalMinutes * 60

    for (const t of trades) {
      const slot = Math.floor(t.timestamp / intervalSecs) * intervalSecs
      try {
        const markerSeries = chart.addLineSeries({
          lineVisible: false,
          crosshairMarkerVisible: false,
          lastValueVisible: false,
          priceLineVisible: false,
        })
        markerSeries.setData([{ time: slot as Time, value: t.price }])
        markerSeries.setMarkers([{
          time: slot as Time,
          position: 'inBar' as const,
          color: t.side === 'BUY' ? '#FFFFFF' : '#00AAFF',
          shape: 'circle' as const,
          text: getMarkerText ? getMarkerText(t) : (t.side === 'BUY' ? 'B' : 'S'),
          size: 0.6,
        }])
        tradeMarkerPoolRef.current.push(markerSeries)
      } catch { /* disposed */ }
    }
  }, [trades, getMarkerText, intervalMinutes, historyState, loadedInterval])

  return (
    <div style={{
      position: 'relative',
      width: '100%',
      height: fillContainer ? '100%' : 'auto',
      display: 'flex',
      flexDirection: 'column',
      borderRadius: 6,
      overflow: 'hidden'
    }}>
      <ChartHistoryStatus state={historyState==='ready'&&loadedInterval!==intervalMinutes?'loading':historyState} interval={intervalMinutes} retry={()=>setHistoryRetry(n=>n+1)}/>
      <ChartToolbar
        title={`${right} ${strike}`}
        isMaximized={isMaximized}
        onMaximize={onMaximize}
        tools={tools}
      />
      <div ref={containerRef} style={{ width: '100%', flex: 1, minHeight: 0 }} />
    </div>
  )
}

// ── Chart Panel (split layout + maximize) ────────────────────────────────────

interface OptionTab {
  key: string
  label: string
  right: string
  strike: number
  expiry: string
  trades: AnalysisTrade[]
}

export function WebsiteAnalysisChartPanel({
  symbol, date, allTrades, isOptions, historicalDays = 2, drawingScope, drawingsReadOnly, extraContracts, dayWeek,
}: {
  dayWeek?: boolean
  extraContracts?: ExtraContract[]
  drawingScope?: string
  drawingsReadOnly?: boolean
  symbol: string
  date: string
  allTrades: AnalysisTrade[]
  isOptions: boolean
  historicalDays?: number
}) {
  const optionTabs = useMemo<OptionTab[]>(() => {
    if (!isOptions) return []
    const tabMap = new Map<string, OptionTab>()
    for (const t of allTrades) {
      if (!t.right || t.strike == null || !t.expiry) continue
      const key = `${t.right}-${t.strike}-${t.expiry}`
      if (!tabMap.has(key)) {
        tabMap.set(key, { key, label: `${t.right} ${t.strike}`, right: t.right, strike: t.strike, expiry: t.expiry, trades: [] })
      }
      tabMap.get(key)!.trades.push(t)
    }
    for (const c of extraContracts ?? []) {
      const key = `${c.right}-${c.strike}-${c.expiry}`
      if (!tabMap.has(key)) tabMap.set(key, { key, label: `${c.right} ${c.strike}`, right: c.right, strike: c.strike, expiry: c.expiry, trades: [] })
    }
    return Array.from(tabMap.values()).sort((a, b) => {
      if (a.right !== b.right) return a.right === 'CE' ? -1 : 1
      return a.strike - b.strike
    })
  }, [allTrades, isOptions, extraContracts])

  const [activeTab, setActiveTab] = useState<string>('')
  const [maximizedChart, setMaximizedChart] = useState<'underlying' | string | null>(null)

  useEffect(() => {
    if (optionTabs.length > 0 && !optionTabs.find(t => t.key === activeTab)) {
      setActiveTab(optionTabs[0].key)
    }
  }, [optionTabs, activeTab])

  useEffect(() => {
    if (!maximizedChart) return
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setMaximizedChart(null) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [maximizedChart])

  const activeTabData = optionTabs.find(t => t.key === activeTab) ?? null

  // ── Fullscreen overlay ────────────────────────────────────────────────────
  if (maximizedChart) {
    const isUnderlying = maximizedChart === 'underlying'
    const optTab = isUnderlying ? null : optionTabs.find(t => t.key === maximizedChart) ?? null
    const overlayTitle = isUnderlying ? 'Underlying' : (optTab?.label ?? '')

    return (
      <div style={{ position: 'fixed', inset: 0, zIndex: 2000, background: '#0d1117', display: 'flex', flexDirection: 'column' }}>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '8px 16px', background: '#161b22', borderBottom: '1px solid #30363d',
          flexShrink: 0,
        }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#e6edf3' }}>{overlayTitle}</span>
          <span style={{ fontSize: 12, color: '#484f58' }}>{symbol} · {date}</span>
          <div style={{ flex: 1 }} />
          <button
            onClick={() => setMaximizedChart(null)}
            title="Restore"
            style={{
              background: '#58a6ff', border: '1px solid #58a6ff', color: '#0d1117',
              borderRadius: 6, padding: '4px 12px', cursor: 'pointer', fontSize: 13, fontWeight: 800,
            }}
          >
            ⤡ Restore
          </button>
        </div>
        <div style={{ flex: 1, padding: 8, overflow: 'hidden' }}>
          {isUnderlying ? (
            <WebsiteAnalysisChart
              symbol={symbol} date={date} trades={allTrades}
              historicalDays={historicalDays} title="Underlying" drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly} dayWeek={dayWeek}
              isMaximized onMaximize={() => setMaximizedChart(null)}
            />
          ) : optTab ? (
            <WebsiteOptionsChart
              symbol={symbol} date={date}
              strike={optTab.strike} expiry={optTab.expiry} right={optTab.right}
              trades={optTab.trades} historicalDays={historicalDays} drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly}
              isMaximized onMaximize={() => setMaximizedChart(null)}
            />
          ) : null}
        </div>
      </div>
    )
  }

  // ── Equity: single chart ──────────────────────────────────────────────────
  if (!isOptions || optionTabs.length === 0) {
    return (
      <div style={{ marginTop: 8 }}>
        <WebsiteAnalysisChart
          symbol={symbol} date={date} trades={allTrades}
          historicalDays={historicalDays} title="Underlying" drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly} dayWeek={dayWeek}
          onMaximize={() => setMaximizedChart('underlying')}
        />
      </div>
    )
  }

  // ── Options: side-by-side ─────────────────────────────────────────────────
  return (
    <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
      {/* Underlying — left */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <WebsiteAnalysisChart
          symbol={symbol} date={date} trades={allTrades}
          historicalDays={historicalDays} title="Underlying" drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly} dayWeek={dayWeek}
          onMaximize={() => setMaximizedChart('underlying')}
        />
      </div>

      {/* Options — right */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 4, marginBottom: 4, flexWrap: 'wrap' }}>
          {optionTabs.map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              style={{
                padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                cursor: 'pointer', border: 'none',
                background: tab.key === activeTab ? '#58a6ff' : '#21262d',
                color: tab.key === activeTab ? '#0d1117' : '#8b949e',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {activeTabData && (
          <WebsiteOptionsChart
            key={activeTab}
            symbol={symbol} date={date}
            strike={activeTabData.strike} expiry={activeTabData.expiry} right={activeTabData.right}
            trades={activeTabData.trades} historicalDays={historicalDays} drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly}
            onMaximize={() => setMaximizedChart(activeTab)}
          />
        )}
      </div>
    </div>
  )
}
