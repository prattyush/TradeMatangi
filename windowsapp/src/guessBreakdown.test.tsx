// The Guess accuracy breakdown: the sentence over it, the pair string that finds a group's trades, and the closed table.
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { GuessAccuracy, guessBreakdownSummary } from '../../shared/analysis/PerformanceDashboard'
import { labelDimensionValue } from '../../shared/analysis/patternName'
import type { GuessBreakdown, GuessRow } from '../../shared/analysis/performance'

const group = (key: string, count: number, net: number, right = false): GuessBreakdown => ({
  key, pair: `Opening Breakout → ${key}`, right, count, net_pnl: net, mean: net / count, win_pct: net > 0 ? 100 : 0, share_of_wrong: right ? null : 50,
})
const row = (extra: Partial<GuessRow> = {}): GuessRow => ({
  key: 'Opening Breakout', compared: 15, right: 6, wrong: 9, right_pct: 40, right_net: 2015, wrong_net: -5019, right_mean: 336, wrong_mean: -558, net_pnl: -3004, ...extra,
})

describe('guess accuracy breakdown', () => {
  it('names the costliest mix-up and its share of the money lost on wrong guesses', () => {
    const groups = [group('Opening Reversal', 4, -3200), group('Trading Range Breakout', 5, -1819), group('Opening Breakout', 6, 2015, true)]
    expect(guessBreakdownSummary(groups, 'expected')).toBe('Most costly mix-up: actually Opening Reversal, 4 trades, ₹-3,200 (64% of the money lost on wrong guesses).')
    expect(guessBreakdownSummary(groups, 'actual')).toContain('expected as Opening Reversal')
  })
  it('says so when there is nothing wrong or nothing lost', () => {
    expect(guessBreakdownSummary([group('Opening Breakout', 6, 2015, true)], 'expected')).toBe('No wrong guesses.')
    expect(guessBreakdownSummary([group('Opening Reversal', 2, 300), group('Opening Breakout', 6, 2015, true)], 'expected')).toBe('The wrong guesses did not lose money.')
  })
  it('a group is found from a label by "expected → actual", and only when both sides are labelled', () => {
    const label = { expected_category: 'Opening', expected_strategy: 'Breakout', actual_category: 'Opening', actual_strategy: 'Reversal' }
    expect(labelDimensionValue(label, 'guess_pair')).toBe('Opening Breakout → Opening Reversal')
    expect(labelDimensionValue({ ...label, actual_strategy: '' }, 'guess_pair')).toBe('')
  })
  it('each setup has a closed toggle, and a row from an older backend has none', () => {
    const guessing = { by_expected: [row({ breakdown: [group('Opening Reversal', 4, -3200)] }), row({ key: 'Old Row' })], by_actual: [] }
    const html = renderToStaticMarkup(createElement(GuessAccuracy, { guessing, onSelect: () => undefined }))
    expect(html).toContain('aria-expanded="false"')
    expect(html.match(/pa-setup-toggle/g)).toHaveLength(1)
    expect(html).not.toContain('Was actually')
    expect(html).toContain('Old Row')
  })
})
