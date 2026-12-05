export interface SettingsField {
  key: string
  label: string
  type: 'number' | 'boolean' | 'select' | 'text'
  min?: number
  max?: number
  step?: number
  scale?: number
  options?: readonly string[]
  /** A longer explanation, shown as a tooltip on the setting (not as text under it). */
  help?: string
  /** The card this setting sits in on its Settings tab (set from `FIELD_GROUPS`). */
  group?: string
}
const number = (
  key: string,
  label: string,
  min: number,
  max?: number,
  step = 1,
  scale = 1
): SettingsField => ({ key, label, type: 'number', min, max, step, scale })
const select = (
  key: string,
  label: string,
  options: string[]
): SettingsField => ({ key, label, type: 'select', options })
const toggle = (key: string, label: string, help?: string): SettingsField => ({
  key,
  label,
  type: 'boolean',
  ...(help ? { help } : {})
})
const rawSections: Record<string, SettingsField[]> = {
  General: [
    select('desktop_pnl_display_mode', 'P&L display', ['currency', 'percent', 'milestones']),
    number('pnl_max_win_pct', 'Milestones: max win (% of capital)', 1, 100, 0.5),
    toggle('show_bar_pnl_label', 'Show position P&L above the bar'),
    number('historical_days', 'Historical days', 1, 5),
    {
      ...select('history_tools_on_trading_charts', 'History tools on trading charts', ['off', 'sim', 'all']),
      help: 'A Day / Week history view and scroll-back on the trading charts. off: trading charts stay as they are (the fail-safe for real trading). sim: Replay, Stepwise and Paper sessions only. all: every session including Real. Analysis, Patterns and Browse are not affected.'
    },
    select('trading_roc_ratio_mode', 'Indicator ratio display', [
      'normalized',
      'raw'
    ]),
    toggle('override_session_enabled', 'Override previous sessions'),
    select('max_price_mode', 'Options price selection', ['otm', 'threshold']),
    number('max_price_threshold_ce', 'CE maximum price (₹)', 1),
    number('max_price_threshold_pe', 'PE maximum price (₹)', 1)
  ],
  Trading: [
    toggle('kotak_automated_protection_enabled', 'Automatic Kotak SL placement and cancelled-exit recovery (off: manage SLs manually)'),
    select('desktop_order_size_mode', 'Order sizing', [
      'quantity',
      'funds_ratio',
      'risk_ratio'
    ]),
    toggle('merge_exit_orders_on_consolidate', 'Merge exit orders when consolidating (Move SL / Move to Limit)'),
    toggle(
      'next_expiry_on_expiry_day',
      'Next expiry on expiry days',
      "On the day an options contract expires, new Paper, Real, Replay and Stepwise sessions use the next expiry's contracts instead, because expiry days are volatile. Sessions already started keep their contracts. Browse and the analysis screens always show the real expiry."
    ),
    toggle('candle_alert_enabled', 'Candle-close sound alert (Replay, Paper, Real)'),
    select('candle_alert_interval_min', 'Alert candle interval', ['1', '3', '5', '10', '15', '30']),
    number('candle_alert_seconds_before', 'Alert seconds before candle end', 1, 600),
    ...(['l', 'm', 'h'] as const).flatMap((size) => [
      number(
        `quantity_${size}`,
        `Quantity ${size.toUpperCase()}`,
        1,
        undefined,
        1
      ),
      number(
        `funds_ratio_${size}_pct`,
        `Capital ${size.toUpperCase()} (%)`,
        0.1,
        100,
        0.1,
        100
      ),
      number(
        `risk_ratio_${size}_pct`,
        `Risk ${size.toUpperCase()} (%)`,
        0.01,
        100,
        0.01
      )
    ]),
    number('default_sl_pct', 'Default stoploss (%)', 1, 50, 1, 100),
    number(
      'target_deviation_pct',
      'Target / Market Limit Gap (%)',
      0,
      10,
      0.1,
      100
    ),
    number(
      'stoploss_limit_gap_pct',
      'Stoploss Trigger-to-Limit Gap (%)',
      0,
      10,
      0.1,
      100
    ),
    number(
      'brokerage_per_order',
      'Brokerage per order (₹)',
      0,
      undefined,
      0.01
    ),
    number(
      'entry_auto_sl_delay_sec',
      'Entry auto-stoploss delay (seconds)',
      1,
      30
    ),
    select('context_menu_sl_mode', 'Right-click SL direction', [
      'longOnly',
      'both'
    ])
  ],
  Analytics: [
    toggle('auto_start_event_snapshots', 'Automatically start event snapshots'),
    toggle('auto_start_recording', 'Start screen recording when a session starts', 'The screen-share picker opens when you press Start so you can choose what to record; recording stops by itself shortly after the session ends. The picker is answered each time.'),
    select('analysis_price_source', 'Trade analysis price source', [
      'options',
      'underlying'
    ]),
    select('analysis_label_view', 'Label Trades view', ['one_by_one', 'all']),
    toggle('experimental_patterns_enabled', 'Experimental pattern detection')
  ],
  Strategies: [
    select('strategy_interval_secs', 'Strategy candle interval (seconds)', [
      '120',
      '180',
      '300'
    ]),
    select('autostop_trigger_type', 'AutoStop trigger', ['bar', 'deviation']),
    number(
      'autostop_deviation_pct',
      'AutoStop deviation from close (%)',
      0,
      20,
      0.1
    ),
    select('breakeven_mode', 'BreakEven action', ['shift_sl', 'limit_order']),
    number('target_profit_buffer_ticks', 'Target profit buffer ticks', 1, 5),
    toggle('aggr_sl_only_in_profit', 'Aggressive SL only in profit')
  ],
  'Desktop Options': [
    toggle('desktop_hide_chart_labels', 'Hide chart labels'),
    toggle('desktop_confirm_flatten', 'Confirm Flatten')
  ],
  Sharing: [
    {
      key: 'pattern_share_emails',
      label: 'Pattern sharing emails (comma separated)',
      type: 'text'
    },
    {
      key: 'fine_structure_share_emails',
      label: 'Fine-structure sharing emails (comma separated)',
      type: 'text'
    }
  ]
}
/** Card title per setting key; a tab's cards appear in the order their first field appears. */
const FIELD_GROUPS: Record<string, string> = {
  desktop_pnl_display_mode: 'P&L and indicators', pnl_max_win_pct: 'P&L and indicators', show_bar_pnl_label: 'P&L and indicators',
  trading_roc_ratio_mode: 'P&L and indicators',
  historical_days: 'Sessions', history_tools_on_trading_charts: 'Sessions', override_session_enabled: 'Sessions',
  max_price_mode: 'Option selection', max_price_threshold_ce: 'Option selection', max_price_threshold_pe: 'Option selection',
  kotak_automated_protection_enabled: 'Broker protection',
  desktop_order_size_mode: 'Order sizing',
  default_sl_pct: 'Stoploss and targets', target_deviation_pct: 'Stoploss and targets', stoploss_limit_gap_pct: 'Stoploss and targets',
  entry_auto_sl_delay_sec: 'Stoploss and targets', context_menu_sl_mode: 'Stoploss and targets', merge_exit_orders_on_consolidate: 'Stoploss and targets',
  brokerage_per_order: 'Costs',
  next_expiry_on_expiry_day: 'Expiry',
  candle_alert_enabled: 'Candle-close alert', candle_alert_interval_min: 'Candle-close alert', candle_alert_seconds_before: 'Candle-close alert',
  auto_start_event_snapshots: 'Snapshots and recording', auto_start_recording: 'Snapshots and recording',
  analysis_price_source: 'Analysis', analysis_label_view: 'Analysis', experimental_patterns_enabled: 'Analysis',
  strategy_interval_secs: 'AutoStop and strategies', autostop_trigger_type: 'AutoStop and strategies', autostop_deviation_pct: 'AutoStop and strategies',
  breakeven_mode: 'AutoStop and strategies', target_profit_buffer_ticks: 'AutoStop and strategies', aggr_sl_only_in_profit: 'AutoStop and strategies',
  desktop_hide_chart_labels: 'Chart', desktop_confirm_flatten: 'Chart',
  pattern_share_emails: 'Share with accounts', fine_structure_share_emails: 'Share with accounts'
}
const groupOf = (key: string) => FIELD_GROUPS[key] ?? (/^(quantity|funds_ratio|risk_ratio)_[lmh]/.test(key) ? 'Order sizing' : undefined)

export const sharedSettingsSections: Record<string, SettingsField[]> = Object.fromEntries(
  Object.entries(rawSections).map(([section, fields]) => [section, fields.map(field => ({ ...field, group: groupOf(field.key) }))])
)

/** Fields of a tab grouped into cards, in order of first appearance. */
export function settingsGroups(fields: SettingsField[]): { title: string; fields: SettingsField[] }[] {
  const groups: { title: string; fields: SettingsField[] }[] = []
  for (const field of fields) {
    const title = field.group ?? 'Other'
    const existing = groups.find(group => group.title === title)
    if (existing) existing.fields.push(field)
    else groups.push({ title, fields: [field] })
  }
  return groups
}

export function sectionSettings(
  section: string,
  draft: Record<string, unknown>
): Record<string, unknown> {
  const values = Object.fromEntries(
    (sharedSettingsSections[section] ?? []).map((field) => [
      field.key,
      draft[field.key]
    ])
  )
  if (section === 'Analytics')
    values.trade_labeling_mode_by_type = draft.trade_labeling_mode_by_type
  return values
}

/** Preferences map to strategy request fields; AutoStop deviation remains percentage points. */
export function strategySettingsPayload(
  settings: Record<string, unknown>
): Record<string, unknown> {
  return {
    autostop_trigger_type: settings.autostop_trigger_type,
    autostop_deviation_pct: settings.autostop_deviation_pct,
    breakeven_mode: settings.breakeven_mode,
    target_profit_buffer_ticks: settings.target_profit_buffer_ticks,
    only_in_profit: settings.aggr_sl_only_in_profit
  }
}

export function settingsWalletContext(
  mode: string,
  runDate: string,
  marketDate: string
) {
  const desktopMode = mode === 'Browse' ? 'paper' : mode.toLowerCase()
  const date = desktopMode === 'paper' ? marketDate : runDate
  return {
    desktopMode,
    date,
    label: `${desktopMode === 'paper' ? 'Paper' : mode} wallet — ${date}`
  }
}
