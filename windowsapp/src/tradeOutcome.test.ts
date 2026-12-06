import { describe, expect, it } from 'vitest'
import { tradeOutcome, TRADE_OUTCOME_COLORS } from '../../shared/tradeOutcome'
import { pendingExitEntry } from '../../frontend/src/hooks/useSimulation'

describe('Milestones mode: the word for one closed trade', () => {
  it('is Profit, Loss or Flat from the sign of that trade, never a number', () => {
    expect(tradeOutcome(125.5)).toEqual({ text: 'Profit', tone: 'win' })
    expect(tradeOutcome(-0.01)).toEqual({ text: 'Loss', tone: 'loss' })
    expect(tradeOutcome(0)).toEqual({ text: 'Flat', tone: 'neutral' })
    expect(tradeOutcome(Number.NaN)).toEqual({ text: 'Flat', tone: 'neutral' })
    expect(Object.values(TRADE_OUTCOME_COLORS)).toEqual(['#26a641', '#f85149', '#8b949e'])
  })
})

describe('a pending exit row carries the Expected strategy entered for the leg', () => {
  const strategies = { CE: { category: 'Opening', strategy: 'Breakout', right: 'CE' }, EQ: { category: '', strategy: 'Pullback', right: null } }
  it('copies the category and strategy of that leg, by CE / PE / EQ', () => {
    expect(pendingExitEntry('CE', 3, 12.3456, strategies)).toMatchObject({ right: 'CE', round_trip_index: 3, pnl: 12.35, expected_category: 'Opening', expected_strategy: 'Breakout' })
    expect(pendingExitEntry(null, 4, -5, strategies)).toMatchObject({ right: null, expected_category: '', expected_strategy: 'Pullback' })
  })
  it('has no Expected fields when none was entered for that leg, so the row keeps showing CE / PE / EQ', () => {
    for (const row of [pendingExitEntry('PE', 1, 1, strategies), pendingExitEntry('CE', 1, 1, {}), pendingExitEntry('CE', 1, 1, undefined), pendingExitEntry('CE', 1, 1, { CE: { category: 'Opening', strategy: '', right: 'CE' } })]) {
      expect(row).not.toHaveProperty('expected_strategy')
      expect(row).not.toHaveProperty('expected_category')
    }
  })
})
