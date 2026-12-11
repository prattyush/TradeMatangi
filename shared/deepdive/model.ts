/** Pure Deep Dive logic shared by every host: day marks, tag gaps, navigation and the percentage wording. */
import type { PatternAnnotation } from '../analysis/api'
import type {
  DeepDiveSetup, DeepDiveTag, Dive, DiveSetup, RiskRatio, RiskRatioRow, RiskRatioStats, GroupCell, GroupDay, GroupShare, GroupStats, GroupTag, MarkTime, SetupRef, SetupTimings, Side, StatsAllEntry, StatsBlock, Strength, TagState, TagStat, TagValue,
} from './types'

export const SIDES: Side[] = ['buy', 'sell']
export const MAX_TAG_NAME = 140
/** Fewer marked days than this and a percentage is shown with a warning (the server uses the same number). */
export const FEW_DAYS = 5

export const sideLabel = (side: Side) => (side === 'buy' ? 'Buy' : 'Sell')
/** A Buy setup on the underlying is traded as a CE, a Sell setup as a PE. */
export const strikeLabel = (mode: string) => (mode === 'max_price' ? 'Max Price' : mode === 'otm' ? 'OTM' : mode)
export const optionRight = (side: Side): 'CE' | 'PE' => (side === 'buy' ? 'CE' : 'PE')

/** Plain words for the two sides, for tooltips and hints: a Buy setup is bullish, a Sell setup bearish. */
export const SIDE_MEANING = 'Buy = long / bullish (long equity or index, CE bought, PE sold). Sell = short / bearish (short equity, PE bought, CE sold).'

/**
 * Which side of a deep dive a position belongs to: the direction it profits from. A long equity (or index) position is a Buy
 * setup, a short one a Sell setup. A bought CE is a Buy setup and a bought PE a Sell setup; selling flips both, so a short CE is
 * a Sell setup and a short PE a Buy setup. `action` is the side of the order that opened the position. Null when unknown.
 */
export function setupSideOfTrade(trade: { right?: string | null; action?: string | null }): Side | null {
  const action = (trade.action ?? '').toUpperCase()
  if (action !== 'BUY' && action !== 'SELL') return null
  const long = action === 'BUY'
  const put = (trade.right ?? '').toUpperCase() === 'PE'
  return long !== put ? 'buy' : 'sell'
}

type DayKey = Pick<SetupRef, 'date' | 'symbol' | 'side'> & { setup_no?: number }

/** A setup's number within its day, symbol and side: 1 for the first (and for a row from an older server). */
export const setupNo = (setup: { setup_no?: number }) => setup.setup_no ?? 1

/** The marked day a setup belongs to: its date, symbol and side. The setups of one day share it. */
export const dayId = (setup: Pick<DayKey, 'date' | 'symbol' | 'side'>) => `${setup.date}|${setup.symbol}|${setup.side}`

/** One setup. Setup 1 keeps the id it had before several setups a day (`date|symbol|side`); later ones add `|2`, `|3`. */
export const setupId = (setup: DayKey) => (setupNo(setup) > 1 ? `${dayId(setup)}|${setupNo(setup)}` : dayId(setup))

/** Date ascending, a day's Buy before its Sell, a day's setups in number order: the order the in-depth step walks. */
export function orderSetups<T extends DayKey>(setups: readonly T[]): T[] {
  return [...setups].sort((a, b) =>
    a.date.localeCompare(b.date) || SIDES.indexOf(a.side) - SIDES.indexOf(b.side) || a.symbol.localeCompare(b.symbol) || setupNo(a) - setupNo(b))
}

// ── Calendar marks ───────────────────────────────────────────────────────────

export interface DayMarks { buy: boolean; sell: boolean }

export function dayMarks(setups: readonly DayKey[], date: string, symbol?: string): DayMarks {
  const day = setups.filter(s => s.date === date && (symbol === undefined || s.symbol === symbol))
  return { buy: day.some(s => s.side === 'buy'), sell: day.some(s => s.side === 'sell') }
}

/** How many setups each side has on each date (a day can hold several): the calendar shows a count beyond one. */
export function dayCounts(setups: readonly DayKey[]): Map<string, { buy: number; sell: number }> {
  const counts = new Map<string, { buy: number; sell: number }>()
  for (const setup of setups) {
    const current = counts.get(setup.date) ?? { buy: 0, sell: 0 }
    counts.set(setup.date, { ...current, [setup.side]: current[setup.side] + 1 })
  }
  return counts
}

/** The setups of one day and symbol (any side), in walking order. */
export const setupsOfDay = <T extends DayKey>(setups: readonly T[], day: Pick<DayKey, 'date' | 'symbol'>): T[] =>
  orderSetups(setups.filter(s => s.date === day.date && s.symbol === day.symbol))

/** `B` or `S`; with several setups of that side on the day, `B1`, `B2`: the short name of a setup on the day strip and in lists. */
export function setupTag(setup: DayKey, all: readonly DayKey[]): string {
  const letter = setup.side === 'buy' ? 'B' : 'S'
  const sameSide = all.filter(s => s.date === setup.date && s.symbol === setup.symbol && s.side === setup.side).length
  return sameSide > 1 ? `${letter}${setupNo(setup)}` : letter
}

export function dayMarksByDate(setups: readonly DayKey[]): Map<string, DayMarks> {
  const marks = new Map<string, DayMarks>()
  for (const setup of setups) {
    const current = marks.get(setup.date) ?? { buy: false, sell: false }
    marks.set(setup.date, { ...current, [setup.side]: true })
  }
  return marks
}

/** What un-marking a side would throw away: shown in a confirmation before the day is removed. */
export function removalImpact(setup: Pick<DeepDiveSetup, 'tag_values' | 'annotations' | 'outcome' | 'notes'>) {
  const tagMarks = Object.keys(setup.tag_values).length
  const chartMarks = setup.annotations.length
  const hasOutcome = setup.outcome !== null
  const hasNotes = setup.notes.trim().length > 0
  return { tagMarks, chartMarks, hasOutcome, hasNotes, hasData: tagMarks > 0 || chartMarks > 0 || hasOutcome || hasNotes }
}

// ── Tags: states and gaps ────────────────────────────────────────────────────

export const activeTags = (tags: readonly DeepDiveTag[]) => tags.filter(tag => tag.status === 'active')

export function tagState(setup: Pick<DeepDiveSetup, 'tag_values'>, tagId: string): TagState {
  const value = setup.tag_values[tagId]
  return value === undefined ? 'unmarked' : value ? 'valid' : 'not_valid'
}

/** What the server stores for a state: true valid, false not valid, null back to unmarked. */
export const tagValueOf = (state: TagState): TagValue | null => (state === 'valid' ? true : state === 'not_valid' ? false : null)

/** One tap on a tag chip: the same state again clears it, so a wrong tap is one tap to undo. */
export const toggleTag = (current: TagState, wanted: 'valid' | 'not_valid'): TagState => (current === wanted ? 'unmarked' : wanted)

export function unmarkedTagIds(setup: Pick<DeepDiveSetup, 'tag_values'>, tags: readonly DeepDiveTag[]): string[] {
  return activeTags(tags).filter(tag => !(tag.tag_id in setup.tag_values)).map(tag => tag.tag_id)
}

/** A success whose Risk : Reward has not been chosen: open work, like a tag nobody marked. */
export const needsRiskRatio = (setup: Pick<DeepDiveSetup, 'outcome' | 'risk_ratio'>) => setup.outcome === 'success' && setup.risk_ratio == null

export const isComplete = (setup: Pick<DeepDiveSetup, 'tag_values' | 'outcome' | 'risk_ratio'>, tags: readonly DeepDiveTag[]) =>
  unmarkedTagIds(setup, tags).length === 0 && !needsRiskRatio(setup)

/** The "Mark the rest not valid" shortcut: every unmarked active tag becomes Not valid. */
export function restNotValid(setup: Pick<DeepDiveSetup, 'tag_values'>, tags: readonly DeepDiveTag[]): Record<string, false> {
  return Object.fromEntries(unmarkedTagIds(setup, tags).map(id => [id, false as const]))
}

/** Local copy of a setup after `PUT setup/tag-values`, so the screen updates before the server answers. */
export function applyTagValues<T extends Pick<DeepDiveSetup, 'tag_values'>>(setup: T, values: Record<string, TagValue | null>): T {
  const next = { ...setup.tag_values }
  for (const [tagId, value] of Object.entries(values)) {
    if (value === null) delete next[tagId]
    else next[tagId] = value
  }
  return { ...setup, tag_values: next }
}

export interface Gap { id: string; date: string; symbol: string; side: Side; setup_no: number; missing: number; tagIds: string[]; riskRatio: boolean }

/** The "Needs marking" list: every day with unmarked active tags or a success with no Risk : Reward, in walking order. */
export function gaps(setups: readonly DeepDiveSetup[], tags: readonly DeepDiveTag[]): Gap[] {
  return orderSetups(setups).flatMap(setup => {
    const tagIds = unmarkedTagIds(setup, tags)
    const riskRatio = needsRiskRatio(setup)
    return tagIds.length || riskRatio ? [{ id: setupId(setup), date: setup.date, symbol: setup.symbol, side: setup.side, setup_no: setupNo(setup), missing: tagIds.length, tagIds, riskRatio }] : []
  })
}

/** The successful setups that have no Risk : Reward yet, in day order. */
export const missingRiskRatio = (setups: readonly DeepDiveSetup[]) => orderSetups(setups).filter(needsRiskRatio)

/** How many marked days have not looked at this tag: shown when a tag is added ("leaves 6 earlier days unmarked"). */
export const unmarkedDaysForTag = (setups: readonly DeepDiveSetup[], tagId: string) => setups.filter(s => !(tagId in s.tag_values)).length

export function validateTagName(name: string, tags: readonly DeepDiveTag[], excludeId?: string): string | null {
  const cleaned = name.split(/\s+/).filter(Boolean).join(' ')
  if (!cleaned) return 'Tag name must not be empty'
  if (cleaned.length > MAX_TAG_NAME) return `Tag name must be at most ${MAX_TAG_NAME} characters`
  const folded = cleaned.toLowerCase()
  if (activeTags(tags).some(tag => tag.tag_id !== excludeId && tag.name.toLowerCase() === folded)) return 'An active tag with this name already exists'
  return null
}

/** A setup as `GET /dive` returns it, computed locally after a save so the screen need not reload the dive. */
export function toDiveSetup(setup: DeepDiveSetup, tags: readonly DeepDiveTag[]): DiveSetup {
  const missing = unmarkedTagIds(setup, tags)
  const noRatio = needsRiskRatio(setup)
  return { ...setup, missing, missing_risk_ratio: noRatio, complete: missing.length === 0 && !noRatio }
}

/** The dive with a new list of setups: ordered, with the gap counters recomputed. */
export function withSetups(dive: Dive, setups: readonly DiveSetup[]): Dive {
  const ordered = orderSetups(setups)
  return { ...dive, setups: ordered, incomplete_days: ordered.filter(s => !s.complete).length, unmarked_total: ordered.reduce((sum, s) => sum + s.missing.length, 0), risk_ratio_open: ordered.filter(s => s.missing_risk_ratio).length }
}

/** The dive with a new tag list (a tag added, archived or restored): every day's gaps are worked out again. */
export function withTags(dive: Dive, tags: readonly DeepDiveTag[]): Dive {
  return withSetups({ ...dive, tags: [...tags] }, dive.setups.map(setup => toDiveSetup(setup, tags)))
}

// ── Walking the days ─────────────────────────────────────────────────────────

export const stepIndex = (index: number, delta: number, length: number) => (length <= 0 ? 0 : Math.min(length - 1, Math.max(0, index + delta)))

/** The next day after ``from`` that still has unmarked tags, wrapping to the start; -1 when everything is marked. */
export function nextGapIndex(setups: readonly DeepDiveSetup[], tags: readonly DeepDiveTag[], from: number): number {
  const count = setups.length
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (from + offset) % count
    if (!isComplete(setups[index], tags)) return index
  }
  return -1
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-03-11` as `11 Mar 2026`, without going through a time zone. */
export function formatDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return MONTHS[month - 1] ? `${day} ${MONTHS[month - 1]} ${year}` : date
}

/** `3 / 12 · 11 Mar 2026 · BUY`; with `omitYear` the year of that value is left out (`11 Mar`), to keep the header row short. */
export const positionLabel = (index: number, setups: readonly DayKey[], omitYear?: number) => {
  if (!setups.length) return 'No days marked'
  const day = formatDay(setups[index].date)
  const no = setupNo(setups[index])
  return `${index + 1} / ${setups.length} · ${omitYear !== undefined && day.endsWith(` ${omitYear}`) ? day.slice(0, -5) : day} · ${setups[index].side.toUpperCase()}${no > 1 ? ` #${no}` : ''}`
}

// ── The View: read-only browsing of the marked setups, with filters ─────────

export type ViewOutcome = 'all' | 'success' | Strength | 'average_poor' | 'failed' | 'open'
export type ViewTagValue = TagState

export interface ViewFilters {
  side: Side | 'all'
  /** A symbol, or `all`. */
  symbol: string
  outcome: ViewOutcome
  /** A tag and the value it must have on a setup (valid, not valid or not marked); `null` for no tag filter. */
  tagId: string | null
  tagValue: ViewTagValue
}

export const NO_VIEW_FILTERS: ViewFilters = { side: 'all', symbol: 'all', outcome: 'all', tagId: null, tagValue: 'valid' }

export const VIEW_OUTCOMES: ReadonlyArray<{ value: ViewOutcome; label: string }> = [
  { value: 'all', label: 'Any outcome' }, { value: 'success', label: 'Success (any grade)' }, { value: 'ideal', label: 'Ideal' },
  { value: 'average', label: 'Average' }, { value: 'poor', label: 'Poor' }, { value: 'average_poor', label: 'Average or poor' }, { value: 'failed', label: 'Failed' }, { value: 'open', label: 'No outcome marked' },
]

export const viewFiltersActive = (filters: ViewFilters) =>
  filters.side !== 'all' || filters.symbol !== 'all' || filters.outcome !== 'all' || filters.tagId !== null

export function matchesOutcome(setup: Pick<DeepDiveSetup, 'outcome' | 'strength'>, outcome: ViewOutcome): boolean {
  if (outcome === 'all') return true
  if (outcome === 'failed') return setup.outcome === 'failed'
  if (outcome === 'open') return !setup.outcome
  if (outcome === 'success') return setup.outcome === 'success'
  if (outcome === 'average_poor') return setup.outcome === 'success' && (setup.strength === 'average' || setup.strength === 'poor')
  return setup.outcome === 'success' && setup.strength === outcome
}

/** The setups that pass every filter, in the order given. The tag filter looks at that one tag's value on each setup. */
export function filterSetups<T extends DeepDiveSetup>(setups: readonly T[], filters: ViewFilters): T[] {
  return setups.filter(setup =>
    (filters.side === 'all' || setup.side === filters.side)
    && (filters.symbol === 'all' || setup.symbol === filters.symbol)
    && matchesOutcome(setup, filters.outcome)
    && (filters.tagId === null || tagState(setup, filters.tagId) === filters.tagValue))
}

/** The symbols the setups use, sorted, for the symbol filter. */
export const viewSymbols = (setups: readonly Pick<DeepDiveSetup, 'symbol'>[]): string[] => [...new Set(setups.map(s => s.symbol))].sort()

/** Where the setup being looked at lands after the list changes: the same setup if it is still there, else the nearest one. */
export function keepPosition<T extends DayKey>(previous: T | null, next: readonly T[], oldIndex: number): number {
  if (!next.length) return 0
  const same = previous ? next.findIndex(s => setupId(s) === setupId(previous)) : -1
  return same >= 0 ? same : Math.min(oldIndex, next.length - 1)
}

// ── Percentages ──────────────────────────────────────────────────────────────

export const formatPct = (pct: number | null) => (pct === null ? '—' : `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`)
export const nLabel = (marked: number) => `n=${marked}`

/** `Double top: 70% (n=14)` */
export const tagLine = (stat: TagStat) => `${stat.name}: ${formatPct(stat.pct)} (${nLabel(stat.marked)})`

/** Why a percentage should not be trusted yet, or null when the sample is big enough. */
export function thinNote(marked: number): string | null {
  if (marked === 0) return 'Not marked on any day yet'
  return marked < FEW_DAYS ? `Only ${marked} ${marked === 1 ? 'day' : 'days'} marked` : null
}

/**
 * One decimal, ties to even like the server's Python `round(x, 1)`, so a percentage reads the same here and in a label form
 * (6.25 is 6.2 on both, not 6.3).
 */
export function roundTenth(value: number): number {
  const scaled = value * 10
  const floor = Math.floor(scaled)
  const tie = Math.abs(scaled - floor - 0.5) < 1e-9
  return (tie ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled)) / 10
}

/**
 * Frequency percentages of a dive from its days, the same arithmetic as the server's `compute_stats`: a tag's percentage is
 * valid / the days where THAT tag was marked, an archived tag is left out, the success rate is over days with an outcome.
 */
export function computeStats(setups: readonly DeepDiveSetup[], tags: readonly DeepDiveTag[], side: Side | null = null): StatsBlock {
  const days = setups.filter(setup => side === null || setup.side === side)
  const rows: TagStat[] = activeTags(tags).map(tag => {
    const marks = days.filter(day => tag.tag_id in day.tag_values).map(day => day.tag_values[tag.tag_id])
    const valid = marks.filter(Boolean).length
    return {
      tag_id: tag.tag_id, name: tag.name, valid, not_valid: marks.length - valid, marked: marks.length,
      pct: marks.length ? roundTenth((100 * valid) / marks.length) : null, few_days: marks.length < FEW_DAYS,
    }
  })
  const withOutcome = days.filter(day => day.outcome)
  const successes = withOutcome.filter(day => day.outcome === 'success')
  const success = successes.length
  const graded = { ideal: 0, average: 0, poor: 0 }
  for (const day of successes) if (day.strength) graded[day.strength] += 1
  return {
    // A marked day is a date, symbol and side; a day can hold several setups, and every tag's n counts setups.
    days: new Set(days.map(dayId)).size, setups: days.length,
    buy_days: new Set(days.filter(d => d.side === 'buy').map(dayId)).size, sell_days: new Set(days.filter(d => d.side === 'sell').map(dayId)).size,
    tags: rows, success, failed: withOutcome.length - success, with_outcome: withOutcome.length,
    success_pct: withOutcome.length ? roundTenth((100 * success) / withOutcome.length) : null, outcome_few_days: withOutcome.length < FEW_DAYS,
    strength: { ...graded, ungraded: success - graded.ideal - graded.average - graded.poor },
    risk_ratio: computeRiskRatio(days),
  }
}

// ── Risk : Reward ────────────────────────────────────────────────────────────

/** 1:0.25 to 1:2.5 in steps of 0.25 (the server accepts exactly these). */
export const RISK_RATIOS: readonly RiskRatio[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5]
const RISK_QUARTERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

/** `1 : 0.5` */
export const riskRatioLabel = (ratio: RiskRatio) => `1 : ${ratio}`

/** The ratio chosen on a setup: only a success has one (a failure has none). */
export const setupRiskRatio = (setup: Pick<DeepDiveSetup, 'outcome' | 'risk_ratio'>): RiskRatio | null =>
  setup.outcome === 'success' ? setup.risk_ratio ?? null : null

/** n / d rounded to an integer, ties to even and symmetric about zero (the server's `_half_even`). */
function halfEven(numerator: number, denominator: number): number {
  const sign = numerator < 0 ? -1 : 1
  const abs = Math.abs(numerator)
  let quotient = Math.floor(abs / denominator)
  const remainder = abs - quotient * denominator
  if (2 * remainder > denominator || (2 * remainder === denominator && quotient % 2 === 1)) quotient += 1
  return sign * quotient
}

/**
 * The Risk : Reward aggregates of the given setups: the same arithmetic as the server's `risk_ratio_stats` (quarter units, two
 * decimals ties to even), so a block read from the server and one worked out here are equal. Failures are counted beside the
 * ratios, not averaged in.
 */
export function computeRiskRatio(days: readonly Pick<DeepDiveSetup, 'outcome' | 'risk_ratio'>[]): RiskRatioStats {
  const successes = days.filter(day => day.outcome === 'success')
  const chosen = successes.filter(day => day.risk_ratio != null).map(day => Math.round(day.risk_ratio! * 4)).sort((a, b) => a - b)
  const failed = days.filter(day => day.outcome === 'failed').length
  const n = chosen.length
  const hundredths = (numerator: number, denominator: number) => halfEven(numerator, denominator) / 100
  const sum = chosen.reduce((total, item) => total + item, 0)
  const counts = new Map(RISK_QUARTERS.map(q => [q, chosen.filter(value => value === q).length]))
  const pct = (count: number) => (n ? roundTenth((100 * count) / n) : null)
  let top: number | null = null
  if (n) for (const q of RISK_QUARTERS) if (top === null || counts.get(q)! >= counts.get(top)!) top = q  // ties: the larger value
  const decided = n + failed
  const distribution: RiskRatioRow[] = RISK_QUARTERS.map(q => ({
    value: q / 4, count: counts.get(q)!, pct: pct(counts.get(q)!),
    at_least_pct: pct(RISK_QUARTERS.filter(k => k >= q).reduce((total, k) => total + counts.get(k)!, 0)),
  }))
  return {
    n, failed, missing: successes.length - n, few_days: n < FEW_DAYS,
    median: n ? hundredths(25 * (chosen[Math.floor((n - 1) / 2)] + chosen[Math.floor(n / 2)]), 2) : null,
    mean: n ? hundredths(25 * sum, n) : null,
    mode: top === null ? null : top / 4, mode_pct: top === null ? null : pct(counts.get(top)!),
    highest: n ? chosen[n - 1] / 4 : null, lowest: n ? chosen[0] / 4 : null,
    expected_r: decided ? hundredths(25 * sum - 100 * failed, decided) : null,
    break_even: n ? hundredths(100 * failed, n) : null,
    distribution,
  }
}

const rr = (value: number | null) => (value === null ? '—' : riskRatioLabel(value))

/** "Median 1 : 1.25 · most common 1 : 1.5 (50%) · highest 1 : 1.5 · lowest 1 : 0.5 · expected 0.42R (n=4, 1 not marked yet)" or '' when no success has a ratio. */
export function riskRatioLine(block: { risk_ratio?: RiskRatioStats }): string {
  const stats = block.risk_ratio
  if (!stats || !stats.n) return ''
  const parts = [`Median ${rr(stats.median)}`, `most common ${rr(stats.mode)} (${formatPct(stats.mode_pct)})`, `highest ${rr(stats.highest)}`, `lowest ${rr(stats.lowest)}`]
  if (stats.expected_r !== null) parts.push(`expected ${stats.expected_r}R`)
  return `${parts.join(' · ')} (n=${stats.n}${stats.missing ? `, ${stats.missing} not marked yet` : ''})`
}

const share = (n: number, of: number): GroupShare => ({ n, of, pct: of ? roundTenth((100 * n) / of) : null, few_days: of < FEW_DAYS })

export const GROUP_CELLS: readonly GroupCell[] = ['both', 'a_only', 'b_only', 'neither']

/**
 * Two tags together (the Group view). Only days where BOTH tags are marked count; the rest are `not_counted`. Per counted day
 * the tags fall in one of four cells (A valid and B valid = AND true; A only; B only; neither), and the conditional rates read
 * "of the days A was valid, B was valid on n" and "of the days A was not valid, B was valid on n" (and B to A). Percentages
 * use the same one-decimal rounding as `computeStats`. `side` null counts both sides.
 */
export function computeGroupStats<D extends GroupDay>(days: readonly D[], a: GroupTag, b: GroupTag, side: Side | null = null): GroupStats<D> {
  const inSide = days.filter(day => side === null || day.side === side)
  const cells: Record<GroupCell, D[]> = { both: [], a_only: [], b_only: [], neither: [] }
  let counted = 0
  for (const day of inSide) {
    if (!(a.tag_id in day.tag_values) || !(b.tag_id in day.tag_values)) continue
    counted += 1
    const va = day.tag_values[a.tag_id], vb = day.tag_values[b.tag_id]
    cells[va ? (vb ? 'both' : 'a_only') : (vb ? 'b_only' : 'neither')].push(day)
  }
  const aValid = cells.both.length + cells.a_only.length
  const bValid = cells.both.length + cells.b_only.length
  return {
    a, b, counted, not_counted: inSide.length - counted, cells,
    counts: { both: share(cells.both.length, counted), a_only: share(cells.a_only.length, counted), b_only: share(cells.b_only.length, counted), neither: share(cells.neither.length, counted) },
    b_given_a: share(cells.both.length, aValid),
    b_given_not_a: share(cells.b_only.length, counted - aValid),
    a_given_b: share(cells.both.length, bValid),
  }
}

/** The plain sentence for a cell, with the tag names. */
export function groupCellLabel(cell: GroupCell, a: string, b: string): string {
  return cell === 'both' ? `${a} and ${b} (both valid)` : cell === 'a_only' ? `${a} valid, ${b} not valid` : cell === 'b_only' ? `${a} not valid, ${b} valid` : `Neither ${a} nor ${b} (both not valid)`
}

/** `70% (7 of 10)` with the thin-sample note left to the caller. */
export const shareLine = (value: GroupShare) => value.of ? `${formatPct(value.pct)} (${value.n} of ${value.of})` : 'No days'

/** One dot per active tag for a day's row: its name and state, in tag order. */
export const tagDots = (setup: Pick<DeepDiveSetup, 'tag_values'>, tags: readonly DeepDiveTag[]) =>
  activeTags(tags).map(tag => ({ tag_id: tag.tag_id, name: tag.name, state: tagState(setup, tag.tag_id) }))

/** Tags with the most frequent first; tags nobody has marked sink to the bottom. */
export function sortTagStats(rows: readonly TagStat[]): TagStat[] {
  return [...rows].sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.marked - a.marked || a.name.localeCompare(b.name))
}

export const successLine = (block: Pick<StatsBlock, 'success' | 'with_outcome' | 'success_pct'>) =>
  block.with_outcome ? `Success ${block.success} of ${block.with_outcome} (${formatPct(block.success_pct)})` : 'No outcome marked yet'

export const STRENGTHS: readonly Strength[] = ['ideal', 'average', 'poor']
export const strengthLabel = (strength: Strength) => strength[0].toUpperCase() + strength.slice(1)

/** "Ideal 3 · Average 2 · Poor 1" of the successful days, plus "not graded 1" for successes with no grade; empty when there are none. */
export function strengthLine(block: Pick<StatsBlock, 'strength'>): string {
  const counts = block.strength
  if (!counts || counts.ideal + counts.average + counts.poor + counts.ungraded === 0) return ''
  const parts = STRENGTHS.map(grade => `${strengthLabel(grade)} ${counts[grade]}`)
  if (counts.ungraded) parts.push(`not graded ${counts.ungraded}`)
  return parts.join(' · ')
}

/** What a day's outcome reads as: Ideal / Average / Poor for a graded success, Success for an ungraded one, Failed, or null. */
export const outcomeText = (day: Pick<DeepDiveSetup, 'outcome' | 'strength'>): string | null =>
  day.outcome === 'failed' ? 'Failed' : day.outcome === 'success' ? (day.strength ? strengthLabel(day.strength) : 'Success') : null

const clockOf = (epoch: number) => {
  const seconds = ((Math.floor(epoch) % 86400) + 86400) % 86400
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}`
}

/**
 * A day's entry and exit times read from its chart marks (nothing extra is stored); the same rule as the server's
 * `entry_exit_times`: the earliest Entry and the latest Exit, the underlying's marks first, the option's when the
 * underlying has none of that kind. A mark's time is the start of its candle, in IST.
 */
export function setupTimings(annotations: ReadonlyArray<Pick<PatternAnnotation, 'time' | 'price' | 'type' | 'instrument'>>): SetupTimings {
  const marks = annotations
    .filter(a => (a.type === 'entry' || a.type === 'exit') && typeof a.time === 'number')
    .map(a => ({ type: a.type as 'entry' | 'exit', instrument: a.instrument || 'underlying', time: a.time, clock: clockOf(a.time), price: a.price ?? null }))
    .sort((a, b) => a.time - b.time || Number(b.type === 'entry') - Number(a.type === 'entry'))
  const pick = (kind: 'entry' | 'exit', latest: boolean): MarkTime | null => {
    const ofKind = marks.filter(m => m.type === kind)
    const preferred = ofKind.filter(m => m.instrument === 'underlying')
    const chosen = preferred.length ? preferred : ofKind
    if (!chosen.length) return null
    const { time, clock, price, instrument } = latest ? chosen[chosen.length - 1] : chosen[0]
    return { time, clock, price, instrument }
  }
  return { entry: pick('entry', false), exit: pick('exit', true), marks }
}

export const blockFor = (entry: StatsAllEntry, side: Side | 'all'): StatsBlock => entry[side]

/** The side a label form opens on: the position's direction (see `setupSideOfTrade`), or All when it cannot be told. */
export const defaultSideForTrade = (trade: { right?: string | null; action?: string | null }): Side | 'all' => setupSideOfTrade(trade) ?? 'all'

/** The stats of one strategy for a label form, or null when the strategy has no marked days. */
export function findStats(entries: readonly StatsAllEntry[], category: string, strategy: string): StatsAllEntry | null {
  return entries.find(entry => entry.category === category && entry.strategy === strategy && entry.all.days > 0) ?? null
}
