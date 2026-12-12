import { describe, expect, it } from 'vitest'
import { guardrailFields, guardrailGroups } from './GuardrailSettings'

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

  it('offers allowing exit edits outside the order timing window as a switch inside the Order timing card', () => {
    expect(keys).toContain('guardrail_timing_exit_edits_enabled')
    const card = guardrailGroups.find(group => group.title === 'Order timing')
    expect(card?.rows.map(row => row.key)).toContain('guardrail_timing_exit_edits_enabled')
  })

  it('offers BAN Averaging as a card with its own switch and a two-choice mode', () => {
    expect(keys).toContain('guardrail_averaging_enabled')
    expect(keys).toContain('guardrail_averaging_mode')
    const card = guardrailGroups.find(group => group.title === 'BAN Averaging')
    expect(card?.enableKey).toBe('guardrail_averaging_enabled')
    expect(card?.rows.map(row => row.key)).toEqual(['guardrail_averaging_mode'])
  })

  it('offers the label before restart guardrail as three tick boxes, one per gated session type, and never for Real', () => {
    for (const kind of ['sim', 'stepwise', 'paper']) expect(keys).toContain(`guardrail_labels_${kind}`)
    expect(keys).not.toContain('guardrail_labels_real')
    expect(keys.filter(key => key.endsWith('_since'))).toEqual([]) // the server stamps these, the form never sends them
  })

  it('keeps every key unique so each setting renders once', () => {
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('shows every guardrail field in exactly one card', () => {
    const shown = guardrailGroups.flatMap(group => [...(group.enableKey ? [group.enableKey] : []), ...group.rows.map(row => row.key)]) as string[]
    expect([...shown].sort()).toEqual([...keys].sort())
    expect(new Set(shown).size).toBe(shown.length)
  })

  it('gives each switchable card a real enable key, and no card keeps long text in its labels', () => {
    for (const group of guardrailGroups) {
      if (group.enableKey) expect(group.enableKey.endsWith('_enabled')).toBe(true)
      for (const row of group.rows) expect(row.label.length).toBeLessThanOrEqual(48)
    }
  })

  it('shows the rupee amount only in Value mode and the percentage only otherwise', () => {
    const rows = guardrailGroups.flatMap(group => group.rows)
    for (const prefix of ['maxsize', 'maxentry']) {
      const pct = rows.find(row => row.key === `guardrail_${prefix}_pct`)!
      const value = rows.find(row => row.key === `guardrail_${prefix}_value`)!
      const mode = `guardrail_${prefix}_mode`
      expect(pct.showWhen!({ [mode]: 'percentage' })).toBe(true)
      expect(pct.showWhen!({ [mode]: 'value' })).toBe(false)
      expect(value.showWhen!({ [mode]: 'value' })).toBe(true)
      expect(value.showWhen!({ [mode]: 'percentage' })).toBe(false)
    }
  })
})
