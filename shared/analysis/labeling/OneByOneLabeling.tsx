import { useEffect, type ReactNode } from 'react'
import type { TradeLabel } from '../api'
import { contractName, isLabeled, labelProgress, legsText, peakCapitalText, pnlText, pnlTitle, tripKey, type LabeledRoundTrip, type PnlDisplayMode } from './model'
import type { SaverState } from './saver'
import RiskChips from '../RiskChips'

const RT_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#f0883e', '#bc8cff', '#f85149', '#79c0ff', '#a371f7', '#f778ba', '#7ee787']

interface Props {
  trips: LabeledRoundTrip[]
  index: number
  sessionCount: number
  /** Show "3/5 labelled" beside the counter (Label Trades only: Walkthrough and What If have no labels to count). */
  showLabelProgress?: boolean
  labels: Map<string, TradeLabel>
  busy: boolean
  readOnly: boolean
  pnlMode?: PnlDisplayMode
  save: SaverState
  /** Shown beside the counter: view switch, maximize. */
  controls: ReactNode
  /** Extra label sections below the pattern form (behavior checklists). */
  children: ReactNode
  active: boolean
  onGo: (to: number) => void
  onRetry: () => void
  /** Replaces the save status line (Trade Walkthrough is read-only: no saving to talk about); null hides it. */
  status?: ReactNode | null
}

const typing = (target: EventTarget | null) => {
  const element = target as HTMLElement | null
  return !!element && (['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName) || element.isContentEditable)
}

/** Header, trade summary and save status of the one-round-trip-at-a-time view. The label fields are its children. */
export default function OneByOneLabeling({ trips, index, sessionCount, showLabelProgress = false, labels, busy, readOnly, pnlMode, save, controls, children, active, onGo, onRetry, status }: Props) {
  const total = trips.length
  const rt = trips[index]

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || typing(event.target)) return
      if (event.key === 'ArrowLeft') { event.preventDefault(); onGo(index - 1) }
      else if (event.key === 'ArrowRight') { event.preventDefault(); onGo(index + 1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, index, onGo])

  if (!rt) return <div className="tl-empty">No round trips in this selection.</div>
  const up = rt.pnl > 0, down = rt.pnl < 0
  const sessions = [...new Set(trips.map(trip => trip.session_id))]
  const labelled = labelProgress(trips, labels)
  return (
    <div className="tl-panel">
      <div className="tl-head">
        <div className="tl-nav">
          <button type="button" className="tl-nav-button" disabled={busy || index === 0} onClick={() => onGo(index - 1)} aria-label="Previous trade">◀ Prev</button>
          <div className="tl-counter" role="status" aria-live="polite">
            Trade {index + 1} of {total}
            {showLabelProgress && <small className="tl-labelled-count" data-done={labelled.total > 0 && labelled.done === labelled.total} title="Round trips with expected and actual category and strategy all filled">{labelled.done}/{labelled.total} labelled{labelled.done === labelled.total && labelled.total > 0 ? ' \u2713' : ''}</small>}
            {sessionCount > 1 && <small>Session {sessions.indexOf(rt.session_id) + 1} of {sessions.length} · RT#{rt.index}</small>}
          </div>
          <button type="button" className="tl-nav-button primary" disabled={busy || index >= total - 1} onClick={() => onGo(index + 1)} aria-label="Next trade">Next ▶</button>
        </div>
        <div className="tl-meta">
          <span className="tl-dot" style={{ background: RT_COLORS[rt.index % RT_COLORS.length] }} />
          <span className="tl-contract">RT#{rt.index} — {contractName(rt)}</span>
          <span className={`tl-pnl ${up ? 'up' : down ? 'down' : ''}`} title={pnlTitle(rt)}>{pnlText(rt, pnlMode)}</span>
          {peakCapitalText(rt) && <span className="tl-peak" title="The most capital this trade had in use at any one time (open lots at cost, as % of the session capital)">{peakCapitalText(rt)}</span>}
          <RiskChips risk={rt.risk} />
          <span className="tl-grow" />
          {controls}
        </div>
        {total > 1 && (
          <div className="tl-strip" role="group" aria-label="Round trips">
            {trips.map((trip, position) => (
              <button key={tripKey(trip)} type="button" disabled={busy}
                className={`tl-chip ${trip.pnl > 0 ? 'up' : trip.pnl < 0 ? 'down' : ''} ${position === index ? 'current' : ''} ${isLabeled(labels.get(tripKey(trip))) ? 'done' : ''}`}
                aria-current={position === index ? 'true' : undefined} title={`RT#${trip.index} · ${contractName(trip)} · ${pnlText(trip, pnlMode)}`}
                onClick={() => onGo(position)}>{position + 1}</button>
            ))}
          </div>
        )}
      </div>
      <div className="tl-summary">
        <strong>{legsText(rt.entry_trades, 'B')}</strong>{' → '}<strong>{legsText(rt.exit_trades, 'S') || 'open'}</strong>
      </div>
      <div className="tl-card">{children}</div>
      {status !== null && <div className="tl-status" role="status">
        {status !== undefined ? status : readOnly ? <span>Shared history · read only</span>
          : save.error ? <><span className="bad" role="alert">{save.error}</span><button type="button" onClick={onRetry}>Retry save</button></>
          : save.saving ? <span>Saving…</span>
          : save.pending ? <span>Unsaved changes…</span>
          : save.savedCount ? <span className="ok">Saved ✓</span> : <span>Changes save automatically.</span>}
      </div>}
      {/* Phones: Prev/Next live in a sticky bar at the bottom, within thumb reach. */}
      <div className="tl-bottom-nav">
        <button type="button" className="tl-nav-button" disabled={busy || index === 0} onClick={() => onGo(index - 1)} aria-label="Previous trade">◀ Prev</button>
        <span className="tl-count">{index + 1} / {total}</span>
        <button type="button" className="tl-nav-button primary" disabled={busy || index >= total - 1} onClick={() => onGo(index + 1)} aria-label="Next trade">Next ▶</button>
      </div>
    </div>
  )
}
