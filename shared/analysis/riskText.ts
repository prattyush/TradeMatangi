import type { RiskBlock, RiskFlag } from './performance'

/** How a round trip's Risk : Reward (backend `risk` block, Phase 28) reads on a label card, a Walkthrough or a trade row. */
export interface RiskChip {
  key: string
  text: string
  title: string
  tone: 'up' | 'down' | 'warn' | 'muted'
}

export const rr = (value: number | null | undefined): string => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}R`)
const pts = (value: number | null | undefined): string => (value == null ? '—' : value.toFixed(2))

export const FLAG_CHIPS: Record<RiskFlag, { text: string; title: string }> = {
  small_win_big_risk: { text: 'Small win, big risk', title: 'The average exit paid under 0.5R for the risk taken.' },
  widened: { text: 'Stop widened', title: 'The stop was moved further from the entry after it was set.' },
  averaged_early_exit: { text: 'Added, small exit', title: 'Several entries, then a small exit.' },
  beyond_stop: { text: 'Beyond stop', title: 'The loss was bigger than the stop that was set.' },
}

const NO_STOP: Record<string, string> = {
  no_stop_recorded: 'No stop was recorded for this trade (use Use as SL, or add a stop right after entering).',
  stop_not_on_loss_side: 'The first stop was already at or past the entry price.',
}

/** The chips of one trade; empty when the server sent no risk block (an older server). */
export function riskChips(risk: RiskBlock | null | undefined): RiskChip[] {
  if (!risk) return []
  if (!risk.has_stop) {
    return [{ key: 'none', text: 'No stop recorded', title: NO_STOP[risk.reason ?? ''] ?? 'No first stop is known for this trade.', tone: 'muted' }]
  }
  const chips: RiskChip[] = [
    { key: 'risk', text: `Risk ${pts(risk.risk_pts)} pts`, title: `First stop ${pts(risk.first_sl)} against a first entry of ${pts(risk.first_entry_price)}. 1R = ${pts(risk.risk_pts)} points.`, tone: 'muted' },
  ]
  if (risk.rr_avg != null) {
    chips.push({ key: 'avg', text: `Avg exit ${rr(risk.rr_avg)}`, title: 'The average exit price against the first stop, in R.', tone: risk.rr_avg >= 0 ? 'up' : 'down' })
  }
  if (risk.rr_best != null && risk.rr_best !== risk.rr_avg) {
    chips.push({ key: 'best', text: `Best ${rr(risk.rr_best)}`, title: 'The best single exit, in R.', tone: risk.rr_best >= 0 ? 'up' : 'down' })
  }
  if (risk.rr_worst_profit != null && risk.rr_worst_profit !== risk.rr_best) {
    chips.push({ key: 'worst', text: `Worst win ${rr(risk.rr_worst_profit)}`, title: 'The smallest profitable exit, in R.', tone: 'up' })
  }
  if (risk.realized_r != null) {
    chips.push({ key: 'real', text: `Realized ${rr(risk.realized_r)}`, title: 'Net P&L over the risk of the first entry: extra size or averaging changes it.', tone: risk.realized_r >= 0 ? 'up' : 'down' })
  }
  if ((risk.widen_factor ?? 1) > 1.0001) {
    chips.push({ key: 'widen', text: `Stop ×${(risk.widen_factor as number).toFixed(1)}`, title: `The widest stop was ${pts(risk.widest_sl)}; against it the average exit is ${rr(risk.rr_avg_widest)}.`, tone: 'warn' })
  }
  for (const flag of risk.flags ?? []) {
    if (flag === 'widened') continue
    const info = FLAG_CHIPS[flag]
    if (info) chips.push({ key: flag, text: flag === 'beyond_stop' && risk.breach != null ? `Beyond stop ${rr(-risk.breach)}` : info.text, title: info.title, tone: flag === 'beyond_stop' ? 'down' : 'warn' })
  }
  return chips
}

/** The stop's journey as text, e.g. "90.00 → 80.00 → 95.00"; empty when it never changed. */
export function stopPathText(risk: RiskBlock | null | undefined): string {
  const path = risk?.stop_path ?? []
  return path.length > 1 ? path.map(step => pts(step.price)).join(' → ') : ''
}
