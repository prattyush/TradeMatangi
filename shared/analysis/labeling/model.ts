import type { AnalysisTrade, RoundTrip, TradeLabel } from '../api'

/** A round trip tagged with the session it belongs to (Label Trades can span several sessions). */
export type LabeledRoundTrip = RoundTrip & { session_id: string }
export type LabelView = 'one_by_one' | 'all'

export const labelKey = (sessionId: string, index: number) => `${sessionId}#${index}`
export const tripKey = (rt: Pick<LabeledRoundTrip, 'session_id' | 'index'>) => labelKey(rt.session_id, rt.index)

export function blankLabel(sessionId: string, index: number): TradeLabel {
  return { session_id: sessionId, round_trip_index: index, expected_category: '', expected_strategy: '', actual_category: '', actual_strategy: '', entry_tag: '', exit_tag: '' }
}

/** The values stored for a label: unset actual pattern follows the expected one, unset tags mean "as per pattern". */
export function finalizeLabel(label: TradeLabel): TradeLabel {
  return {
    ...label,
    actual_category: label.actual_category || label.expected_category,
    actual_strategy: label.actual_strategy || label.expected_strategy,
    entry_tag: label.entry_tag || 'AS_PER_PATTERN',
    exit_tag: label.exit_tag || 'AS_PER_PATTERN',
  }
}

/** True when the user has chosen at least one pattern value (tags alone default and do not count). */
export function isLabeled(label: TradeLabel | undefined): boolean {
  return Boolean(label && (label.expected_category || label.expected_strategy || label.actual_category || label.actual_strategy))
}

/** True when expected AND actual category and strategy are all filled in: the day's "done" test for Label Trades. */
export function isFullyLabeled(label: TradeLabel | undefined): boolean {
  return Boolean(label && label.expected_category && label.expected_strategy && label.actual_category && label.actual_strategy)
}

/** How many of these round trips are fully labelled (Label Trades shows it beside "Trade 1 of 5"). */
export function labelProgress(trips: Array<Pick<LabeledRoundTrip, 'session_id' | 'index'>>, labels: Map<string, TradeLabel>): { done: number; total: number } {
  return { done: trips.filter(trip => isFullyLabeled(labels.get(tripKey(trip)))).length, total: trips.length }
}

const identities = (trade: Pick<AnalysisTrade, 'trade_id' | 'execution_id' | 'stored_trade_id'>) =>
  [trade.trade_id, trade.execution_id, trade.stored_trade_id].filter((id): id is string => Boolean(id))

/** The executions of one round trip, matched by trade/execution identity within the same session. */
export function tradesForRoundTrip(rt: LabeledRoundTrip, trades: AnalysisTrade[]): AnalysisTrade[] {
  const ids = new Set<string>()
  for (const leg of [...rt.entry_trades, ...rt.exit_trades]) {
    if (leg.trade_id) ids.add(leg.trade_id)
    if (leg.execution_id) ids.add(leg.execution_id)
  }
  return trades.filter(trade => trade.session_id === rt.session_id && identities(trade).some(id => ids.has(id)))
}

/**
 * Chart marker text: the round trips an execution belongs to, e.g. "#3 BUY" or "#2/#3 SELL" (a reversal). On an option
 * chart (`withSide` false) the marker colour already says buy or sell, so only the numbers are kept: "#3", "#2/#3".
 */
export function roundTripMarkerText(roundTrips: LabeledRoundTrip[], trade: AnalysisTrade, withSide = true): string {
  const trips = roundTrips.filter(rt => rt.session_id === trade.session_id && tradesForRoundTrip(rt, [trade]).length > 0)
  const numbers = trips.map(rt => `#${rt.index}`).join('/')
  if (!withSide) return numbers
  return trips.length ? `${numbers} ${trade.side}` : trade.side
}

/** "EQ", "CE 24500" … from the round trip's own legs. */
export function contractName(rt: Pick<RoundTrip, 'right' | 'entry_trades' | 'exit_trades'>): string {
  if (!rt.right) return 'EQ'
  const strike = [...rt.entry_trades, ...rt.exit_trades].find(leg => leg.strike != null)?.strike
  return strike != null ? `${rt.right} ${strike}` : rt.right
}

/** Round trip order for navigation: session order as given, then by round-trip index. */
export function orderRoundTrips(trips: LabeledRoundTrip[], sessionOrder: string[]): LabeledRoundTrip[] {
  const rank = new Map(sessionOrder.map((id, position) => [id, position]))
  return [...trips].sort((a, b) => (rank.get(a.session_id) ?? 0) - (rank.get(b.session_id) ?? 0) || a.index - b.index)
}

/** When a round trip was first entered: its earliest entry fill (or, with none, its earliest exit). */
export function firstEntryTime(trip: Pick<LabeledRoundTrip, 'entry_trades' | 'exit_trades'>): number {
  const legs = trip.entry_trades.length ? trip.entry_trades : trip.exit_trades
  const times = legs.map(leg => leg.timestamp).filter(Number.isFinite)
  return times.length ? Math.min(...times) : Number.POSITIVE_INFINITY
}

/**
 * The round trips to step through: all of them, or only those with these indexes (the Playbook shows the trades of one strategy, not
 * the whole day). Never empty when there are trips, so an index list that matches nothing shows the day instead of a blank screen.
 */
export function pickRoundTrips(trips: LabeledRoundTrip[], only?: readonly number[]): LabeledRoundTrip[] {
  if (!only?.length) return trips
  const kept = trips.filter(trip => only.includes(trip.index))
  return kept.length ? kept : trips
}

/** The executions of these round trips (what "All markers" may show when only some trades of the day are being viewed). */
export function tradesOfRoundTrips(trips: LabeledRoundTrip[], trades: AnalysisTrade[]): AnalysisTrade[] {
  const own = new Set<AnalysisTrade>()
  for (const trip of trips) for (const trade of tradesForRoundTrip(trip, trades)) own.add(trade)
  return trades.filter(trade => own.has(trade))
}

/**
 * Time order for walking through trades: by first entry, so overlapping trades come one after the other in the order they
 * were opened (the round trip number only breaks a tie). Label Trades keeps `orderRoundTrips` (its numbering).
 */
export function orderRoundTripsByEntry(trips: LabeledRoundTrip[], sessionOrder: string[]): LabeledRoundTrip[] {
  const rank = new Map(sessionOrder.map((id, position) => [id, position]))
  return [...trips].sort((a, b) => firstEntryTime(a) - firstEntryTime(b) || (rank.get(a.session_id) ?? 0) - (rank.get(b.session_id) ?? 0) || a.index - b.index)
}

/** Candle clock time (the backend stores IST wall-clock values as UTC epoch seconds). */
export function fmtHHMM(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('en-IN', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })
}

export const money = (value: number) => `${value >= 0 ? '+' : '-'}₹${Math.abs(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export type PnlDisplayMode = 'currency' | 'percent'
export const percentText = (value: number) => `${value >= 0 ? '+' : '-'}${Math.abs(value).toFixed(2)}%`

/** The round trip's P&L as the user prefers it: % of capital in percent mode (money when the % is unknown), else money. */
export function pnlText(rt: Pick<RoundTrip, 'pnl' | 'pnl_pct'>, mode: PnlDisplayMode | undefined): string {
  return mode === 'percent' && rt.pnl_pct != null ? percentText(rt.pnl_pct) : money(rt.pnl)
}
/** The other representation, for a tooltip. */
export function pnlTitle(rt: Pick<RoundTrip, 'pnl' | 'pnl_pct'>): string {
  return rt.pnl_pct != null ? `${money(rt.pnl)} · ${percentText(rt.pnl_pct)} of capital` : money(rt.pnl)
}
/** Most capital the trade had in use at one time, e.g. "Peak 3.00%"; null when unknown. */
export const peakCapitalText = (rt: Pick<RoundTrip, 'max_capital_pct'>): string | null =>
  rt.max_capital_pct != null ? `Peak ${rt.max_capital_pct.toFixed(2)}% of capital` : null

export const legsText = (legs: LabeledRoundTrip['entry_trades'], letter: 'B' | 'S') =>
  legs.map(leg => `${letter} ${leg.quantity}@${leg.price.toFixed(2)} ${fmtHHMM(leg.timestamp)}`).join(', ')
