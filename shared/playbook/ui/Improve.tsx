import { useMemo } from 'react'
import { BUCKETS, filterSummary, leaks, r2, pct, stepList, type Leak, type StepFilter } from '../model'
import type { PlaybookFilters, StrategyDetail } from '../types'
import { FilterBar, StepFilterBar } from './TradeFilters'
import TradeStepper from './TradeStepper'

const money = (v: number) => `${v >= 0 ? '+' : ''}${Math.round(v).toLocaleString()}`

/**
 * Improve: the same trades, one after another across days, in What If (move an exit, cut a wrong trade early), and what costs you the
 * most. A leak opens its trades in the stepper; Drill this starts a Strategy Practice run on the strategy.
 */
export default function Improve({ detail, filters, onFilters, stepFilter, onStepFilter, historicalDays, onShowDefine, onDrill, loading, error }: {
  detail: StrategyDetail; filters: PlaybookFilters; onFilters: (next: PlaybookFilters) => void
  stepFilter: StepFilter; onStepFilter: (next: StepFilter) => void
  historicalDays: number; onShowDefine: () => void; onDrill?: () => void; loading: boolean; error?: string
}) {
  const rows = detail.trades.rows
  const found = useMemo(() => leaks(rows), [rows])
  const list = useMemo(() => stepList(rows, stepFilter), [rows, stepFilter])
  const open = (leak: Leak) => {
    if (leak.key === 'misjudged' || leak.key === 'unexpected') onStepFilter({ ...stepFilter, buckets: [leak.key], flag: null })
    else onStepFilter({ ...stepFilter, buckets: BUCKETS, flag: leak.key })
  }
  const flagLabel = found.find(l => l.key === stepFilter.flag)?.label ?? null
  return (
    <div className="pb-improve" data-testid="pb-improve" aria-busy={loading}>
      <FilterBar value={filters} onChange={onFilters} loading={loading} error={error} summary={filterSummary((detail.filters ?? {}) as PlaybookFilters, detail.trades.headline.trades)} />
      <div className="pb-two">
        <section className="pb-panel" data-testid="pb-leaks"><h3>What costs you most</h3>
          {found.length === 0 ? <p className="pb-muted">No habit shows up in these trades yet. Leaks appear as trades with a recorded stop, and wrong guesses, build up.</p> : (
            <table className="pb-table"><thead><tr><th>Leak</th><th>Trades</th><th>Win %</th><th>Average R</th><th>P&L</th></tr></thead>
              <tbody>{found.map(l => (
                <tr key={l.key} data-testid={`pb-leak-${l.key}`} className={stepFilter.flag === l.key || (stepFilter.buckets.length === 1 && stepFilter.buckets[0] === l.key) ? 'pb-row-on' : ''}>
                  <th scope="row"><button type="button" className="pb-link pb-link-quiet" title={l.help} onClick={() => open(l)}>{l.label}</button></th>
                  <td>{l.trades}</td><td>{pct(l.win_pct)}</td><td>{r2(l.mean_r)}</td><td className={l.net_pnl >= 0 ? 'pb-pos' : 'pb-neg'}>{money(l.net_pnl)}</td>
                </tr>
              ))}</tbody></table>
          )}
        </section>
        <section className="pb-panel"><h3>Practise it</h3>
          <p className="pb-muted">Replay one of your marked days of this strategy in a practice run and compare your trades with the recorded entries and exits.</p>
          <button type="button" className="pb-primary" disabled={!onDrill} onClick={onDrill} title={onDrill ? undefined : 'Strategy Practice is not available here'}>Drill this</button>
        </section>
      </div>
      <section className="pb-panel pb-panel-wide"><h3>Try the trades again</h3>
        <StepFilterBar value={stepFilter} buckets={detail.trades.buckets} onChange={onStepFilter} flagLabel={flagLabel} />
        <TradeStepper rows={list} dayRows={rows} mode="whatif" historicalDays={historicalDays} onShowDefine={onShowDefine}
          emptyText="No trades match. Choose another kind of trade above, or widen the filters." />
      </section>
    </div>
  )
}
