// Phase 28 S42: Risk : Reward beside each trade: the chips, the stop path, the Walkthrough and the From-your-trades cells.
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import RiskChips from '../../shared/analysis/RiskChips'
import { riskChips, stopPathText, rr } from '../../shared/analysis/riskText'
import type { PerformanceCycle, RiskBlock } from '../../shared/analysis/performance'
import type { LabeledRoundTrip } from '../../shared/analysis/labeling/model'
import { buildWalkthrough } from '../../shared/analysis/walkthrough/walkthroughModel'
import WalkthroughPanel from '../../shared/analysis/walkthrough/WalkthroughPanel'
import { rrCell, rrSummary, rrTitle } from '../../shared/traded/model'
import type { TradedTrade } from '../../shared/traded/types'

const risk = (patch: Partial<RiskBlock> = {}): RiskBlock => ({
  has_stop: true, source: 'entry_sl', first_sl: 90, first_entry_price: 100, first_entry_qty: 10, risk_pts: 10,
  rr_avg: 2, rr_best: 3, rr_worst_profit: 1, rr_worst: 1, realized_r: 2, widest_sl: 90, widen_factor: 1, rr_avg_widest: 2,
  flags: [], stop_path: [{ ts: 100, price: 90, kind: 'entry_sl' }], ...patch,
})
const texts = (value: RiskBlock | null | undefined) => riskChips(value).map(chip => chip.text)

describe('risk chips', () => {
  it('a measured trade shows the risk, the average, best and worst winning exit and the realized R', () => {
    expect(texts(risk())).toEqual(['Risk 10.00 pts', 'Avg exit 2.00R', 'Best 3.00R', 'Worst win 1.00R', 'Realized 2.00R'])
  })
  it('a single exit repeats nothing', () => {
    expect(texts(risk({ rr_best: 2, rr_worst_profit: 2 }))).toEqual(['Risk 10.00 pts', 'Avg exit 2.00R', 'Realized 2.00R'])
  })
  it('a widened stop and a breach are called out; a loss shows in negative R', () => {
    const chips = texts(risk({ rr_avg: -1.5, rr_best: -1.5, rr_worst_profit: null, rr_worst: -1.5, realized_r: -1.5, widen_factor: 2, breach: 1.5, flags: ['widened', 'beyond_stop'] }))
    expect(chips).toContain('Stop ×2.0')
    expect(chips).toContain('Beyond stop -1.50R')
    expect(chips).toContain('Avg exit -1.50R')
    expect(chips.filter(c => c === 'Stop widened')).toHaveLength(0)
  })
  it('a small win for a big risk is flagged', () => {
    expect(texts(risk({ rr_avg: 0.3, flags: ['small_win_big_risk', 'averaged_early_exit'] }))).toEqual(expect.arrayContaining(['Small win, big risk', 'Added, small exit']))
  })
  it('no recorded stop says so, and an older server (no block) shows nothing', () => {
    expect(texts(risk({ has_stop: false, reason: 'no_stop_recorded' }))).toEqual(['No stop recorded'])
    expect(texts(null)).toEqual([])
    expect(renderToStaticMarkup(createElement(RiskChips, { risk: undefined }))).toBe('')
  })
  it('the stop path reads first stop to last, and is empty when the stop never moved', () => {
    expect(stopPathText(risk({ stop_path: [{ ts: 1, price: 90, kind: 'entry_sl' }, { ts: 2, price: 80, kind: 'moved' }, { ts: 3, price: 95, kind: 'moved' }] }))).toBe('90.00 → 80.00 → 95.00')
    expect(stopPathText(risk())).toBe('')
    expect(rr(0.5)).toBe('0.50R')
  })
})

const cycle = (patch: Record<string, unknown>) => ({
  user_id: 'u1', session_id: 's1', symbol: 'NIFTY', right: 'CE', strike: 24500, expiry: '2026-11-13', direction: 'LONG', state: 'closed',
  entry_time: 1000, exit_time: 1600, entry_count: 1, exit_count: 1, net_pnl: 200, pnl_pct: 0.2, fees: 0, open_quantity: 0, capital: 500000,
  executions: [], entries: [], exits: [], matches: [], label: null, ...patch,
}) as unknown as PerformanceCycle
const trip = (patch: Record<string, unknown> = {}) => ({
  session_id: 's1', index: 1, cycle_id: 'A', right: 'CE', pnl: 200,
  entry_trades: [{ trade_id: 'in', side: 'BUY', quantity: 10, price: 100, timestamp: 1000 }],
  exit_trades: [{ trade_id: 'out', side: 'SELL', quantity: 10, price: 120, timestamp: 1600 }], ...patch,
}) as unknown as LabeledRoundTrip

describe('walkthrough', () => {
  it('carries the cycle risk (or the round trip risk on a server with no cycle) and shows it in the panel', () => {
    const built = buildWalkthrough([trip()], [cycle({ cycle_id: 'A', risk: risk({ stop_path: [{ ts: 1, price: 90, kind: 'entry_sl' }, { ts: 2, price: 80, kind: 'moved' }] }) })], new Map([['s1', 500000]]))
    const walk = [...built.values()][0]
    expect(walk.risk?.first_sl).toBe(90)
    const html = renderToStaticMarkup(createElement(WalkthroughPanel, { trip: walk }))
    expect(html).toContain('Risk : Reward')
    expect(html).toContain('Avg exit 2.00R')
    expect(html).toContain('Stop moved: 90.00 → 80.00')
    const fallback = [...buildWalkthrough([trip({ cycle_id: null, risk: risk({ rr_avg: 1 }) })], [], new Map()).values()][0]
    expect(fallback.risk?.rr_avg).toBe(1)
  })
  it('an older server has no Risk block at all', () => {
    const walk = [...buildWalkthrough([trip()], [cycle({ cycle_id: 'A' })], new Map([['s1', 500000]])).values()][0]
    expect(walk.risk).toBeNull()
    expect(renderToStaticMarkup(createElement(WalkthroughPanel, { trip: walk }))).not.toContain('Risk : Reward')
  })
})

describe('from your trades', () => {
  const t = (r: RiskBlock | null | undefined) => ({ risk: r }) as unknown as TradedTrade
  it('a cell per trade and one line over the strategy', () => {
    expect(rrCell(risk())).toBe('2.00R')
    expect(rrCell(risk({ has_stop: false }))).toBe('No stop')
    expect(rrCell(undefined)).toBe('—')
    expect(rrTitle(risk())).toContain('realized 2.00R')
    expect(rrSummary([t(risk()), t(risk({ rr_avg: 1, realized_r: 0.5 })), t(risk({ has_stop: false })), t(null)]))
      .toBe('R:R of these trades: average exit 1.50R · Realized R 1.25R (2 of 4 have a recorded stop)')
    expect(rrSummary([t(null), t(risk({ has_stop: false }))])).toBe('')
  })
})
