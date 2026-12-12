/** Desktop Settings UI: every tab renders as cards and rows without overflow; GuardRails switches grey out their fields and
 * Save sends the same keys as before. Synthetic requests only. Screenshots go to $SETTINGS_SHOTS (optional). */
import { build } from '../windowsapp/node_modules/esbuild/lib/main.js'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve, extname } from 'node:path'
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core')
const root = resolve(new URL('..', import.meta.url).pathname), dir = await mkdtemp(join(tmpdir(), 'settings-ui-'))
const shots = process.env.SETTINGS_SHOTS
if (shots) await mkdir(shots, { recursive: true })
await build({
  stdin: {
    contents: `import React from 'react'; import { createRoot } from 'react-dom/client'
import { DesktopSettingsModal as Modal } from '${root}/windowsapp/src/DesktopSettingsModal'
import '${root}/windowsapp/src/styles.css'
const chart = { background: '#0b0f14', textColor: '#d1d5db', gridColor: '#1f2937', gridOpacity: .4, gridStyle: 'solid', gridSize: 1, movingAverageType: 'EMA', movingAveragePeriods: '9,21', showChartInfo: true, liveProvider: 'breeze', horizontalLineColor: '#fff', horizontalLineWidth: 1, trendLineColor: '#fff', trendLineWidth: 1, drawingLineColor: '#fff', drawingLineWidth: 1, drawingFillColor: '#fff', drawingFillOpacity: .2 }
const user = window.__user
window.__calls = []
const request = async (path) => path === 'profile' ? { email: 'a@b.c', is_admin: true, real_trading_enabled: true } : path.includes('whitelist') ? [] : path.includes('stream-source') ? { source: 'breeze' } : path.includes('historical-source') ? { source: 'breeze', allow_fallback: true } : path.startsWith('admin/holidays') ? { added: [{ date: '2026-11-11', note: 'Special closure' }], built_in: ['2026-11-24'], all: [{ date: '2026-11-11', note: 'Special closure', source: 'added' }, { date: '2026-11-24', note: '', source: 'nse' }] } : path === 'admin/scripts' ? { version: 1, updated: '2026-12-03', scripts: [] } : path.includes('status') ? { authenticated: true, broker: 'kotak' } : {}
createRoot(document.getElementById('root')).render(<Modal settings={chart} loadSettings={async () => user} loadChartSettings={async () => chart}
  onSave={async () => {}} onSaveTradingSettings={async (v) => { window.__calls.push(['trading', v]); return v }}
  saveGuardrails={async (v) => { window.__calls.push(['guardrails', v]); return v }} accountRequest={request}
  resetWallet={async () => {}} walletResetDisabled={false} walletResetContext="Replay wallet — 2026-06-01" onClose={() => {}} />)`,
    resolveDir: root, loader: 'tsx',
  },
  bundle: true, outdir: dir, format: 'esm', jsx: 'automatic', nodePaths: [root + '/windowsapp/node_modules'],
  loader: { '.css': 'css', '.svg': 'dataurl', '.png': 'dataurl' }, define: { 'import.meta.env': '{}' }, logLevel: 'error',
})
const guard = {
  guardrail_block_bars: 2, guardrail_cooldown_enabled: true, guardrail_cooldown_losses: 3, guardrail_cooldown_block_bars: 2,
  guardrail_ban_enabled: true, guardrail_ban_capital_pct: 12, guardrail_ban_halfway_alert_enabled: true, high_tier_pnl_threshold_pct: 5,
  guardrail_ban_loss_trade_pct: 60, guardrail_ban_min_trades: 5, guardrail_maxsize_enabled: false, guardrail_maxsize_alert_enabled: true,
  guardrail_maxsize_mode: 'percentage', guardrail_maxsize_pct: 80, guardrail_maxsize_value: 50000, guardrail_maxentry_enabled: true,
  guardrail_maxentry_mode: 'value', guardrail_maxentry_pct: 30, guardrail_maxentry_value: 20000, guardrail_mingap_enabled: false,
  guardrail_mingap_minutes: 5, guardrail_timing_enabled: false, guardrail_timing_interval_min: 3, guardrail_timing_window_secs: 10,
  guardrail_labels_sim: false, guardrail_labels_stepwise: true, guardrail_labels_paper: false,
}
const user = {
  ...guard, desktop_pnl_display_mode: 'milestones', pnl_max_win_pct: 5, show_bar_pnl_label: true, historical_days: 2, trading_roc_ratio_mode: 'normalized',
  override_session_enabled: true, max_price_mode: 'threshold', max_price_threshold_ce: 50, max_price_threshold_pe: 50,
  kotak_automated_protection_enabled: true, desktop_order_size_mode: 'funds_ratio', merge_exit_orders_on_consolidate: true, next_expiry_on_expiry_day: false,
  candle_alert_enabled: true, candle_alert_interval_min: 3, candle_alert_seconds_before: 10,
  quantity_l: 1, quantity_m: 2, quantity_h: 3, funds_ratio_l_pct: .05, funds_ratio_m_pct: .1, funds_ratio_h_pct: .2, risk_ratio_l_pct: .01, risk_ratio_m_pct: .02, risk_ratio_h_pct: .03,
  default_sl_pct: .1, target_deviation_pct: .01, stoploss_limit_gap_pct: .01, brokerage_per_order: 20, entry_auto_sl_delay_sec: 3, context_menu_sl_mode: 'longOnly',
  auto_start_event_snapshots: false, auto_start_recording: false, analysis_price_source: 'options', analysis_label_view: 'one_by_one', experimental_patterns_enabled: false,
  trade_labeling_mode_by_type: { stepwise: 'popup', sim: 'off', paper: 'button', real: 'popup' },
  strategy_interval_secs: 180, autostop_trigger_type: 'bar', autostop_deviation_pct: 1, breakeven_mode: 'shift_sl', target_profit_buffer_ticks: 2, aggr_sl_only_in_profit: true,
  desktop_hide_chart_labels: false, desktop_confirm_flatten: true, pattern_share_emails: '', fine_structure_share_emails: '', pnl_target_levels: '0,3,6',
}
await writeFile(dir + '/index.html', `<div id="root"></div><script>window.__user=${JSON.stringify(user)}</script><link rel="stylesheet" href="/stdin.css"><script type="module" src="/stdin.js"></script>`)
const types = { '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer(async (req, res) => {
  try { const path = req.url === '/' ? '/index.html' : req.url; res.setHeader('Content-Type', types[extname(path)] ?? 'text/html'); res.end(await readFile(dir + path)) } catch { res.statusCode = 404; res.end() }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] })
try {
  for (const width of [1100, 700]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } }), errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.getByRole('tab', { name: 'General' }).waitFor()
    await page.getByRole('status').filter({ hasText: 'Loading' }).waitFor({ state: 'detached' }).catch(() => {})
    const tabs = await page.getByRole('tab').allInnerTexts()
    for (const name of tabs) {
      await page.getByRole('tab', { name, exact: true }).click()
      await page.waitForTimeout(80)
      const overflow = await page.evaluate(() => { const el = document.querySelector('.settings-scroll'); if (!el) return 1e6; return el.scrollWidth - el.clientWidth })
      assert.ok(overflow <= 1, `${name} overflows horizontally by ${overflow}px at ${width}px`)
      if (shots) await page.screenshot({ path: `${shots}/${width}-${name.replace(/\W+/g, '_')}.png` })
    }
    if (width === 1100) {
      await page.getByRole('tab', { name: 'GuardRails', exact: true }).click()
      assert.equal(await page.getByRole('checkbox', { name: 'Enable Cooldown' }).isChecked(), true)
      assert.equal(await page.getByLabel('Consecutive losses').isDisabled(), false)
      await page.getByRole('checkbox', { name: 'Enable Cooldown' }).uncheck()
      assert.equal(await page.getByLabel('Consecutive losses').isDisabled(), true, 'switching Cooldown off disables its fields')
      assert.equal(await page.getByRole('checkbox', { name: 'Enable Max size' }).isChecked(), false)
      assert.equal(await page.getByLabel('Max size % of capital').isDisabled(), true)
      assert.equal(await page.getByLabel('Max per entry ₹').count(), 1, 'Value mode shows only the rupee amount')
      assert.equal(await page.getByLabel('Max per entry % of capital').count(), 0)
      await page.getByRole('checkbox', { name: 'Enable Cooldown' }).check()
      await page.getByRole('button', { name: 'Save settings' }).click()
      await page.waitForFunction(() => window.__calls.length > 0)
      const [kind, saved] = await page.evaluate(() => window.__calls.find(c => c[0] === 'guardrails'))
      assert.equal(kind, 'guardrails')
      for (const key of Object.keys(guard)) assert.ok(key in saved, `${key} is saved`)
      assert.deepEqual(Object.keys(saved).sort(), Object.keys(guard).sort())
      assert.equal(saved.guardrail_cooldown_enabled, true)
      assert.equal(saved.guardrail_maxentry_pct, 30, 'the hidden amount keeps its value')
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('Desktop settings UI check passed')
} finally { await browser.close(); server.close() }
