/** UI suggestions, not hard limits on custom/saved premium caps. */
export const NIFTY_PREMIUM_PRESETS = [25, 30, 50, 75, 100, 125, 150]
export const SENSEX_PREMIUM_PRESETS = [30, 50, 100, 150, 200, 250]
const OTHER_PREMIUM_PRESETS = [25, 50, 75, 100, 125, 150]

export function premiumPresetsFor(symbol: string): number[] {
  return symbol === 'NIFTY' ? NIFTY_PREMIUM_PRESETS : symbol === 'BSESEN' ? SENSEX_PREMIUM_PRESETS : OTHER_PREMIUM_PRESETS
}

/**
 * The cap used when the user has saved none. It is NOT "the first preset": adding 25 (NIFTY) and 30 (SENSEX) to the lists must not change
 * what a user with nothing saved gets (Phase 28 Sprint 20).
 */
export function defaultPremiumFor(symbol: string): number {
  return symbol === 'NIFTY' ? 30 : symbol === 'BSESEN' ? 50 : 25
}

/** Keep legacy/custom saved values visible without restoring a removed preset. */
export function withSavedPremium(values: number[], saved: number): number[] {
  return Number.isFinite(saved) && saved > 0 && !values.includes(saved) ? [...values, saved] : values
}
