import { useEffect, useState } from 'react'
import { BUCKETS, BUCKET_TEXT, SESSION_TYPE_LABELS, STEP_ORDER_LABELS, cleanFilters, filterProblem, filtersEqual, type StepFilter, type StepOrder } from '../model'
import type { Bucket, BucketStats, PlaybookFilters, SessionType } from '../types'

const TYPES: readonly SessionType[] = ['real', 'paper', 'stepwise', 'sim']

/**
 * Which trades count: the kind of session, the days the sessions were run, practice runs, and the side. Nothing chosen means all.
 * The choices are staged here and only sent up when **Apply** is pressed (or Enter in a date): every change reads the trades again, which
 * is slow, so applying on each click or keystroke raced several reads and left the old numbers on screen. While a read runs the bar says so,
 * and when it has landed the line under the bar says what the numbers below are made of.
 */
export function FilterBar({ value, onChange, loading = false, summary, error }: {
  /** The filters the numbers below were made with. */
  value: PlaybookFilters
  onChange: (next: PlaybookFilters) => void
  loading?: boolean
  /** What the numbers below are made of, once they are read ("Showing 12 trades · Real + Paper"). */
  summary?: string
  /** Why the last read failed (the numbers below are then the ones of the filters before). */
  error?: string
}) {
  const [draft, setDraft] = useState<PlaybookFilters>(value)
  useEffect(() => { setDraft(value) }, [value])
  const chosen = new Set(draft.session_types ?? [])
  const toggle = (type: SessionType) => {
    const next = new Set(chosen)
    if (next.has(type)) next.delete(type); else next.add(type)
    setDraft({ ...draft, session_types: next.size ? TYPES.filter(t => next.has(t)) : undefined })
  }
  const dirty = !filtersEqual(draft, value)
  const problem = filterProblem(draft)
  const apply = () => { if (dirty && !problem && !loading) onChange(cleanFilters(draft)) }
  const clear = () => { setDraft({}); if (!filtersEqual({}, value)) onChange({}) }
  const anything = !filtersEqual(draft, {}) || !filtersEqual(value, {})
  const status = loading ? { text: 'Updating…', tone: 'busy' }
    : problem ? { text: problem, tone: 'bad' }
    : dirty ? { text: 'Changes not applied yet: press Apply.', tone: 'dirty' }
    : error ? { text: `Could not apply: ${error.replace(/[.\s]+$/, '')}. The numbers below are from before.`, tone: 'bad' }
    : summary ? { text: summary, tone: 'ok' } : null
  return (
    <div className="pb-filter-block" data-testid="pb-filter-block">
      <div className="pb-filters" role="group" aria-label="Which trades count" data-testid="pb-filters"
        onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); apply() } }}>
        <span className="pb-filter-group" role="group" aria-label="Session type">
          {TYPES.map(t => <button key={t} type="button" className={`pb-chip${chosen.has(t) ? ' pb-chip-on' : ''}`} aria-pressed={chosen.has(t)} onClick={() => toggle(t)}>{SESSION_TYPE_LABELS[t]}</button>)}
        </span>
        <label className="pb-filter" title="The day you ran the session, not the day of the market data">Sessions run from <input type="date" aria-label="Run from" value={draft.created_from ?? ''} onChange={e => setDraft({ ...draft, created_from: e.target.value || undefined })} /></label>
        <label className="pb-filter" title="The day you ran the session, not the day of the market data">to <input type="date" aria-label="Run to" value={draft.created_to ?? ''} onChange={e => setDraft({ ...draft, created_to: e.target.value || undefined })} /></label>
        <label className="pb-filter">Side <select aria-label="Side" value={draft.side ?? ''} onChange={e => setDraft({ ...draft, side: (e.target.value || undefined) as PlaybookFilters['side'] })}>
          <option value="">Both</option><option value="buy">Buy</option><option value="sell">Sell</option></select></label>
        <label className="pb-filter"><input type="checkbox" aria-label="Include practice runs" checked={draft.include_practice !== false} onChange={e => setDraft({ ...draft, include_practice: e.target.checked })} /> Practice runs</label>
        <button type="button" className="pb-apply" onClick={apply} disabled={!dirty || Boolean(problem) || loading} title={problem ?? (dirty ? 'Read the trades again with these choices' : 'The trades below already use these choices')}>Apply</button>
        {anything && <button type="button" className="pb-link pb-link-quiet" onClick={clear}>Clear</button>}
      </div>
      {status && <p className={`pb-filter-status pb-filter-${status.tone}`} role={status.tone === 'bad' ? 'alert' : 'status'} data-testid="pb-filter-status">{status.text}</p>}
    </div>
  )
}

/** Which of the trades the stepper walks through: the kinds of guess, one risk habit, and the order. */
export function StepFilterBar({ value, buckets, onChange, flagLabel }: {
  value: StepFilter; buckets: Record<Bucket, BucketStats>; onChange: (next: StepFilter) => void; flagLabel?: string | null
}) {
  const toggle = (bucket: Bucket) => {
    const next = value.buckets.includes(bucket) ? value.buckets.filter(b => b !== bucket) : [...value.buckets, bucket]
    onChange({ ...value, buckets: next.length ? next : [bucket] })
  }
  return (
    <div className="pb-filters pb-step-filters" role="group" aria-label="Which trades to step through" data-testid="pb-step-filters">
      <span className="pb-filter-group">
        {BUCKETS.map(b => (
          <button key={b} type="button" className={`pb-chip${value.buckets.includes(b) ? ' pb-chip-on' : ''}`} aria-pressed={value.buckets.includes(b)} title={BUCKET_TEXT[b].help} onClick={() => toggle(b)}>
            {BUCKET_TEXT[b].label} <span className="pb-muted">{buckets[b]?.trades ?? 0}</span>
          </button>
        ))}
      </span>
      {value.flag && <button type="button" className="pb-chip pb-chip-on" onClick={() => onChange({ ...value, flag: null })} title="Show all trades again">{flagLabel ?? value.flag} ✕</button>}
      <label className="pb-filter">Order <select aria-label="Order" value={value.order} onChange={e => onChange({ ...value, order: e.target.value as StepOrder })}>
        {(Object.keys(STEP_ORDER_LABELS) as StepOrder[]).map(k => <option key={k} value={k}>{STEP_ORDER_LABELS[k]}</option>)}</select></label>
    </div>
  )
}
