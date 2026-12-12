import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionDetail } from '../../analysis/api'
import { useAnalysisApi } from '../../analysis/environment'
import TradeWalkthrough from '../../analysis/walkthrough/TradeWalkthrough'
import TradeWhatIf from '../../analysis/whatif/TradeWhatIf'
import { BUCKET_TEXT, bucketBanner, stepTitle } from '../model'
import type { StrategyTrade } from '../types'

/** One day's worth of what the Walkthrough and What If need, read once per session and kept while you step. */
interface DayInputs {
  detail: SessionDetail
  sessionIds: string[]
  capitals: Map<string, number>
  sessionTypes: Map<string, string>
}

const toInputs = (detail: SessionDetail): DayInputs => ({
  detail, sessionIds: [detail.session_id],
  capitals: new Map([[detail.session_id, detail.session_capital]]), sessionTypes: new Map([[detail.session_id, detail.session_type]]),
})

/** Whether a key press belongs to a text field (never step while someone types a note). */
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/**
 * The strategy's trades one after another across days: Previous / Next (and Page Up / Page Down) move from trade to trade whatever the
 * day, and each step shows that trade in the Walkthrough (Measure) or What If (Improve), on its own day and session. The next trade's
 * day is read ahead so a step does not wait.
 */
export default function TradeStepper({ rows, dayRows, mode, historicalDays, onShowDefine, emptyText }: {
  rows: StrategyTrade[]
  /** Every trade of the strategy (before the kind-of-trade choice): a day shows these and no other trade of that day. */
  dayRows?: StrategyTrade[]
  mode: 'walkthrough' | 'whatif'
  historicalDays: number
  /** Opens the note this kind of trade feeds (the Define step), when the host wants a link. */
  onShowDefine?: () => void
  emptyText: string
}) {
  const api = useAnalysisApi()
  const [position, setPosition] = useState(0)
  const [days, setDays] = useState<Map<string, DayInputs>>(new Map())
  const [error, setError] = useState('')
  const asked = useRef(new Set<string>())
  const total = rows.length
  const at = Math.min(position, Math.max(total - 1, 0))
  const row = rows[at]

  // A new list (another filter) starts at its first trade.
  const listKey = useMemo(() => rows.map(r => r.cycle_id).join('|'), [rows])
  useEffect(() => { setPosition(0) }, [listKey])

  const read = useCallback((sessionId: string) => {
    if (asked.current.has(sessionId)) return
    asked.current.add(sessionId)
    api.getSessionDetail(sessionId).then(detail => setDays(prev => new Map(prev).set(sessionId, toInputs(detail))), cause => {
      asked.current.delete(sessionId)
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }, [api])
  useEffect(() => {
    if (!row) return
    read(row.session_id)
    if (rows[at + 1]) read(rows[at + 1].session_id)
  }, [row, rows, at, read])

  const go = useCallback((to: number) => setPosition(Math.min(Math.max(to, 0), Math.max(total - 1, 0))), [total])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing(event.target) || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'PageUp') { event.preventDefault(); go(at - 1) }
      else if (event.key === 'PageDown') { event.preventDefault(); go(at + 1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [at, go])

  if (!row) return <p className="pb-empty" data-testid="pb-stepper-empty">{emptyText}</p>
  const day = days.get(row.session_id)
  const banner = bucketBanner(row)
  // Only the strategy's own trades of this day are walked (a day of 30 trades may have one or two of them); null when a row has no index.
  const dayIndexes = (dayRows ?? rows).filter(r => r.session_id === row.session_id).map(r => r.round_trip_index)
  const onlyIndexes = dayIndexes.length > 0 && dayIndexes.every(i => i !== null) ? (dayIndexes as number[]) : undefined
  const sameDay = day ? day.detail.trades : []
  return (
    <section className="pb-stepper" data-testid="pb-stepper">
      <header className="pb-step-head">
        <div className="pb-step-nav">
          <button type="button" className="pb-open" disabled={at === 0} onClick={() => go(at - 1)} aria-label="Previous trade of this strategy">‹ Previous trade</button>
          <button type="button" className="pb-open" disabled={at >= total - 1} onClick={() => go(at + 1)} aria-label="Next trade of this strategy">Next trade ›</button>
        </div>
        <div className="pb-step-title">
          <b data-testid="pb-step-title">{stepTitle(row, at, total)}</b>
          <span className={`pb-bucket pb-bucket-${row.bucket}`} title={BUCKET_TEXT[row.bucket].help}>{BUCKET_TEXT[row.bucket].label}</span>
          <span className={row.net_pnl >= 0 ? 'pb-pos' : 'pb-neg'}>{row.net_pnl >= 0 ? '+' : ''}{Math.round(row.net_pnl).toLocaleString()}</span>
          {row.r !== null && <span className="pb-muted">{row.r > 0 ? '+' : ''}{row.r.toFixed(2)}R</span>}
        </div>
        <span className="pb-muted pb-step-keys">Page Up / Page Down: previous / next trade of this strategy. Left / right: within the day.</span>
      </header>
      {banner && <p className={`pb-banner pb-banner-${row.bucket}`} role="note" data-testid="pb-step-banner">{banner}{onShowDefine && row.bucket !== 'unlabelled' &&
        <> <button type="button" className="pb-link pb-link-quiet" onClick={onShowDefine}>Open the notes</button></>}</p>}
      {error && <p className="pb-error" role="alert">{error}</p>}
      <div className="pb-step-body">
        {!day ? <p role="status" className="pb-muted">Loading the day…</p> : mode === 'walkthrough' ? (
          <TradeWalkthrough key={row.session_id} symbol={row.symbol} date={row.date} sessionIds={day.sessionIds} allTrades={sameDay}
            historicalDays={historicalDays} cycles={day.detail.cycles ?? []} capitals={day.capitals} focusIndex={row.round_trip_index ?? undefined} onlyIndexes={onlyIndexes} />
        ) : (
          <TradeWhatIf key={row.session_id} readOnly={!!day.detail.shared} symbol={row.symbol} date={row.date} sessionIds={day.sessionIds} allTrades={sameDay}
            historicalDays={historicalDays} cycles={day.detail.cycles ?? []} capitals={day.capitals} sessionTypes={day.sessionTypes} focusIndex={row.round_trip_index ?? undefined} onlyIndexes={onlyIndexes} />
        )}
      </div>
    </section>
  )
}
