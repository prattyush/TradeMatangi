/** Pure helpers of the Analysis Summary: the request query, wording, ordering, the deck's stepping and the daily chart's geometry. */
import { scoreBand, scoreModeName } from '../dayScore/model'
import type { PerformanceFilters } from '../performance'
import type { SummaryDay, SummaryNote, SummaryTrade } from './types'

/** The Stats filters the Summary understands (the route's `performance.filters`); anything else is left out. */
export const SUMMARY_FILTERS = ['start_date', 'end_date', 'created_from', 'created_to', 'session_type', 'client', 'symbol', 'instrument_type', 'direction'] as const

/** `?a=b&…` of the filled filters, or an empty string (empty values would be refused by the route). */
export function summaryQuery(filters: PerformanceFilters): string {
  const params = new URLSearchParams()
  for (const key of SUMMARY_FILTERS) if (filters[key]) params.set(key, filters[key])
  const text = params.toString()
  return text ? `?${text}` : ''
}

export const money = (value: number | null | undefined) => (value == null ? '—' : `${value < 0 ? '−' : ''}₹${Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`)
export const percent = (value: number | null | undefined, digits = 2) => (value == null ? '—' : `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}%`)
export const tone = (value: number | null | undefined): 'pos' | 'neg' | 'flat' => (value == null || Math.abs(value) < 0.005 ? 'flat' : value > 0 ? 'pos' : 'neg')

export const longDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
export const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
/** HH:MM of an epoch-second market wall clock (the data carries IST as UTC). */
export const clock = (seconds: number | null | undefined) => (seconds == null ? '' : new Date(seconds * 1000).toISOString().slice(11, 16))
export const modeName = (mode: string | null | undefined) => (mode === 'sim' ? 'Replay' : mode === 'stepwise' ? 'Stepwise' : mode === 'paper' ? 'Paper' : mode === 'real' ? 'Real' : mode ?? '')

/** "NIFTY 24500 CE · Long" */
export function tradeName(trade: SummaryTrade): string {
  const contract = [trade.symbol, trade.strike, trade.right].filter(part => part != null && part !== '').join(' ')
  return `${contract}${trade.direction ? ` · ${trade.direction === 'LONG' ? 'Long' : 'Short'}` : ''}`
}

/** The day's net P&L in rupees and as a percent of capital (the sum of its trades' percents). */
export const dayPnl = (day: SummaryDay) => ({ money: day.totals.net_pnl, pct: day.totals.pnl_pct })

/** The note parts that were written, in the order they are shown (the context first: it is what makes the day understood). */
export function noteParts(note: SummaryNote | null | undefined): Array<{ key: string; title: string; text: string }> {
  if (!note) return []
  const parts: Array<[string, string, string]> = [['context', 'Context', note.context], ['went_well', 'What went well', note.went_well], ['to_improve', 'To improve', note.to_improve], ['specific_points', 'Specific points', note.specific_points]]
  return parts.filter(([, , text]) => (text ?? '').trim()).map(([key, title, text]) => ({ key, title, text: text.trim() }))
}

/** "Replay 64, Paper 82": the day's stored scores in words (for hovers and labels). */
export const scoreWords = (day: Pick<SummaryDay, 'scores'>): string => day.scores.map(row => `${scoreModeName(row.mode)} ${row.score}`).join(', ')

/** The colour of a day on the deck's strip: its score band when it has a score, otherwise the sign of its P&L. */
export function stripTone(day: SummaryDay): 'good' | 'fair' | 'poor' | 'pos' | 'neg' | 'flat' {
  if (day.scores.length) return scoreBand(Math.round(day.scores.reduce((sum, row) => sum + row.score, 0) / day.scores.length))
  return tone(day.totals.net_pnl)
}

/** The cards oldest date first: the order a deck is gone through. The server sends them newest first, and within a date Real, Paper, Stepwise, Replay: that order is kept. */
export const chronological = <D extends SummaryDay>(days: readonly D[]): D[] => [...days].map((day, order) => ({ day, order })).sort((a, b) => a.day.date.localeCompare(b.day.date) || a.order - b.order).map(({ day }) => day)

/** The index a key press moves a deck to (`null` when the key means something else); never leaves the deck. */
export function deckStep(key: string, index: number, length: number): number | null {
  if (!length) return null
  const to = key === 'ArrowLeft' ? index - 1 : key === 'ArrowRight' ? index + 1 : key === 'Home' ? 0 : key === 'End' ? length - 1 : null
  return to === null ? null : Math.max(0, Math.min(length - 1, to))
}

/**
 * The symbol whose chart a day shows: the wanted one when the day has it, otherwise the first in alphabetical order (the order of the
 * day chart's tabs), so the daily chart and the day chart always agree.
 */
export function chartSymbol(day: SummaryDay, wanted?: string): string {
  const names = [...new Set(day.symbols.map(symbol => symbol.symbol))].sort((a, b) => a.localeCompare(b))
  return wanted && names.includes(wanted) ? wanted : names[0] ?? ''
}

/** What the headline over a list of days says. */
export function totalsOf(days: readonly SummaryDay[]) {
  // A date can have several cards (a session type and symbol each): a day counts once, by what all its cards made.
  const byDate = new Map<string, number>()
  for (const day of days) byDate.set(day.date, (byDate.get(day.date) ?? 0) + day.totals.net_pnl)
  const nets = [...byDate.values()]
  return { days: byDate.size, cards: days.length, trades: days.reduce((sum, day) => sum + day.totals.trades, 0), net_pnl: days.reduce((sum, day) => sum + day.totals.net_pnl, 0),
    winning_days: nets.filter(net => net > 0.005).length, losing_days: nets.filter(net => net < -0.005).length }
}

