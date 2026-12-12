import { useMemo, useState } from 'react'
import type { Dive } from '../../deepdive/types'
import DeepDiveView from '../../deepdive/ui/DeepDiveView'
import { DeepDiveHostProvider, type DeepDiveHost } from '../../deepdive/ui/host'
import { BUCKETS, BUCKET_TEXT, cumulativeR, filterSummary, pct, r2, sparkPath, stepList, type StepFilter } from '../model'
import type { Bucket, MissedSetup, PlaybookFilters, StrategyDetail } from '../types'
import { FilterBar, StepFilterBar } from './TradeFilters'
import TradeStepper from './TradeStepper'

const money = (v: number) => `${v >= 0 ? '+' : ''}${Math.round(v).toLocaleString()}`
const tone = (v: number | null | undefined) => (v == null || v === 0 ? '' : v > 0 ? 'pb-pos' : 'pb-neg')

/** The running total of Realized R, oldest trade first. */
function CurveR({ values }: { values: number[] }) {
  const w = 360, h = 70
  const { path, zeroY } = sparkPath(values, w, h, 4)
  if (values.length < 2) return <p className="pb-muted">The curve needs two trades with a recorded stop.</p>
  const last = values[values.length - 1]
  return (
    <figure className="pb-curve" data-testid="pb-curve">
      <svg width={w} height={h} role="img" aria-label={`Total Realized R over ${values.length} trades, now ${r2(last)}R`}>
        {zeroY !== null && <line className="pb-spark-zero" x1={0} x2={w} y1={zeroY} y2={zeroY} />}
        <path d={path} className={last >= 0 ? 'pb-spark-up' : 'pb-spark-down'} fill="none" strokeWidth={2} />
      </svg>
      <figcaption className="pb-muted">Total Realized R, {values.length} trades with a recorded stop: <b className={tone(last)}>{r2(last)}R</b></figcaption>
    </figure>
  )
}

/** Trades, wins and P&L for each kind of guess, so the cost of misjudging shows. A row selects those trades for the stepper below. */
function BucketMatrix({ detail, selected, onSelect }: { detail: StrategyDetail; selected: readonly Bucket[]; onSelect: (b: Bucket) => void }) {
  const stats = detail.trades.buckets
  return (
    <table className="pb-table" data-testid="pb-buckets">
      <caption className="pb-sr">Expected against actual</caption>
      <thead><tr><th>Expected → actual</th><th>Trades</th><th>Win %</th><th>Average R</th><th>P&L</th><th>Feeds the note</th></tr></thead>
      <tbody>
        {BUCKETS.map(b => (
          <tr key={b} className={selected.length === 1 && selected[0] === b ? 'pb-row-on' : ''} data-testid={`pb-bucket-${b}`}>
            <th scope="row"><button type="button" className="pb-link pb-link-quiet" title={BUCKET_TEXT[b].help} onClick={() => onSelect(b)}>{BUCKET_TEXT[b].label}</button></th>
            <td>{stats[b]?.trades ?? 0}</td><td>{pct(stats[b]?.win_pct)}</td><td>{r2(stats[b]?.mean_r)}</td>
            <td className={tone(stats[b]?.net_pnl)}>{stats[b]?.trades ? money(stats[b].net_pnl) : '—'}</td><td className="pb-muted">{BUCKET_TEXT[b].feeds || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const rrNum = (block: { mean?: number | null } | undefined) => (block?.mean == null ? '—' : `${block.mean.toFixed(2)}R`)

/** How the exits paid against the first stop (the R:R measurement), over the filtered trades. */
function RiskPanel({ risk }: { risk: any }) {
  if (!risk || !risk.closed) return <p className="pb-muted">No closed trades in these filters.</p>
  return (
    <div className="pb-risk" data-testid="pb-risk">
      <dl className="pb-nums">
        <div><dt>Average exit</dt><dd>{rrNum(risk.rr_avg)}</dd></div>
        <div><dt>Best exit</dt><dd>{rrNum(risk.rr_best)}</dd></div>
        <div><dt>Worst profitable exit</dt><dd>{rrNum(risk.rr_worst_profit)}</dd></div>
        <div><dt>Realized R</dt><dd>{rrNum(risk.realized_r)}</dd></div>
      </dl>
      <p className="pb-muted">
        {risk.measured} of {risk.closed} closed trades have a recorded stop{risk.unmeasured ? ` (${risk.unmeasured} have none and are left out, never guessed)` : ''}.
        {risk.rr_avg_widest?.mean != null && <> Against the widest stop you used the average exit pays {rrNum(risk.rr_avg_widest)}.</>}
        {risk.widened?.widened?.count ? <> Widened stops: {risk.widened.widened.count} {risk.widened.widened.count === 1 ? 'trade' : 'trades'}, win {pct(risk.widened.widened.win_pct)}, P&L {money(risk.widened.widened.net_pnl)}; not widened: {risk.widened.not_widened?.count ?? 0} {(risk.widened.not_widened?.count ?? 0) === 1 ? 'trade' : 'trades'}, win {pct(risk.widened.not_widened?.win_pct)}.</> : null}
      </p>
    </div>
  )
}

/** Deep Dive examples that worked on a day you took no trade of this strategy. A row opens that day in the Deep Dive's own view. */
function Missed({ missed, dive, host, today: _today }: { missed: MissedSetup[]; dive: Dive | null; host?: DeepDiveHost; today: string }) {
  const [open, setOpen] = useState<MissedSetup | null>(null)
  if (!missed.length) return <p className="pb-muted" data-testid="pb-missed-none">Every example that worked has a trade of yours on that day. Nothing missed.</p>
  return (
    <div data-testid="pb-missed">
      <ul className="pb-missed">
        {missed.map(m => (
          <li key={`${m.date}|${m.symbol}|${m.side}|${m.setup_no}`}>
            <button type="button" className="pb-open" disabled={!host || !dive} onClick={() => setOpen(m)}>{m.date} · {m.symbol} · {m.side === 'buy' ? 'Buy' : 'Sell'}</button>
            <span className="pb-muted">{m.strength ? m.strength[0].toUpperCase() + m.strength.slice(1) : 'Success'}{m.risk_ratio ? ` · planned 1 : ${m.risk_ratio}` : ''}</span>
          </li>
        ))}
      </ul>
      {open && host && dive && (
        <section className="pb-missed-view" data-testid="pb-missed-view">
          <header><b>The example you did not trade: {open.date} · {open.symbol}</b><button type="button" className="pb-open" onClick={() => setOpen(null)}>Close</button></header>
          <DeepDiveHostProvider host={host}>
            <div className="dd-web pb-examples-body">
              <DeepDiveView key={`${open.date}|${open.symbol}|${open.side}|${open.setup_no}`} dive={dive} initialFocus={open} />
            </div>
          </DeepDiveHostProvider>
        </section>
      )}
    </div>
  )
}

/**
 * Measure: what you actually did with the strategy. The scoreboard and expected-against-actual matrix, how the exits paid against the
 * stop, the examples you missed, and then your own trades one after another across days in the Walkthrough.
 */
export default function Measure({ detail, filters, onFilters, stepFilter, onStepFilter, historicalDays, deepDiveHost, dive, today, onShowDefine, loading, error }: {
  detail: StrategyDetail; filters: PlaybookFilters; onFilters: (next: PlaybookFilters) => void
  stepFilter: StepFilter; onStepFilter: (next: StepFilter) => void
  historicalDays: number; deepDiveHost?: DeepDiveHost; dive: Dive | null; today: string; onShowDefine: () => void; loading: boolean; error?: string
}) {
  const t = detail.trades.headline
  const rows = detail.trades.rows
  const curve = useMemo(() => cumulativeR(rows), [rows])
  const list = useMemo(() => stepList(rows, stepFilter), [rows, stepFilter])
  const byRun = detail.trades.by_run_date
  return (
    <div className="pb-measure" data-testid="pb-measure" aria-busy={loading}>
      <FilterBar value={filters} onChange={onFilters} loading={loading} error={error} summary={filterSummary((detail.filters ?? {}) as PlaybookFilters, t.trades)} />
      <div className="pb-score" data-testid="pb-score">
        <div className="pb-stat"><b>{t.trades}</b><span>trades</span></div>
        <div className="pb-stat"><b>{pct(t.win_pct)}</b><span>win rate</span></div>
        <div className="pb-stat"><b className={tone(t.mean_r)}>{r2(t.mean_r)}R</b><span>average Realized R{t.r_measured ? ` (${t.r_measured} with a stop)` : ''}</span></div>
        <div className="pb-stat"><b className={tone(t.net_pnl)}>{money(t.net_pnl)}</b><span>net P&L</span></div>
        <CurveR values={curve} />
      </div>
      <div className="pb-two">
        <section className="pb-panel"><h3>Expected against actual</h3>
          <BucketMatrix detail={detail} selected={stepFilter.buckets} onSelect={b => onStepFilter({ ...stepFilter, buckets: [b] })} />
        </section>
        <section className="pb-panel"><h3>How the exits paid against your first stop</h3><RiskPanel risk={detail.risk} /></section>
      </div>
      <section className="pb-panel" data-testid="pb-by-run-date"><h3>By the day you ran the session</h3>
        {byRun.length === 0 ? <p className="pb-muted">No trades in these filters.</p> : (
          <table className="pb-table"><thead><tr><th>Run date</th><th>Trades</th><th>Wins</th><th>Average R</th><th>P&L</th><th>Sessions</th></tr></thead>
            <tbody>{byRun.slice(-14).reverse().map(r => (
              <tr key={r.run_date}><th scope="row">{r.run_date}</th><td>{r.trades}</td><td>{r.wins}</td><td>{r2(r.mean_r)}</td><td className={tone(r.net_pnl)}>{money(r.net_pnl)}</td><td className="pb-muted">{r.modes.join(', ')}</td></tr>
            ))}</tbody></table>
        )}
        {byRun.length > 14 && <p className="pb-muted">The newest 14 run dates of {byRun.length}.</p>}
      </section>
      <section className="pb-panel"><h3>Missed: examples that worked, no trade</h3>
        <Missed missed={detail.trades.missed} dive={dive} host={deepDiveHost} today={today} />
      </section>
      <section className="pb-panel pb-panel-wide"><h3>Your trades, one after another</h3>
        <StepFilterBar value={stepFilter} buckets={detail.trades.buckets} onChange={onStepFilter} />
        <TradeStepper rows={list} dayRows={rows} mode="walkthrough" historicalDays={historicalDays} onShowDefine={onShowDefine}
          emptyText="No trades match. Choose another kind of trade above, or widen the filters." />
      </section>
    </div>
  )
}
