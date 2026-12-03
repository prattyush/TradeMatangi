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
  ['guardrail_timing_enabled', 'Enable order timing (orders, stoploss and strategy changes only inside the window around a bar close; cancels, Flatten, AI Helper and starting an AutoStop are never held back)'],
  ['guardrail_timing_interval_min', 'Order timing candle interval (3 or 5 minutes)', 3, 5, 2],
  ['guardrail_labels_sim', 'Label before restart: no new Replay session while an earlier Replay session has an unlabelled closed trade'],
  ['guardrail_labels_stepwise', 'Label before restart: no new Stepwise session while an earlier Stepwise session has an unlabelled closed trade'],
  ['guardrail_labels_paper', 'Label before restart: no new Paper session while an earlier Paper session has an unlabelled closed trade (Real is never held back)'],
  ['guardrail_timing_window_secs', 'Order timing window: seconds before and after a bar close (10 to 30)', 10, 30, 5],
] as const

export function GuardrailFields({ draft, onChange }: { draft: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void }) {
  return <section className="settings-section"><strong>GuardRails & Block</strong><p>Changes apply to new sessions. Block pauses trading for the current bar plus the configured additional bars. Restrictions cannot be overridden.</p><div className="picker-fields">{guardrailFields.map(([key, label, min, max, step]) => <label key={key}>{label}{key.endsWith('_enabled') || key.startsWith('guardrail_labels_') ? <input type="checkbox" checked={Boolean(draft[key])} onChange={e => onChange({ ...draft, [key]: e.target.checked })} /> : key === 'guardrail_timing_window_secs' ? <select value={String(draft[key] ?? 10)} onChange={e => onChange({ ...draft, [key]: Number(e.target.value) })}>{[10, 15, 20, 25, 30].map(secs => <option key={secs} value={secs}>{secs} seconds ({secs * 2} s in all)</option>)}</select> : key.endsWith('_mode') ? <select value={String(draft[key])} onChange={e => onChange({ ...draft, [key]: e.target.value })}><option value="percentage">Percentage</option><option value="value">Value</option></select> : <input type="number" required min={min} max={max} step={step} value={String(draft[key] ?? '')} onChange={e => onChange({ ...draft, [key]: e.target.value === '' ? '' : Number(e.target.value) })} />}</label>)}</div></section>
}
