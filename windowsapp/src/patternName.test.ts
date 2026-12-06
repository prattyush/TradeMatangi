import { describe, expect, it } from 'vitest'
import { guessOutcome, labelDimensionValue, patternName } from '../../shared/analysis/patternName'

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

describe('guess outcome', () => {
  const label = (e: [string, string], a: [string, string]) => ({
    expected_category: e[0], expected_strategy: e[1], actual_category: a[0], actual_strategy: a[1],
  })
  it('is right only when category and strategy both agree', () => {
    expect(guessOutcome(label(['Opening', 'Breakout'], ['Opening', 'Breakout']))).toBe('right')
    expect(guessOutcome(label(['Opening', 'Breakout'], ['Trading Range', 'Breakout']))).toBe('wrong')
    expect(guessOutcome(label(['Opening', 'Breakout'], ['Opening', 'Reversal']))).toBe('wrong')
  })
  it('is not compared when a side has no strategy', () => {
    expect(guessOutcome(label(['Opening', 'Breakout'], ['', '']))).toBe('')
    expect(guessOutcome(null)).toBe('')
  })
  it('names the stats dimensions the way the backend does', () => {
    const right = label(['Opening', 'Breakout'], ['Opening', 'Breakout'])
    const wrong = label(['Opening', 'Breakout'], ['Opening', 'Reversal'])
    expect(labelDimensionValue(right, 'pattern_match')).toBe('Right guess')
    expect(labelDimensionValue(wrong, 'pattern_match')).toBe('Wrong guess')
    expect(labelDimensionValue(null, 'pattern_match')).toBe('Not compared')
    expect(labelDimensionValue(wrong, 'expected_guess')).toBe('Opening Breakout · wrong')
    expect(labelDimensionValue(wrong, 'actual_guess')).toBe('Opening Reversal · wrong')
    expect(labelDimensionValue(null, 'expected_guess')).toBe('')
  })
})
