// Phase 28 S41: the Stats Risk view over the backend's `report.risk` block.
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import RiskView, { rText, RISK_FLAG_TEXT } from '../../shared/analysis/RiskView'
import type { RiskSummary } from '../../shared/analysis/performance'

const outcome = (count: number, net = 0, win = 50) => ({ count, wins: Math.round(count * win / 100), win_pct: win, net_pnl: net, mean_rr_avg: 1.2, mean_realized_r: 0.9 })
const summary = (extra: Partial<RiskSummary> = {}): RiskSummary => ({
  closed: 12, measured: 9, unmeasured: 3, unmeasured_reasons: { no_stop_recorded: 3 },
  rr_avg: { mean: 1.25, median: 1.1 }, rr_best: { mean: 2.4, median: 2 }, rr_worst_profit: { mean: 0.6, median: 0.5 },
  rr_avg_widest: { mean: 0.8, median: 0.7 }, realized_r: { mean: 0.7, median: 0.6 },
  buckets: [{ key: 'below_0', label: 'Loss', ...outcome(3, -900, 0) }, { key: '2_plus', label: '2R and more', ...outcome(2, 1500, 100) }],
  flags: [{ key: 'widened', ...outcome(2, -300, 0) }, { key: 'beyond_stop', ...outcome(0) }],
  widened: { widened: outcome(2, -300, 0), not_widened: outcome(7, 2100, 70) },
  beyond_stop: [{ cycle_id: 'c1', session_id: 's1', date: '2026-12-10', symbol: 'NIFTY', breach: 1.8, net_pnl: -1200 }],
  ...extra,
})
const html = (props: Parameters<typeof RiskView>[0]) => renderToStaticMarkup(createElement(RiskView, props))

describe('Stats Risk view', () => {
  it('shows how many trades were measured and the R:R figures', () => {
    const out = html({ risk: summary() })
    expect(out).toContain('9 / 12')
    expect(out).toContain('3 have no recorded stop')
    expect(out).toContain('1.25R')
    expect(out).toContain('2.40R')
    expect(out).toContain('0.80R')
  })
  it('explains each stop-discipline flag and lists the exits beyond the stop with the loss in R', () => {
    const out = html({ risk: summary(), onOpenTrade: () => undefined })
    expect(out).toContain(RISK_FLAG_TEXT.widened.title)
    expect(out).toContain('Exited beyond the stop')
    expect(out).toContain('-1.80R')
    expect(out).toContain('Open')
  })
  it('names why trades were not measured, and says nothing about them when all are', () => {
    expect(html({ risk: summary() })).toContain('no stop was recorded')
    const all = html({ risk: summary({ unmeasured: 0, unmeasured_reasons: {}, measured: 12, beyond_stop: [] }) })
    expect(all).toContain('every closed trade measured')
    expect(all).not.toContain('Trades not measured')
    expect(all).toContain('No trade left a loss beyond its stop')
  })
  it('an older server and an empty filter each get a plain message', () => {
    expect(html({})).toContain('needs a newer server')
    expect(html({ risk: summary({ closed: 0, measured: 0, unmeasured: 0 }) })).toContain('No closed trades in this filter')
  })
  it('formats R with two decimals and a dash for nothing', () => {
    expect(rText(0.5)).toBe('0.50R')
    expect(rText(null)).toBe('—')
  })
})
