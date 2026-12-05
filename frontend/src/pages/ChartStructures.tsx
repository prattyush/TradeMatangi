import { AppWindowControls } from '../../../shared/AppWindowControls'
/**
 * Chart Structures — Daily Chart Classification Browser (Phase XIII)
 *
 * Browse daily charts classified by Opening, Midday, and Closing structure types.
 * Three multi-select dropdowns filter the gallery. Click a card to view the full
 * OHLC chart with inline classification editing.
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  createChart, IChartApi, ISeriesApi, LineData, Time,
} from 'lightweight-charts'
import api, { ChartStructureItem, OHLCCandle } from '../services/api'
import FineStructures from './FineStructures'
import { loadHistoricalDays } from '../components/SettingsModal'
import { applyDefaultView } from '../components/chartViewport'
import { withWebsiteAnalysis } from '../services/analysisEnvironment'
import { LightweightChartTools, useLightweightTools } from '../components/analysis/LightweightChartTools'
import { useLightweightStore } from '../components/analysis/useLightweightStore'
import { useScrollBack } from '../components/analysis/useScrollBack'
import { desktopDrawingRequest } from '../services/desktopDrawingRequest'
import { DAY, intervalLabel, isCoarse, WEEK } from '../../../shared/charts/chartInterval'
import { loadCoarseHistory, makeLoadOlder } from '../../../shared/browse/underlyingPaging'

// ── EMA helpers ───────────────────────────────────────────────────────────────

function nextEMA(prev: number, close: number, k: number): number {
  return close * k + prev * (1 - k)
}

function computeEMA(closes: number[], period: number): (number | null)[] {
  if (closes.length === 0) return []
  const result: (number | null)[] = []
  const k = 2 / (period + 1)
  let ema: number | null = null
  let warmup = 0, sum = 0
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

type TypeDef = { value: string; label: string }

const TYPE_COLORS: Record<string, string> = {
  within_yesterdays_range: '#60a5fa',
  within_day_before_yesterdays_range: '#93c5fd',
  gap_up: '#22c55e',
  gap_down: '#ef4444',
  big_gap_up: '#166534',
  big_gap_down: '#991b1b',
  trading_range: '#34d399',
  breakout: '#22c55e',
  trend: '#8b5cf6',
  reversal_breakout: '#ef4444',
  trend_reversal: '#ec4899',
  undefined: '#484f58',
}

function typeBadge(value: string, label: string) {
  const bg = TYPE_COLORS[value] || '#484f58'
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 4,
      fontSize: 11, fontWeight: 600, marginRight: 4,
      background: bg, color: '#fff',
    }}>{label}</span>
  )
}

// ── MultiSelect dropdown ──────────────────────────────────────────────────────

function MultiSelect({
  label, options, selected, onChange,
}: {
  label: string; options: TypeDef[]; selected: string[]; onChange: (v: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const toggle = (value: string) => {
    if (selected.includes(value)) onChange(selected.filter(s => s !== value))
    else onChange([...selected, value])
  }

  return (
    <div ref={ref} style={{ position: 'relative', flex: 1 }}>
      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>{label}</div>
      <div
        onClick={() => setOpen(o => !o)}
        style={{
          padding: '6px 10px', background: '#0d1117', border: '1px solid #30363d',
          borderRadius: 6, color: '#e6edf3', fontSize: 12, cursor: 'pointer',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}
      >
        <span>{selected.length ? `${selected.length} selected` : 'All'}</span>
        <span style={{ fontSize: 10 }}>▼</span>
      </div>
      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
          background: '#161b22', border: '1px solid #30363d', borderRadius: 6,
          marginTop: 4, maxHeight: 220, overflowY: 'auto', padding: 4,
        }}>
          {options.map(opt => (
            <label key={opt.value} style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px',
              fontSize: 12, color: '#e6edf3', cursor: 'pointer',
            }}>
              <input
                type="checkbox"
                checked={selected.includes(opt.value)}
                onChange={() => toggle(opt.value)}
              />
              {typeBadge(opt.value, opt.label)}
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Mini OHLC Sparkline ───────────────────────────────────────────────────────

function Sparkline({ candles }: { candles: OHLCCandle[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || candles.length < 2) return
    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth, h = canvas.clientHeight
    canvas.width = w * dpr
    canvas.height = h * dpr
    const ctx = canvas.getContext('2d')!
    ctx.scale(dpr, dpr)

    const prices = candles.flatMap(c => [c.high, c.low])
    const lo = Math.min(...prices), hi = Math.max(...prices)
    const range = hi - lo || 1
    const step = w / (candles.length - 1)

    ctx.strokeStyle = '#3b82f6'
    ctx.lineWidth = 1.2
    ctx.beginPath()
    candles.forEach((c, i) => {
      const x = i * step
      const y = h - ((c.close - lo) / range) * (h - 2) - 1
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }, [candles])

  return <canvas ref={canvasRef} style={{ width: '100%', height: 40 }} />
}

// ── Full Chart Modal ──────────────────────────────────────────────────────────

function ChartModal({
  item, structures, onClose, onNavigate,
}: {
  item: ChartStructureItem; structures: ChartStructureItem[]; onClose: () => void; onNavigate: (item: ChartStructureItem) => void
}) {
  const chartRef = useRef<HTMLDivElement>(null)
  const chartApi = useRef<IChartApi | null>(null)
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null)
  const [candles, setCandles] = useState<OHLCCandle[]>([])
  // The chart is the 3-minute day (3), or Day / Week to read the trend around it; earlier days load when the left edge is reached.
  const [view, setView] = useState<number>(3)
  const [viewMore, setViewMore] = useState(true)
  const coarseView = isCoarse(view)
  const seriesApi = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const rowsRef = useRef<OHLCCandle[]>([])
  // Drawings are saved per account and instrument, shared with the KLine charts and the other Pattern screens.
  const tools = useLightweightTools(useLightweightStore({ symbol: item.symbol }))
  const attachTools = useRef(tools.attach)
  attachTools.current = tools.attach
  const draw = (rows: OHLCCandle[]) => {
    rowsRef.current = rows
    seriesApi.current?.setData(rows.map(c => ({ time: c.time as Time, open: c.open, high: c.high, low: c.low, close: c.close })))
    tools.setVolumeData(coarseView ? [] : rows)
    const closes = rows.map(c => c.close)
    const a = computeEMA(closes, 9), b = computeEMA(closes, 21)
    const e9data: LineData[] = [], e21data: LineData[] = []
    rows.forEach((c, i) => {
      if (a[i] !== null) e9data.push({ time: c.time as Time, value: a[i]! })
      if (b[i] !== null) e21data.push({ time: c.time as Time, value: b[i]! })
    })
    ema9Ref.current?.setData(e9data)
    ema21Ref.current?.setData(e21data)
  }
  const olderLoader = useMemo(() => makeLoadOlder({ request: desktopDrawingRequest, symbol: item.symbol, interval: view, date: item.date, enabled: true }), [item.symbol, item.date, view])
  const scrollBack = useScrollBack({ chartRef: chartApi, loader: olderLoader, oldest: () => rowsRef.current[0]?.time, prepend: older => { draw([...(older as OHLCCandle[]), ...rowsRef.current]); if (coarseView) tools.redrawToBars() } })
  const showEma = tools.showEma
  const [loading, setLoading] = useState(true)
  const [editOpen, setEditOpen] = useState<string>('')
  const [editMid, setEditMid] = useState<string>('')
  const [editClose, setEditClose] = useState<string>('')
  const [structure, setStructure] = useState<ChartStructureItem>(item)

  // Fetch types once for dropdowns
  const [types, setTypes] = useState<{ opening: TypeDef[]; midday: TypeDef[]; closing: TypeDef[] }>({
    opening: [], midday: [], closing: [],
  })

  useEffect(() => {
    api.chartStructureGetTypes().then(t => {
      setTypes({ opening: t.opening_types, midday: t.midday_types, closing: t.closing_types })
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const symbol = item.symbol === 'BSESEN' ? 'BSESEN' : item.symbol
    if (coarseView) {
      let cancelled = false
      void loadCoarseHistory(desktopDrawingRequest, symbol, item.date, view).then(page => {
        if (cancelled) return
        setViewMore(page.more)
        setCandles(page.candles as OHLCCandle[])
      }).catch(() => {})
      return () => { cancelled = true }
    }
    api.chartStructureGetOHLC(symbol, item.date, 3, loadHistoricalDays()).then(data => {
      setViewMore(true)
      setCandles(data.candles)
      if (data.structure) setStructure(data.structure)
      setEditOpen(data.structure?.opening_type || 'undefined')
      setEditMid(data.structure?.midday_type || 'undefined')
      setEditClose(data.structure?.closing_type || 'undefined')
      setLoading(false)
    }).catch(() => setLoading(false))
  }, [item, view])

  // The chart is made once candles exist and kept while the view changes (so scroll-back can add to it).
  const hasCandles = candles.length > 0 && !loading
  useEffect(() => {
    if (!chartRef.current || !hasCandles) return

    const chart = createChart(chartRef.current, {
      width: chartRef.current.clientWidth,
      height: Math.max(380, window.innerHeight * 0.62),
      layout: { background: { color: '#0d1117' }, textColor: '#8b949e' },
      grid: { vertLines: { color: '#21262d' }, horzLines: { color: '#21262d' } },
      timeScale: { timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 },
      handleScroll: { vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: false },
    })
    chartApi.current = chart
    const series = chart.addCandlestickSeries({
      upColor: '#22c55e', downColor: '#ef4444', borderUpColor: '#22c55e',
      borderDownColor: '#ef4444', wickUpColor: '#22c55e', wickDownColor: '#ef4444',
    })
    const e9 = chart.addLineSeries({ color: '#f0883e', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    const e21 = chart.addLineSeries({ color: '#79c0ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    seriesApi.current = series
    ema9Ref.current = e9
    ema21Ref.current = e21
    const detachTools = attachTools.current(chart, series)
    const unwatch = scrollBack.watch(chart)

    const onResize = () => { chart.resize(chartRef.current!.clientWidth, chartRef.current!.clientHeight) }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      unwatch()
      detachTools()
      chart.remove()
      chartApi.current = null
      seriesApi.current = null
      ema9Ref.current = null
      ema21Ref.current = null
    }
  }, [hasCandles])

  // The candles of the chosen view (the chart's own, before any older days were added).
  useEffect(() => {
    if (!seriesApi.current || candles.length === 0) return
    chartApi.current?.applyOptions({ timeScale: { timeVisible: !coarseView } })
    scrollBack.start(viewMore)
    draw(candles)
    tools.snapToBars(coarseView)
    applyDefaultView(chartApi.current, candles.map(c => c.time), item.date, view, coarseView ? 'last150' : 'fit')
  }, [candles, hasCandles]) // eslint-disable-line react-hooks/exhaustive-deps

  // EMA compute + visibility
  useEffect(() => {
    ema9Ref.current?.applyOptions({ visible: showEma })
    ema21Ref.current?.applyOptions({ visible: showEma })
  }, [showEma])

  const save = async () => {
    try {
      if (structure.is_predefined || !structure.can_delete) {
        // Create a new user-owned structure
        const created = await api.chartStructureCreate({
          symbol: item.symbol, date: item.date,
          opening_type: editOpen, midday_type: editMid, closing_type: editClose,
        })
        setStructure(created)
      } else {
        const updated = await api.chartStructureUpdate(structure.chart_structure_id, {
          opening_type: editOpen, midday_type: editMid, closing_type: editClose,
        })
        setStructure(updated)
      }
    } catch { /* ignore */ }
  }

  const curIdx = structures.indexOf(item)

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.85)',
      display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 20,
      overflowY: 'auto',
    }}>
      <div style={{ width: '100%', maxWidth: 1250 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ color: '#e6edf3', fontSize: 16, fontWeight: 600 }}>
              {item.symbol} — {item.date}
            </div>
            <span style={{ fontSize: 11, color: '#484f58' }}>{curIdx + 1} of {structures.length}</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => onNavigate(structures[curIdx - 1])} disabled={curIdx <= 0} style={{
              background: 'none', border: '1px solid #30363d', borderRadius: 6,
              color: curIdx <= 0 ? '#21262d' : '#8b949e', fontSize: 14, cursor: curIdx <= 0 ? 'default' : 'pointer',
              padding: '4px 12px',
            }}>◀ Prev</button>
            <button onClick={() => onNavigate(structures[curIdx + 1])} disabled={curIdx >= structures.length - 1} style={{
              background: 'none', border: '1px solid #30363d', borderRadius: 6,
              color: curIdx >= structures.length - 1 ? '#21262d' : '#8b949e', fontSize: 14, cursor: curIdx >= structures.length - 1 ? 'default' : 'pointer',
              padding: '4px 12px',
            }}>Next ▶</button>
            <button onClick={onClose} style={{
              background: 'none', border: '1px solid #30363d', borderRadius: 6,
              color: '#8b949e', fontSize: 14, cursor: 'pointer', padding: '4px 12px',
            }}>✕ Close</button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          {typeBadge(editOpen, types.opening.find(t => t.value === editOpen)?.label || editOpen)}
          {typeBadge(editMid, types.midday.find(t => t.value === editMid)?.label || editMid)}
          {typeBadge(editClose, types.closing.find(t => t.value === editClose)?.label || editClose)}
          {structure.is_predefined && (
            <span style={{ fontSize: 11, color: '#d4a017', marginLeft: 8 }}>System</span>
          )}
          {!structure.is_predefined && !structure.can_delete && (
            <span style={{ fontSize: 11, color: '#8b949e', marginLeft: 8 }}>Shared</span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
          <LightweightChartTools tools={tools} />
          <select aria-label="Candle interval" value={view} onChange={e => setView(Number(e.target.value))}
            style={{ background: '#161b22', color: '#e6edf3', border: '1px solid #30363d', borderRadius: 4, fontSize: 11, padding: '3px 5px' }}>
            {[3, DAY, WEEK].map(value => <option key={value} value={value}>{intervalLabel(value)}</option>)}
          </select>
        </div>

        {loading ? (
          <div style={{ color: '#484f58', textAlign: 'center', padding: 60 }}>Loading chart…</div>
        ) : (
          <div ref={chartRef} style={{ width: '100%', height: Math.max(380, window.innerHeight * 0.62) }} />
        )}

        {/* Edit section */}
        <div style={{
          marginTop: 16, padding: 12, background: '#161b22',
          border: '1px solid #21262d', borderRadius: 8,
        }}>
          <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>
            {structure.can_delete ? 'Edit Classification' : 'Classification (System)'}
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <SelectField label="Opening" options={types.opening} value={editOpen} onChange={setEditOpen} disabled={!structure.can_delete} />
            <SelectField label="Midday" options={types.midday} value={editMid} onChange={setEditMid} disabled={!structure.can_delete} />
            <SelectField label="Closing" options={types.closing} value={editClose} onChange={setEditClose} disabled={!structure.can_delete} />
          </div>
          {structure.can_delete && (
            <button onClick={save} style={{
              marginTop: 10, padding: '6px 16px', background: '#1f6feb',
              border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer', fontSize: 12,
            }}>
              {structure.is_predefined ? 'Save Custom' : 'Update'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function SelectField({
  label, options, value, onChange, disabled,
}: {
  label: string; options: TypeDef[]; value: string; onChange: (v: string) => void; disabled: boolean
}) {
  return (
    <div style={{ flex: 1, minWidth: 160 }}>
      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>{label}</div>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        style={{
          width: '100%', padding: '6px 8px', background: disabled ? '#0d1117' : '#0d1117',
          border: '1px solid #30363d', borderRadius: 6, color: disabled ? '#484f58' : '#e6edf3',
          fontSize: 12, cursor: disabled ? 'default' : 'pointer',
        }}
      >
        {options.map(o => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  )
}

// ── Main Page ─────────────────────────────────────────────────────────────────

function ChartStructuresPage({ onClose }: { onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<'broad' | 'fine'>('broad')
  const [types, setTypes] = useState<{ opening: TypeDef[]; midday: TypeDef[]; closing: TypeDef[] }>({
    opening: [], midday: [], closing: [],
  })
  const [selOpen, setSelOpen] = useState<string[]>([])
  const [selMid, setSelMid] = useState<string[]>([])
  const [selClose, setSelClose] = useState<string[]>([])
  const [structures, setStructures] = useState<ChartStructureItem[]>([])
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState<ChartStructureItem | null>(null)

  useEffect(() => {
    api.chartStructureGetTypes().then(t => setTypes({
      opening: t.opening_types, midday: t.midday_types, closing: t.closing_types,
    })).catch(() => {})
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.chartStructureList({
        opening_types: selOpen.length ? selOpen.join(',') : undefined,
        midday_types: selMid.length ? selMid.join(',') : undefined,
        closing_types: selClose.length ? selClose.join(',') : undefined,
      })
      setStructures(res.structures)
    } catch { /* ignore */ }
    setLoading(false)
  }, [selOpen, selMid, selClose])

  useEffect(() => { refresh() }, [refresh])

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 99, background: '#0d1117',
      display: 'flex', flexDirection: 'column',
    }}>
      {/* Header */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '12px 20px', borderBottom: '1px solid #21262d',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div>
            <div style={{ fontSize: 18, color: '#e6edf3', fontWeight: 600 }}>📊 Chart Structures <AppWindowControls /></div>
          </div>
          <div style={{ display: 'flex', gap: 0 }}>
            {(['broad', 'fine'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                style={{
                  padding: '6px 16px', fontSize: 12, fontWeight: 600,
                  background: 'transparent', border: 'none',
                  borderBottom: activeTab === tab ? '2px solid #f0883e' : '2px solid transparent',
                  color: activeTab === tab ? '#f0883e' : '#8b949e',
                  cursor: 'pointer',
                }}
              >
                {tab === 'broad' ? 'Broad' : 'Fine'}
              </button>
            ))}
          </div>
        </div>
        <button onClick={onClose} style={{
          background: 'none', border: '1px solid #30363d', borderRadius: 6,
          color: '#8b949e', fontSize: 13, cursor: 'pointer', padding: '6px 16px',
        }}>✕ Close</button>
      </div>

      {activeTab === 'fine' ? (
        <FineStructures />
      ) : (
        <>
          {/* Filters */}
      <div style={{
        display: 'flex', gap: 12, padding: '12px 20px',
        borderBottom: '1px solid #21262d', flexWrap: 'wrap',
      }}>
        <MultiSelect label="Opening" options={types.opening} selected={selOpen} onChange={setSelOpen} />
        <MultiSelect label="Midday" options={types.midday} selected={selMid} onChange={setSelMid} />
        <MultiSelect label="Closing" options={types.closing} selected={selClose} onChange={setSelClose} />
      </div>

      {/* Gallery */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 20px' }}>
        {loading ? (
          <div style={{ color: '#484f58', textAlign: 'center', padding: 40 }}>Loading…</div>
        ) : structures.length === 0 ? (
          <div style={{ color: '#484f58', textAlign: 'center', padding: 40 }}>
            No structures found. Try running the classification script first.
          </div>
        ) : (
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: 12,
          }}>
            {structures.map(s => (
              <StructureCard key={s.chart_structure_id} item={s} onClick={() => setModal(s)} />
            ))}
          </div>
        )}
      </div>

      <div style={{
        padding: '8px 20px', borderTop: '1px solid #21262d',
        fontSize: 11, color: '#484f58',
      }}>
        {structures.length} chart{structures.length !== 1 ? 's' : ''} • Run <code>scripts/classify_chart_structures.py</code> to classify more dates
      </div>

      {modal && <ChartModal item={modal} structures={structures} onClose={() => setModal(null)} onNavigate={setModal} />}
        </>
      )}
    </div>
  )
}

// ── Gallery Card ──────────────────────────────────────────────────────────────

function StructureCard({ item, onClick }: { item: ChartStructureItem; onClick: () => void }) {
  const [spark, setSpark] = useState<OHLCCandle[]>([])

  useEffect(() => {
    api.chartStructureGetOHLC(item.symbol, item.date, 15).then(d => setSpark(d.candles)).catch(() => {})
  }, [item])

  const findLabel = (value: string) => {
    const map: Record<string, string> = {
      within_yesterdays_range: "Y'day Range",
      within_day_before_yesterdays_range: 'DBY Range',
      gap_up: 'Gap Up',
      gap_down: 'Gap Dn',
      big_gap_up: 'Big Up',
      big_gap_down: 'Big Dn',
      trading_range: 'Range',
      breakout: 'BrkOut',
      trend: 'Trend',
      reversal_breakout: 'Rev Brk',
      trend_reversal: 'Rev Trend',
      undefined: '—',
    }
    return map[value] || value
  }

  return (
    <div onClick={onClick} style={{
      background: '#161b22', border: '1px solid #21262d', borderRadius: 8,
      padding: 10, cursor: 'pointer', transition: 'border-color 0.15s',
    }}
      onMouseEnter={e => (e.currentTarget.style.borderColor = '#30363d')}
      onMouseLeave={e => (e.currentTarget.style.borderColor = '#21262d')}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
        <div style={{ color: '#e6edf3', fontSize: 13, fontWeight: 600 }}>{item.symbol}</div>
        <div style={{ color: '#8b949e', fontSize: 11 }}>{item.date}</div>
      </div>
      <div style={{ marginBottom: 8 }}>
        {typeBadge(item.opening_type, findLabel(item.opening_type))}
        {typeBadge(item.midday_type, findLabel(item.midday_type))}
        {typeBadge(item.closing_type, findLabel(item.closing_type))}
      </div>
      <Sparkline candles={spark} />
      {!item.can_delete && !item.is_predefined && (
        <div style={{ fontSize: 10, color: '#8b949e', marginTop: 4 }}>Shared</div>
      )}
    </div>
  )
}

// The drawing tools (here and in Fine Structures) save through the analysis environment, as on the KLine charts.
export default withWebsiteAnalysis(ChartStructuresPage)
