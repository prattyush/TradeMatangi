import { bindChartMenu, ChartMenuButton, useChartMenuGesture, type MenuPoint } from '../../../shared/charts/ChartMenuGesture'
import { targetSizeLabel } from '../../../shared/charts/targetSize'
import { pnlMilestone } from '../../../shared/pnlMilestone'
import { applyDefaultView } from './chartViewport'
import type { PnlDisplaySettings } from '../hooks/useTradingDisplaySettings'
import { snapSwingPrice, swingOrderTick } from '../../../shared/swingOrderPrice'
import { flashError } from '../services/notifications'
import { recordPerformance } from '../services/performanceDiagnostics'
import { openPositionTrades, RecentLiveTicks, reconcileChartObjects } from '../services/tradingChartState'
import { rememberChartData } from '../services/chartDataCache'
import { makeLoadOlder } from '../../../shared/browse/underlyingPaging'
import { SCROLL_BACK_MAX_BARS } from '../../../shared/charts/historyTools'
import { desktopDrawingRequest } from '../services/desktopDrawingRequest'
import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { attachRectangle, type RectanglePrimitive } from '../indicators/rectanglePrimitive'
import { LightweightDrawControls, useLightweightDrawing } from './analysis/LightweightChartTools'
import LineShiftBar, { type LineSelection } from './LineShiftBar'
import { nearestLine, stoplossSideProblem } from './lineShiftRules'
import type { LwStore } from './analysis/lightweightDrawings'
import {
  createChart,
  IChartApi,
  ISeriesApi,
  CandlestickData,
  LineData,
  Time,
  MouseEventParams,
  IPriceLine,
  LineStyle,
  type SeriesMarker,
  type LineSeriesPartialOptions,
  type PriceLineOptions,
} from 'lightweight-charts'
import api, { OHLCCandle, TickEvent, BarCandle, Trade, Order, Position, StrategyResponse } from '../services/api'
import { PositionPnlPrimitive } from '../indicators/positionPnlPrimitive'
import { attachVolumeStudies, type VolumeStudies } from '../indicators/volumeStudies'
import { VWAP_COLOR, type VolumeCandle } from '../indicators/vwap'
import { positionPnlLevels, projectedTotalPnlPctAtTarget, pnlTargetLevels, parsePnlTargets } from '../indicators/positionPnlLevels'
import { exitOrderLineLabel, milestoneExitCrossesRisk } from '../orderLineLabel'
import { replayAsOfTime } from '../replayAsOf'
import {
  computeOptionsRocComparison,
  IndicatorCandle,
  ROC_COMPARISON_META,
  RocComparisonKey,
  RocRatioMode,
  RocSeries,
} from '../indicators/optionsRoc'

export type PaneType = 'equity' | 'options'

export interface ChartVisibleRange {
  from: Time
  to: Time
}

export interface LightweightChartState {
  drawings?: SavedDrawing[]
  showEma?: boolean
  showVwap?: boolean
  showVolume?: boolean
  showPositionLevels?: boolean
  showPnlTargets?: boolean
  activeRatioIndicators?: RocComparisonKey[]
  expandedRatioIndicator?: RocComparisonKey | null
}
export interface Props {
  lightweightState?: { current: LightweightChartState }
  candleAnchorSeconds?:number
  defaultShowAllMarkers?:boolean
  externalTradeMarkers?: boolean
  externalCandles?: { time: number; open: number; high: number; low: number; close: number; volume?: number }[]
  /** Browse: a control placed first in the pane toolbar (no row of its own). */
  headerStart?: React.ReactNode
  /** Live trading: a control placed just before the Maximize button (the per-chart guardrails dropdown). */
  headerEnd?: React.ReactNode
  externalLoading?: boolean
  externalMessage?: string
  externalLoadOlder?: (before: number) => Promise<unknown>
  /** The "History tools on trading charts" setting allows this session type: this pane (underlying only) loads older minute candles when scrolled to its left edge. */
  historyEnabled?: boolean
  drawingStorageKey?: string
  /**
   * Save the drawings to the database, shared with the KLine chart (same records), instead of keeping them in this browser. `drawingStore` is where
   * (null while the symbol's kind is looked up: the drawings stay on the chart until it arrives). Without `persistDrawings` the chart is as before.
   */
  persistDrawings?: boolean
  drawingStore?: LwStore | null

  historyMode?: 'live' | 'replay'
  symbol: string
  tradingDate: string
  startTime: string | null
  intervalMinutes: number
  latestTick: TickEvent | null   // pre-filtered by caller: null if not for this pane
  completedBar?: BarCandle | null  // stepwise: full OHLC for the just-completed bar
  onPriceUpdate?: (price: number) => void
  height?: number
  // Options pane config
  paneType?: PaneType | "futures"
  strike?: number
  expiry?: string
  right?: 'CE' | 'PE'
  // Active pane highlighting
  isActive?: boolean
  onActivate?: () => void
  // Trade markers
  trades?: Trade[]
  markerSessionKey?: string
  onRatioIndicatorsChange?: (keys: RocComparisonKey[]) => void
  // Open order price lines
  onSwingOrderDrag?: (order: Order, price: number) => Promise<void>
  onOrderSelect?: (order: Order) => void
  /** Phase 28 Sprint 15: click a strategy target line or a pending order line, **Shift**, then click the new price. */
  onOrderShift?: (order: Order, price: number) => Promise<unknown>
  onStrategyShift?: (id: string, price: number) => Promise<void>
  /** Strategies whose price is being saved (a line on one of them is not picked). */
  pendingStrategyIds?: ReadonlySet<string>
  openOrders?: Order[]
  targetProfitStrategies?: StrategyResponse[]
  strategyPosition?: Position
  strategyPositionCE?: Position
  strategyPositionPE?: Position
  strategyPaneActive?: boolean
  // Price-pick mode: when non-null, a chart click calls this instead of draw mode
  onCancelPricePick?: () => void
  onPriceSelect?: ((price: number) => void) | null
  pricePickLabel?: string
  // The PWA uses double-click/tap; other surfaces retain right-click.
  onContextMenu?: (price: number, screenX: number, screenY: number, ctx: {
    paneType: string; right?: 'CE' | 'PE'; hasPosition: boolean; hasOpenOrders: boolean; hasSLOrders: boolean
  }) => void
  // Maximize / restore this pane
  onMaximize?: () => void
  isMaximized?: boolean
  // Pane reordering: arrow buttons next to maximize
  swapTargets?: { dir: string; onClick: () => void }[]
  // For mid-session panes: timestamp from which live ticks begin (candles before this are history)
  liveFromTs?: number
  // Increment to trigger a manual data reload (fixes phantom candle after strike change)
  onManualRefresh?: () => void
  /** CE/PE panes only: re-pick this pane's strike with the start-time rule.
   *  Resolves to an optional notice (e.g. "already at best strike"); rejects with a message. */
  onReselectStrike?: () => Promise<string | void>
  reloadKey?: number
  // Interval change callback — parent updates pane intervalMinutes
  onIntervalChange?: (minutes: number) => void
  // Number of prior trading days to load for chart context (default 2)
  historicalDays?: number
  // Latest equity tick timestamp — used as fallback cutoff when this pane's latestTick is null
  currentSimTime?: number | null
  // Position for this pane — used to annotate stoploss label with projected P&L
  position?: Position
  pnlPctMode?: boolean
  /** P&L display settings: Milestones mode shows the DAY level, and the bar label can be switched off. */
  pnlDisplay?: PnlDisplaySettings
  /** Comma-separated target day-P&L values from Settings → Display. */
  pnlTargetLevels?: string
  sessionCapital?: number
  brokeragePerOrder?: number
  aggregatePnl?: number
  positionLevelsMatch?: boolean
  pnl?: number
  pnlAvailable?: boolean
  onCandlesChange?: (candles: IndicatorCandle[]) => void
  ratioCandles?: {
    underlying: IndicatorCandle[]
    ce: IndicatorCandle[] | null
    pe: IndicatorCandle[] | null
    anchor: IndicatorCandle[]
  } | null
  ratioMode?: RocRatioMode
  initialVisibleRange?: ChartVisibleRange | null
  onVisibleRangeChange?: (range: ChartVisibleRange) => void
}

type DrawMode = 'none' | 'hline' | 'trendline' | 'fibretracement' | 'rect' | 'buymarker' | 'sellmarker' | 'rrindicator'

type Drawing =
  | { type: 'hline'; ref: IPriceLine }
  | { type: 'trendline' | 'fibretracement' | 'rrindicator'; refs: ISeriesApi<'Line'>[] }
  | { type: 'rect'; ref: RectanglePrimitive }
  | { type: 'buymarker' | 'sellmarker'; ref: ISeriesApi<'Line'> }

type SavedLine = { data: LineData<Time>[]; options?: LineSeriesPartialOptions; markers?: SeriesMarker<Time>[] }
type SavedDrawing =
  | { type: 'hline'; price: number; options?: Partial<PriceLineOptions> }
  | { type: 'rect'; p1: { time: number; price: number }; p2: { time: number; price: number } }
  | { type: Exclude<DrawMode, 'none' | 'hline' | 'rect'>; lines: LineData<Time>[][]; series?: SavedLine[] }
const saveLine = (ref: ISeriesApi<'Line'>): SavedLine => {
  const o = ref.options()
  return { data: ref.data() as LineData<Time>[], markers: ref.markers(), options: {
    color: o.color, lineWidth: o.lineWidth, lineStyle: o.lineStyle,
    lineVisible: o.lineVisible, crosshairMarkerVisible: o.crosshairMarkerVisible,
    priceLineVisible: o.priceLineVisible, lastValueVisible: o.lastValueVisible,
  } }
}

const FIB_LEVELS = [
  { ratio: 0,    color: '#e6edf3', label: '0' },
  { ratio: 0.25, color: '#34d399', label: '25' },
  { ratio: 0.5,  color: '#60a5fa', label: '50' },
  { ratio: 0.75, color: '#fbbf24', label: '75' },
  { ratio: 1.0,  color: '#e6edf3', label: '100' },
]

const DRAW_LABEL: Partial<Record<DrawMode, string>> = {
  hline: 'H-Line', trendline: 'Trend',
  fibretracement: 'Fib', rect: 'Rectangle',
  buymarker: 'Buy Mark', sellmarker: 'Sell Mark',
  rrindicator: 'R:R',
}

const CANDLE_INTERVAL_SECS = (m: number) => m * 60
const RATIO_PANEL_HEIGHT_RATIO = 0.18
const RATIO_PANEL_EXPANDED_HEIGHT_RATIO = 0.25
const MIN_RATIO_PANEL_HEIGHT = 90


function historicalCacheKey(symbol: string, tradingDate: string, intervalMinutes: number, historicalDays?: number) {
  return `hist:${symbol}:${tradingDate}:${intervalMinutes}:${historicalDays ?? ''}`
}

function preSessionCacheKey(symbol: string, tradingDate: string, startTime: string, intervalMinutes: number) {
  return `pre:${symbol}:${tradingDate}:${startTime}:${intervalMinutes}`
}

function optionsCacheKey(symbol: string, tradingDate: string, strike: number, expiry: string, right: string, intervalMinutes: number, historicalDays?: number) {
  return `opt:${symbol}:${tradingDate}:${strike}:${expiry}:${right}:${intervalMinutes}:${historicalDays ?? ''}`
}

function toCandle(c: OHLCCandle): CandlestickData {
  return { time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close }
}

function toVolumeCandle(c: OHLCCandle): VolumeCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }
}

function toIndicatorCandle(c: OHLCCandle | BarCandle): IndicatorCandle {
  return {
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  }
}

function mergeRecentTicksIntoHistory(candles: OHLCCandle[], ticks: TickEvent[], intervalMinutes: number): OHLCCandle[] {
  const intervalSecs = intervalMinutes * 60
  const backendTimes = new Set(candles.map(candle => candle.time))
  const byTime = new Map(candles.map(candle => [candle.time, { ...candle }]))
  for (const tick of ticks) {
    const time = Math.floor(tick.time / intervalSecs) * intervalSecs
    if (backendTimes.has(time)) continue
    const current = byTime.get(time)
    // A refresh response is authoritative for every bucket it contains.
    // The bounded browser tick cache only fills a backend-lagging or absent
    // tail; it must not rewrite a returned candle's OHLC values.
    byTime.set(time, current
      ? { time, open: current.open, high: Math.max(current.high, tick.high), low: Math.min(current.low, tick.low), close: tick.close }
      : { time, open: tick.open, high: tick.high, low: tick.low, close: tick.close })
  }
  return [...byTime.values()].sort((left, right) => left.time - right.time)
}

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

function orderDisplayPrice(order: Order): number {
  return order.order_type === 'LIMIT' ? order.limit_price : order.trigger_price
}

function isExitOrderForPosition(order: Order, position?: Position): position is Position {
  return !!position &&
    position.side !== 'FLAT' &&
    ((position.side === 'LONG' && order.side === 'SELL') ||
      (position.side === 'SHORT' && order.side === 'BUY'))
}

function formatProjectedPnl(pnl: number, pnlPctMode?: boolean, sessionCapital?: number): string {
  if (pnlPctMode && sessionCapital && sessionCapital > 0) {
    const pct = (pnl / sessionCapital) * 100
    return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`
  }
  return `${pnl >= 0 ? '+' : ''}${Math.round(pnl)}`
}

function targetProfitLinePrice(strategy: StrategyResponse, position?: Position, sessionCapital?: number): number | null {
  const value = strategy.target_profit_value
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  let price = value
  if (strategy.target_profit_is_pct) {
    if (!position || position.side === 'FLAT' || position.quantity <= 0 || !sessionCapital || sessionCapital <= 0) return null
    const targetPnl = value / 100 * sessionCapital
    price = position.avg_entry_price + (position.side === 'LONG' ? 1 : -1) * targetPnl / position.quantity
  }
  // Keep the displayed level aligned with the backend's ₹0.05 trigger tick.
  return Math.round(Math.ceil(Math.round(price / 0.05 * 1e10) / 1e10) * 0.05 * 100) / 100
}

function targetProfitLineLabel(strategy: StrategyResponse, price: number, position?: Position, pnlPctMode?: boolean, sessionCapital?: number, aggregatePnl?: number, currentPrice?: number, brokeragePerOrder = 0): string {
  if (!pnlPctMode) return `TP ${targetSizeLabel(strategy.target_profit_size)} ${price.toFixed(2)}`
  if (!position || position.side === 'FLAT' || position.quantity <= 0 || !sessionCapital || sessionCapital <= 0) return `TP ${targetSizeLabel(strategy.target_profit_size)} ${price.toFixed(2)}`
  const positionPct = strategy.target_profit_is_pct
    ? `+${strategy.target_profit_value}%`
    : formatProjectedPnl((position.side === 'LONG' ? 1 : -1) * (price - position.avg_entry_price) * position.quantity, true, sessionCapital)
  const totalPct = aggregatePnl !== undefined && currentPrice !== undefined
    ? projectedTotalPnlPctAtTarget(position, currentPrice, price, aggregatePnl, sessionCapital, brokeragePerOrder)
    : null
  const totalLabel = totalPct === null ? '' : ` / ${totalPct >= 0 ? '+' : ''}${totalPct.toFixed(1)}%`
  return `TP ${targetSizeLabel(strategy.target_profit_size)} ${positionPct}${totalLabel}`
}

function orderLineTypeLabel(order: Order): string {
  if (order.is_stoploss || order.order_type === 'STOPLOSS') return 'SL'
  return order.order_type === 'LIMIT' ? 'L' : 'T'
}

function indicatorKeysForPane(paneType: PaneType | "futures", right?: 'CE' | 'PE'): RocComparisonKey[] {
  if (paneType === 'equity') return ['underlying_ce', 'underlying_pe', 'ce_ul_pe_ul']
  if (right === 'CE') return ['underlying_ce', 'ce_pe', 'ce_ul_pe_ul']
  if (right === 'PE') return ['underlying_pe', 'ce_pe', 'ce_ul_pe_ul']
  return []
}

function hasIndicatorData(key: RocComparisonKey, ratioCandles?: Props['ratioCandles']): boolean {
  if (!ratioCandles) return false
  if (key === 'underlying_ce') return !!ratioCandles.ce && ratioCandles.ce.length > 0
  if (key === 'underlying_pe') return !!ratioCandles.pe && ratioCandles.pe.length > 0
  if (key === 'ce_pe') return !!ratioCandles.ce && ratioCandles.ce.length > 0 && !!ratioCandles.pe && ratioCandles.pe.length > 0
  return !!ratioCandles.ce && ratioCandles.ce.length > 0 && !!ratioCandles.pe && ratioCandles.pe.length > 0
}

function RatioIndicatorPanel({ comparison, series, ratioMode, height, expanded, onToggleExpand, visibleRange }: {
  comparison: RocComparisonKey
  series: RocSeries[]
  ratioMode: RocRatioMode
  height: number
  expanded: boolean
  onToggleExpand: () => void
  visibleRange: { from: Time; to: Time } | null
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRefs = useRef<Map<string, ISeriesApi<'Line'>>>(new Map())
  const fittedRef = useRef(false)
  const meta = ROC_COMPARISON_META[comparison]

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const chart = createChart(el, {
      width: el.clientWidth || 500,
      height: Math.max(40, height - 30),
      layout: { background: { color: '#0d1117' }, textColor: '#8b949e', fontSize: 12, fontFamily: 'Arial, sans-serif' },
      grid: { vertLines: { color: '#1e2732' }, horzLines: { color: '#1e2732' } },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: '#30363d' },
      timeScale: { borderColor: '#30363d', timeVisible: true, secondsVisible: false },
      localization: { priceFormatter: (price: number) => price.toFixed(2) },
    })
    chartRef.current = chart

    const ro = new ResizeObserver(entries => {
      const w = entries[0].contentRect.width
      if (w > 0) chart.applyOptions({ width: w })
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.remove()
      chartRef.current = null
      seriesRefs.current.clear()
    }
  }, [])

  useEffect(() => {
    chartRef.current?.applyOptions({ height: Math.max(40, height - 30) })
  }, [height])

  useEffect(() => {
    if (!visibleRange) return
    try {
      chartRef.current?.timeScale().setVisibleRange(visibleRange)
    } catch { /* ratio chart may not have data for the parent range yet */ }
  }, [visibleRange])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const nextKeys = new Set(series.map(item => item.key))
    for (const [key, line] of seriesRefs.current) {
      if (!nextKeys.has(key)) {
        try { chart.removeSeries(line) } catch {}
        seriesRefs.current.delete(key)
      }
    }
    for (const item of series) {
      let line = seriesRefs.current.get(item.key)
      if (!line) {
        line = chart.addLineSeries({
          color: item.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
        })
        seriesRefs.current.set(item.key, line)
      } else {
        line.applyOptions({ color: item.color })
      }
      line.setData(item.points.map(p => ({ time: p.time as Time, value: p.value })))
    }
    if (!fittedRef.current && series.some(item => item.points.length > 0)) {
      chart.timeScale().fitContent()
      fittedRef.current = true
    }
  }, [series])

  const last = series
    .map(item => item.points.length ? { label: item.label, color: item.color, value: item.points[item.points.length - 1].value } : null)
    .filter((item): item is { label: string; color: string; value: number } => item !== null)

  return (
    <div style={{
      height, minHeight: height,
      border: '1px solid #21262d', background: '#0d1117',
      display: 'flex', flexDirection: 'column', position: 'relative',
      flex: expanded ? '0 0 100%' : '1 1 0',
      minWidth: expanded ? '100%' : 0,
    }}>
      <div style={{
        height: 28, display: 'flex', alignItems: 'center', gap: 8,
        padding: '3px 8px', background: '#161b22', borderBottom: '1px solid #21262d',
      }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: meta.color }} />
        <span style={{ fontSize: 11, color: '#e6edf3', fontWeight: 700 }}>{meta.label}</span>
        <span style={{ fontSize: 10, color: '#8b949e' }}>{ratioMode === 'raw' ? 'Raw' : 'Normalized'}</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {last.map(item => (
            <span key={item.label} style={{ fontSize: 10, color: item.color, fontVariantNumeric: 'tabular-nums' }}>
              {item.value.toFixed(2)}
            </span>
          ))}
        </div>
        <button
          onClick={e => { e.stopPropagation(); onToggleExpand() }}
          title={expanded ? 'Restore split indicator view' : 'Focus this indicator'}
          style={{
            padding: '1px 6px', fontSize: 11, borderRadius: 4,
            border: `1px solid ${expanded ? meta.color : '#30363d'}`,
            background: 'transparent', color: expanded ? meta.color : '#8b949e',
            cursor: 'pointer',
          }}
        >
          {expanded ? '⤡' : '⤢'}
        </button>
      </div>
      {last.length === 0 && (
        <div style={{ position: 'absolute', top: 45, left: 10, fontSize: 11, color: '#484f58' }}>
          No comparable ratio points
        </div>
      )}
      <div ref={containerRef} style={{ flex: 1, minHeight: 0, width: '100%' }} />
    </div>
  )
}

export default function Chart({
  lightweightState,
  candleAnchorSeconds=0, defaultShowAllMarkers=false, externalTradeMarkers=false, externalCandles, externalLoading, externalMessage, externalLoadOlder, historyEnabled=false, drawingStorageKey, persistDrawings = false, drawingStore, headerStart, headerEnd,
  symbol, tradingDate, startTime, intervalMinutes, historyMode = 'replay',
  latestTick, completedBar, onPriceUpdate, height = 380,
  paneType = 'equity', strike, expiry, right, onReselectStrike,
  isActive = false, onActivate,
  trades = [],
  markerSessionKey,
  onRatioIndicatorsChange,
  openOrders,
  onOrderSelect,
  onOrderShift,
  onStrategyShift,
  pendingStrategyIds,
  onSwingOrderDrag,
  targetProfitStrategies,
  strategyPosition,
  strategyPositionCE,
  strategyPositionPE,
  strategyPaneActive = false,
  onCancelPricePick,
  onPriceSelect = null,
  pricePickLabel,
  onContextMenu,
  onMaximize,
  isMaximized = false,
  swapTargets,
  liveFromTs,
  reloadKey = 0,
  onManualRefresh,
  onIntervalChange,
  historicalDays,
  currentSimTime,
  position,
  pnlPctMode,
  pnlDisplay,
  pnlTargetLevels: pnlTargetLevelsSetting,
  sessionCapital,
  brokeragePerOrder = 0,
  aggregatePnl,
  positionLevelsMatch = true,
  pnl = 0,
  pnlAvailable = true,
  onCandlesChange,
  ratioCandles = null,
  ratioMode = 'normalized',
  initialVisibleRange,
  onVisibleRangeChange,
}: Props) {
  const menuGesture = useChartMenuGesture()
  recordPerformance('chart-render')
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const liveWindowRef = useRef<{ start: number; open: number; high: number; low: number; close: number; volume?: number; tickedThrough?: number } | null>(null)
  const volumeStudiesRef = useRef<VolumeStudies | null>(null)
  const recentLiveTicksRef = useRef(new RecentLiveTicks())
  const lastEma9Ref = useRef<number | null>(null)
  const lastEma21Ref = useRef<number | null>(null)
  const candleTimesRef = useRef<number[]>([])
  const positionPnlPrimitiveRef = useRef<PositionPnlPrimitive | null>(null)
  const pnlTargetPrimitiveRef = useRef<PositionPnlPrimitive | null>(null)
  const latestTickRef = useRef(latestTick)
  const currentSimTimeRef = useRef(currentSimTime)
  const drawModeRef = useRef<DrawMode>('none')
  const drawPtsRef = useRef<{ time: number; price: number }[]>([])
  const drawingsRef = useRef<Drawing[]>([])
  // Saved to the database: the shared controller draws, loads and saves them, so the local copy below is not kept.
  const persistDrawingsRef = useRef(persistDrawings)
  const drawingTools = useLightweightDrawing(persistDrawings ? drawingStore ?? null : null)
  const drawingToolsRef = useRef(drawingTools)
  drawingToolsRef.current = drawingTools
  // The rectangle "Draw block rectangle" reports needs this chart's candle length.
  useEffect(() => { drawingTools.setIntervalSecs(intervalMinutes * 60) })
  const sharedDrawModeRef = useRef(drawingTools.state.mode)
  sharedDrawModeRef.current = drawingTools.state.mode
  useEffect(() => {
    if (persistDrawings || (!drawingStorageKey && !lightweightState)) return
    const save = () => {
      const drawings: SavedDrawing[] = drawingsRef.current.map(d => {
        if (d.type === 'hline') return { type: d.type, price: d.ref.options().price, options: d.ref.options() }
        if (d.type === 'rect') return { type: 'rect', ...d.ref.toJSON() }
        const series = ('refs' in d ? d.refs : [d.ref]).map(saveLine)
        return { type: d.type, lines: series.map(s => s.data), series }
      })
      if(lightweightState)lightweightState.current.drawings=drawings
      if(drawingStorageKey)try { localStorage.setItem(drawingStorageKey,JSON.stringify(drawings)) } catch { /* Storage can be disabled. */ }
    }
    // Day only needs an in-memory handoff on unmount. Preserve Swing's existing local-save behavior.
    if(!drawingStorageKey)return save
    const timer=setInterval(save,1000)
    return ()=>{clearInterval(timer);save()}
  },[drawingStorageKey,lightweightState,persistDrawings])
  const ignoreNextClickRef = useRef(false)
  const tradeMarkerPool = useRef(new Map<string, { object: ISeriesApi<'Line'>; signature: string }>())
  const [showAllMarkers, setShowAllMarkers] = useState(defaultShowAllMarkers)
  const visibleTrades = useMemo(() => (externalTradeMarkers || showAllMarkers) ? trades : openPositionTrades(trades), [trades, showAllMarkers, externalTradeMarkers])
  useEffect(() => { setShowAllMarkers(defaultShowAllMarkers) }, [markerSessionKey, symbol, paneType, right, strike, expiry])
  const orderSelectionRef = useRef({orders: openOrders, onSelect: onOrderSelect, onDrag:onSwingOrderDrag})
  orderSelectionRef.current = {orders: openOrders, onSelect: onOrderSelect, onDrag:onSwingOrderDrag}
  const swingDragPending = useRef(new Set<string>())
  const swingClickUntil = useRef(0)
  // Shift a strategy target line or a pending order line (Phase 28 Sprint 15): pick the line, Shift, click the new price.
  const [lineSel, setLineSel] = useState<LineSelection | null>(null)
  const lineSelRef = useRef<LineSelection | null>(null)
  lineSelRef.current = lineSel
  const lineShiftBusy = useRef(false)
  const orderPriceLinesRef = useRef<Map<string, IPriceLine>>(new Map())
  const strategyPriceLinesRef = useRef<Map<string, IPriceLine>>(new Map())
  const clearLine = useCallback(() => {
    const sel = lineSelRef.current
    if (!sel) return
    try { (sel.kind === 'strategy' ? strategyPriceLinesRef : orderPriceLinesRef).current.get(sel.id)?.applyOptions({ lineWidth: 1 }) } catch { /* chart removed */ }
    setLineSel(null)
  }, [])
  /** The armed Shift click: move the picked line to the clicked price (snapped to the tick) through the host's update. */
  const shiftLine = async (sel: LineSelection, rawPrice: number) => {
    if (lineShiftBusy.current) return
    try {
      if (sel.kind === 'strategy') {
        const price = snapSwingPrice(rawPrice, 0.05)
        if (!(price > 0) || !onStrategyShift) return
        if (pendingStrategyIds?.has(sel.id)) throw new Error('This strategy is updating; wait for it to finish')
        lineShiftBusy.current = true
        await onStrategyShift(sel.id, price)
      } else {
        const order = openOrders?.find(item => item.order_id === sel.id)
        if (!order || !onOrderShift) throw new Error('That order is no longer pending')
        const price = snapSwingPrice(rawPrice, swingOrderTick(order))
        if (!(price > 0)) return
        const problem = stoplossSideProblem(order, latestTick?.close ?? liveWindowRef.current?.close, price)
        if (problem) throw new Error(problem)
        lineShiftBusy.current = true
        swingDragPending.current.add(sel.id)
        try { await onOrderShift(order, price) } finally { swingDragPending.current.delete(sel.id) }
      }
    } catch (error) {
      flashError(error, 'Charts')
    } finally {
      lineShiftBusy.current = false
      clearLine()
    }
  }
  /** A chart click with no tool armed: pick a line within 7 px, or (after Shift) place the picked one. True when the click was used. */
  const lineClickRef = useRef<(point: { x: number; y: number }, rawPrice: number) => boolean>(() => false)
  lineClickRef.current = (point, rawPrice) => {
    const series = seriesRef.current
    const box = containerRef.current
    if (!series || !box || (!onOrderShift && !onStrategyShift)) return false
    const sel = lineSelRef.current
    if (sel?.armed) { void shiftLine(sel, rawPrice); return true }
    const rows = [
      ...(onStrategyShift ? [...strategyPriceLinesRef.current].map(([id, line]) => ({ kind: 'strategy' as const, id, price: line.options().price, y: series.priceToCoordinate(line.options().price) })) : []),
      ...(onOrderShift ? [...orderPriceLinesRef.current].map(([id, line]) => ({ kind: 'order' as const, id, price: line.options().price, y: series.priceToCoordinate(line.options().price) })) : []),
    ]
    const hit = nearestLine(rows, point.y)
    if (sel) clearLine()
    if (!hit) return false
    if (hit.kind === 'strategy' && pendingStrategyIds?.has(hit.id)) { flashError(new Error('This strategy is updating; wait for it to finish'), 'Charts'); return true }
    if (hit.kind === 'order' && swingDragPending.current.has(hit.id)) return true
    const order = hit.kind === 'order' ? openOrders?.find(item => item.order_id === hit.id) : undefined
    if (hit.kind === 'order' && !order) return false
    const label = hit.kind === 'strategy' ? `Target ${hit.price.toFixed(2)}` : `${order!.side === 'BUY' ? 'Buy' : 'Sell'} ${orderLineTypeLabel(order!)} ${hit.price.toFixed(2)}`
    try { (hit.kind === 'strategy' ? strategyPriceLinesRef : orderPriceLinesRef).current.get(hit.id)?.applyOptions({ lineWidth: 2 }) } catch { /* chart removed */ }
    if (menuGesture === 'doubleclick') swingClickUntil.current = Date.now() + 400
    const rect = box.getBoundingClientRect()
    setLineSel({ kind: hit.kind, id: hit.id, label, x: rect.left + point.x, y: rect.top + point.y, armed: false })
    return true
  }
  useEffect(() => {
    if (!lineSel) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') clearLine() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [lineSel, clearLine])
  const onPriceSelectRef = useRef<((price: number) => void) | null>(null)
  const onContextMenuRef = useRef(onContextMenu)
  const onCandlesChangeRef = useRef(onCandlesChange)
  const indicatorCandlesRef = useRef<IndicatorCandle[]>([])
  const drawDropdownRef = useRef<HTMLDivElement>(null)
  const indicatorDropdownRef = useRef<HTMLDivElement>(null)
  const intervalDropdownRef = useRef<HTMLDivElement>(null)
  const initialVisibleRangeRef = useRef(initialVisibleRange)
  const visibleRangeRestoredRef = useRef(false)
  const onVisibleRangeChangeRef = useRef(onVisibleRangeChange)
  onVisibleRangeChangeRef.current = onVisibleRangeChange

  const readSwingIndicators = () => {try{return drawingStorageKey?JSON.parse(localStorage.getItem(`${drawingStorageKey}:indicators`)??'{}'):{}}catch{return {}}}
  const [showEma, setShowEma] = useState<boolean>(()=>lightweightState?.current.showEma??readSwingIndicators().showEma??true)
  const [showVwap, setShowVwap] = useState<boolean>(()=>lightweightState?.current.showVwap??readSwingIndicators().showVwap??false)
  const [showVolume, setShowVolume] = useState<boolean>(()=>lightweightState?.current.showVolume??readSwingIndicators().showVolume??false)
  // Volume and VWAP are offered only when the data has volume; indices report none.
  const [volumeAvailable, setVolumeAvailable] = useState(false)
  const [activeRatioIndicators, setActiveRatioIndicators] = useState<RocComparisonKey[]>(()=>lightweightState?.current.activeRatioIndicators??[])
  const [expandedRatioIndicator, setExpandedRatioIndicator] = useState<RocComparisonKey | null>(()=>lightweightState?.current.expandedRatioIndicator??null)
  const [indicatorDropdownOpen, setIndicatorDropdownOpen] = useState(false)
  const [showPositionLevels, setShowPositionLevels] = useState<boolean>(()=>lightweightState?.current.showPositionLevels??readSwingIndicators().showPositionLevels??false)
  const [showPnlTargets, setShowPnlTargets] = useState<boolean>(()=>lightweightState?.current.showPnlTargets??readSwingIndicators().showPnlTargets??false)
  useEffect(()=>{if(drawingStorageKey)try{localStorage.setItem(`${drawingStorageKey}:indicators`,JSON.stringify({showEma,showVwap,showVolume,showPositionLevels,showPnlTargets}))}catch{/* Storage can be disabled. */}},[drawingStorageKey,showEma,showVwap,showVolume,showPositionLevels,showPnlTargets])
  useEffect(()=>{
    if(lightweightState)Object.assign(lightweightState.current,{showEma,showVwap,showVolume,showPositionLevels,showPnlTargets,activeRatioIndicators,expandedRatioIndicator})
  },[lightweightState,showEma,showVwap,showVolume,showPositionLevels,showPnlTargets,activeRatioIndicators,expandedRatioIndicator])
  const [chartVisibleRange, setChartVisibleRange] = useState<{ from: Time; to: Time } | null>(null)
  const [drawMode, setDrawMode] = useState<DrawMode>('none')
  const [drawStep, setDrawStep] = useState(0)
  const [drawingCount, setDrawingCount] = useState(0)
  const [drawDropdownOpen, setDrawDropdownOpen] = useState(false)
  const [intervalDropdownOpen, setIntervalDropdownOpen] = useState(false)
  const [localReloadKey, setLocalReloadKey] = useState(0)

  const restoreInitialVisibleRange = useCallback(() => {
    if (visibleRangeRestoredRef.current || !initialVisibleRangeRef.current) return
    try {
      chartRef.current?.timeScale().setVisibleRange(initialVisibleRangeRef.current)
      visibleRangeRestoredRef.current = true
    } catch {
      // The range may be temporarily unavailable while chart data is loading.
    }
  }, [])

  // effectiveReloadKey combines the external reloadKey prop with the local one
  // so both parent-triggered and toolbar-triggered reloads work.
  const effectiveReloadKey = reloadKey + localReloadKey
  const availableRatioKeys = useMemo(
    () => indicatorKeysForPane(paneType, right).filter(key => hasIndicatorData(key, ratioCandles)),
    [paneType, right, ratioCandles],
  )
  const activeAvailableRatioIndicators = useMemo(() => activeRatioIndicators.filter(key => availableRatioKeys.includes(key)), [activeRatioIndicators, availableRatioKeys])
  const onRatioIndicatorsChangeRef = useRef(onRatioIndicatorsChange)
  onRatioIndicatorsChangeRef.current = onRatioIndicatorsChange
  useEffect(() => {
    onRatioIndicatorsChangeRef.current?.(activeRatioIndicators)
    return () => onRatioIndicatorsChangeRef.current?.([])
  }, [activeRatioIndicators])
  const ratioSeriesByKey = useMemo(() => {
    const result: Partial<Record<RocComparisonKey, RocSeries[]>> = {}
    if (!ratioCandles) return result
    for (const key of activeAvailableRatioIndicators) {
      result[key] = computeOptionsRocComparison(
        key,
        ratioCandles.underlying,
        ratioCandles.ce,
        ratioCandles.pe,
        ratioMode,
        ratioCandles.anchor,
      )
    }
    return result
  }, [activeAvailableRatioIndicators, ratioCandles, ratioMode])
  const ratioPanelsVisible = activeAvailableRatioIndicators.length > 0
  const visibleRatioIndicators = expandedRatioIndicator && activeAvailableRatioIndicators.includes(expandedRatioIndicator)
    ? [expandedRatioIndicator]
    : activeAvailableRatioIndicators
  const ratioBandHeight = ratioPanelsVisible
    ? Math.max(
        MIN_RATIO_PANEL_HEIGHT,
        Math.floor(height * (expandedRatioIndicator ? RATIO_PANEL_EXPANDED_HEIGHT_RATIO : RATIO_PANEL_HEIGHT_RATIO)),
      )
    : 0
  const chartHeight = ratioPanelsVisible
    ? Math.max(160, height - ratioBandHeight)
    : height

  latestTickRef.current = latestTick
  currentSimTimeRef.current = currentSimTime
  onCandlesChangeRef.current = onCandlesChange
  useEffect(() => { drawModeRef.current = drawMode }, [drawMode])
  useEffect(() => { onPriceSelectRef.current = onPriceSelect ?? null }, [onPriceSelect])
  useEffect(() => {
    if (!isActive || !onPriceSelect || !onCancelPricePick) return
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancelPricePick() }
    window.addEventListener('keydown',cancel)
    return () => window.removeEventListener('keydown',cancel)
  }, [isActive,onPriceSelect,onCancelPricePick])
  useEffect(() => { onContextMenuRef.current = onContextMenu }, [onContextMenu])
  useEffect(() => {
    if (!drawDropdownOpen) return
    const close = (e: MouseEvent) => {
      if (drawDropdownRef.current && !drawDropdownRef.current.contains(e.target as Node)) {
        setDrawDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [drawDropdownOpen])
  useEffect(() => {
    if (!indicatorDropdownOpen) return
    const close = (e: MouseEvent) => {
      if (indicatorDropdownRef.current && !indicatorDropdownRef.current.contains(e.target as Node)) {
        setIndicatorDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [indicatorDropdownOpen])
  useEffect(() => {
    if (!intervalDropdownOpen) return
    const close = (e: MouseEvent) => {
      if (intervalDropdownRef.current && !intervalDropdownRef.current.contains(e.target as Node)) {
        setIntervalDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [intervalDropdownOpen])

  const publishIndicatorCandles = useCallback((candles: IndicatorCandle[]) => {
    indicatorCandlesRef.current = candles
    onCandlesChangeRef.current?.(candles)
  }, [])

  const upsertCompletedIndicatorCandle = useCallback((candle: IndicatorCandle) => {
    const nextCandles = [...indicatorCandlesRef.current]
    const existingIdx = nextCandles.findIndex(c => c.time === candle.time)
    if (existingIdx >= 0) nextCandles[existingIdx] = candle
    else nextCandles.push(candle)
    nextCandles.sort((a, b) => a.time - b.time)
    publishIndicatorCandles(nextCandles)
  }, [publishIndicatorCandles])

  // ── Chart initialisation — runs once on mount only ───────────────────────
  useEffect(() => {
    if (!containerRef.current) return
    // A recreated canvas owns new series; discard disposed references before restoring drawings.
    drawingsRef.current = []
    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth,
      height: chartHeight,
      layout: { background: { color: '#0d1117' }, textColor: '#e6edf3', fontSize: 16, fontFamily: 'Arial, sans-serif'},
      grid: { vertLines: { color: '#1e2732' }, horzLines: { color: '#1e2732' } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#30363d' },
      crosshair: { mode: 0 },
    })
    const series = chart.addCandlestickSeries({
      upColor: '#26a641', downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#26a641', wickDownColor: '#f85149',
    })
    const e9 = chart.addLineSeries({ color: '#f0883e', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    const e21 = chart.addLineSeries({ color: '#79c0ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    chartRef.current = chart
    seriesRef.current = series
    const positionPnlPrimitive = new PositionPnlPrimitive()
    series.attachPrimitive(positionPnlPrimitive)
    positionPnlPrimitiveRef.current = positionPnlPrimitive
    const pnlTargetPrimitive = new PositionPnlPrimitive()
    series.attachPrimitive(pnlTargetPrimitive)
    pnlTargetPrimitiveRef.current = pnlTargetPrimitive
    ema9Ref.current = e9
    ema21Ref.current = e21
    const detachSharedDrawings = persistDrawingsRef.current ? drawingToolsRef.current.attach(chart, series) : null
    if (detachSharedDrawings) drawingToolsRef.current.setIntervalSecs(intervalMinutes * 60)
    volumeStudiesRef.current = attachVolumeStudies(chart, { vwap: showVwap, volume: showVolume, onAvailableChange: setVolumeAvailable })

    chart.subscribeClick((param: MouseEventParams) => {
      if (!param.point || !seriesRef.current || Date.now() < swingClickUntil.current) return
      // A shared drawing tool is armed (or Shift is waiting for the click that places a Text): the click belongs to it, not to an order line or a price pick.
      if (sharedDrawModeRef.current !== 'none') return
      // Absorb the click that activated the draw mode (e.g. dropdown item click)
      if (ignoreNextClickRef.current) { ignoreNextClickRef.current = false; return }
      const price = seriesRef.current.coordinateToPrice(param.point.y)
      if (price === null) return

      // Price-pick mode takes priority — doesn't require a candle under the cursor
      if (onPriceSelectRef.current) {
        onPriceSelectRef.current(price)
        return
      }

      if (drawModeRef.current === 'none' && orderSelectionRef.current.onSelect) {
        const hit = [...orderPriceLinesRef.current].map(([id, line]) => ({id, y: seriesRef.current!.priceToCoordinate(line.options().price)}))
          .filter(item => item.y !== null && Math.abs(item.y - param.point!.y) <= 7)
          .sort((a, b) => Math.abs(a.y! - param.point!.y) - Math.abs(b.y! - param.point!.y))[0]
        const order = hit && orderSelectionRef.current.orders?.find(item => item.order_id === hit.id)
        if (order) { if (menuGesture === 'doubleclick') swingClickUntil.current = Date.now() + 400; orderSelectionRef.current.onSelect(order); return }
      }

      if (drawModeRef.current === 'none' && !orderSelectionRef.current.onSelect && lineClickRef.current(param.point, price)) return

      if (!param.time) return  // drawing modes need a time reference
      const time = param.time as number

      const mode = drawModeRef.current
      if (mode === 'hline') {
        const line = seriesRef.current.createPriceLine({
          price, color: '#e6edf3', lineWidth: 1, lineStyle: 2,
          axisLabelVisible: false, title: '',
        })
        drawingsRef.current.push({ type: 'hline', ref: line })
        setDrawingCount(c => c + 1)
        setDrawMode('none')
      } else if (mode === 'trendline') {
        const pts = drawPtsRef.current
        if (pts.length === 0) {
          drawPtsRef.current = [{ time, price }]
          setDrawStep(1)
        } else {
          const p1 = pts[0]
          const trendSeries = chartRef.current!.addLineSeries({
            color: '#ffa657', lineWidth: 1,
            priceLineVisible: false, lastValueVisible: false,
          })
          const ordered = [
            { time: Math.min(p1.time, time) as Time, value: p1.time <= time ? p1.price : price },
            { time: Math.max(p1.time, time) as Time, value: p1.time <= time ? price : p1.price },
          ]
          trendSeries.setData(ordered)
          drawingsRef.current.push({ type: 'trendline', refs: [trendSeries] })
          setDrawingCount(c => c + 1)
          drawPtsRef.current = []
          setDrawStep(0)
          setDrawMode('none')
        }
      } else if (mode === 'fibretracement') {
        const pts = drawPtsRef.current
        if (pts.length === 0) {
          drawPtsRef.current = [{ time, price }]
          setDrawStep(1)
        } else {
          const p1 = pts[0]
          const tStart = Math.min(p1.time, time) as Time
          const tEnd = Math.max(p1.time, time) as Time
          const pLow = Math.min(p1.price, price)
          const pHigh = Math.max(p1.price, price)
          const range = pHigh - pLow
          const fibRefs: ISeriesApi<'Line'>[] = []
          for (const lvl of FIB_LEVELS) {
            const lvlPrice = pLow + range * lvl.ratio
            const s = chartRef.current!.addLineSeries({
              color: lvl.color, lineWidth: 1,
              priceLineVisible: false, lastValueVisible: false,
            })
            s.setData([
              { time: tStart, value: lvlPrice },
              { time: tEnd, value: lvlPrice },
            ])
            fibRefs.push(s)
          }
          drawingsRef.current.push({ type: 'fibretracement', refs: fibRefs })
          setDrawingCount(c => c + 1)
          drawPtsRef.current = []
          setDrawStep(0)
          setDrawMode('none')
        }
      } else if (mode === 'rect') {
        const pts = drawPtsRef.current
        if (pts.length === 0) {
          drawPtsRef.current = [{ time, price }]
          setDrawStep(1)
        } else {
          const ref = attachRectangle(seriesRef.current!, pts[0], { time, price })
          drawingsRef.current.push({ type: 'rect', ref })
          setDrawingCount(c => c + 1)
          drawPtsRef.current = []
          setDrawStep(0)
          setDrawMode('none')
        }
      } else if (mode === 'rrindicator') {
        const pts = drawPtsRef.current
        if (pts.length === 0) {
          drawPtsRef.current = [{ time, price }]
          setDrawStep(1)
        } else {
          const riskPrice = pts[0].price
          const entryPrice = price
          const isBuy = riskPrice < entryPrice
          const diff = Math.abs(entryPrice - riskPrice)
          const tStart = Math.min(pts[0].time, time) as Time
          const tEnd = Math.max(pts[0].time, time) as Time
          const levels: { price: number; color: number[]; label: string }[] = [
            { price: riskPrice, color: [248, 81, 73], label: 'Risk' },
            { price: entryPrice, color: [230, 237, 243], label: 'Entry' },
            { price: isBuy ? entryPrice + diff : entryPrice - diff, color: [63, 185, 80], label: '1R' },
            { price: isBuy ? entryPrice + diff * 1.5 : entryPrice - diff * 1.5, color: [88, 166, 255], label: '1.5R' },
            { price: isBuy ? entryPrice + diff * 2 : entryPrice - diff * 2, color: [188, 140, 255], label: '2R' },
          ]
          const rrRefs: ISeriesApi<'Line'>[] = []
          for (const lvl of levels) {
            const s = chartRef.current!.addLineSeries({
              color: `rgb(${lvl.color.join(',')})`, lineWidth: 3,
              priceLineVisible: false, lastValueVisible: false,
            })
            s.setData([{ time: tStart, value: lvl.price }, { time: tEnd, value: lvl.price }])
            rrRefs.push(s)
          }
          drawingsRef.current.push({ type: 'rrindicator', refs: rrRefs })
          setDrawingCount(c => c + 1)
          drawPtsRef.current = []
          setDrawStep(0)
          setDrawMode('none')
        }
      } else if (mode === 'buymarker' || mode === 'sellmarker') {
        const isBuy = mode === 'buymarker'
        const color = isBuy ? '#3b82f6' : '#f97316'
        const text = isBuy ? 'Buy UL' : 'Sell UL'
        const shape = isBuy ? ('arrowUp' as const) : ('arrowDown' as const)
        const position = isBuy ? ('belowBar' as const) : ('aboveBar' as const)
        try {
          const s = chartRef.current!.addLineSeries({
            lineVisible: false, crosshairMarkerVisible: false,
            lastValueVisible: false, priceLineVisible: false,
          })
          s.setData([{ time: time as Time, value: price }])
          s.setMarkers([{ time: time as Time, position, color, shape, text, size: 2 }])
          drawingsRef.current.push({ type: mode, ref: s })
          setDrawingCount(c => c + 1)
        } catch { /* chart disposed */ }
        setDrawMode('none')
      }
    })

    // The PWA uses double-click/tap; other surfaces retain right-click.
    const container = containerRef.current
    const handleContextMenu = (e: MenuPoint) => {
      if (!seriesRef.current || !chartRef.current) return
      const chartRect = container!.getBoundingClientRect()
      const y = e.clientY - chartRect.top
      const bars = seriesRef.current.data()
      const last = bars[bars.length - 1]
      const price = e.currentPrice ? latestTickRef.current?.close ?? (last && 'close' in last ? last.close : null) : seriesRef.current.coordinateToPrice(y)
      if (price == null || !Number.isFinite(price)) return

      onContextMenuRef.current?.(price, e.clientX, e.clientY, {
        paneType: paneType || 'equity',
        right: right as 'CE' | 'PE' | undefined,
        hasPosition: false,
        hasOpenOrders: false,
        hasSLOrders: false,
      })
    }
    const removeMenu = bindChartMenu(container!, menuGesture, handleContextMenu, () => menuGesture === 'doubleclick' && (drawModeRef.current !== 'none' || sharedDrawModeRef.current !== 'none' || Boolean(onPriceSelectRef.current) || Date.now() < swingClickUntil.current))
    // Capture only a pending Swing order line; ordinary chart panning stays untouched.
    let drag: {id: string; startY: number; moved: boolean; price: number} | null = null
    let mounted = true
    const restore = (id: string) => {
      if (!mounted) return
      const latest = orderSelectionRef.current.orders?.find(o => o.order_id === id)
      if (latest) orderPriceLinesRef.current.get(id)?.applyOptions({price:orderDisplayPrice(latest)})
    }
    const dragStart = (event: MouseEvent) => {
      if (event.button !== 0 || drawModeRef.current !== 'none' || sharedDrawModeRef.current !== 'none' || onPriceSelectRef.current || !orderSelectionRef.current.onDrag) return
      const rect = container.getBoundingClientRect()
      const x = event.clientX - rect.left, y = event.clientY - rect.top
      if (x < 0 || x > chart.timeScale().width()) return
      const hit = [...orderPriceLinesRef.current].map(([id,line]) => ({id,y:series.priceToCoordinate(line.options().price)}))
        .filter(item => item.y !== null && Math.abs(item.y-y) <= 7)
        .sort((a,b) => Math.abs(a.y!-y)-Math.abs(b.y!-y))[0]
      if (!hit) return
      event.preventDefault(); event.stopImmediatePropagation()
      if (swingDragPending.current.has(hit.id)) return
      const order = orderSelectionRef.current.orders?.find(o => o.order_id === hit.id)
      if (order) drag={id:hit.id,startY:event.clientY,moved:false,price:orderDisplayPrice(order)}
    }
    const dragMove = (event: MouseEvent) => {
      if (!drag) return
      event.preventDefault(); event.stopImmediatePropagation()
      const value = series.coordinateToPrice(event.clientY-container.getBoundingClientRect().top)
      const order = orderSelectionRef.current.orders?.find(o => o.order_id === drag!.id)
      if (value === null || !order) return
      if (Math.abs(event.clientY-drag.startY)>3) drag.moved=true
      if (drag.moved) {
        drag.price=snapSwingPrice(value,swingOrderTick(order))
        if (drag.price>0) orderPriceLinesRef.current.get(drag.id)?.applyOptions({price:drag.price})
      }
    }
    const dragEnd = (event: MouseEvent) => {
      if (!drag) return
      event.preventDefault(); event.stopImmediatePropagation()
      const finished=drag; drag=null; swingClickUntil.current=Date.now()+400
      const order=orderSelectionRef.current.orders?.find(o => o.order_id === finished.id)
      if (!order) return
      if (!finished.moved) {orderSelectionRef.current.onSelect?.(order); return}
      if (finished.price<=0 || finished.price===orderDisplayPrice(order)) {restore(finished.id);return}
      swingDragPending.current.add(finished.id)
      void Promise.resolve(orderSelectionRef.current.onDrag?.(order,finished.price)).catch(() => {}).finally(() => {
        swingDragPending.current.delete(finished.id);restore(finished.id)
      })
    }
    const abortDrag = () => { if (drag) {restore(drag.id);drag=null} }
    // Pointer input adds touch line editing in the PWA; background events go to the chart.
    const downEvent = menuGesture === 'doubleclick' ? 'pointerdown' : 'mousedown'
    const moveEvent = menuGesture === 'doubleclick' ? 'pointermove' : 'mousemove'
    const upEvent = menuGesture === 'doubleclick' ? 'pointerup' : 'mouseup'
    const lineTouch = (event: TouchEvent) => {
      if (!drag) return
      if (event.touches.length > 1) { abortDrag(); return }
      event.preventDefault(); event.stopImmediatePropagation()
    }
    container.addEventListener(downEvent,dragStart,true)
    window.addEventListener(moveEvent,dragMove,true)
    window.addEventListener(upEvent,dragEnd,true)
    if (menuGesture === 'doubleclick') {
      container.addEventListener('touchstart',lineTouch,{capture:true,passive:false})
      container.addEventListener('touchmove',lineTouch,{capture:true,passive:false})
      window.addEventListener('pointercancel',abortDrag)
    }
    window.addEventListener('blur',abortDrag)

    const ro = new ResizeObserver(entries => {
      // Skip when the container is hidden (display:none during maximize of another pane)
      // to avoid applyOptions({ width: 0 }) which can corrupt the Lightweight Charts canvas.
      const w = entries[0].contentRect.width
      if (w > 0) chart.applyOptions({ width: w })
    })
    ro.observe(containerRef.current)

    return () => {
      ro.disconnect()
      mounted=false
      container.removeEventListener(downEvent,dragStart,true)
      window.removeEventListener(moveEvent,dragMove,true)
      window.removeEventListener(upEvent,dragEnd,true)
      container.removeEventListener('touchstart',lineTouch,true)
      container.removeEventListener('touchmove',lineTouch,true)
      window.removeEventListener('pointercancel',abortDrag)
      window.removeEventListener('blur',abortDrag)
      removeMenu()
      tradeMarkerPool.current.clear()
      orderPriceLinesRef.current.clear()
      strategyPriceLinesRef.current.clear()
      series.detachPrimitive(positionPnlPrimitive)
      positionPnlPrimitiveRef.current = null
      series.detachPrimitive(pnlTargetPrimitive)
      pnlTargetPrimitiveRef.current = null
      detachSharedDrawings?.()
      chart.remove()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    chartRef.current?.applyOptions({ height: chartHeight })
  }, [chartHeight])

  useEffect(() => {
    ema9Ref.current?.applyOptions({ visible: showEma })
    ema21Ref.current?.applyOptions({ visible: showEma })
  }, [showEma])

  useEffect(() => {
    volumeStudiesRef.current?.setVisible({ vwap: showVwap, volume: showVolume })
  }, [showVwap, showVolume])

  // ── Historical + pre-session — equity only ───────────────────────────────────
  useEffect(() => {
    if (persistDrawings || (!drawingStorageKey && !lightweightState?.current.drawings) || !chartRef.current || !seriesRef.current) return
    try {
      const saved: SavedDrawing[] = lightweightState?.current.drawings ?? JSON.parse(drawingStorageKey ? localStorage.getItem(drawingStorageKey) ?? '[]' : '[]')
      for (const d of saved) {
        if (d.type === 'hline') {
          const ref = seriesRef.current.createPriceLine({ color: '#e6edf3', lineWidth: 1, lineStyle: 2, ...d.options, axisLabelVisible: false, title: '', price: d.price })
          drawingsRef.current.push({ type: 'hline', ref })
        } else if (d.type === 'rect') {
          if (d.p1 && d.p2) drawingsRef.current.push({ type: 'rect', ref: attachRectangle(seriesRef.current, d.p1, d.p2) })
        } else if ((d.type as string) === 'channel') {
          // The parallel channel was replaced by the rectangle tool; drop legacy entries.
        } else {
          const marker = d.type === 'buymarker' || d.type === 'sellmarker'
          const refs = (d.series ?? d.lines.map(data => ({ data } as SavedLine))).map((saved, index) => {
            const ref = chartRef.current!.addLineSeries({ color: d.type === 'fibretracement' ? FIB_LEVELS[index]?.color ?? '#ffa657' : '#ffa657', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, lineVisible: !marker, ...saved.options })
            ref.setData(saved.data)
            const buy = d.type === 'buymarker'
            const inferred: SeriesMarker<Time>[] = marker && saved.data[0] ? [{ time: saved.data[0].time, position: buy ? 'belowBar' : 'aboveBar', color: buy ? '#3b82f6' : '#f97316', shape: buy ? 'arrowUp' : 'arrowDown', text: buy ? 'Buy UL' : 'Sell UL', size: 2 }] : []
            ref.setMarkers(saved.markers ?? inferred)
            return ref
          })
          if (marker) { if (refs[0]) drawingsRef.current.push({ type: d.type as 'buymarker' | 'sellmarker', ref: refs[0] }) }
          else drawingsRef.current.push({ type: d.type as 'trendline' | 'fibretracement' | 'rrindicator', refs })
        }
      }
      setDrawingCount(drawingsRef.current.length)
    } catch { /* Ignore invalid old local drawings. */ }
  },[drawingStorageKey,lightweightState,persistDrawings])

  // Both fetches run in parallel and are combined into a single series.setData()
  // call. This eliminates the race where a live tick's series.update(09:18) arrives
  // before getPreSession resolves; a subsequent series.update(09:15) would throw
  // "Cannot update oldest data". With setData() the combined history is committed
  // atomically before any live tick can cause an ordering conflict.
  useEffect(() => {
    if (externalCandles !== undefined || paneType === 'options') return
    const series = seriesRef.current
    const e9 = ema9Ref.current
    const e21 = ema21Ref.current
    if (!series || !e9 || !e21) return

    liveWindowRef.current = null
    lastEma9Ref.current = null
    lastEma21Ref.current = null
    candleTimesRef.current = []

    let cancelled = false
    ;(async () => {
      try {
        const currentTs = currentSimTimeRef.current
        let preSessionTime: string | null = null
        // On refresh during a running session, extend pre-session to the current
        // sim time so completed candles (e.g. 09:15, 09:18, 09:21) are restored
        // immediately rather than rebuilt tick-by-tick. Guard with a date check so
        // stale ticks from a previous session never poison a different trading date.
        if (currentTs != null) preSessionTime = replayAsOfTime(currentTs, tradingDate)
        if (!preSessionTime && startTime) preSessionTime = startTime

        const [histCandles, preCandles] = await Promise.all([
          rememberChartData(
            `${historyMode}:${historicalCacheKey(symbol, tradingDate, intervalMinutes, historicalDays)}:reload:${effectiveReloadKey}`,
            () => api.getHistorical(symbol, tradingDate, intervalMinutes, historicalDays, historyMode).then(res => res.candles),
          ),
          preSessionTime
            ? rememberChartData(
                `${historyMode}:${preSessionCacheKey(symbol, tradingDate, preSessionTime, intervalMinutes)}:reload:${effectiveReloadKey}`,
                () => api.getPreSession(symbol, tradingDate, preSessionTime, intervalMinutes, localReloadKey > 0, historyMode),
              )
            : Promise.resolve([]),
        ])
        if (cancelled) return

        const allCandles = mergeRecentTicksIntoHistory([...histCandles, ...preCandles], recentLiveTicksRef.current.values(), intervalMinutes)
        if (allCandles.length === 0) return

        series.setData(allCandles.map(toCandle))
        volumeStudiesRef.current?.setData(allCandles.map(toVolumeCandle))
        applyDefaultView(chartRef.current, allCandles.map(c => c.time), tradingDate, intervalMinutes, 'last150')
        restoreInitialVisibleRange()
        candleTimesRef.current = allCandles.map(c => c.time)

        // If a session is running, restore the partial candle accumulation so
        // a remount (e.g., maximize toggling the DOM parent) doesn't reset the
        // current bar to just the latest tick's OHLC.
        const liveTs = currentSimTimeRef.current
        if (liveTs != null && allCandles.length > 0) {
          const iSecs = intervalMinutes * 60
          const last = allCandles[allCandles.length - 1]
          if (last.time === Math.floor(liveTs / iSecs) * iSecs) {
            liveWindowRef.current = { start: last.time, open: last.open, high: last.high, low: last.low, close: last.close, volume: last.volume }
          }
        }
        const completedIntervalSecs = intervalMinutes * 60
        const completedCutoff = liveTs != null ? Math.floor(liveTs / completedIntervalSecs) * completedIntervalSecs : null
        const completedIndicatorCandles = completedCutoff != null
          ? allCandles.filter(c => c.time < completedCutoff)
          : allCandles
        publishIndicatorCandles(completedIndicatorCandles.map(toIndicatorCandle))

        const closes = allCandles.map(c => c.close)
        const ema9vals = computeEMA(closes, 9)
        const ema21vals = computeEMA(closes, 21)

        const e9data: LineData[] = []
        const e21data: LineData[] = []
        for (let i = 0; i < allCandles.length; i++) {
          if (ema9vals[i] !== null) e9data.push({ time: allCandles[i].time as Time, value: ema9vals[i]! })
          if (ema21vals[i] !== null) e21data.push({ time: allCandles[i].time as Time, value: ema21vals[i]! })
        }
        e9.setData(e9data)
        e21.setData(e21data)

        const last9 = ema9vals.filter(v => v !== null)
        const last21 = ema21vals.filter(v => v !== null)
        if (last9.length) lastEma9Ref.current = last9[last9.length - 1]!
        if (last21.length) lastEma21Ref.current = last21[last21.length - 1]!
      } catch (err) {
        if (!cancelled) flashError(err, 'Charts')
        console.error(err)
      }
    })()
    return () => { cancelled = true }
  }, [historyMode, symbol, tradingDate, intervalMinutes, paneType, startTime, effectiveReloadKey, publishIndicatorCandles])

  // ── Historical data — options (full trading day, loads when session starts) ──
  // Backend caches options data during session start, so we wait for startTime.
  useEffect(() => {
    if (externalCandles !== undefined || paneType !== 'options' || !strike || !expiry || !right) return
    if (!startTime) return
    const series = seriesRef.current
    const e9 = ema9Ref.current
    const e21 = ema21Ref.current
    if (!series || !e9 || !e21) return

    liveWindowRef.current = null
    lastEma9Ref.current = null
    lastEma21Ref.current = null
    candleTimesRef.current = []

    let cancelled = false
    // In a replay the forming bar must only hold prices up to the replay clock. Without a cutoff the
    // backend returns the whole day, and the current bar (used below to seed the live bar) would
    // already carry its final high/low: switching the interval would show the future.
    const asOf = historyMode === 'replay' ? replayAsOfTime(currentSimTimeRef.current ?? latestTickRef.current?.time, tradingDate) : null
    rememberChartData(
      `${historyMode}:${optionsCacheKey(symbol, tradingDate, strike, expiry, right, intervalMinutes, historicalDays)}:reload:${effectiveReloadKey}:asof:${asOf ?? ''}`,
      () => api.getOptionsHistorical(symbol, tradingDate, strike, expiry, right, intervalMinutes, historicalDays, localReloadKey > 0, historyMode, asOf ?? undefined).then(res => res.candles),
    )
      .then((candles) => {
        if (cancelled) return
        const patchedCandles = mergeRecentTicksIntoHistory(candles, recentLiveTicksRef.current.values(), intervalMinutes)
        // Only show candles BEFORE the session start window — live ticks will
        // append from startTime onwards. Loading future candles first would
        // cause "Cannot update oldest data" when the first live tick arrives.
        const normalizedStart = startTime.length === 5 ? startTime + ':00' : startTime
        const startTs = new Date(`${tradingDate}T${normalizedStart}Z`).getTime() / 1000
        const intervalSecs = intervalMinutes * 60
        const startWindowTs = Math.floor(startTs / intervalSecs) * intervalSecs
        // When ticks are flowing, compute the cutoff so all COMPLETED candle windows
        // are loaded from history and the current growing window is left to live ticks.
        // Priority: equity master-clock (currentSimTimeRef) → pane's own tick → liveFromTs
        // → startWindowTs. The equity clock is always the most current reference;
        // options ticks can lag behind due to data gaps, causing a stale cutoffTs that
        // excludes the most recently completed window.
        const liveTsNow = currentSimTimeRef.current ?? latestTickRef.current?.time ?? undefined
        const cutoffTs = liveTsNow
          ? Math.floor(liveTsNow / intervalSecs) * intervalSecs
          : liveFromTs
            ? Math.floor(liveFromTs / intervalSecs) * intervalSecs
            : startWindowTs
        const priorCandles = patchedCandles.filter(c => c.time < cutoffTs)

        series.setData(priorCandles.map(toCandle))
        volumeStudiesRef.current?.setData(priorCandles.map(toVolumeCandle))
        publishIndicatorCandles(priorCandles.map(toIndicatorCandle))
        candleTimesRef.current = priorCandles.map(c => c.time)

        // Restore current partial candle accumulation from historical data.
        // priorCandles excludes the current slot (c.time < cutoffTs) to prevent
        // "Cannot update oldest data" on the next live tick, but the current slot
        // candle may still exist in the full `candles` array. Restoring here means
        // a remount (e.g., maximize) continues bar accumulation rather than losing
        // the in-progress bar and restarting from the next arriving tick.
        const liveTsForRestore = currentSimTimeRef.current ?? latestTickRef.current?.time
        if (liveTsForRestore != null) {
          const partialCandle = patchedCandles.find(c => c.time === cutoffTs)
          if (partialCandle) {
            liveWindowRef.current = { start: partialCandle.time, open: partialCandle.open, high: partialCandle.high, low: partialCandle.low, close: partialCandle.close, volume: partialCandle.volume }
          }
        }

        if (priorCandles.length === 0) return
        applyDefaultView(chartRef.current, priorCandles.map(c => c.time), tradingDate, intervalMinutes, 'last150')
        restoreInitialVisibleRange()

        const closes = priorCandles.map(c => c.close)
        const ema9vals = computeEMA(closes, 9)
        const ema21vals = computeEMA(closes, 21)

        const e9data: LineData[] = []
        const e21data: LineData[] = []
        for (let i = 0; i < priorCandles.length; i++) {
          if (ema9vals[i] !== null) e9data.push({ time: priorCandles[i].time as Time, value: ema9vals[i]! })
          if (ema21vals[i] !== null) e21data.push({ time: priorCandles[i].time as Time, value: ema21vals[i]! })
        }
        e9.setData(e9data)
        e21.setData(e21data)

        const last9 = ema9vals.filter(v => v !== null)
        const last21 = ema21vals.filter(v => v !== null)
        if (last9.length) lastEma9Ref.current = last9[last9.length - 1]!
        if (last21.length) lastEma21Ref.current = last21[last21.length - 1]!
      })
      .catch(error => { if (!cancelled) flashError(error, 'Charts'); console.error(error) })
    return () => { cancelled = true }
  }, [historyMode, symbol, tradingDate, intervalMinutes, paneType, strike, expiry, right, startTime, liveFromTs, effectiveReloadKey, publishIndicatorCandles])

  const externalDatasetRef = useRef('')
  const externalFirstRef = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (externalCandles === undefined || !seriesRef.current || !chartRef.current) return
    const key = `${symbol}:${tradingDate}:${intervalMinutes}:${right}:${strike}:${expiry}`
    const same = externalDatasetRef.current === key
    const range = same ? chartRef.current.timeScale().getVisibleLogicalRange() : null
    const previousFirst = externalFirstRef.current
    const addedBefore = same && previousFirst !== undefined ? externalCandles.filter(row => row.time < previousFirst).length : 0
    externalFirstRef.current = externalCandles[0]?.time
    externalDatasetRef.current = key
    seriesRef.current.setData(externalCandles.map(row => ({...row,time:row.time as Time})))
    volumeStudiesRef.current?.setData(externalCandles)
    candleTimesRef.current = externalCandles.map(row => row.time)
    const calculate = (period: number) => {let ema: number | null=null;const k=2/(period+1);return externalCandles.map(row=>{ema=ema===null?row.close:ema+(row.close-ema)*k;return{time:row.time as Time,value:ema}})}
    ema9Ref.current?.setData(calculate(9));ema21Ref.current?.setData(calculate(21))
    if (range) chartRef.current.timeScale().setVisibleLogicalRange({from:range.from+addedBefore,to:range.to+addedBefore})
    else if(externalCandles.length) applyDefaultView(chartRef.current, candleTimesRef.current, tradingDate, intervalMinutes, 'fit')
  }, [externalCandles,symbol,tradingDate,intervalMinutes,right,strike,expiry])
  useEffect(() => {
    if (!externalLoadOlder || !chartRef.current) return
    let loading=false
    const chart=chartRef.current
    const load = (range: {from:number;to:number}|null) => { if(range&&range.from<5&&!loading&&candleTimesRef.current[0]){loading=true;void externalLoadOlder(candleTimesRef.current[0]).catch(error=>flashError(error,'Swing charts')).finally(()=>{loading=false})} }
    chart.timeScale().subscribeVisibleLogicalRangeChange(load)
    return ()=>chart.timeScale().unsubscribeVisibleLogicalRangeChange(load)
  }, [externalLoadOlder])

  // ── Scroll-back (the "History tools on trading charts" setting; underlying pane only) ───────────────────────────────────────────────
  // Older minute candles are requested when the left edge comes into view, one request at a time, and joined in front of what the
  // series holds. The live tick path is not touched: ticks still go through series.update on the forming bar, which the series itself
  // holds, so reading its data and setting it back in one synchronous step cannot lose or double a tick. Nothing here is published to the
  // page (indicator candles, order-ticket candles): scroll-back only changes the picture.
  useEffect(() => {
    if (!historyEnabled || externalCandles !== undefined || externalLoadOlder || right || (paneType !== 'equity' && paneType !== undefined)) return
    const chart = chartRef.current
    const series = seriesRef.current
    const e9 = ema9Ref.current
    const e21 = ema21Ref.current
    if (!chart || !series || !e9 || !e21) return
    const loadOlder = makeLoadOlder({ request: desktopDrawingRequest, symbol, interval: intervalMinutes, date: tradingDate, enabled: true })
    if (!loadOlder) return
    let busy = false
    let more = true
    let disposed = false
    let held = 0
    const onRange = (range: { from: number; to: number } | null) => {
      if (!range || range.from >= 5 || busy || !more || disposed) return
      const first = candleTimesRef.current[0]
      if (!first) return
      busy = true
      void loadOlder(first)
        .then(page => {
          // The chart was reloaded (new interval, symbol or refresh) while the page was on its way: it is not for this data any more.
          if (disposed || candleTimesRef.current[0] !== first) return
          more = page.more
          const older = page.candles.filter(row => row.time < first)
          if (!older.length) return
          const current = series.data() as CandlestickData[]
          const range = chart.timeScale().getVisibleLogicalRange()
          series.setData([...older.map(toCandle), ...current])
          candleTimesRef.current = [...older.map(row => row.time), ...candleTimesRef.current]
          // EMA over completed bars only (the forming bar joins when it completes), as the first load does.
          const forming = liveWindowRef.current?.start
          const completed = [...older, ...current.map(row => ({ time: Number(row.time), close: row.close }))].filter(row => row.time !== forming)
          const closes = completed.map(row => row.close)
          const ema9vals = computeEMA(closes, 9)
          const ema21vals = computeEMA(closes, 21)
          const line = (values: (number | null)[]): LineData[] => completed.flatMap((row, i) => values[i] === null ? [] : [{ time: row.time as Time, value: values[i]! }])
          e9.setData(line(ema9vals))
          e21.setData(line(ema21vals))
          const last9 = ema9vals.filter(value => value !== null)
          const last21 = ema21vals.filter(value => value !== null)
          if (last9.length) lastEma9Ref.current = last9[last9.length - 1]!
          if (last21.length) lastEma21Ref.current = last21[last21.length - 1]!
          if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length })
          held += older.length
          if (held >= SCROLL_BACK_MAX_BARS) more = false
        })
        .catch(error => { more = false; if (!disposed) flashError(error, 'Chart history') })
        .finally(() => { busy = false })
    }
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange)
    return () => { disposed = true; chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange) }
  }, [historyEnabled, externalCandles, externalLoadOlder, right, paneType, symbol, tradingDate, intervalMinutes, historyMode, startTime, liveFromTs, effectiveReloadKey])

  // ── Live tick processing — latestTick is already filtered by caller ─────────
  const intervalSecs = CANDLE_INTERVAL_SECS(intervalMinutes)

  useEffect(() => {
    recentLiveTicksRef.current.clear()
  }, [symbol, tradingDate, paneType, strike, expiry, right])

  useEffect(() => {
    const series = seriesRef.current
    const e9 = ema9Ref.current
    const e21 = ema21Ref.current
    if (!latestTick || !series || !e9 || !e21) return
    if (!recentLiveTicksRef.current.append(latestTick)) return

    onPriceUpdate?.(latestTick.close)

    const updateStarted = performance.now()
    const windowStart = Math.floor(latestTick.time / intervalSecs) * intervalSecs
    const live = liveWindowRef.current

    try {
      if (!live || live.start !== windowStart) {
        if (live) {
          series.update({ time: live.start as Time, open: live.open, high: live.high, low: live.low, close: live.close })
          const k9 = 2 / (9 + 1)
          const k21 = 2 / (21 + 1)
          if (lastEma9Ref.current !== null) {
            lastEma9Ref.current = nextEMA(lastEma9Ref.current, live.close, k9)
            e9.update({ time: live.start as Time, value: lastEma9Ref.current })
          }
          if (lastEma21Ref.current !== null) {
            lastEma21Ref.current = nextEMA(lastEma21Ref.current, live.close, k21)
            e21.update({ time: live.start as Time, value: lastEma21Ref.current })
          }
          upsertCompletedIndicatorCandle({
            time: live.start,
            open: live.open,
            high: live.high,
            low: live.low,
            close: live.close,
          })
        }
        liveWindowRef.current = {
          start: windowStart,
          open: latestTick.open, high: latestTick.high, low: latestTick.low, close: latestTick.close,
          volume: latestTick.volume,
          tickedThrough: latestTick.volume !== undefined ? latestTick.time : undefined,
        }
      } else {
        live.high = Math.max(live.high, latestTick.high)
        live.low = Math.min(live.low, latestTick.low)
        live.close = latestTick.close
        // Same rule as the KLine merge: tick volume is summed only into a bar the stream started, and a re-delivered tick adds nothing.
        if (latestTick.volume !== undefined && live.tickedThrough !== undefined && latestTick.time > live.tickedThrough) {
          live.volume = (live.volume ?? 0) + latestTick.volume
          live.tickedThrough = latestTick.time
        }
      }

      const current = liveWindowRef.current!
      series.update({ time: current.start as Time, open: current.open, high: current.high, low: current.low, close: current.close })
      volumeStudiesRef.current?.update({ time: current.start, open: current.open, high: current.high, low: current.low, close: current.close, volume: current.volume })
    } catch (err) {
      // Chart may be disposed or have out-of-order timestamps; skip this tick
      console.warn('Chart update skipped:', err)
    } finally {
      recordPerformance('chart-tick-update', performance.now() - updateStarted)
    }
  }, [latestTick, intervalSecs, onPriceUpdate, upsertCompletedIndicatorCandle])

  // ── Stepwise completed-bar: correct the chart after React-batched ticks ─────
  // Declared AFTER latestTick effect so it runs last in the same render cycle.
  // The backend sends the true aggregated OHLC in bar_paused; this overwrites
  // the doji that latestTick (which only sees the last batched tick) produced.
  // liveWindowRef is set to the correct bar so EMA computation works on the
  // next bar's window transition.
  //
  // When the chart interval differs from the strategy interval (e.g. 5-min
  // chart with 3-min steps), the bar_time won't align with the chart's candle
  // boundaries. In that case we skip the correction so the chart continues
  // accumulating ticks into its own interval-aligned window naturally.
  useEffect(() => {
    const series = seriesRef.current
    if (!completedBar || !series) return
    try {
      const chartWindowStart = Math.floor(completedBar.time / intervalSecs) * intervalSecs
      if (chartWindowStart !== completedBar.time) return

      series.update({
        time: completedBar.time as Time,
        open: completedBar.open,
        high: completedBar.high,
        low: completedBar.low,
        close: completedBar.close,
      })
      // bar_paused carries no volume, so keep what the bar has gathered from its ticks.
      const gathered = liveWindowRef.current?.start === completedBar.time ? liveWindowRef.current : null
      liveWindowRef.current = {
        start: completedBar.time,
        open: completedBar.open,
        high: completedBar.high,
        low: completedBar.low,
        close: completedBar.close,
        volume: gathered?.volume,
        tickedThrough: gathered?.tickedThrough,
      }
      volumeStudiesRef.current?.update({ time: completedBar.time, open: completedBar.open, high: completedBar.high, low: completedBar.low, close: completedBar.close, volume: gathered?.volume })
      upsertCompletedIndicatorCandle(toIndicatorCandle(completedBar))
    } catch (err) {
      console.warn('Completed bar update skipped:', err)
    }
  }, [completedBar, intervalSecs, upsertCompletedIndicatorCandle])

  // ── Session ended: close the last open candle ──────────────────────────────
  const prevStartTimeRef = useRef<string | null>(null)
  useEffect(() => {
    if (prevStartTimeRef.current !== null && startTime === null) {
      liveWindowRef.current = null
    }
    prevStartTimeRef.current = startTime
  }, [startTime])

  // ── Trade markers — one transparent Line series per trade so each circle lands
  //    at its own exact execution price even when multiple trades share the same bar ──

  // Returns color + text for a CE/PE trade shown on the underlying equity chart.
  // CE Buy = bullish on underlying (Buy), CE Sell = bearish (Sell).
  // PE Buy = bearish on underlying (Sell), PE Sell = bullish (Buy) — direction inverted.
  function crossChartMarkerStyle(tradeRight: string, side: 'BUY' | 'SELL'): { color: string; text: string } {
    if (tradeRight === 'CE') {
      return side === 'BUY'
        ? { color: '#FFFFFF', text: 'CB' }   // CE Buy  → underlying Buy  (white, matches CE chart Buy)
        : { color: '#00AAFF', text: 'CS' }   // CE Sell → underlying Sell (blue, matches CE chart Sell)
    }
    // PE: direction inverted — buying puts = selling underlying
    return side === 'BUY'
      ? { color: '#00AAFF', text: 'PS' }     // PE Buy  → underlying Sell (blue, same direction as CE Sell)
      : { color: '#FFFFFF', text: 'PB' }     // PE Sell → underlying Buy  (white, same direction as CE Buy)
  }

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const inputs = visibleTrades.filter(t => {
      const matches = paneType === 'futures' ? t.instrument_type === 'futures' && t.expiry === expiry : paneType === 'equity' ? t.instrument_type !== 'futures' && (!t.right || t.underlying_price !== undefined)
        : t.right === right && t.strike === strike && (!t.expiry || t.expiry === expiry)
      const price = paneType === 'equity' && t.right ? t.underlying_price : t.price
      return matches && Number.isFinite(t.timestamp) && typeof price === 'number' && Number.isFinite(price)
    }).map(t => {
      const price = paneType === 'equity' && t.right && t.underlying_price !== undefined ? t.underlying_price : t.price
      const time = (Math.floor((t.timestamp-candleAnchorSeconds) / intervalSecs) * intervalSecs+candleAnchorSeconds) as Time
      const style = paneType === 'equity' && t.right ? crossChartMarkerStyle(t.right, t.side)
        : { color: t.side === 'BUY' ? '#FFFFFF' : '#00AAFF', text: t.side === 'BUY' ? 'B' : 'S' }
      const input = { time, price, ...style }
      return { id: t.trade_id, signature: JSON.stringify(input), input }
    })
    const update = (line: ISeriesApi<'Line'>, input: typeof inputs[number]['input']) => {
      line.setData([{ time: input.time, value: input.price }])
      line.setMarkers([{ time: input.time, position: 'inBar', color: input.color, shape: 'circle', text: input.text, size: 0.6 }])
    }
    reconcileChartObjects(tradeMarkerPool.current, inputs, input => {
      const line = chart.addLineSeries({ lineVisible: false, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false })
      update(line, input)
      return line
    }, update, line => chart.removeSeries(line))
  }, [visibleTrades, paneType, right, strike, expiry, intervalSecs])

  // ── Open order price lines — dashed horizontal at limit/trigger price ────────
  useEffect(() => {
    const series = seriesRef.current
    if (!series) return

    const pending = (openOrders ?? []).filter(o => {
      if (o.status !== 'PENDING') return false
      return paneType === 'futures' ? o.expiry === expiry && !o.right : paneType === 'equity' ? !o.right : o.right === right && (o.strike == null || o.strike === strike) && (!o.expiry || o.expiry === expiry)
    })

    const wanted = new Set(pending.map(order => order.order_id))
    for (const [id, line] of orderPriceLinesRef.current) {
      if (!wanted.has(id)) { series.removePriceLine(line); orderPriceLinesRef.current.delete(id) }
    }
    for (const order of pending) {
      const price = orderDisplayPrice(order)
      let label = (order.side === 'BUY' ? 'B' : 'S') + (order.order_type === 'LIMIT' ? 'L' : 'T')

      if (isExitOrderForPosition(order, position)) {
        const markPrice = latestTick?.close ?? liveWindowRef.current?.close
        // Milestones hides the P&L text, except on a line whose fill would take the day's total to half of Max loss (the risk switch point).
        const milestoneQuiet = pnlDisplay?.mode === 'milestones'
          && !milestoneExitCrossesRisk(price, position, sessionCapital, aggregatePnl, markPrice, brokeragePerOrder, pnlDisplay.maxLossPct)
        label = milestoneQuiet
          ? `${orderLineTypeLabel(order)} ${order.quantity}`
          : exitOrderLineLabel(orderLineTypeLabel(order), price, order.quantity, position, pnlPctMode || pnlDisplay?.mode === 'milestones', sessionCapital, aggregatePnl, markPrice, brokeragePerOrder)
      }

      try {
        const options = { price, color: '#AAAAAA', lineWidth: 1 as const, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: label }
        const line = orderPriceLinesRef.current.get(order.order_id)
        if (line) {
          if (line.options().price !== options.price || line.options().title !== options.title) {
            line.applyOptions(options)
            recordPerformance('order-line-update')
          }
        } else {
          orderPriceLinesRef.current.set(order.order_id, series.createPriceLine(options))
          recordPerformance('order-line-create')
        }
      } catch { /* disposed */ }
    }
  }, [openOrders, paneType, right, strike, expiry, position, pnlPctMode, pnlDisplay?.mode, pnlDisplay?.maxLossPct, sessionCapital, aggregatePnl, latestTick?.close, brokeragePerOrder])

  // Running profit strategies use their own lines, separate from pending orders.
  useEffect(() => {
    const series = seriesRef.current
    if (!series) return

    const wanted = new Set<string>()
    for (const strategy of strategyPaneActive ? targetProfitStrategies ?? [] : []) {
      if (strategy.status !== 'RUNNING' || strategy.symbol !== symbol) continue
      const isUnderlyingTarget = strategy.strategy_type === 'UnderlyingTargetProfit'
      const isRiskFree = strategy.strategy_type === 'RiskFreeTarget'
      if (isUnderlyingTarget) {
        if (paneType !== 'equity' || (strategy.right !== 'CE' && strategy.right !== 'PE')) continue
      } else if ((strategy.strategy_type !== 'TargetProfit' && !isRiskFree) ||
          (paneType === 'equity' ? strategy.right != null : strategy.right !== right)) {
        continue
      }

      const position = isUnderlyingTarget
        ? (strategy.right === 'CE' ? strategyPositionCE : strategyPositionPE)
        : strategyPosition
      // The target has no purpose once its option/equity position is fully closed.
      if (!position || position.side === 'FLAT' || position.quantity <= 0) continue
      const price = isUnderlyingTarget ? strategy.target_profit_value : isRiskFree ? strategy.price : targetProfitLinePrice(strategy, position, sessionCapital)
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue
      try {
        wanted.add(strategy.strategy_id)
        const options = {
          price, color: '#f59e0b', lineWidth: 1 as const,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: isRiskFree
            ? `Risk-free ${price.toFixed(2)}`
            : isUnderlyingTarget
            ? `UT ${strategy.right} ${targetSizeLabel(strategy.target_profit_size)} ${price.toFixed(2)}`
            : targetProfitLineLabel(strategy, price, position, pnlPctMode, sessionCapital, aggregatePnl, latestTick?.close ?? liveWindowRef.current?.close, brokeragePerOrder),
        }
        const line = strategyPriceLinesRef.current.get(strategy.strategy_id)
        if (line) {
          if (line.options().price !== options.price || line.options().title !== options.title) {
            line.applyOptions(options)
            recordPerformance('strategy-line-update')
          }
        } else {
          strategyPriceLinesRef.current.set(strategy.strategy_id, series.createPriceLine(options))
          recordPerformance('strategy-line-create')
        }
      } catch { /* disposed */ }
    }
    for (const [id, line] of strategyPriceLinesRef.current) {
      if (!wanted.has(id)) { series.removePriceLine(line); strategyPriceLinesRef.current.delete(id) }
    }
  }, [targetProfitStrategies, strategyPosition, strategyPositionCE, strategyPositionPE, strategyPaneActive, paneType, right, symbol, pnlPctMode, sessionCapital, aggregatePnl, latestTick?.close, brokeragePerOrder])

  const enterDrawMode = useCallback((mode: DrawMode) => {
    setDrawDropdownOpen(false)
    setDrawMode(drawModeRef.current === mode ? 'none' : mode)
    drawPtsRef.current = []
    setDrawStep(0)
    // Clear the guard: dropdown items near the canvas top may not trigger LWC's subscribeClick,
    // leaving the guard set from onMouseDown and absorbing the first canvas click.
    ignoreNextClickRef.current = false
  }, [])

  const clearLastDrawing = useCallback(() => {
    const drawing = drawingsRef.current.pop()
    if (!drawing) return
    switch (drawing.type) {
      case 'hline':
        try { seriesRef.current?.removePriceLine(drawing.ref) } catch { /* already removed */ }
        break
      case 'buymarker':
      case 'sellmarker':
        try { chartRef.current?.removeSeries(drawing.ref) } catch { /* already removed */ }
        break
      case 'rect':
        try { seriesRef.current?.detachPrimitive(drawing.ref) } catch { /* already removed */ }
        break
      default:
        for (const s of drawing.refs) {
          try { chartRef.current?.removeSeries(s) } catch { /* already removed */ }
        }
    }
    setDrawingCount(c => c - 1)
    setDrawMode('none')
    drawPtsRef.current = []
    setDrawStep(0)
  }, [])

  const toolbarBtnStyle = (active: boolean): React.CSSProperties => ({
    padding: '3px 8px', fontSize: 11, borderRadius: 4,
    border: `1px solid ${active ? '#f0883e' : '#30363d'}`,
    background: active ? '#2a1a0a' : '#161b22',
    color: active ? '#f0883e' : '#79c0ff',
    cursor: 'pointer',
  })

  // ── Re-select strike (CE/PE panes) ─────────────────────────────────────────
  const [reselecting, setReselecting] = useState(false)
  const [reselectNote, setReselectNote] = useState<{ text: string; error: boolean } | null>(null)
  const reselectNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (reselectNoteTimer.current) clearTimeout(reselectNoteTimer.current) }, [])
  const handleReselectStrike = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!onReselectStrike || reselecting) return
    setReselecting(true)
    const show = (text: string, error: boolean) => {
      setReselectNote({ text, error })
      if (reselectNoteTimer.current) clearTimeout(reselectNoteTimer.current)
      reselectNoteTimer.current = setTimeout(() => setReselectNote(null), error ? 6000 : 3000)
    }
    try {
      const notice = await onReselectStrike()
      if (notice) show(notice, false)
    } catch (err) {
      show(err instanceof Error ? err.message : String(err), true)
    } finally {
      setReselecting(false)
    }
  }, [onReselectStrike, reselecting])

  // ── Reload handler — re-fetches historical data for the current pane ────────
  const handleReload = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    onManualRefresh?.()
    setLocalReloadKey(k => k + 1)
    liveWindowRef.current = null
    lastEma9Ref.current = null
    lastEma21Ref.current = null
    candleTimesRef.current = []
  }, [onManualRefresh])

  const [pnlCoord, setPnlCoord] = useState<{ x: number; y: number } | null>(null)

  const hasPosition = position && position.side !== 'FLAT'
  const milestoneMode = pnlDisplay?.mode === 'milestones'
  const dayMilestone = milestoneMode ? pnlMilestone(aggregatePnl ?? 0, sessionCapital ?? 0, pnlDisplay.maxLossPct, pnlDisplay.maxWinPct) : null
  const pnlColor = dayMilestone
    ? (dayMilestone.tone === 'win' ? '#26a641' : dayMilestone.tone === 'loss' ? '#f85149' : '#8b949e')
    : pnl > 0 ? '#26a641' : pnl < 0 ? '#f85149' : '#8b949e'
  const showBarPnl = pnlDisplay?.showBarLabel !== false
  const fmtPnlValue = () => {
    if (dayMilestone) return pnlAvailable && aggregatePnl !== undefined ? dayMilestone.text : '—'
    if (!pnlAvailable) return '—'
    if (pnlPctMode && sessionCapital && sessionCapital > 0) {
      const pct = (pnl / sessionCapital) * 100
      return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`
    }
    return `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`
  }

  const updatePnlCoord = useCallback(() => {
    const chart = chartRef.current
    const series = seriesRef.current
    if (!chart || !series || !hasPosition || !liveWindowRef.current) {
      setPnlCoord(null)
      return
    }
    const x = chart.timeScale().timeToCoordinate(liveWindowRef.current.start as Time)
    const y = series.priceToCoordinate(liveWindowRef.current.high)
    if (x !== null && y !== null) {
      setPnlCoord({ x, y })
    } else {
      setPnlCoord(null)
    }
  }, [hasPosition])

  const handleFitChart = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    const chart = chartRef.current
    const series = seriesRef.current
    if (!chart || !series) return
    try {
      series.priceScale().applyOptions({ autoScale: true })
    } catch {
      // Older chart instances may already be auto-scaled or disposed.
    }
    chart.timeScale().fitContent()
    updatePnlCoord()
  }, [updatePnlCoord])

  useEffect(() => {
    updatePnlCoord()
  }, [pnl, updatePnlCoord])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    chart.timeScale().subscribeVisibleLogicalRangeChange(updatePnlCoord)
    return () => chart.timeScale().unsubscribeVisibleLogicalRangeChange(updatePnlCoord)
  }, [updatePnlCoord])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const syncVisibleRange = () => {
      const range = chart.timeScale().getVisibleRange()
      if (!range) return
      const nextRange = { from: range.from, to: range.to }
      setChartVisibleRange(nextRange)
      onVisibleRangeChangeRef.current?.(nextRange)
    }
    syncVisibleRange()
    chart.timeScale().subscribeVisibleTimeRangeChange(syncVisibleRange)
    return () => chart.timeScale().unsubscribeVisibleTimeRangeChange(syncVisibleRange)
  }, [])

  // ── Bar close countdown ────────────────────────────────────────────────────
  const barCountdown = (() => {
    if (!latestTick) return null
    const secsIntoBar = latestTick.time % intervalSecs
    const remaining = secsIntoBar === 0 ? intervalSecs : intervalSecs - secsIntoBar
    const m = Math.floor(remaining / 60)
    const s = remaining % 60
    return `${m}:${String(s).padStart(2, '0')}`
  })()

  // Pane header label
  const paneLabel = paneType === 'options' && strike && expiry && right
    ? `${right} ${strike} | Exp: ${expiry}`
    : `${symbol} ${intervalMinutes===1440?'1D':intervalMinutes+'m'}`

  const borderColor = isActive ? '#58a6ff' : '#30363d'
  const toggleRatioIndicator = (key: RocComparisonKey) => {
    setActiveRatioIndicators(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])
    if (expandedRatioIndicator === key) setExpandedRatioIndicator(null)
  }
  const indicatorButtonActive = showEma || activeRatioIndicators.length > 0 || showPositionLevels || showPnlTargets || (volumeAvailable && (showVwap || showVolume))

  const positionLevels = useMemo(() => showPositionLevels && positionLevelsMatch
    ? positionPnlLevels(position, sessionCapital ?? 0, brokeragePerOrder)
    : [], [showPositionLevels, positionLevelsMatch, position?.side, position?.quantity, position?.avg_entry_price, position?.entry_commission, sessionCapital, brokeragePerOrder])
  const positionAnchorTime = useMemo(() => {
    const matching = trades.filter(trade => paneType === 'options'
      ? trade.right === right && trade.strike === strike && (!trade.expiry || trade.expiry === expiry)
      : !trade.right)
    const last = matching.reduce((latest, trade) => Math.max(latest, trade.timestamp), 0)
    return last > 0 ? Math.floor(last / intervalSecs) * intervalSecs : null
  }, [trades, paneType, right, strike, expiry, intervalSecs])
  useEffect(() => {
    const fallbackTime = latestTick?.time ?? currentSimTime ?? null
    positionPnlPrimitiveRef.current?.setLevels(
      positionLevels, positionAnchorTime,
      fallbackTime === null ? null : Math.floor(fallbackTime / intervalSecs) * intervalSecs,
    )
  }, [positionLevels, positionAnchorTime, latestTick?.time, currentSimTime, intervalSecs])
  // Day-total target lines: drawn by a second primitive, which (like the position levels) never feeds autoscale.
  const targetMarkPrice = latestTick?.close ?? liveWindowRef.current?.close
  const pnlTargetValues = useMemo(() => showPnlTargets && pnlDisplay?.mode !== 'milestones' ? parsePnlTargets(pnlTargetLevelsSetting) : [], [showPnlTargets, pnlTargetLevelsSetting, pnlDisplay?.mode])
  const targetPnlLevels = useMemo(() => pnlTargetValues.length && positionLevelsMatch && aggregatePnl !== undefined && targetMarkPrice !== undefined && pnlAvailable !== false
    ? pnlTargetLevels(position, targetMarkPrice, aggregatePnl, sessionCapital ?? 0, brokeragePerOrder, pnlTargetValues, pnlPctMode ? 'percent' : 'currency')
    : [], [pnlTargetValues, positionLevelsMatch, aggregatePnl, targetMarkPrice, pnlAvailable, position?.side, position?.quantity, position?.avg_entry_price, position?.entry_commission, sessionCapital, brokeragePerOrder, pnlPctMode])
  useEffect(() => {
    const fallbackTime = latestTick?.time ?? currentSimTime ?? null
    pnlTargetPrimitiveRef.current?.setLevels(
      targetPnlLevels, positionAnchorTime,
      fallbackTime === null ? null : Math.floor(fallbackTime / intervalSecs) * intervalSecs,
    )
  }, [targetPnlLevels, positionAnchorTime, latestTick?.time, currentSimTime, intervalSecs])

  return (
    <div
      onClick={onActivate}
      style={{
        display: 'flex', flexDirection: 'column',
        border: `1px solid ${borderColor}`, borderRadius: 8, overflow: 'hidden',
        cursor: onActivate ? 'pointer' : 'default',
        position: 'relative',
      }}
    >
      <LineShiftBar selection={lineSel} onShift={() => setLineSel(current => current && { ...current, armed: true })} onCancel={clearLine} />
      {/* Pane toolbar — paddingRight leaves room for the absolute-positioned ✕ remove button */}
      <div data-chart-toolbar style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px',
        paddingRight: 36,
        background: '#161b22', borderBottom: '1px solid #21262d', flexWrap: 'wrap',
      }}>
        <ChartMenuButton chart={containerRef} visible={Boolean(onContextMenu)} />
        {headerStart}
        <span style={{ fontSize: 11, color: isActive ? '#58a6ff' : '#79c0ff', marginRight: 4 }}>
          {paneLabel}
        </span>

        <div style={{ position: 'relative' }} ref={indicatorDropdownRef}>
          <button
            onClick={e => { e.stopPropagation(); setIndicatorDropdownOpen(v => !v) }}
            style={toolbarBtnStyle(indicatorButtonActive)}
            title="Indicators"
          >
            Indicators ▾
          </button>
          {indicatorDropdownOpen && (
            <div
              onClick={e => e.stopPropagation()}
              style={{
                position: 'absolute', top: '100%', left: 0, zIndex: 120,
                background: '#161b22', border: '1px solid #30363d',
                borderRadius: 4, minWidth: 220, marginTop: 2,
                boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
              }}
            >
              <label style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '7px 10px', cursor: 'pointer', fontSize: 11,
                color: showEma ? '#f0883e' : '#e6edf3',
              }}>
                <input
                  type="checkbox"
                  checked={showEma}
                  onChange={() => setShowEma(v => !v)}
                />
                <span>EMA 9/21</span>
              </label>
              {volumeAvailable && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', fontSize: 11, color: showVwap ? VWAP_COLOR : '#e6edf3' }}>
                    <input type="checkbox" checked={showVwap} onChange={() => setShowVwap(value => !value)} />
                    <span>VWAP</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', fontSize: 11, color: showVolume ? '#26a69a' : '#e6edf3' }}>
                    <input type="checkbox" checked={showVolume} onChange={() => setShowVolume(value => !value)} />
                    <span>Volume</span>
                  </label>
                </>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', fontSize: 11, color: showPositionLevels ? '#f0883e' : '#e6edf3' }}>
                <input type="checkbox" checked={showPositionLevels} onChange={() => setShowPositionLevels(value => !value)} />
                <span>Position P&amp;L levels</span>
              </label>
              <label title="Lines at prices where exiting the whole position makes the day's net P&L equal your Settings → Display target values" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', fontSize: 11, color: showPnlTargets ? '#38bdf8' : '#e6edf3' }}>
                <input type="checkbox" checked={showPnlTargets} onChange={() => setShowPnlTargets(value => !value)} />
                <span>Target P&amp;L levels</span>
              </label>
              {ratioCandles && indicatorKeysForPane(paneType, right).length > 0 && (
                <>
                  <div style={{ height: 1, background: '#30363d', margin: '2px 0' }} />
                  {indicatorKeysForPane(paneType, right).map(key => {
                    const meta = ROC_COMPARISON_META[key]
                    const selected = activeRatioIndicators.includes(key)
                    const available = availableRatioKeys.includes(key)
                    return (
                      <label
                        key={key}
                        title={available ? meta.label : 'Enable to load matching option candles'}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8,
                          padding: '7px 10px', cursor: 'pointer',
                          fontSize: 11, color: selected ? meta.color : '#e6edf3',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleRatioIndicator(key)}
                        />
                        <span>{meta.label}</span>
                      </label>
                    )
                  })}
                  {activeRatioIndicators.length > 0 && (
                    <div style={{ padding: '5px 10px', fontSize: 10, color: '#8b949e', borderTop: '1px solid #21262d' }}>
                      Ratio panels share the bottom band
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Drawing tools dropdown */}
        {persistDrawings && <LightweightDrawControls tools={drawingTools} style={toolbarBtnStyle} />}
        {!persistDrawings && <div style={{ position: 'relative' }} ref={drawDropdownRef}>
          <button
            onClick={e => { e.stopPropagation(); setDrawDropdownOpen(v => !v) }}
            style={toolbarBtnStyle(drawMode !== 'none')}
            title="Drawing tools"
          >
            {DRAW_LABEL[drawMode] ?? 'Draw'} ▾
          </button>
          {drawDropdownOpen && (
            <div style={{
              position: 'absolute', top: '100%', left: 0, zIndex: 100,
              background: '#161b22', border: '1px solid #30363d',
              borderRadius: 4, minWidth: 155, marginTop: 2,
            }}>
              {([
                { mode: 'hline',          label: '─ Horizontal Line' },
                { mode: 'trendline',      label: '↗ Trend Line' },
                { mode: 'fibretracement', label: '◫ Fib Retracement' },
                { mode: 'rect',           label: '▭ Rectangle' },
                { mode: 'buymarker',      label: '▲ Buy Marker' },
                { mode: 'sellmarker',     label: '▼ Sell Marker' },
                { mode: 'rrindicator',    label: '⚡ Risk:Reward' },
              ] as { mode: DrawMode; label: string }[]).map(({ mode: m, label }) => (
                <div
                  key={m}
                  // onMouseDown fires before LWC's 'click' handler — set the guard here
                  // so the dropdown selection click is never forwarded to the chart.
                  onMouseDown={() => { if (m !== drawModeRef.current) ignoreNextClickRef.current = true }}
                  onClick={e => { e.stopPropagation(); enterDrawMode(m) }}
                  style={{
                    padding: '5px 10px', cursor: 'pointer', fontSize: 11,
                    color: drawMode === m ? '#f0883e' : '#e6edf3',
                    background: drawMode === m ? '#2a1a0a' : 'transparent',
                  }}
                >
                  {label}
                </div>
              ))}
            </div>
          )}
        </div>}

        {/* Interval dropdown */}
        {onIntervalChange && (
          <div style={{ position: 'relative' }} ref={intervalDropdownRef}>
            <button
              onClick={e => { e.stopPropagation(); setIntervalDropdownOpen(v => !v) }}
              style={toolbarBtnStyle(false)}
              title="Change candle interval"
            >
              {intervalMinutes}m ▾
            </button>
            {intervalDropdownOpen && (
              <div style={{
                position: 'absolute', top: '100%', left: 0, zIndex: 100,
                background: '#161b22', border: '1px solid #30363d',
                borderRadius: 4, minWidth: 80, marginTop: 2,
              }}>
                {[1, 2, 3, 5, 15, 30].map(m => (
                  <div
                    key={m}
                    onClick={e => {
                      e.stopPropagation()
                      setIntervalDropdownOpen(false)
                      if (m !== intervalMinutes) onIntervalChange(m)
                    }}
                    style={{
                      padding: '5px 10px', cursor: 'pointer', fontSize: 11,
                      color: intervalMinutes === m ? '#f0883e' : '#e6edf3',
                      background: intervalMinutes === m ? '#2a1a0a' : 'transparent',
                    }}
                  >
                    {m} min
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!persistDrawings && drawingCount > 0 && (
          <button onClick={e => { e.stopPropagation(); clearLastDrawing() }} style={toolbarBtnStyle(false)}>
            Clear
          </button>
        )}
        {onReselectStrike && paneType === 'options' && (
          <>
            <button
              onClick={handleReselectStrike}
              disabled={reselecting}
              title="Pick a new strike for this chart using the Max Price / OTM rule chosen at session start"
              style={{ ...toolbarBtnStyle(false), opacity: reselecting ? 0.6 : 1, cursor: reselecting ? 'wait' : 'pointer' }}
            >
              {reselecting ? 'Selecting…' : '⟳ Strike'}
            </button>
            {reselectNote && (
              <span
                role={reselectNote.error ? 'alert' : 'status'}
                style={{ fontSize: 11, color: reselectNote.error ? '#f85149' : '#8b949e', maxWidth: 260, whiteSpace: 'normal', lineHeight: 1.2 }}
              >
                {reselectNote.text}
              </span>
            )}
          </>
        )}
        <button
          onClick={handleReload}
          title="Reload chart data up to the last closed candle (fixes phantom candle after strike change)"
          style={{ ...toolbarBtnStyle(false), fontSize: 13, padding: '2px 7px' }}
        >
          ↻
        </button>
        <button
          onClick={handleFitChart}
          title="Fit data to chart"
          aria-label="Fit data to chart"
          style={{ ...toolbarBtnStyle(false), fontSize: 13, padding: '2px 7px' }}
        >
          ⤧
        </button>
        {swapTargets && swapTargets.map(({ dir, onClick }) => (
          <button
            key={dir}
            onClick={e => { e.stopPropagation(); onClick() }}
            title={`Swap ${dir}`}
            style={{ ...toolbarBtnStyle(false), fontSize: 11, padding: '2px 5px' }}
          >
            {dir}
          </button>
        ))}
        {!externalTradeMarkers && <button
          onClick={e => { e.stopPropagation(); setShowAllMarkers(value => !value) }}
          title={showAllMarkers ? 'Hide closed-trade markers; show open positions only' : 'Show all executed-trade markers'}
          aria-label="All markers"
          aria-pressed={showAllMarkers}
          style={toolbarBtnStyle(showAllMarkers)}
        >All markers</button>}
        {headerEnd}
        {onMaximize && (
          <button
            onClick={e => { e.stopPropagation(); onMaximize() }}
            title={isMaximized ? 'Restore pane layout' : 'Maximize this pane'}
            style={{ ...toolbarBtnStyle(false), fontSize: 13, padding: '2px 7px' }}
          >
            {isMaximized ? '⤡' : '⤢'}
          </button>
        )}
        {drawMode !== 'none' && (
          <span style={{ fontSize: 11, color: '#f0883e' }}>
            {drawMode === 'hline' && 'Click chart to place'}
            {drawMode === 'trendline' && (drawStep === 0 ? 'Click first point' : 'Click second point')}
            {drawMode === 'fibretracement' && (drawStep === 0 ? 'Click start point' : 'Click end point')}
            {drawMode === 'rect' && (drawStep === 0 ? 'Click first corner' : 'Click opposite corner')}
            {drawMode === 'rrindicator' && (drawStep === 0 ? 'Click risk price' : 'Click entry price')}
            {(drawMode === 'buymarker' || drawMode === 'sellmarker') && 'Click chart to place'}
          </span>
        )}
        {onPriceSelect && (
          <span style={{ fontSize: 11, color: '#3fb950', fontWeight: 600 }}>
            {pricePickLabel || '⊕ Click to pick price'}
          </span>
        )}
        {barCountdown && (
          <span style={{
            marginLeft: 'auto', fontSize: 11,
            color: barCountdown.startsWith('0:') ? '#f0883e' : '#484f58',
            fontVariantNumeric: 'tabular-nums',
          }}>
            Bar close: {barCountdown}
          </span>
        )}
      </div>

      <div style={{ position: 'relative', width: '100%', height: chartHeight }}>
        <div ref={containerRef} style={{ width: '100%', cursor: (drawMode !== 'none' || onPriceSelect) ? 'crosshair' : 'default' }} />
      </div>

      {ratioPanelsVisible && (
        <div style={{
          height: ratioBandHeight,
          minHeight: ratioBandHeight,
          display: 'flex',
          gap: 0,
          borderTop: '1px solid #21262d',
          background: '#0d1117',
        }}>
          {visibleRatioIndicators.map(key => (
            <RatioIndicatorPanel
              key={key}
              comparison={key}
              series={ratioSeriesByKey[key] ?? []}
              ratioMode={ratioMode}
              height={ratioBandHeight}
              expanded={expandedRatioIndicator === key}
              onToggleExpand={() => setExpandedRatioIndicator(current => current === key ? null : key)}
              visibleRange={chartVisibleRange}
            />
          ))}
        </div>
      )}

      {hasPosition && pnlCoord && showBarPnl && (
        <div style={{
          position: 'absolute',
          left: pnlCoord.x,
          top: pnlCoord.y + (containerRef.current?.offsetTop ?? 0) - 20,
          transform: 'translateX(-50%)',
          pointerEvents: 'none',
          zIndex: 5,
          fontSize: 15,
          fontWeight: 700,
          color: pnlColor,
          background: 'rgba(13,17,23,0.85)',
          padding: '1px 4px',
          borderRadius: 4,
          whiteSpace: 'nowrap',
          border: `1px solid ${pnlColor}44`,
        }}>
          {fmtPnlValue()}
        </div>
      )}
    {externalCandles!==undefined&&externalLoading&&<div className="chart-loading">Loading Swing history…</div>}{externalCandles!==undefined&&externalMessage&&<div className="chart-loading chart-message">{externalMessage}</div>}</div>
  )
}
