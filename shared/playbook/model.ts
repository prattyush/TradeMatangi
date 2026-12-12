import { matchesOutcome, type ViewOutcome } from '../deepdive/model'
import type { Addable, Bucket, Drift, NoteField, PlaybookCard, PlaybookFilters, Readiness, SessionType, StrategyTrade } from './types'

/** A strategy is Ready with this many examples that have an outcome ... */
export const MIN_EXAMPLES = 20
/** ... and at least this share (percent) of them failed. */
export const MIN_FAILED_PERCENT = 10

/**
 * The twin of `playbook_service.readiness` (Python). Both are held to `readinessFixture.json`, so the badge on the screen and the
 * server's answer agree figure for figure. `needed_failed` rounds up and never drops below the 20-example figure.
 */
export function readiness(withOutcome: number, failed: number): Readiness {
  const examples = Math.max(Math.trunc(withOutcome) || 0, 0)
  const failures = Math.max(Math.trunc(failed) || 0, 0)
  const neededFailed = Math.ceil((Math.max(examples, MIN_EXAMPLES) * MIN_FAILED_PERCENT) / 100)
  return {
    ready: examples >= MIN_EXAMPLES && failures >= neededFailed, examples, failed: failures,
    needed_examples: MIN_EXAMPLES, needed_failed: neededFailed,
    more_examples: Math.max(MIN_EXAMPLES - examples, 0), more_failed: Math.max(neededFailed - failures, 0),
  }
}

/** What a strategy still needs, in words: "Ready", or "2 more examples, 1 more failed". */
export function readinessText(r: Readiness): string {
  if (r.ready) return 'Ready'
  const parts: string[] = []
  if (r.more_examples) parts.push(`${r.more_examples} more example${r.more_examples === 1 ? '' : 's'}`)
  if (r.more_failed) parts.push(`${r.more_failed} more failed`)
  return parts.join(', ')
}

export const strategyKey = (category: string, strategy: string) => `${category}::${strategy}`
export const strategyName = (category: string, strategy: string) => `${category} · ${strategy}`

/** Whole days from an ISO date to `today` (both YYYY-MM-DD, taken as UTC calendar days); null when there is no date. */
export function daysSince(date: string | null | undefined, today: string): number | null {
  if (!date) return null
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(ms) ? Math.max(Math.round(ms / 86_400_000), 0) : null
}

export type Staleness = 'fresh' | 'warm' | 'stale' | 'never'
/** How long since the strategy was last practised: green up to 3 days, amber to 10, red beyond, and "never". */
export function staleness(days: number | null): Staleness {
  return days === null ? 'never' : days <= 3 ? 'fresh' : days <= 10 ? 'warm' : 'stale'
}

export function practicedText(days: number | null): string {
  return days === null ? 'Never practised' : days === 0 ? 'Practised today' : days === 1 ? 'Practised yesterday' : `Practised ${days} days ago`
}

export const DRIFT_GLYPH: Record<NonNullable<Drift['direction']>, string> = { up: '↗', flat: '→', down: '↘' }
export function driftText(drift: Drift): string {
  if (!drift.direction || drift.last === null || drift.prior === null) return 'Not enough measured trades for a trend yet (10 and 10 more are compared)'
  const word = drift.direction === 'up' ? 'better than' : drift.direction === 'down' ? 'worse than' : 'about the same as'
  return `Last 10 trades average ${r2(drift.last)}R, ${word} the 10 before (${r2(drift.prior)}R)`
}

export const r2 = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${value > 0 ? '+' : ''}${(Math.round(value * 100) / 100).toFixed(2)}`)
export const pct = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${Math.round(value)}%`)

export type SortMode = 'ready' | 'practiced' | 'expectancy'
export const SORT_LABELS: Record<SortMode, string> = { ready: 'Ready first', practiced: 'Last practised', expectancy: 'Best expectancy' }

/** The Quiver's order. Ties fall back to the name so the order never jumps between reloads. */
export function sortCards(cards: PlaybookCard[], mode: SortMode): PlaybookCard[] {
  const name = (c: PlaybookCard) => strategyName(c.category, c.strategy).toLowerCase()
  const last = (c: PlaybookCard) => c.trades.last_run_date ?? ''
  const expectancy = (c: PlaybookCard) => c.trades.mean_r ?? -Infinity
  const order = {
    ready: (a: PlaybookCard, b: PlaybookCard) => Number(b.readiness.ready) - Number(a.readiness.ready),
    practiced: (a: PlaybookCard, b: PlaybookCard) => last(b).localeCompare(last(a)),
    expectancy: (a: PlaybookCard, b: PlaybookCard) => expectancy(b) - expectancy(a),
  }[mode]
  return [...cards].sort((a, b) => order(a, b) || name(a).localeCompare(name(b)))
}

export interface TopStrip { ready: number; developing: number; notThisWeek: PlaybookCard[]; weakest: PlaybookCard | null }
/** The strip over the Quiver: how many are Ready, which were not practised this week, and the weakest by measured R (at least 5 measured). */
export function topStrip(cards: PlaybookCard[], today: string): TopStrip {
  const measured = cards.filter(c => c.trades.r_measured >= 5 && c.trades.mean_r !== null)
  const weakest = measured.length > 1 ? [...measured].sort((a, b) => (a.trades.mean_r as number) - (b.trades.mean_r as number))[0] : null
  return {
    ready: cards.filter(c => c.readiness.ready).length, developing: cards.filter(c => !c.readiness.ready).length,
    notThisWeek: cards.filter(c => { const days = daysSince(c.trades.last_run_date, today); return days === null || days > 7 }),
    weakest,
  }
}

/** Addable strategies, those closest to Ready first. */
export function sortAddable(list: Addable[]): Addable[] {
  return [...list].sort((a, b) => Number(b.readiness.ready) - Number(a.readiness.ready) || a.readiness.more_examples - b.readiness.more_examples
    || `${a.category} ${a.strategy}`.localeCompare(`${b.category} ${b.strategy}`))
}

/** An SVG polyline path for a series; gaps (null) break the line, a lone point becomes a short dash. Values are scaled to fit `width` x `height`. */
export function sparkPath(values: (number | null)[], width: number, height: number, pad = 2): { path: string; zeroY: number | null; last: { x: number; y: number } | null } {
  const real = values.filter((v): v is number => v !== null)
  if (!real.length) return { path: '', zeroY: null, last: null }
  const lo = Math.min(...real, 0), hi = Math.max(...real, 0), span = hi - lo || 1
  const x = (i: number) => (values.length === 1 ? width / 2 : pad + (i * (width - 2 * pad)) / (values.length - 1))
  const y = (v: number) => pad + ((hi - v) * (height - 2 * pad)) / span
  let path = '', pen = false, last: { x: number; y: number } | null = null
  values.forEach((v, i) => {
    if (v === null) { pen = false; return }
    const px = Math.round(x(i) * 10) / 10, py = Math.round(y(v) * 10) / 10
    path += `${pen ? 'L' : 'M'}${px} ${py}`
    if (!pen && (i === values.length - 1 || values[i + 1] === null)) path += `h0.01`
    pen = true
    last = { x: px, y: py }
  })
  return { path, zeroY: lo < 0 && hi > 0 ? Math.round(y(0) * 10) / 10 : null, last }
}

// ── The four notes, each paired with the Deep Dive examples it is about ───────────────────────────────────────────────────

export interface NoteCard {
  field: NoteField
  title: string
  /** What to write here (the placeholder and the help line). */
  prompt: string
  /** The Deep Dive examples that go with the note: the filter the examples view opens on. */
  outcome: ViewOutcome
  examples: string
  /** The same, for exactly one. */
  one: string
}

export const NOTE_CARDS: readonly NoteCard[] = [
  { field: 'notes_enter', title: 'When to enter', outcome: 'success', examples: 'examples that worked', one: 'example that worked',
    prompt: 'What must be true before you enter? The conditions, the trigger, the time of day.' },
  { field: 'notes_thesis_failed', title: 'Where the thesis failed', outcome: 'failed', examples: 'failed examples', one: 'failed example',
    prompt: 'Where did the idea stop being right, and where would an early exit in a loss have saved you?' },
  { field: 'notes_add', title: 'Where to add', outcome: 'ideal', examples: 'ideal examples', one: 'ideal example',
    prompt: 'What does a great occurrence look like, the kind you would add size to?' },
  { field: 'notes_trim', title: 'Where to trim', outcome: 'average_poor', examples: 'average and poor examples', one: 'average or poor example',
    prompt: 'What does an average or poor occurrence look like, where you take some or all off?' },
]

/** How many of a strategy's examples a note card is about. */
export const exampleCount = (setups: readonly { outcome?: string | null; strength?: string | null }[], outcome: ViewOutcome): number =>
  setups.filter(s => matchesOutcome(s as never, outcome)).length

// ── Expected against actual (the buckets) ────────────────────────────────────────────────────────────────────────────────

export const BUCKET_TEXT: Record<Bucket, { label: string; help: string; feeds: string }> = {
  matched: { label: 'Matched', help: 'You expected this strategy and it was this strategy: how well you execute it.', feeds: 'Where to add, Where to trim' },
  misjudged: { label: 'Misjudged', help: 'You expected this strategy but it turned out to be another one: the thesis was called wrong.', feeds: 'Where the thesis failed' },
  unexpected: { label: 'Unexpected', help: 'It was this strategy but you expected another: a setup you did not recognise or planned wrongly.', feeds: 'When to enter' },
  unlabelled: { label: 'Not fully labelled', help: 'The other side (expected or actual) has no strategy yet, so nothing can be said.', feeds: '' },
}
export const BUCKETS: readonly Bucket[] = ['matched', 'misjudged', 'unexpected', 'unlabelled']

// ── The strategy's trades, trade by trade (Measure and Improve) ───────────────────────────────────

export type StepOrder = 'run_date' | 'market_date'
export const STEP_ORDER_LABELS: Record<StepOrder, string> = { run_date: 'Newest run first', market_date: 'Newest market day first' }
/** The buckets the stepper opens on: a trade you did not label on both sides says too little to learn from. */
export const DEFAULT_STEP_BUCKETS: readonly Bucket[] = ['matched', 'misjudged', 'unexpected']
export interface StepFilter { buckets: readonly Bucket[]; flag: string | null; order: StepOrder }
export const DEFAULT_STEP_FILTER: StepFilter = { buckets: DEFAULT_STEP_BUCKETS, flag: null, order: 'run_date' }

/** The trades to step through: the chosen buckets (and one risk flag), in the chosen order. */
export function stepList(rows: readonly StrategyTrade[], filter: StepFilter): StrategyTrade[] {
  const key = (r: StrategyTrade) => (filter.order === 'run_date' ? `${r.run_date ?? ''}|${r.date}` : `${r.date}|${r.run_date ?? ''}`)
  return rows
    .filter(r => filter.buckets.includes(r.bucket) && (filter.flag === null || (r.risk?.flags ?? []).includes(filter.flag)))
    .sort((a, b) => (key(a) === key(b) ? b.entry_time - a.entry_time : key(a) < key(b) ? 1 : -1))
}

/** Cumulative Realized R, oldest trade first; a trade with no recorded stop adds nothing and is not a point. */
export function cumulativeR(rows: readonly StrategyTrade[]): number[] {
  const ordered = [...rows].filter(r => r.state === 'closed' && r.r !== null).sort((a, b) => ((a.run_date ?? '') + a.entry_time.toString().padStart(12, '0')).localeCompare((b.run_date ?? '') + b.entry_time.toString().padStart(12, '0')))
  let sum = 0
  return ordered.map(r => { sum += r.r as number; return Math.round(sum * 100) / 100 })
}

export interface Leak { key: string; label: string; help: string; trades: number; net_pnl: number; mean_r: number | null; win_pct: number | null }

const LEAK_NAMES: Record<string, { label: string; help: string }> = {
  small_win_big_risk: { label: 'Small win, big risk', help: 'The average exit paid under 0.5R for the risk taken.' },
  widened: { label: 'Stop widened', help: 'The stop was moved further from the entry after it was set.' },
  averaged_early_exit: { label: 'Added, then a small exit', help: 'Several entries, then a small exit.' },
  beyond_stop: { label: 'Loss beyond the stop', help: 'The loss was bigger than the stop that was set.' },
  misjudged: { label: 'Expected this, it was another', help: 'The thesis was called wrong: see Where the thesis failed.' },
  unexpected: { label: 'Was this, expected another', help: 'A setup you did not recognise: see When to enter.' },
}

/** What costs the most: each risk flag and each kind of wrong guess over the trades, the costliest (lowest P&L) first. Habits that cost nothing are left out. */
export function leaks(rows: readonly StrategyTrade[]): Leak[] {
  const closed = rows.filter(r => r.state === 'closed')
  const groups: [string, StrategyTrade[]][] = [
    ...Object.keys(LEAK_NAMES).filter(k => k !== 'misjudged' && k !== 'unexpected').map((k): [string, StrategyTrade[]] => [k, closed.filter(r => (r.risk?.flags ?? []).includes(k))]),
    ['misjudged', closed.filter(r => r.bucket === 'misjudged')], ['unexpected', closed.filter(r => r.bucket === 'unexpected')],
  ]
  const mean = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null)
  return groups.filter(([, list]) => list.length > 0).map(([key, list]) => ({
    key, ...LEAK_NAMES[key], trades: list.length, net_pnl: Math.round(list.reduce((a, r) => a + r.net_pnl, 0) * 100) / 100,
    mean_r: mean(list.filter(r => r.r !== null).map(r => r.r as number)), win_pct: Math.round((100 * list.filter(r => r.net_pnl > 0).length) / list.length * 10) / 10,
  })).sort((a, b) => a.net_pnl - b.net_pnl)
}

/** The sentence over a step: where it sits in the list, the day, the session, and what you expected against what it was. */
export function stepTitle(row: StrategyTrade, position: number, total: number): string {
  const mode = row.mode === 'sim' ? 'Replay' : row.mode === 'stepwise' ? 'Stepwise' : row.mode === 'paper' ? 'Paper' : 'Real'
  return `Trade ${position + 1} of ${total} of this strategy · ${row.date} · ${mode}${row.practice ? ' (practice)' : ''} · ${row.direction === 'LONG' ? 'long' : 'short'}${row.right ? ` ${row.right}` : ''}`
}

const nameOf = (v: { category: string | null; strategy: string | null }) => (v.strategy ? `${v.category ? `${v.category} · ` : ''}${v.strategy}` : 'no strategy')

/** What the banner says about a trade whose expected and actual strategies differ; empty for a matched trade. */
export function bucketBanner(row: StrategyTrade): string {
  if (row.bucket === 'misjudged') return `You expected this strategy, it was ${nameOf(row.actual)}.`
  if (row.bucket === 'unexpected') return `It was this strategy, you expected ${nameOf(row.expected)}.`
  if (row.bucket === 'unlabelled') return 'Expected or actual is not labelled yet, so this trade says little about the thesis.'
  return ''
}


// ── Which trades count: the filters of Measure and Improve ───────────────────

export const SESSION_TYPE_LABELS: Record<SessionType, string> = { real: 'Real', paper: 'Paper', stepwise: 'Stepwise', sim: 'Replay' }
const SESSION_TYPE_ORDER: readonly SessionType[] = ['real', 'paper', 'stepwise', 'sim']

/** The same filters written one way: empty dates and "all kinds" are nothing, practice runs count unless switched off, kinds in a fixed order. */
export function cleanFilters(value: PlaybookFilters): PlaybookFilters {
  const kinds = SESSION_TYPE_ORDER.filter(t => value.session_types?.includes(t))
  const out: PlaybookFilters = {}
  if (value.created_from) out.created_from = value.created_from
  if (value.created_to) out.created_to = value.created_to
  if (kinds.length && kinds.length < SESSION_TYPE_ORDER.length) out.session_types = kinds
  if (value.include_practice === false) out.include_practice = false
  if (value.side) out.side = value.side
  return out
}

export const filtersEqual = (a: PlaybookFilters, b: PlaybookFilters): boolean => JSON.stringify(cleanFilters(a)) === JSON.stringify(cleanFilters(b))

/** A problem the server would refuse, said before asking it (null when the filters can be applied). */
export function filterProblem(value: PlaybookFilters): string | null {
  if (value.created_from && value.created_to && value.created_from > value.created_to) return 'The start date is after the end date.'
  return null
}

/** One line saying which trades the numbers below are made of ("Showing 12 trades · Real + Paper · sessions run 2026-12-01 to 2026-12-10"). */
export function filterSummary(value: PlaybookFilters, trades: number): string {
  const f = cleanFilters(value)
  const parts = [`Showing ${trades} ${trades === 1 ? 'trade' : 'trades'}`]
  parts.push(f.session_types ? f.session_types.map(t => SESSION_TYPE_LABELS[t]).join(' + ') : 'all session types')
  if (f.created_from && f.created_to) parts.push(`sessions run ${f.created_from} to ${f.created_to}`)
  else if (f.created_from) parts.push(`sessions run from ${f.created_from}`)
  else if (f.created_to) parts.push(`sessions run up to ${f.created_to}`)
  if (f.side) parts.push(f.side === 'buy' ? 'Buy side' : 'Sell side')
  if (f.include_practice === false) parts.push('without practice runs')
  return parts.join(' · ')
}
