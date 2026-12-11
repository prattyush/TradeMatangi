import { BUCKETS, BUCKET_TEXT, STEP_ORDER_LABELS, type StepFilter, type StepOrder } from '../model'
import type { Bucket, BucketStats, PlaybookFilters, SessionType } from '../types'

const TYPES: readonly { value: SessionType; label: string }[] = [
  { value: 'real', label: 'Real' }, { value: 'paper', label: 'Paper' }, { value: 'stepwise', label: 'Stepwise' }, { value: 'sim', label: 'Replay' },
]

/** Which trades count: the kind of session, the days the sessions were run, practice runs, and the side. Nothing chosen means all. */
export function FilterBar({ value, onChange }: { value: PlaybookFilters; onChange: (next: PlaybookFilters) => void }) {
  const chosen = new Set(value.session_types ?? [])
  const toggle = (type: SessionType) => {
    const next = new Set(chosen)
    if (next.has(type)) next.delete(type); else next.add(type)
    onChange({ ...value, session_types: next.size ? [...next] : undefined })
  }
  return (
    <div className="pb-filters" role="group" aria-label="Which trades count" data-testid="pb-filters">
      <span className="pb-filter-group" role="group" aria-label="Session type">
        {TYPES.map(t => <button key={t.value} type="button" className={`pb-chip${chosen.has(t.value) ? ' pb-chip-on' : ''}`} aria-pressed={chosen.has(t.value)} onClick={() => toggle(t.value)}>{t.label}</button>)}
      </span>
      <label className="pb-filter">Run from <input type="date" aria-label="Run from" value={value.created_from ?? ''} onChange={e => onChange({ ...value, created_from: e.target.value || undefined })} /></label>
      <label className="pb-filter">to <input type="date" aria-label="Run to" value={value.created_to ?? ''} onChange={e => onChange({ ...value, created_to: e.target.value || undefined })} /></label>
      <label className="pb-filter">Side <select aria-label="Side" value={value.side ?? ''} onChange={e => onChange({ ...value, side: (e.target.value || undefined) as PlaybookFilters['side'] })}>
        <option value="">Both</option><option value="buy">Buy</option><option value="sell">Sell</option></select></label>
      <label className="pb-filter"><input type="checkbox" aria-label="Include practice runs" checked={value.include_practice !== false} onChange={e => onChange({ ...value, include_practice: e.target.checked })} /> Practice runs</label>
      {(chosen.size > 0 || value.created_from || value.created_to || value.side || value.include_practice === false) &&
        <button type="button" className="pb-link pb-link-quiet" onClick={() => onChange({})}>Clear</button>}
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
