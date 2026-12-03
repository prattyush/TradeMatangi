import { describe, expect, it } from 'vitest'
import { guardrailFields } from './GuardrailSettings'

describe('guardrail settings fields', () => {
  const keys = guardrailFields.map(field => field[0]) as string[]

  it('offers the per-entry cap with its own switch, unit and amounts', () => {
    for (const key of ['guardrail_maxentry_enabled', 'guardrail_maxentry_mode', 'guardrail_maxentry_pct', 'guardrail_maxentry_value']) {
      expect(keys).toContain(key)
    }
  })

  it('offers the minimum gap with a switch and a whole-minute input from 1 to 390', () => {
    expect(keys).toContain('guardrail_mingap_enabled')
    const minutes = guardrailFields.find(field => field[0] === 'guardrail_mingap_minutes') as readonly unknown[]
    expect(minutes.slice(2)).toEqual([1, 390, 1])
  })

  it('offers order timing with a switch and a 3 or 5 minute interval', () => {
    expect(keys).toContain('guardrail_timing_enabled')
    const interval = guardrailFields.find(field => field[0] === 'guardrail_timing_interval_min') as readonly unknown[]
    expect(interval.slice(2)).toEqual([3, 5, 2])
  })

  it('offers the order timing window as a 10 to 30 second choice in 5 second steps', () => {
    const window = guardrailFields.find(field => field[0] === 'guardrail_timing_window_secs') as readonly unknown[]
    expect(window.slice(2)).toEqual([10, 30, 5])
  })

  it('offers the label before restart guardrail as three tick boxes, one per gated session type, and never for Real', () => {
    for (const kind of ['sim', 'stepwise', 'paper']) expect(keys).toContain(`guardrail_labels_${kind}`)
    expect(keys).not.toContain('guardrail_labels_real')
    expect(keys.filter(key => key.endsWith('_since'))).toEqual([]) // the server stamps these, the form never sends them
  })

  it('keeps every key unique so each setting renders once', () => {
    expect(new Set(keys).size).toBe(keys.length)
  })
})
