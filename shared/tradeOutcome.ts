/**
 * The word for one closed trade when the P&L display mode is Milestones: the sign of THAT trade, never an amount and never
 * the day level (Phase 28 Sprint 19). Colours follow the other P&L texts: green, red, grey.
 */
export type TradeOutcomeTone = 'win' | 'loss' | 'neutral'

export interface TradeOutcome {
  text: 'Profit' | 'Loss' | 'Flat'
  tone: TradeOutcomeTone
}

export function tradeOutcome(pnl: number): TradeOutcome {
  if (!Number.isFinite(pnl) || pnl === 0) return { text: 'Flat', tone: 'neutral' }
  return pnl > 0 ? { text: 'Profit', tone: 'win' } : { text: 'Loss', tone: 'loss' }
}

/** The colours the website uses for a P&L text. */
export const TRADE_OUTCOME_COLORS: Record<TradeOutcomeTone, string> = { win: '#26a641', loss: '#f85149', neutral: '#8b949e' }
