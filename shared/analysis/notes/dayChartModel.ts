import type { AnalysisTrade, SessionSummary } from '../api'

/** One Analysis card: a date's sessions of this symbol, session type and instrument type (what `groupSessions` groups by). */
export interface CardScope { symbol: string; sessionType: string; instrumentType: string }

/**
 * The sessions of a date a chart is drawn for: the user's own intraday ones with trades (no shared, swing or practice run). With `only`
 * (a card's Notes chart) just that symbol, session type and instrument type: a Real NIFTY card must not draw the Real SENSEX or the Paper
 * NIFTY trades of the same date. A missing session type counts as Replay (`sim`) and a missing instrument type as equity, as everywhere else.
 */
export function daySessions(sessions: readonly SessionSummary[], only?: CardScope): SessionSummary[] {
  return sessions.filter(session => !session.shared && !session.practice && session.trading_style !== 'swing' && session.trade_count > 0
    && (!only || (session.symbol === only.symbol && (session.session_type ?? 'sim') === (only.sessionType || 'sim') && (session.instrument_type ?? 'equity') === (only.instrumentType || 'equity'))))
}

/** The distinct symbols of those sessions, in alphabetical order (the tabs of the day chart). */
export function daySymbols(sessions: readonly SessionSummary[]): string[] {
  return [...new Set(sessions.map(session => session.symbol))].sort((a, b) => a.localeCompare(b))
}

/** Every symbol's trades from all its sessions of the day (replay, paper and real together), oldest first. `trades[i]` belong to `sessions[i]`. */
export function tradesBySymbol(sessions: readonly SessionSummary[], trades: ReadonlyArray<readonly AnalysisTrade[]>): Map<string, AnalysisTrade[]> {
  const bySymbol = new Map<string, AnalysisTrade[]>()
  sessions.forEach((session, index) => {
    const list = bySymbol.get(session.symbol) ?? []
    list.push(...(trades[index] ?? []))
    bySymbol.set(session.symbol, list)
  })
  for (const list of bySymbol.values()) list.sort((a, b) => a.timestamp - b.timestamp)
  return bySymbol
}
