import { describe, expect, it } from 'vitest'
import { needsExitLabel } from './pendingLabels'

describe('pending exit labels', () => {
  it('a closed trade with no label is pending', () => expect(needsExitLabel(undefined)).toBe(true))
  it('stays pending with only the Actual entered', () => expect(needsExitLabel({ actual_category: 'Opening', actual_strategy: 'Breakout' })).toBe(true))
  it('stays pending with only the Expected entered', () => expect(needsExitLabel({ expected_strategy: 'Breakout' })).toBe(true))
  it('is done once both are entered', () => expect(needsExitLabel({ expected_strategy: 'Breakout', actual_strategy: 'Reversal' })).toBe(false))
})
