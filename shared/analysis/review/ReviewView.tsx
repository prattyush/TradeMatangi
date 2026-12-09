import { useEffect, useMemo, useRef, useState } from 'react'
import { useAnalysisEnvironment, useAnalysisError } from '../environment'
import type { ScoreMode } from '../dayScore/types'
import SummaryDayCard from '../summary/SummaryDay'
import SummaryDeck from '../summary/SummaryDeck'
import { modeName, money, totalsOf } from '../summary/summaryModel'
import '../summary/summary.css'
import ReviewDayExtra from './ReviewDayExtra'
import ThemeFilter from './ThemeFilter'
import type { ReviewDays, ReviewMatch, Theme } from './types'
import './review.css'

type Layout = 'list' | 'deck'
const dateAgo = (days: number) => { const date = new Date(); date.setUTCDate(date.getUTCDate() - days); return date.toISOString().slice(0, 10) }
// The Any / All choice and the layout are remembered per account (default Any).
const read = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback } catch { return fallback } }
const write = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* only a convenience */ } }

/**
 * The Review screen: pick one or more themes (Any or All) and go through the days that carry them, as the Summary's cards or its deck.
 * A day theme brings the whole day; a trade theme brings the day with those trades listed. Read only: themes are changed in Analysis.
 */
export default function ReviewView({ defaultSymbol = '', defaultMode = '' }: { defaultSymbol?: string; defaultMode?: string }) {
  const environment = useAnalysisEnvironment()
  const source = environment.review
  const account = environment.accountKey ?? 'local'
  const matchKey = `analysis-review-match:${account}`
  const [themes, setThemes] = useState<Theme[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [match, setMatch] = useState<ReviewMatch>(() => (read(matchKey, 'any') === 'all' ? 'all' : 'any'))
  const [layout, setLayout] = useState<Layout>(() => (read(`analysis-review-layout:${account}`, 'list') === 'deck' ? 'deck' : 'list'))
  const [deckStart, setDeckStart] = useState<string | undefined>()
  const [range, setRange] = useState({ start_date: dateAgo(180), end_date: dateAgo(0), mode: defaultMode, symbol: defaultSymbol })
  const [result, setResult] = useState<ReviewDays | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useAnalysisError(error, 'Review')
  const generation = useRef(0)
  const chosen = useMemo(() => [...selected].sort(), [selected])

  useEffect(() => {
    if (!source) return
    source.themes(true).then(setThemes, cause => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [source, environment.dataRevision])

  useEffect(() => {
    if (!source) return
    const mine = ++generation.current
    if (!chosen.length) { setResult(null); setLoading(false); return }
    setLoading(true); setError('')
    source.days({ themes: chosen, match, start_date: range.start_date || undefined, end_date: range.end_date || undefined, mode: (range.mode || undefined) as ScoreMode | undefined, symbol: range.symbol || undefined }).then(
      value => { if (mine === generation.current) { setResult(value); setLoading(false) } },
      cause => { if (mine === generation.current) { setError(cause instanceof Error ? cause.message : String(cause)); setResult(null); setLoading(false) } },
    )
  }, [source, chosen, match, range, environment.dataRevision])

  if (!source) return <p className="sm-muted">Review is not available in this client.</p>
  const toggle = (id: string) => setSelected(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const chooseMatch = (next: ReviewMatch) => { setMatch(next); write(matchKey, next) }
  const chooseLayout = (next: Layout) => { setLayout(next); write(`analysis-review-layout:${account}`, next) }
  const field = (name: keyof typeof range, value: string) => setRange(previous => ({ ...previous, [name]: value }))
  const totals = totalsOf(result?.days ?? [])
  const extra = (day: NonNullable<typeof result>['days'][number]) => <ReviewDayExtra day={day} themes={themes} />

  return <div className="sm rv-screen" data-testid="review">
    <ThemeFilter themes={themes} selected={selected} match={match} onToggle={toggle} onMatch={chooseMatch} />
    <div className="sm-filters" role="search" aria-label="Review filters">
      <label>From<input type="date" aria-label="Review from" value={range.start_date} onChange={event => field('start_date', event.target.value)} /></label>
      <label>Through<input type="date" aria-label="Review through" value={range.end_date} onChange={event => field('end_date', event.target.value)} /></label>
      <label>Mode<select aria-label="Review mode" value={range.mode} onChange={event => field('mode', event.target.value)}>
        <option value="">All modes</option>{['paper', 'real', 'stepwise', 'sim'].map(mode => <option key={mode} value={mode}>{modeName(mode)}</option>)}
      </select></label>
      <label>Symbol<input aria-label="Review symbol" value={range.symbol} placeholder="All symbols" onChange={event => field('symbol', event.target.value.trim().toUpperCase())} /></label>
      <span className="sm-spacer" />
      <div className="sm-layout" role="group" aria-label="Review layout">
        <button type="button" aria-pressed={layout === 'list'} onClick={() => chooseLayout('list')}>List</button>
        <button type="button" aria-pressed={layout === 'deck'} onClick={() => { setDeckStart(undefined); chooseLayout('deck') }}>Deck</button>
      </div>
    </div>
    {error && <p role="alert" className="sm-error">Review could not be loaded: {error}</p>}
    {!chosen.length && <p className="sm-muted" role="status">Pick one or more themes above to see the days and trades that carry them.</p>}
    {loading && !result && <p className="sm-muted" role="status">Loading…</p>}
    {result && chosen.length > 0 && <p className="sm-headline" data-testid="review-headline" aria-live="polite">
      {result.days.length} {result.days.length === 1 ? 'day card' : 'day cards'} · {totals.trades} closed trades · net {money(totals.net_pnl)}
      {result.truncated && <span className="sm-warn"> · showing the newest {result.days.length} of {result.total}: narrow the dates to see the rest</span>}
      {result.missing > 0 && <span className="sm-muted"> · {result.missing} with no trades left</span>}
      {loading && <span className="sm-muted"> · updating…</span>}
    </p>}
    {result && chosen.length > 0 && result.days.length === 0 && !loading && <p className="sm-muted" role="status">Nothing carries {match === 'all' ? 'all of these themes' : 'any of these themes'} in this range.</p>}
    {result && result.days.length > 0 && (layout === 'deck'
      ? <SummaryDeck days={result.days} start={deckStart} onList={() => chooseLayout('list')} extra={extra} />
      : <div className="sm-list">{result.days.map(day => <SummaryDayCard key={day.key} day={day} extra={extra} onDeck={key => { setDeckStart(key); chooseLayout('deck') }} />)}</div>)}
  </div>
}
