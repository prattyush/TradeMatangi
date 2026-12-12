import { describe, expect, it } from 'vitest'
import { defaultPremiumFor, NIFTY_PREMIUM_PRESETS, premiumPresetsFor, SENSEX_PREMIUM_PRESETS, withSavedPremium } from '../../shared/optionPremiumPresets'

describe('Max Price presets (Phase 28 Sprint 20)', () => {
  it('NIFTY has 25 and SENSEX has 30, ascending with no duplicates', () => {
    expect(premiumPresetsFor('NIFTY')).toEqual([25, 30, 50, 75, 100, 125, 150])
    expect(premiumPresetsFor('BSESEN')).toEqual([30, 50, 100, 150, 200, 250])
    for (const list of [NIFTY_PREMIUM_PRESETS, SENSEX_PREMIUM_PRESETS, premiumPresetsFor('RELIND')]) {
      expect([...list].sort((a, b) => a - b)).toEqual(list)
      expect(new Set(list).size).toBe(list.length)
    }
  })
  it('other symbols are unchanged', () => {
    expect(premiumPresetsFor('RELIND')).toEqual([25, 50, 75, 100, 125, 150])
  })
  it('the default with nothing saved is what it was before 25 and 30 were added, not the first preset', () => {
    expect(defaultPremiumFor('NIFTY')).toBe(30)
    expect(defaultPremiumFor('BSESEN')).toBe(50)
    expect(defaultPremiumFor('RELIND')).toBe(25)
    for (const symbol of ['NIFTY', 'BSESEN', 'RELIND']) expect(premiumPresetsFor(symbol)).toContain(defaultPremiumFor(symbol))
  })
  it('a saved value that is not a preset is still appended', () => {
    expect(withSavedPremium(premiumPresetsFor('NIFTY'), 40)).toEqual([25, 30, 50, 75, 100, 125, 150, 40])
    expect(withSavedPremium(premiumPresetsFor('NIFTY'), 25)).toEqual(premiumPresetsFor('NIFTY'))
  })
})
