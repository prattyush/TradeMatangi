import { describe, expect, it } from 'vitest'
import { computeRiskRatio, computeStats, gaps, isComplete, missingRiskRatio, needsRiskRatio, nextGapIndex, toDiveSetup, withSetups, riskRatioLabel, riskRatioLine, RISK_RATIOS, setupRiskRatio } from '../../shared/deepdive/model'
import type { Dive, DeepDiveSetup } from '../../shared/deepdive/types'

const day = (outcome: 'success' | 'failed' | null, risk_ratio: number | null = null, side: 'buy' | 'sell' = 'buy'): DeepDiveSetup => ({
  category: 'Breakout', strategy: 'Opening range', symbol: 'NIFTY', date: '2026-10-06', side, strike_ce: null, strike_pe: null, strike_mode: null,
  interval_minutes: 3, annotations: [], outcome, risk_ratio: outcome === 'success' ? risk_ratio : null, tag_values: {}, notes: '', created_at: '', updated_at: '',
})

// The same fixture as `test_risk_ratio_aggregates_...` in backend/tests/test_deep_dive.py: the two sides must agree figure for figure.
const fixture = [day('success', 1), day('success', 1.5), day('success', 1.5), day('success', 0.5), day('failed'), day('failed'), day('success', null), day(null)]

describe('Risk : Reward aggregates (parity with the server)', () => {
  const block = computeRiskRatio(fixture)
  it('covers the successes with a ratio, counts failures beside them and reports the ones with none', () => {
    expect([block.n, block.failed, block.missing, block.few_days]).toEqual([4, 2, 1, true])
  })
  it('median, mean (ties to even), most common (ties to the larger), highest and lowest', () => {
    expect([block.median, block.mean]).toEqual([1.25, 1.12])
    expect([block.mode, block.mode_pct]).toEqual([1.5, 50])
    expect([block.highest, block.lowest]).toEqual([1.5, 0.5])
  })
  it('expected result per setup and the break-even ratio bring the failures back in', () => {
    expect(block.expected_r).toBe(0.42)
    expect(block.break_even).toBe(0.5)
  })
  it('distribution of the ten values with the at-least share', () => {
    const by = new Map(block.distribution.map(row => [row.value, row]))
    expect(block.distribution).toHaveLength(10)
    expect([by.get(1.5)!.count, by.get(1.5)!.pct]).toEqual([2, 50])
    expect([by.get(1)!.at_least_pct, by.get(0.25)!.at_least_pct, by.get(2.5)!.at_least_pct]).toEqual([75, 100, 0])
  })
  it('empty, tie and all-failed cases', () => {
    expect(computeRiskRatio([day(null)])).toMatchObject({ n: 0, median: null, mode: null, expected_r: null, break_even: null })
    expect(computeRiskRatio([day('success', 0.5), day('success', 2)])).toMatchObject({ mode: 2, median: 1.25 })
    expect(computeRiskRatio([day('failed')])).toMatchObject({ n: 0, failed: 1, median: null, expected_r: -1, break_even: null })
  })
  it('is part of computeStats and follows the side', () => {
    const days = [day('success', 1, 'buy'), day('failed', null, 'sell')]
    expect(computeStats(days, []).risk_ratio).toMatchObject({ n: 1, failed: 1, median: 1, expected_r: 0 })
    expect(computeStats(days, [], 'buy').risk_ratio!.failed).toBe(0)
  })
})

describe('Risk : Reward wording and gaps', () => {
  it('has ten options from 1 : 0.25 to 1 : 2.5', () => {
    expect(RISK_RATIOS).toHaveLength(10)
    expect([riskRatioLabel(RISK_RATIOS[0]), riskRatioLabel(RISK_RATIOS[9])]).toEqual(['1 : 0.25', '1 : 2.5'])
  })
  it('only a success has a ratio', () => {
    expect([setupRiskRatio(day('failed')), setupRiskRatio(day('success', 1.25)), setupRiskRatio(day('success')), setupRiskRatio(day(null))]).toEqual([null, 1.25, null, null])
  })
  it('lists the successes that have no ratio', () => {
    expect(missingRiskRatio(fixture)).toHaveLength(1)
  })
  it('the one-line summary says what it covers', () => {
    expect(riskRatioLine(computeStats(fixture, []))).toBe('Median 1 : 1.25 · most common 1 : 1.5 (50%) · highest 1 : 1.5 · lowest 1 : 0.5 · expected 0.42R (n=4, 1 not marked yet)')
    expect(riskRatioLine({})).toBe('')
  })
})

describe('an unchosen Risk : Reward is open work, like an unmarked tag', () => {
  const tags = [{ tag_id: 'q1', name: 'Second leg', status: 'active' as const, sort_order: 0, created_at: '', archived_at: null }]
  const marked = (outcome: 'success' | 'failed' | null, ratio: number | null) => ({ ...day(outcome, ratio), tag_values: { q1: true } })
  it('only a success without a ratio needs one', () => {
    expect([needsRiskRatio(day('success')), needsRiskRatio(day('success', 1)), needsRiskRatio(day('failed')), needsRiskRatio(day(null))]).toEqual([true, false, false, false])
  })
  it('makes the day incomplete although every tag is marked', () => {
    expect(isComplete(marked('success', null), tags)).toBe(false)
    expect(isComplete(marked('success', 1), tags)).toBe(true)
    expect(isComplete(marked('failed', null), tags)).toBe(true)
    expect(toDiveSetup(marked('success', null), tags)).toMatchObject({ complete: false, missing: [], missing_risk_ratio: true })
  })
  it('is listed under "Needs marking" with its tags and found by the next-gap jump', () => {
    const days = [marked('success', 1), marked('success', null), { ...day('success', 1), tag_values: {} }]
    expect(gaps(days, tags).map(gap => [gap.missing, gap.riskRatio])).toEqual([[0, true], [1, false]])
    expect(nextGapIndex(days, tags, 0)).toBe(1)
  })
  it('is counted with the incomplete days and in its own total', () => {
    const dive = { category: 'Breakout', strategy: 'ORB', owner_id: 'u', can_edit: true, setups: [], tags, incomplete_days: 0, unmarked_total: 0 } as Dive
    const next = withSetups(dive, [toDiveSetup(marked('success', null), tags), toDiveSetup(marked('success', 1), tags)])
    expect([next.incomplete_days, next.unmarked_total, next.risk_ratio_open]).toEqual([1, 0, 1])
  })
})
