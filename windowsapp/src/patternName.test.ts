import { describe, expect, it } from 'vitest'
import { labelDimensionValue, patternName } from '../../shared/analysis/patternName'

describe('patternName', () => {
  it('joins the category and the strategy', () => {
    expect(patternName('Opening', 'Breakout')).toBe('Opening Breakout')
    expect(patternName('Opening Trading Range', 'Breakout')).toBe('Opening Trading Range Breakout')
    expect(patternName(' Trading Range ', ' Breakout ')).toBe('Trading Range Breakout')
  })
  it('shows the strategy alone without a category, and nothing without a strategy', () => {
    expect(patternName('', 'Breakout')).toBe('Breakout')
    expect(patternName(undefined, 'Breakout')).toBe('Breakout')
    expect(patternName('Opening', '')).toBe('')
    expect(patternName(null, null)).toBe('')
  })
  it('reads a label for the stats dimensions', () => {
    const label = { expected_category: 'Opening', expected_strategy: 'Breakout', actual_category: '', actual_strategy: 'Reversal', entry_tag: 'X' }
    expect(labelDimensionValue(label, 'expected_pattern')).toBe('Opening Breakout')
    expect(labelDimensionValue(label, 'actual_pattern')).toBe('Reversal')
    expect(labelDimensionValue(label, 'entry_tag')).toBe('X')
    expect(labelDimensionValue(null, 'expected_pattern')).toBe('')
    expect(labelDimensionValue({}, 'exit_tag')).toBe('')
  })
})
