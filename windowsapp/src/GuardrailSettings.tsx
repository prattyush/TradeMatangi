import { SettingRow, SettingsCard, SettingsPage, Switch } from './settingsUi'

export const guardrailFields = [
  ['guardrail_block_bars', 'Block duration (additional bars)', 0, 20, 1],
  ['guardrail_cooldown_enabled', 'Enable Cooldown'],
  ['guardrail_cooldown_losses', 'Consecutive losses', 1, 20, 1],
  ['guardrail_cooldown_block_bars', 'Cooldown duration (additional bars)', 1, 20, 1],
  ['guardrail_ban_enabled', 'Enable Ban'],
  ['guardrail_ban_capital_pct', 'Capital loss limit (%)', 1, 100, 0.1],
  ['guardrail_ban_halfway_alert_enabled', 'Flash header red at 50% of capital loss limit'],
  ['high_tier_pnl_threshold_pct', 'High tier enabled above P&L % (closed trades, applies while Ban is enabled)', -100, 100, 0.5],
  ['guardrail_ban_loss_trade_pct', 'Losing trades limit (%)', 1, 100, 0.1],
  ['guardrail_ban_min_trades', 'Minimum completed trades for Ban', 1, 100, 1],
  ['guardrail_maxsize_enabled', 'Enable Max Size'],
  ['guardrail_maxsize_alert_enabled', 'Turn header orange at 50% of Max Size (red alerts take priority)'],
  ['guardrail_maxsize_mode', 'Max Size mode'],
  ['guardrail_maxsize_pct', 'Max Size (% of capital)', 1, 100, 0.1],
  ['guardrail_maxsize_value', 'Max Size value (₹)', 0, undefined, 0.1],
  ['guardrail_maxentry_enabled', 'Enable Max per entry (an entry larger than the cap is reduced to it)'],
  ['guardrail_maxentry_mode', 'Max per entry mode'],
  ['guardrail_maxentry_pct', 'Max per entry (% of capital)', 1, 100, 0.1],
  ['guardrail_maxentry_value', 'Max per entry value (₹)', 0, undefined, 0.1],
  ['guardrail_mingap_enabled', 'Enable minimum gap between entries (resets when every position is closed; exits are never held back)'],
  ['guardrail_mingap_minutes', 'Minutes between entries', 1, 390, 1],
  ['guardrail_averaging_enabled', 'Enable BAN Averaging on every CE and PE chart of a new session (an add to a position in loss is refused or trimmed; the Guards menu can still turn a chart off when it has no position)'],
  ['guardrail_averaging_mode', 'BAN Averaging mode'],
  ['guardrail_timing_enabled', 'Enable order timing (orders, stoploss and strategy changes only inside the window around a bar close; cancels, Flatten, AI Helper and starting an AutoStop are never held back)'],
  ['guardrail_timing_interval_min', 'Order timing candle interval (3 or 5 minutes)', 3, 5, 2],
  ['guardrail_labels_sim', 'Label before restart: no new Replay session while an earlier Replay session has an unlabelled closed trade'],
  ['guardrail_labels_stepwise', 'Label before restart: no new Stepwise session while an earlier Stepwise session has an unlabelled closed trade'],
  ['guardrail_labels_paper', 'Label before restart: no new Paper session while an earlier Paper session has an unlabelled closed trade (Real is never held back)'],
  ['guardrail_timing_window_secs', 'Order timing window: seconds before and after a bar close (10 to 30)', 10, 30, 5],
  ['guardrail_timing_exit_edits_enabled', 'Order timing: allow exit actions outside the window (edit, convert, combine or split pending exits, reduce-only exit orders, exit strategies; entries still wait)'],
] as const

export type GuardrailKey = (typeof guardrailFields)[number][0]

/** One setting inside a card. `showWhen` hides a field (its stored value is kept) when it does not apply, e.g. the rupee amount while the mode is Percentage. */
export interface GuardrailRow {
  key: GuardrailKey
  label: string
  hint?: string
  unit?: string
  showWhen?: (draft: Record<string, unknown>) => boolean
}
export interface GuardrailGroup {
  title: string
  hint: string
  /** The group's on / off switch (a card header switch); absent for groups that are always on. */
  enableKey?: GuardrailKey
  rows: GuardrailRow[]
}

const isValueMode = (key: GuardrailKey) => (draft: Record<string, unknown>) => draft[key] === 'value'
const isPercentMode = (key: GuardrailKey) => (draft: Record<string, unknown>) => draft[key] !== 'value'

/** The GuardRails tab as cards, in the order they are met in a session. Every key of `guardrailFields` appears exactly once. */
export const guardrailGroups: GuardrailGroup[] = [
  {
    title: 'Block',
    hint: 'The Block button pauses trading for the current bar plus the extra bars below.',
    rows: [{ key: 'guardrail_block_bars', label: 'Block duration', unit: 'additional bars' }]
  },
  {
    title: 'Cooldown',
    hint: 'Pause trading after a run of losing trades.',
    enableKey: 'guardrail_cooldown_enabled',
    rows: [
      { key: 'guardrail_cooldown_losses', label: 'Consecutive losses', unit: 'trades' },
      { key: 'guardrail_cooldown_block_bars', label: 'Cooldown duration', unit: 'additional bars' }
    ]
  },
  {
    title: 'Ban',
    hint: 'Stop trading for the day once the capital loss limit is reached.',
    enableKey: 'guardrail_ban_enabled',
    rows: [
      { key: 'guardrail_ban_capital_pct', label: 'Capital loss limit', unit: '%' },
      { key: 'guardrail_ban_halfway_alert_enabled', label: 'Flash header red at 50% of the limit' },
      { key: 'high_tier_pnl_threshold_pct', label: 'High tier above P&L', hint: 'Closed trades; applies while Ban is enabled.', unit: '%' },
      { key: 'guardrail_ban_loss_trade_pct', label: 'Losing trades limit', unit: '%' },
      { key: 'guardrail_ban_min_trades', label: 'Minimum completed trades', hint: 'Ban needs at least this many closed trades.', unit: 'trades' }
    ]
  },
  {
    title: 'Max size',
    hint: 'Cap on the capital in use at one time.',
    enableKey: 'guardrail_maxsize_enabled',
    rows: [
      { key: 'guardrail_maxsize_alert_enabled', label: 'Orange header at 50% of Max size', hint: 'Red alerts take priority.' },
      { key: 'guardrail_maxsize_mode', label: 'Limit as' },
      { key: 'guardrail_maxsize_pct', label: 'Max size', unit: '% of capital', showWhen: isPercentMode('guardrail_maxsize_mode') },
      { key: 'guardrail_maxsize_value', label: 'Max size', unit: '₹', showWhen: isValueMode('guardrail_maxsize_mode') }
    ]
  },
  {
    title: 'Max per entry',
    hint: 'An entry larger than the cap is reduced to it.',
    enableKey: 'guardrail_maxentry_enabled',
    rows: [
      { key: 'guardrail_maxentry_mode', label: 'Limit as' },
      { key: 'guardrail_maxentry_pct', label: 'Max per entry', unit: '% of capital', showWhen: isPercentMode('guardrail_maxentry_mode') },
      { key: 'guardrail_maxentry_value', label: 'Max per entry', unit: '₹', showWhen: isValueMode('guardrail_maxentry_mode') }
    ]
  },
  {
    title: 'Minimum gap between entries',
    hint: 'Resets when every position is closed. Exits are never held back.',
    enableKey: 'guardrail_mingap_enabled',
    rows: [{ key: 'guardrail_mingap_minutes', label: 'Minutes between entries', unit: 'min' }]
  },
  {
    title: 'BAN Averaging',
    hint: 'A new session starts with BAN Averaging on for every CE and PE chart. Off: it starts off and you switch it on per chart from the Guards menu. A chart with a position open cannot be switched off.',
    enableKey: 'guardrail_averaging_enabled',
    rows: [{ key: 'guardrail_averaging_mode', label: 'When adding to a position in loss' }]
  },
  {
    title: 'Order timing',
    hint: 'Orders, stoploss and strategy changes are accepted only inside a window around a bar close. Cancels, Flatten, AI Helper and starting an AutoStop are never held back.',
    enableKey: 'guardrail_timing_enabled',
    rows: [
      { key: 'guardrail_timing_interval_min', label: 'Candle interval', unit: 'min' },
      { key: 'guardrail_timing_window_secs', label: 'Window around the bar close' },
      { key: 'guardrail_timing_exit_edits_enabled', label: 'Allow exit actions outside the window', hint: 'Edit, convert (stoploss to limit or market), combine or split pending exits, place a reduce-only exit order, and add or shift exit strategies at any time. Entries still wait.' }
    ]
  },
  {
    title: 'Label before restart',
    hint: 'No new session of a type while an earlier session of that type has an unlabelled closed trade. Real is never held back.',
    rows: [
      { key: 'guardrail_labels_sim', label: 'Replay' },
      { key: 'guardrail_labels_stepwise', label: 'Stepwise' },
      { key: 'guardrail_labels_paper', label: 'Paper' }
    ]
  }
]

const fieldMeta = (key: string) => guardrailFields.find(field => field[0] === key) as readonly [string, string, number?, number?, number?] | undefined
const isSwitch = (key: string) => key.endsWith('_enabled') || key.startsWith('guardrail_labels_')

function GuardrailControl({ row, draft, onChange }: { row: GuardrailRow; draft: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void }) {
  const { key, label, unit } = row
  const set = (value: unknown) => onChange({ ...draft, [key]: value })
  if (isSwitch(key)) {
    return <SettingRow label={label} hint={row.hint}><Switch label={key.startsWith('guardrail_labels_') ? `Label before restart: ${label}` : label} checked={Boolean(draft[key])} onChange={set} /></SettingRow>
  }
  const [, , min, max, step] = fieldMeta(key) ?? []
  let control
  if (key === 'guardrail_timing_window_secs') {
    control = (
      <select aria-label={label} value={String(draft[key] ?? 10)} onChange={event => set(Number(event.target.value))}>
        {[10, 15, 20, 25, 30].map(secs => <option key={secs} value={secs}>± {secs} seconds ({secs * 2} s in all)</option>)}
      </select>
    )
  } else if (key === 'guardrail_averaging_mode') {
    control = (
      <select aria-label={`${label} (BAN Averaging)`} value={draft[key] === 'cap' ? 'cap' : 'block'} onChange={event => set(event.target.value)}>
        <option value="block">Refuse the add</option>
        <option value="cap">Trim the add to the first entry size</option>
      </select>
    )
  } else if (key.endsWith('_mode')) {
    control = (
      <select aria-label={`${label} (${key.includes('maxsize') ? 'Max size' : 'Max per entry'})`} value={String(draft[key] ?? 'percentage')} onChange={event => set(event.target.value)}>
        <option value="percentage">Percentage of capital</option>
        <option value="value">Fixed amount (₹)</option>
      </select>
    )
  } else {
    control = (
      <>
        <input aria-label={label === 'Max size' || label === 'Max per entry' ? `${label} ${unit}` : label} type="number" required min={min} max={max} step={step} value={String(draft[key] ?? '')} onChange={event => set(event.target.value === '' ? '' : Number(event.target.value))} />
        {unit && <span className="settings-unit">{unit}</span>}
      </>
    )
  }
  return <SettingRow label={label} hint={row.hint}>{control}</SettingRow>
}

export function GuardrailFields({ draft, onChange }: { draft: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void }) {
  return (
    <SettingsPage intro="Changes apply to new sessions. Restrictions cannot be overridden once a session has started.">
      {guardrailGroups.map(group => (
        <SettingsCard
          key={group.title}
          title={group.title}
          hint={group.hint}
          enabled={group.enableKey ? Boolean(draft[group.enableKey]) : undefined}
          onEnabledChange={group.enableKey ? (value => onChange({ ...draft, [group.enableKey as string]: value })) : undefined}
          enableLabel={group.enableKey ? `Enable ${group.title}` : undefined}
        >
          {group.rows.filter(row => !row.showWhen || row.showWhen(draft)).map(row => <GuardrailControl key={row.key} row={row} draft={draft} onChange={onChange} />)}
        </SettingsCard>
      ))}
    </SettingsPage>
  )
}
