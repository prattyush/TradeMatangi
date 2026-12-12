import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAnalysisEnvironment, useAnalysisError } from '../../analysis/environment'
import type { Dive } from '../../deepdive/types'
import DeepDiveView from '../../deepdive/ui/DeepDiveView'
import { DeepDiveHostProvider, type DeepDiveHost } from '../../deepdive/ui/host'
import { DEFAULT_STEP_FILTER, NOTE_CARDS, exampleCount, pct, r2, readinessText, type NoteCard, type StepFilter } from '../model'
import type { NoteField, Notes, PlaybookCard, PlaybookFilters, StrategyDetail } from '../types'
import Improve from './Improve'
import Measure from './Measure'
import { ReadinessRing } from './Quiver'

type Step = 'Define' | 'Measure' | 'Improve'
const STEPS: readonly Step[] = ['Define', 'Measure', 'Improve']
const SAVE_DELAY_MS = 900

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

/** One note: a text area that saves by itself a moment after the last key (and at once when you leave it). */
function NoteBox({ card, value, count, onSave, onShow, active }: {
  card: NoteCard; value: string; count: number; onSave: (field: NoteField, text: string) => Promise<void>; onShow: () => void; active: boolean
}) {
  const [text, setText] = useState(value)
  const [state, setState] = useState<SaveState>('idle')
  const last = useRef(value)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const latest = useRef(text)
  latest.current = text

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    if (latest.current === last.current) return
    const sent = latest.current
    setState('saving')
    try { await onSave(card.field, sent); last.current = sent; setState(latest.current === sent ? 'saved' : 'idle') } catch { setState('error') }
  }, [card.field, onSave])
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const change = (next: string) => {
    setText(next); setState('idle')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, SAVE_DELAY_MS)
  }
  return (
    <section className={`pb-note${active ? ' pb-note-active' : ''}`} data-testid={`pb-note-${card.field}`}>
      <header>
        <h4>{card.title}</h4>
        <span className={`pb-save pb-save-${state}`} role="status" aria-live="polite">
          {state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'error' ? 'Not saved: try again' : ''}
        </span>
      </header>
      <textarea aria-label={card.title} placeholder={card.prompt} value={text} maxLength={4000} rows={5}
        onChange={e => change(e.target.value)} onBlur={() => { void flush() }} />
      {state === 'error' && <button type="button" className="pb-link" onClick={() => { void flush() }}>Retry saving</button>}
      <footer>
        <span className="pb-muted">{count} {count === 1 ? card.one : card.examples}</span>
        <button type="button" className="pb-open" disabled={count === 0} onClick={onShow} aria-pressed={active}>Show examples</button>
      </footer>
    </section>
  )
}

/** The researched strategy at a glance: how often it worked, how well, and the ratio you planned. */
function DiveSummary({ detail }: { detail: StrategyDetail }) {
  const all = detail.deep_dive.all
  const total = all.success || 0
  const strength = all.strength ?? { ideal: 0, average: 0, poor: 0, ungraded: 0 }
  const part = (n: number) => (total ? `${(100 * n) / total}%` : '0%')
  const planned = all.risk_ratio
  return (
    <div className="pb-dive" data-testid="pb-dive-summary">
      <div className="pb-dive-block">
        <span className="pb-label">Worked</span>
        <b>{all.success_pct === null || all.success_pct === undefined ? '—' : `${all.success_pct}%`}</b>
        <span className="pb-muted">{all.success} of {all.with_outcome} examples · {all.failed} failed</span>
      </div>
      <div className="pb-dive-block pb-dive-wide">
        <span className="pb-label">How well it worked</span>
        <div className="pb-bar" role="img" aria-label={`${strength.ideal} ideal, ${strength.average} average, ${strength.poor} poor, ${strength.ungraded} not graded`}>
          <i className="pb-bar-ideal" style={{ width: part(strength.ideal) }} /><i className="pb-bar-average" style={{ width: part(strength.average) }} />
          <i className="pb-bar-poor" style={{ width: part(strength.poor) }} /><i className="pb-bar-none" style={{ width: part(strength.ungraded) }} />
        </div>
        <span className="pb-muted">Ideal {strength.ideal} · Average {strength.average} · Poor {strength.poor}{strength.ungraded ? ` · Not graded ${strength.ungraded}` : ''}</span>
      </div>
      <div className="pb-dive-block">
        <span className="pb-label">Planned Risk : Reward</span>
        <b>{planned?.median == null ? '—' : `1 : ${planned.median}`}</b>
        <span className="pb-muted">{planned?.expected_r == null ? 'No ratio chosen yet' : `Expected ${r2(planned.expected_r)}R per example`}{planned?.break_even != null ? ` · break-even 1 : ${planned.break_even}` : ''}</span>
      </div>
      <div className="pb-dive-block pb-dive-wide">
        <span className="pb-label">Tags, how often valid</span>
        <ul className="pb-tags">{(all.tags ?? []).slice(0, 6).map((t: { tag_id: string; name: string; pct: number | null; marked: number }) => (
          <li key={t.tag_id}><span>{t.name}</span><b>{pct(t.pct)}</b><span className="pb-muted">n={t.marked}</span></li>))}
          {!(all.tags ?? []).length && <li className="pb-muted">No tags in this Deep Dive yet</li>}</ul>
      </div>
    </div>
  )
}

/**
 * The strategy page. Define is the researched ideal: your four notes, each beside the Deep Dive examples it is about, and the Deep Dive's
 * own read-only view (marks on the charts, tags, outcome) opened on those examples. Measure and Improve (what you actually did) walk
 * through your trades one after another across days, in the Walkthrough and in What If.
 */
export default function StrategyPage({ card, deepDiveHost, onBack, today, historicalDays = 2, onDrill }: {
  card: PlaybookCard; deepDiveHost?: DeepDiveHost; onBack: () => void; today: string
  /** Days of history the Walkthrough and What If charts show before the day. */
  historicalDays?: number
  /** Starts a Strategy Practice run on this strategy (the host leaves for its Pattern Library). */
  onDrill?: (category: string, strategy: string) => void
}) {
  const source = useAnalysisEnvironment().playbook!
  const [step, setStep] = useState<Step>('Define')
  const [detail, setDetail] = useState<StrategyDetail | null>(null)
  const [dive, setDive] = useState<Dive | null>(null)
  const [notes, setNotes] = useState<Notes | null>(null)
  const [error, setError] = useState('')
  const [filters, setFilters] = useState<PlaybookFilters>({})
  const [stepFilter, setStepFilter] = useState<StepFilter>(DEFAULT_STEP_FILTER)
  const [loading, setLoading] = useState(false)
  const [shown, setShown] = useState<{ field: NoteField; outcome: NoteCard['outcome']; n: number } | null>(null)
  useAnalysisError(error, 'Playbook')

  // The notes load once; changing the filters of Measure and Improve reads the trades again and never touches what you are typing.
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    source.strategy(card.category, card.strategy, filters).then(d => {
      if (!live) return
      setDetail(d)
      setNotes(prev => prev ?? { notes_enter: d.entry?.notes_enter ?? '', notes_thesis_failed: d.entry?.notes_thesis_failed ?? '', notes_add: d.entry?.notes_add ?? '', notes_trim: d.entry?.notes_trim ?? '' })
    }, e => { if (live) setError(e instanceof Error ? e.message : 'The strategy could not be read') }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [source, card.category, card.strategy, filters])

  useEffect(() => {
    let live = true
    deepDiveHost?.api.getDive({ category: card.category, strategy: card.strategy }).then(d => { if (live) setDive(d) }, () => { /* the summary above still shows */ })
    return () => { live = false }
  }, [deepDiveHost, card.category, card.strategy])

  const save = useCallback(async (field: NoteField, text: string) => {
    await source.saveNotes(card.category, card.strategy, { [field]: text })
  }, [source, card.category, card.strategy])

  const setups = useMemo(() => detail?.deep_dive.setups ?? [], [detail])
  const readiness = detail?.readiness ?? card.readiness
  const t = detail?.trades.headline ?? card.trades

  return (
    <div className="pb-screen" data-testid="pb-strategy">
      <header className="pb-head">
        <div className="pb-hero">
          <ReadinessRing card={{ readiness }} size={72} />
          <div>
            <span className="pb-cat">{card.category}</span>
            <h2>{card.strategy}</h2>
            <p className="pb-sub">{readiness.ready ? 'Ready' : `Developing: needs ${readinessText(readiness)}`} · {t.trades} trades · win {pct(t.win_pct)} · average {r2(t.mean_r)}R · {today}</p>
          </div>
        </div>
        <button type="button" className="pb-open" onClick={onBack}>← Back to the Playbook</button>
      </header>
      <nav className="pb-steps" role="tablist" aria-label="Playbook steps">
        {STEPS.map(name => <button key={name} role="tab" type="button" aria-selected={step === name} className={step === name ? 'pb-step pb-step-on' : 'pb-step'} onClick={() => setStep(name)}>{name}</button>)}
      </nav>
      {error && !(detail && step !== 'Define') && <div className="pb-error" role="alert">{error}</div>}
      {step === 'Define' && detail && notes && (
        <div className="pb-define" data-testid="pb-define">
          <DiveSummary detail={detail} />
          <div className="pb-notes">
            {NOTE_CARDS.map(note => (
              <NoteBox key={note.field} card={note} value={notes[note.field]} count={exampleCount(setups, note.outcome)} onSave={save}
                active={shown?.field === note.field} onShow={() => setShown(prev => ({ field: note.field, outcome: note.outcome, n: (prev?.n ?? 0) + 1 }))} />
            ))}
          </div>
          {deepDiveHost && dive && dive.setups.length > 0 && (
            <section className="pb-examples" data-testid="pb-examples">
              <h3>Your marked examples{shown ? `: ${NOTE_CARDS.find(c => c.field === shown.field)?.examples}` : ''}</h3>
              <p className="pb-muted">The same read-only view as the Deep Dive: marks on the underlying and the option chart, your tag choices and the outcome. Left and right arrows step through the examples.</p>
              <DeepDiveHostProvider host={deepDiveHost}>
                <div className="dd-web pb-examples-body">
                  <DeepDiveView key={`${card.category}::${card.strategy}::${shown?.field ?? ''}#${shown?.n ?? 0}`} dive={dive} initialFilters={shown ? { outcome: shown.outcome } : undefined} />
                </div>
              </DeepDiveHostProvider>
            </section>
          )}
          {deepDiveHost && dive && dive.setups.length === 0 && <p className="pb-empty">No days are marked in this Deep Dive yet. Mark days in the Pattern Library's Deep Dive and they appear here.</p>}
        </div>
      )}
      {step === 'Measure' && detail && (
        <Measure detail={detail} filters={filters} onFilters={setFilters} stepFilter={stepFilter} onStepFilter={setStepFilter} historicalDays={historicalDays}
          deepDiveHost={deepDiveHost} dive={dive} today={today} onShowDefine={() => setStep('Define')} loading={loading} error={error} />
      )}
      {step === 'Improve' && detail && (
        <Improve detail={detail} filters={filters} onFilters={setFilters} stepFilter={stepFilter} onStepFilter={setStepFilter} historicalDays={historicalDays}
          onShowDefine={() => setStep('Define')} onDrill={onDrill ? () => onDrill(card.category, card.strategy) : undefined} loading={loading} error={error} />
      )}
    </div>
  )
}
