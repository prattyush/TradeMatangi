import type { ReactNode } from 'react'

/** A toggle drawn from a real checkbox (same role and `aria-label` as before, so labels and tests keep working). */
export function Switch({ checked, onChange, label, disabled = false }: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <input
      className="settings-switch"
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

/** A titled block of settings. With `enabled` set, the title row carries the on / off switch and the body is dimmed and
 * disabled while it is off (a `fieldset disabled` disables every control inside, whatever it is). */
export function SettingsCard({ title, hint, enabled, onEnabledChange, enableLabel, children }: {
  title: string
  hint?: ReactNode
  enabled?: boolean
  onEnabledChange?: (value: boolean) => void
  enableLabel?: string
  children: ReactNode
}) {
  const switchable = enabled !== undefined && onEnabledChange !== undefined
  const off = switchable && !enabled
  return (
    <section className={`settings-card${off ? ' is-off' : ''}`}>
      <header className="settings-card-head">
        <div>
          <h3>{title}</h3>
          {hint && <p>{hint}</p>}
        </div>
        {switchable && <Switch checked={Boolean(enabled)} onChange={onEnabledChange} label={enableLabel ?? `Enable ${title}`} />}
      </header>
      <fieldset className="settings-card-body" disabled={off}>
        {children}
      </fieldset>
    </section>
  )
}

/** One setting per row: short label (and an optional muted hint) on the left, the control in a fixed column on the right. */
export function SettingRow({ label, hint, title, children }: {
  label: ReactNode
  hint?: ReactNode
  title?: string
  children: ReactNode
}) {
  return (
    <label className="settings-row" title={title}>
      <span className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      <span className="settings-row-control">{children}</span>
    </label>
  )
}

/** A page of cards: the intro line once at the top, then the cards. */
export function SettingsPage({ intro, children }: { intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-page">
      {intro && <p className="settings-intro">{intro}</p>}
      {children}
    </div>
  )
}
