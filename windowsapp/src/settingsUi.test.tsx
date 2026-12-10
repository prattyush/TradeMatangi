import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SettingRow, SettingsCard, Switch } from './settingsUi'
import { GuardrailFields } from './GuardrailSettings'
import { sharedSettingsSections, settingsGroups } from './settingsFields'

// Clicking, typing and the grey-out are exercised in a real browser by scripts/desktop-settings-ui-check.mjs.
const draft = (over: Record<string, unknown> = {}) => ({
  guardrail_block_bars: 2, guardrail_cooldown_enabled: true, guardrail_cooldown_losses: 3, guardrail_cooldown_block_bars: 2,
  guardrail_ban_enabled: false, guardrail_ban_capital_pct: 12, guardrail_ban_halfway_alert_enabled: true, high_tier_pnl_threshold_pct: 5,
  guardrail_ban_loss_trade_pct: 60, guardrail_ban_min_trades: 5, guardrail_maxsize_enabled: true, guardrail_maxsize_alert_enabled: true,
  guardrail_maxsize_mode: 'percentage', guardrail_maxsize_pct: 80, guardrail_maxsize_value: 50000, guardrail_maxentry_enabled: true,
  guardrail_maxentry_mode: 'value', guardrail_maxentry_pct: 30, guardrail_maxentry_value: 20000, guardrail_mingap_enabled: false,
  guardrail_mingap_minutes: 5, guardrail_timing_enabled: false, guardrail_timing_interval_min: 3, guardrail_timing_window_secs: 10, guardrail_timing_exit_edits_enabled: false,
  guardrail_averaging_enabled: true, guardrail_averaging_mode: 'cap',
  guardrail_labels_sim: false, guardrail_labels_stepwise: true, guardrail_labels_paper: false, ...over
})
const html = (over?: Record<string, unknown>) => renderToStaticMarkup(<GuardrailFields draft={draft(over)} onChange={() => undefined} />)

describe('settings cards and rows', () => {
  it('disables the body of a card whose switch is off and dims it', () => {
    const off = renderToStaticMarkup(<SettingsCard title="Cooldown" enabled={false} onEnabledChange={() => undefined}><SettingRow label="Losses"><input aria-label="Losses" /></SettingRow></SettingsCard>)
    expect(off).toContain('settings-card is-off')
    expect(off).toMatch(/<fieldset class="settings-card-body" disabled/)
    const on = renderToStaticMarkup(<SettingsCard title="Cooldown" enabled onEnabledChange={() => undefined}>x</SettingsCard>)
    expect(on).not.toContain('is-off')
    expect(on).not.toMatch(/disabled/)
  })

  it('keeps a plain checkbox with the label as its accessible name', () => {
    const markup = renderToStaticMarkup(<Switch label="Confirm Flatten" checked onChange={() => undefined} />)
    expect(markup).toContain('type="checkbox"')
    expect(markup).toContain('aria-label="Confirm Flatten"')
    expect(markup).toContain('checked')
  })
})

describe('GuardRails tab', () => {
  it('has a card per guardrail with an enable switch named like the guardrail', () => {
    const markup = html()
    for (const name of ['Cooldown', 'Ban', 'Max size', 'Max per entry', 'Minimum gap between entries', 'BAN Averaging', 'Order timing'])
      expect(markup).toContain(`aria-label="Enable ${name}"`)
    expect(markup).toContain('<h3>Block</h3>')
    expect(markup).toContain('<h3>Label before restart</h3>')
  })

  it('shows only the amount that matches the mode', () => {
    const markup = html()
    expect(markup).toContain('aria-label="Max per entry ₹"')
    expect(markup).not.toContain('aria-label="Max per entry % of capital"')
    expect(markup).toContain('aria-label="Max size % of capital"')
    expect(markup).not.toContain('aria-label="Max size ₹"')
    const swapped = html({ guardrail_maxsize_mode: 'value', guardrail_maxentry_mode: 'percentage' })
    expect(swapped).toContain('aria-label="Max size ₹"')
    expect(swapped).toContain('aria-label="Max per entry % of capital"')
  })

  it('shows BAN Averaging with its mode, and the card off when the setting is off', () => {
    expect(html()).toContain('aria-label="When adding to a position in loss (BAN Averaging)"')
    expect(html()).toContain('<option value="cap" selected="">Trim the add to the first entry size</option>')
    expect(html({ guardrail_averaging_enabled: false }).match(/settings-card is-off/g)?.length).toBe(4)
  })

  it('renders the card of an off guardrail disabled', () => {
    expect(html().match(/settings-card is-off/g)?.length).toBe(3) // Ban, Minimum gap, Order timing
  })
})

describe('other tabs', () => {
  it('puts every setting of every tab in a card', () => {
    for (const [tab, fields] of Object.entries(sharedSettingsSections)) {
      for (const field of fields) expect(field.group, `${tab}: ${field.key}`).toBeTruthy()
      expect(settingsGroups(fields).flatMap(group => group.fields)).toHaveLength(fields.length)
    }
  })
})
