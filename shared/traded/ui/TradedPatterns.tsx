import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { friendlyError } from '../../deepdive/ui/errors'
import { formatDay, sideLabel } from '../../deepdive/model'
import { useFillWindow } from '../../deepdive/ui/useFillWindow'
import ChartFrame, { useMaximizedChart } from '../../deepdive/ui/ChartFrame'
import { contractFor, DEFAULT_TRADE_SORT, directionText, filterMatched, filterStrategies, instrumentName, MATCHED_FILTERS, matchedText, nextSort, parseModes, pnlText, rrCell, rrSummary, rrTitle, saveText, sortTrades, timeRange, toggleMode, TRADED_MODES, tradedMarks, tradeInstrument, type MatchedFilter, type TradeSort, type TradeSortKey } from '../model'
import type { SaveTradedResult, TradedList, TradedSessionType, TradedStrategy, TradedTrade } from '../types'
import { TradedHostProvider, useTradedHost, type TradedHost } from './host'
import '../../deepdive/ui/deepdive.css'
import { ChartLayoutSwitch } from '../../deepdive/ui/ChartLayoutSwitch'
import RiskChips from '../../analysis/RiskChips'
import { usePatternChartLayout } from '../../deepdive/ui/useChartLayout'
import './traded.css'

const MODES_KEY = 'tm.traded.modes'
const readModes = () => { try { return parseModes(localStorage.getItem(MODES_KEY)) } catch { return [] } }
const saveModes = (modes: readonly TradedSessionType[]) => { try { localStorage.setItem(MODES_KEY, JSON.stringify(modes)) } catch { /* only a convenience */ } }

const tradeKey = (trade: Pick<TradedTrade, 'session_id' | 'round_trip_index'>) => `${trade.session_id}#${trade.round_trip_index}`

/**
 * The Pattern Library's "From your trades": the strategies you have labelled on trades (as expected or actual), the trades
 * behind one, and each trade drawn on its bars with gold ⚑ BUY / ⚑ SELL marks, so it is plain that they are the orders you
 * really placed and not an ideal pattern. A trade can be copied into the day's pattern chart as ordinary marks, and edited.
 */
export default function TradedPatterns({ host }: { host: TradedHost }) {
  return <TradedHostProvider host={host}><TradedScreen /></TradedHostProvider>
}

function TradedScreen() {
  const { api } = useTradedHost()
  const [strategies, setStrategies] = useState<TradedStrategy[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<{ category: string; strategy: string } | null>(null)
  // Which kinds of session count (none chosen = all); remembered.
  const [modes, setModesState] = useState<TradedSessionType[]>(readModes)
  const setModes = (next: TradedSessionType[]) => { setModesState(next); saveModes(next) }

  const load = useCallback(async () => {
    try { setStrategies(await api.summary({ sessionTypes: modes })); setError(null) } catch (e) { setError(friendlyError(e)); setStrategies([]) }
  }, [api, modes])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => filterStrategies(strategies ?? [], filter), [strategies, filter])
  return <div className="td">
    <aside className="td-strategies" aria-label="Strategies from your trades">
      <h3>From your trades{strategies ? ` (${strategies.length})` : ''}</h3>
      <p className="pl-muted">Every strategy you have labelled on a trade, as the one you expected or the one it turned out to be.</p>
      <div className="td-modes" role="group" aria-label="Session modes" data-testid="td-modes">
        {TRADED_MODES.map(m => <button key={m.value} type="button" className={`td-chip${modes.includes(m.value) ? ' on' : ''}`} aria-pressed={modes.includes(m.value)}
          title={`Only trades from ${m.label} sessions (tick several to combine)`} onClick={() => setModes(toggleMode(modes, m.value))}>{m.label}</button>)}
        {modes.length > 0 && <button type="button" className="td-clear" onClick={() => setModes([])}>All modes</button>}
      </div>
      <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter strategies" aria-label="Filter strategies" />
      {error && <p className="pl-error" role="alert">{error}</p>}
      {strategies === null ? <p className="pl-muted">Loading…</p> : strategies.length === 0 && !error
        ? <p className="pl-muted">{modes.length ? 'No labelled trades in these modes. Choose other modes, or All modes.' : 'No labelled trades yet. Label trades in Analysis or right after you trade, and their strategies show up here.'}</p>
        : <ul>{shown.map(item => {
          const active = selected?.category === item.category && selected.strategy === item.strategy
          return <li key={`${item.category}::${item.strategy}`}>
            <button aria-pressed={active} onClick={() => setSelected({ category: item.category, strategy: item.strategy })}>
              <strong>{item.strategy}</strong>
              <span className="pl-muted">{item.category || 'No category'}</span>
              <span className="pl-muted">{item.trades} {item.trades === 1 ? 'trade' : 'trades'} · {item.expected} expected · {item.actual} actual · last {formatDay(item.last_date)}</span>
            </button>
          </li>
        })}</ul>}
      {strategies && strategies.length > 0 && shown.length === 0 && <p className="pl-muted">No strategy matches.</p>}
    </aside>
    <section className="td-main">
      {selected ? <StrategyTrades key={`${selected.category}::${selected.strategy}`} category={selected.category} strategy={selected.strategy} modes={modes} />
        : <p className="pl-muted td-empty">Choose a strategy to see the trades you labelled with it.</p>}
    </section>
  </div>
}

const SHOW_MORE_LIMIT = 200
const COLUMNS: ReadonlyArray<{ key: TradeSortKey; label: string }> = [
  { key: 'day', label: 'Day' }, { key: 'instrument', label: 'Instrument' }, { key: 'position', label: 'Position' }, { key: 'time', label: 'Time' },
  { key: 'pnl', label: 'P&L' }, { key: 'rr', label: 'R:R' }, { key: 'matched', label: 'Strategy as' }, { key: 'session', label: 'Session' },
]

function StrategyTrades({ category, strategy, modes }: { category: string; strategy: string; modes: readonly TradedSessionType[] }) {
  const { api } = useTradedHost()
  const [result, setResult] = useState<TradedList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [limit, setLimit] = useState<number | undefined>(undefined)
  const [sort, setSort] = useState<TradeSort>(DEFAULT_TRADE_SORT)
  const [matched, setMatched] = useState<MatchedFilter>('all')
  const modesKey = modes.join(',')
  useEffect(() => {
    let alive = true
    api.list({ category, strategy }, { limit, sessionTypes: modes }).then(value => { if (alive) { setResult(value); setError(null) } },
      e => { if (alive) setError(friendlyError(e)) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, category, strategy, limit, modesKey])

  // The rows as shown: filtered by how the strategy was labelled, then in the chosen order.
  const visible = useMemo(() => sortTrades(filterMatched(result?.trades ?? [], matched), sort), [result, matched, sort])
  // A trade is always chosen: the one you had if it is still listed, else the first of the list.
  useEffect(() => {
    if (chosen && visible.some(item => tradeKey(item) === chosen)) return
    setChosen(visible[0] ? tradeKey(visible[0]) : null)
  }, [visible, chosen])

  const trade = visible.find(item => tradeKey(item) === chosen) ?? null
  return <div className="td-strategy">
    <h3>{category ? `${category} / ` : ''}{strategy}</h3>
    {error && <p className="pl-error" role="alert">{error}</p>}
    {!result && !error && <p className="pl-muted">Loading trades…</p>}
    {result && <>
      <p className="pl-muted">
        {result.total} {result.total === 1 ? 'trade' : 'trades'}{modes.length ? ` in ${TRADED_MODES.filter(m => modes.includes(m.value)).map(m => m.label).join(' + ')}` : ''}
        {result.truncated ? `, the newest ${result.trades.length + result.unavailable} shown` : ''}
        {result.unavailable > 0 ? ` · ${result.unavailable} could not be read` : ''}
        {rrSummary(result.trades) ? ` · ${rrSummary(result.trades)}` : ''}
        {result.truncated && (limit ?? 0) < SHOW_MORE_LIMIT && <> <button type="button" className="td-more" onClick={() => setLimit(SHOW_MORE_LIMIT)} title="Read up to 200 trades so sorting and filtering cover more of them">Show more (up to {SHOW_MORE_LIMIT})</button></>}
        {result.trades.length > 0 && <span className="td-tablebar"> · <label>Strategy as <select aria-label="Strategy as" value={matched} onChange={e => setMatched(e.target.value as MatchedFilter)}>
          {MATCHED_FILTERS.map(f => <option key={f.value} value={f.value} title={f.help}>{f.label}</option>)}</select></label>
          {visible.length !== result.trades.length ? ` · ${visible.length} of ${result.trades.length} listed` : ''}</span>}
      </p>
      {result.trades.length === 0 ? <p className="pl-muted">{result.total === 0 ? 'No trades of this strategy in these modes.' : 'None of these trades could be read.'}</p> : <>
        {visible.length === 0 ? <p className="pl-muted">No trade matches this filter.</p> : <div className="td-table-wrap">
          <table className="dd-table td-table">
            <thead><tr>{COLUMNS.map(c => <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button type="button" className="td-sort" onClick={() => setSort(nextSort(sort, c.key))} title={`Order by ${c.label}`}>
                {c.label}{sort.key === c.key ? <span aria-hidden="true">{sort.dir === 'asc' ? ' ▲' : ' ▼'}</span> : null}</button></th>)}</tr></thead>
            <tbody>{visible.map(item => <tr key={tradeKey(item)} className={tradeKey(item) === chosen ? 'active' : ''}>
              <td><button className="dd-day-link" onClick={() => setChosen(tradeKey(item))}>{formatDay(item.date)}</button></td>
              <td>{instrumentName(item)}</td>
              <td>{item.side ? <span className={`dd-side-tag ${item.side}`}>{sideLabel(item.side)}</span> : null} <span className="pl-muted">{item.action === 'BUY' ? 'bought' : 'sold'}</span></td>
              <td>{timeRange(item)}</td>
              <td className={item.pnl >= 0 ? 'dd-ok' : 'dd-bad'}>{pnlText(item.pnl)}</td>
              <td title={rrTitle(item.risk)}>{rrCell(item.risk)}</td>
              <td>{matchedText(item.matched_as)}</td>
              <td className="pl-muted">{item.session_type}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
      {trade && <TradeViewer key={tradeKey(trade)} trade={trade} category={category} strategy={strategy} />}
    </>}
  </div>
}

function TradeViewer({ trade, category, strategy }: { trade: TradedTrade; category: string; strategy: string }) {
  const { api, Chart, historicalDays, onEdit } = useTradedHost()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; chartId?: string } | null>(null)
  const area = useRef<HTMLDivElement>(null)
  useFillWindow(area, { minHeight: 560 })
  const marks = useMemo(() => tradedMarks(trade, { category, strategy }), [trade, category, strategy])
  const contract = contractFor(trade)
  const instrument = tradeInstrument(trade)
  const { maximized, toggle } = useMaximizedChart<'underlying' | 'contract'>('traded', contract ? ['underlying', 'contract'] : ['underlying'])
  const [layout, setLayout] = usePatternChartLayout('side')

  const save = async (edit: boolean) => {
    setBusy(true); setMessage(null)
    let saved: SaveTradedResult | null = null
    try {
      saved = await api.save(trade, { category, strategy })
      setMessage({ kind: 'ok', text: saveText(saved), chartId: saved.chart_id })
      if (edit) await onEdit(saved.chart_id)
    } catch (e) { setMessage({ kind: 'error', text: friendlyError(e) }) } finally { setBusy(false) }
  }

  const chartProps = { symbol: trade.symbol, date: trade.date, historicalDays, activeStrategy: strategy, activeCategory: category, focusTime: trade.entry.time }
  return <div className="td-viewer" ref={area}>
    <div className="td-viewer-head">
      <strong>{formatDay(trade.date)} · {instrumentName(trade)}</strong>
      <span>{directionText(trade)} · {timeRange(trade)} · <span className={trade.pnl >= 0 ? 'dd-ok' : 'dd-bad'}>{pnlText(trade.pnl)}</span></span>
      <RiskChips risk={trade.risk} />
      <span className="td-legend" title="Gold ⚑ flags are the orders you placed, drawn at the price they were filled on the 3-minute bar they happened in, joined by a dashed line from entry to exit. They are your actual trade, not an ideal pattern.">⚑ gold = your orders, at the price you traded</span>
      <span className="td-actions">
        {contract && <ChartLayoutSwitch layout={layout} onChange={setLayout} />}
        <button disabled={busy} onClick={() => void save(false)} title="Copy this trade's entry and exit into the day's pattern chart as ordinary marks">Save as pattern chart</button>
        <button className="pl-primary" disabled={busy} onClick={() => void save(true)} title="Save the marks and open the chart in Annotate to edit them">Save and edit</button>
      </span>
    </div>
    {message && <p className={message.kind === 'error' ? 'pl-error' : 'pl-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>
      {message.text}
      {message.kind === 'ok' && message.chartId && <> <button onClick={() => void onEdit(message.chartId!)}>Open in Annotate</button></>}
    </p>}
    <div className="td-charts" data-layout={layout}>
      <ChartFrame className="td-chartbox" label={trade.symbol} isMaximized={maximized === 'underlying'} isHidden={maximized === 'contract'} onToggle={() => toggle('underlying')}>
        <Chart key={`ul-${tradeKey(trade)}`} {...chartProps} title={`${trade.symbol} · ${formatDay(trade.date)}`} annotations={instrument === 'underlying' ? marks : []} />
      </ChartFrame>
      {contract && <ChartFrame className="td-chartbox" label={`${trade.symbol} ${contract.right} ${contract.strike}`} isMaximized={maximized === 'contract'} isHidden={maximized === 'underlying'} onToggle={() => toggle('contract')}>
        <Chart key={`ct-${tradeKey(trade)}-${contract.strike}`} {...chartProps} title={`${trade.symbol} ${contract.right} ${contract.strike}`}
          strike={contract.strike} right={contract.right} expiry={contract.expiry} annotations={marks} />
      </ChartFrame>}
    </div>
  </div>
}
