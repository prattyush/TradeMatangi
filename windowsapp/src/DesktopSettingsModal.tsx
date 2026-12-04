import BehaviorQuestionsManager from '../../shared/analysis/behavior/BehaviorQuestionsManager'
import type { BehaviorApi } from '../../shared/analysis/behavior/types'
import RealBrokerRestrictionSetting from '../../shared/RealBrokerRestrictionSetting'
import HolidaysAdmin from '../../shared/admin/HolidaysAdmin'
import { serverDetail, type HolidayApi, type HolidayList } from '../../shared/admin/holidayModel'
import ScriptsCatalogue from '../../shared/admin/ScriptsCatalogue'
import KotakLoginDialog from './KotakLoginDialog'
import RealSessionList, { type RealBookRequest } from '../../shared/RealSessionList'
import HistorySharingSettings, { type HistorySharingState } from '../../shared/analysis/HistorySharingSettings'
import { Fragment, useCallback, useEffect, useState } from 'react'
import { GuardrailFields, guardrailFields } from './GuardrailSettings'
import { SettingRow, SettingsCard, SettingsPage, Switch } from './settingsUi'
import {
  sharedSettingsSections,
  sectionSettings,
  settingsGroups,
  type SettingsField
} from './settingsFields'

export interface ChartSettings {
  background: string
  textColor: string
  gridColor: string
  gridOpacity: number
  gridStyle: 'solid' | 'dashed'
  gridSize: number
  movingAverageType: 'MA' | 'EMA'
  movingAveragePeriods: string
  showChartInfo: boolean
  liveProvider: 'breeze'
  horizontalLineColor: string
  horizontalLineWidth: number
  trendLineColor: string
  trendLineWidth: number
  drawingLineColor: string
  drawingLineWidth: number
  drawingFillColor: string
  drawingFillOpacity: number
}
export type AccountRequest = <T>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: Record<string, unknown>
) => Promise<T>
interface Profile {
  email: string
  is_admin: boolean
  real_trading_enabled: boolean
}
interface Props {
  settings: ChartSettings
  loadSettings: () => Promise<Record<string, unknown>>
  loadChartSettings: () => Promise<ChartSettings>
  onSave: (settings: ChartSettings) => Promise<void>
  onSaveTradingSettings: (
    settings: Record<string, unknown>
  ) => Promise<Record<string, unknown>>
  saveGuardrails: (
    settings: Record<string, unknown>
  ) => Promise<Record<string, unknown>>
  accountRequest: AccountRequest
  /** Behavior questions (Settings → Analytics). Absent => the section is hidden. */
  behaviorApi?: BehaviorApi
  resetWallet: (amount: number) => Promise<void>
  walletResetDisabled: boolean
  walletResetContext?: string
  onClose: () => void
}

const optionLabels: Record<string, string> = {
  currency: 'Currency',
  percent: 'Percentage',
  quantity: 'Quantity',
  funds_ratio: 'Capital %',
  risk_ratio: 'Risk %',
  longOnly: 'Long Only',
  both: 'Both Long & Short',
  otm: 'OTM',
  threshold: 'Price Threshold',
  normalized: 'Normalized',
  raw: 'Raw',
  bar: 'Bar High / Low',
  deviation: '% from Close',
  shift_sl: 'Shift stoploss',
  limit_order: 'Place limit order',
  options: 'Options',
  underlying: 'Underlying',
  milestones: 'Milestones',
  one_by_one: 'One by one',
  all: 'All',
  off: 'Off',
  popup: 'Popup',
  button: 'Button',
  '120': '2 min',
  '180': '3 min',
  '300': '5 min',
  '1': '1 min',
  '10': '10 min',
  '15': '15 min',
  '30': '30 min'
}
const tokenLabels: Record<string, string> = {
  icici_session: 'ICICI session token',
  kite_access: 'Kite access token',
  fyers_access: 'Fyers access token',
  fyers_refresh: 'Fyers refresh token'
}

/** The control for one setting (no label): a switch, a select, a number (shown scaled) or a text box. The `aria-label` is the field label. */
function SettingInput({
  field,
  value,
  onChange,
  disabled = false
}: {
  field: SettingsField
  value: unknown
  onChange: (value: unknown) => void
  disabled?: boolean
}) {
  if (field.type === 'boolean')
    return <Switch label={field.label} checked={Boolean(value)} disabled={disabled} onChange={onChange} />
  if (field.type === 'select')
    return (
      <select
        aria-label={field.label}
        value={String(value ?? '')}
        disabled={disabled}
        onChange={(e) =>
          onChange(
            field.key === 'strategy_interval_secs' ||
              field.key === 'candle_alert_interval_min'
              ? Number(e.target.value)
              : e.target.value
          )
        }
      >
        {field.options?.map((option) => (
          <option key={option} value={option}>
            {optionLabels[option] ?? option}
          </option>
        ))}
      </select>
    )
  if (field.type === 'number')
    return (
      <input
        aria-label={field.label}
        type="number"
        required
        disabled={disabled}
        min={field.min}
        max={field.max}
        step={field.step}
        value={value === '' ? '' : Number(value) * (field.scale ?? 1)}
        onChange={(e) =>
          onChange(
            e.target.value === ''
              ? ''
              : Number(e.target.value) / (field.scale ?? 1)
          )
        }
      />
    )
  return <input aria-label={field.label} disabled={disabled} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
}

/** A switch's long explanation in brackets, "Label (what it does)", becomes a muted hint under a short label. */
function splitLabel(field: SettingsField): { label: string; hint?: string } {
  const match = field.type === 'boolean' ? /^(.*?) \((.{14,})\)$/.exec(field.label) : null
  return match ? { label: match[1], hint: match[2][0].toUpperCase() + match[2].slice(1) } : { label: field.label }
}

function SettingControl({
  field,
  value,
  onChange,
  disabled = false,
  displayLabel
}: {
  field: SettingsField
  value: unknown
  onChange: (value: unknown) => void
  disabled?: boolean
  displayLabel?: string
}) {
  const { label, hint } = splitLabel(field)
  return (
    <SettingRow label={displayLabel ?? label} hint={hint} title={field.help}>
      <SettingInput field={field} value={value} onChange={onChange} disabled={disabled} />
    </SettingRow>
  )
}

export function DesktopSettingsModal({
  settings,
  loadSettings,
  loadChartSettings,
  onSave,
  onSaveTradingSettings,
  saveGuardrails,
  accountRequest,
  behaviorApi,
  resetWallet,
  walletResetDisabled,
  walletResetContext,
  onClose
}: Props) {
  const [draft, setDraft] = useState(settings)
  const [userDraft, setUserDraft] = useState<Record<string, unknown>>({})
  const sharingRequest = useCallback((method: 'GET'|'PUT', emails?: string[]) => accountRequest<HistorySharingState>('real-history-sharing',method,method==='PUT'?{emails}:{}),[accountRequest])
  const [tab, setTab] = useState('General')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [walletAmount, setWalletAmount] = useState('150000')
  const [showKotakLogin, setShowKotakLogin] = useState(false)
  const [brokerStatus, setBrokerStatus] = useState<Record<string, boolean>>({})
  const [realActiveSession, setRealActiveSession] = useState(false)
  const realBookRequest = useCallback<RealBookRequest>(<T,>(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>) => accountRequest<T>(`broker/${path}`, method, body), [accountRequest])
  const [brokerError, setBrokerError] = useState('')
  const [tokens, setTokens] = useState<Record<string, string | null>>({})
  const [tokenDraft, setTokenDraft] = useState<Record<string, string>>({})
  const [streamSource, setStreamSource] = useState('kite')
  const [historical, setHistorical] = useState({
    source: 'breeze',
    allow_fallback: false
  })
  const [whitelist, setWhitelist] = useState<Array<{ email: string }>>([])
  const [email, setEmail] = useState('')
  const [passwords, setPasswords] = useState({
    old: '',
    next: '',
    confirm: ''
  })

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadFailed(false)
    setStatus('')
    void (async () => {
      try {
        const [user, chart, info] = await Promise.all([
          loadSettings(),
          loadChartSettings(),
          accountRequest<Profile>('profile', 'GET')
        ])
        let adminData:
          | [
              Record<string, string | null>,
              { source: string },
              { source: string; allow_fallback: boolean },
              Array<{ email: string }>
            ]
          | null = null
        if (info.is_admin)
          adminData = await Promise.all([
            accountRequest<Record<string, string | null>>(
              'admin/tokens',
              'GET'
            ),
            accountRequest<{ source: string }>('admin/stream-source', 'GET'),
            accountRequest<{ source: string; allow_fallback: boolean }>(
              'admin/historical-source',
              'GET'
            ),
            accountRequest<Array<{ email: string }>>(
              'admin/real-trading/whitelist',
              'GET'
            )
          ])
        if (!active) return
        setUserDraft(user)
        setDraft(chart)
        setProfile(info)
        if (adminData) {
          setTokens(adminData[0])
          setStreamSource(adminData[1].source)
          setHistorical(adminData[2])
          setWhitelist(adminData[3])
        }
      } catch (error) {
        if (active) {
          setLoadFailed(true)
          setStatus(String(error))
        }
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [attempt])

  useEffect(() => {
    if (!profile?.real_trading_enabled) return
    let active = true
    void accountRequest<{ broker: string; authenticated: boolean; active_session_id?: string | null }>('broker/status', 'GET').then(v => { if (active) { setRealActiveSession(Boolean(v.active_session_id)); setBrokerStatus(current => ({ ...current, [v.broker]: v.authenticated })) } }).catch(() => { if (active) setRealActiveSession(true) })
    void Promise.all(
      ['kotak', 'breeze'].map(async (broker) => {
        try {
          const value = await accountRequest<{ authenticated: boolean }>(
            `${broker}/status`,
            'GET'
          )
          if (active)
            setBrokerStatus((current) => ({
              ...current,
              [broker]: value.authenticated
            }))
        } catch (error) {
          if (active) setBrokerError(String(error))
        }
      })
    )
    return () => {
      active = false
    }
  }, [profile, attempt])

  const action = async (run: () => Promise<void>, message: string) => {
    setSaving(true)
    setStatus('')
    try {
      await run()
      setStatus(message)
    } catch (error) {
      setStatus(String(error))
    } finally {
      setSaving(false)
    }
  }
  const tierGroups: [string, string, string, string][] = [
    ['quantity_l', 'quantity_m', 'quantity_h', 'Quantity'],
    ['funds_ratio_l_pct', 'funds_ratio_m_pct', 'funds_ratio_h_pct', 'Capital %'],
    ['risk_ratio_l_pct', 'risk_ratio_m_pct', 'risk_ratio_h_pct', 'Risk %']
  ]
  const save = async () => {
    if (tab === 'Trading') {
      for (const [lowKey, midKey, highKey, label] of tierGroups) {
        const low = Number(userDraft[lowKey])
        const mid = Number(userDraft[midKey])
        const high = Number(userDraft[highKey])
        if (!(low < mid && mid < high)) {
          setStatus(`${label} tiers must be strictly increasing: Low < Medium < High`)
          return
        }
      }
    }
    await action(async () => {
      if (tab === 'Drawing & Display') {
        await onSave(draft)
        setUserDraft(
          await onSaveTradingSettings({
            pnl_target_levels: String(userDraft.pnl_target_levels ?? '')
          })
        )
      }
      else if (tab === 'GuardRails') {
        const saved = await saveGuardrails(
          Object.fromEntries(
            guardrailFields.map(([key]) => [key, userDraft[key]])
          )
        )
        setUserDraft((current) => ({ ...current, ...saved }))
      } else
        setUserDraft(
          await onSaveTradingSettings(sectionSettings(tab, userDraft))
        )
    }, 'Settings saved')
  }
  const brokerControls = (
    <section className="settings-section">
      <strong>Broker connection</strong>
      <div className="settings-section-body">
      <p>Execution: {String(userDraft.real_execution_broker ?? 'kotak') === 'kite' ? `Kite · ${brokerStatus.kite === undefined ? 'Checking…' : brokerStatus.kite ? 'Connected' : 'Not connected; check the Kite token in Admin'}` : 'Kotak Neo'}</p>
      </div>
      <div className="picker-fields">
      <label>Real execution broker<select value={String(userDraft.real_execution_broker ?? 'kotak')} disabled={loading || loadFailed || saving} onChange={event => { const broker = event.target.value; void onSaveTradingSettings({ real_execution_broker: broker }).then(value => setUserDraft(current => ({ ...current, ...value }))).catch(error => setBrokerError(String(error))) }}><option value="kotak">Kotak Neo</option><option value="kite">Kite (Zerodha)</option></select></label>
      </div>
      <div className="settings-section-body">
      {realActiveSession && <small>Changing the default broker affects new sessions. Existing sessions keep their broker.</small>}
      </div>
      <div className="settings-section-pad">
        <RealSessionList key={String(userDraft.real_execution_broker)} request={realBookRequest} />
      </div>
      <div className="settings-section-body">
      <p>
        Kotak Neo:{' '}
        {brokerStatus.kotak === undefined
          ? 'Checking…'
          : brokerStatus.kotak
            ? 'Connected'
            : 'Disconnected'}
        . ICICI Breeze:{' '}
        {brokerStatus.breeze === undefined
          ? 'Checking…'
          : brokerStatus.breeze
            ? 'Connected'
            : 'Disconnected'}
        .
      </p>
      {brokerError && <p role="alert">{brokerError}</p>}
      <button type="button" disabled={loading || loadFailed || saving} onClick={()=>setShowKotakLogin(true)}>Connect Kotak Neo</button>
      </div>
      {showKotakLogin && <KotakLoginDialog request={accountRequest} onCancel={()=>setShowKotakLogin(false)} onConnected={()=>{setShowKotakLogin(false);setBrokerStatus(current=>({...current,kotak:true}));setBrokerError('');setStatus('Kotak connected')}}/>}
    </section>
  )
  const tabs = [
    ...Object.keys(sharedSettingsSections),
    'GuardRails',
    'Drawing & Display',
    ...(profile?.is_admin ? ['Admin', 'Holidays', 'Scripts'] : []),
    'Profile'
  ]
  const preferenceTab = tab !== 'Admin' && tab !== 'Holidays' && tab !== 'Scripts' && tab !== 'Profile'
  const holidayCall = async (path: string, method: 'GET' | 'POST' | 'DELETE', body?: Record<string, unknown>) => {
    try { return await accountRequest<HolidayList>(path, method, body) }
    catch (error) { throw new Error(serverDetail(error instanceof Error ? error.message : String(error))) }
  }
  const holidayApi: HolidayApi = {
    list: () => holidayCall('admin/holidays', 'GET'),
    add: (date, note) => holidayCall('admin/holidays', 'POST', { date, note }),
    remove: (date) => holidayCall(`admin/holidays/${encodeURIComponent(date)}`, 'DELETE')
  }
  const sharedGroups = settingsGroups(
    (sharedSettingsSections[tab] ?? []).filter(
      (field) => field.key !== 'kotak_automated_protection_enabled' || profile?.real_trading_enabled === true
    )
  )
  const setSetting = (field: SettingsField, value: unknown) => {
    if (field.key === 'kotak_automated_protection_enabled') {
      void action(async () => {
        const saved = await onSaveTradingSettings({ [field.key]: value })
        if (saved[field.key] !== value) throw new Error('Backend did not confirm the Kotak automation switch')
        setUserDraft((current) => ({ ...current, [field.key]: value }))
      }, 'Kotak automation setting saved')
      return
    }
    setUserDraft((current) => ({ ...current, [field.key]: value }))
  }
  const tabIntro =
    tab === 'General' ? 'Indicator ratio and automatic option-selection preferences currently apply to the website. Milestones P&L display shows the day as thirds of Max win (set here) and Max loss (the GuardRails capital loss limit) instead of numbers.'
    : tab === 'Analytics' ? 'These preferences are shared with the website. Features without a desktop interface currently apply there.'
    : tab === 'Sharing' ? 'Share patterns and fine structures with registered accounts, and manage who can see your real-trading history below.'
    : tab === 'Strategies' ? 'Applies to new strategies. Strategy candles are independent of chart display intervals; candle interval applies to new sessions.'
    : tab === 'Trading' ? `Sizing applies to new sessions. Limit gaps apply to new orders and trigger edits; pending orders retain their prices.${profile?.real_trading_enabled ? ' The Kotak automation switch saves immediately and applies during trading. When off, manage SLs manually. Existing broker orders remain active; requests already sent may finish.' : ''}`
    : undefined
  return (
    <div className="modal-backdrop">
      <section
        className="instrument-modal desktop-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <header>
          <strong>Settings</strong>
          <button type="button" aria-label="Close settings" onClick={onClose}>
            ×
          </button>
        </header>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="settings-layout">
            <nav role="tablist" aria-label="Settings sections">
              {tabs.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  className={tab === name ? 'selected' : ''}
                  onClick={() => setTab(name)}
                >
                  {name}
                </button>
              ))}
            </nav>
            <fieldset
              className="settings-scroll"
              disabled={loading || loadFailed || saving}
            >
              <section hidden={tab !== 'Drawing & Display'} className="settings-page">
               <div className="settings-card">
                <header className="settings-card-head"><div><h3>Chart display</h3><p>Colours, grid, moving averages and drawing styles of the charts.</p></div></header>
                <div className="settings-card-body settings-rows">
                  <label>
                    Background
                    <input
                      type="color"
                      value={draft.background}
                      onChange={(event) =>
                        setDraft({ ...draft, background: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Text color
                    <input
                      type="color"
                      value={draft.textColor}
                      onChange={(event) =>
                        setDraft({ ...draft, textColor: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Grid color
                    <input
                      type="color"
                      value={draft.gridColor}
                      onChange={(event) =>
                        setDraft({ ...draft, gridColor: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Grid opacity{' '}
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.02"
                      value={draft.gridOpacity}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          gridOpacity: Number(event.target.value)
                        })
                      }
                    />
                    {Math.round(draft.gridOpacity * 100)}%
                  </label>
                  <label>
                    Grid style
                    <select
                      value={draft.gridStyle}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          gridStyle: event.target
                            .value as ChartSettings['gridStyle']
                        })
                      }
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                    </select>
                  </label>
                  <label>
                    Grid thickness
                    <select
                      value={draft.gridSize}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          gridSize: Number(event.target.value)
                        })
                      }
                    >
                      <option value="1">1px</option>
                      <option value="2">2px</option>
                    </select>
                  </label>
                  <label>
                    Moving average
                    <select
                      value={draft.movingAverageType}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          movingAverageType: event.target
                            .value as ChartSettings['movingAverageType']
                        })
                      }
                    >
                      <option value="MA">Simple MA</option>
                      <option value="EMA">Exponential MA</option>
                    </select>
                  </label>
                  <label>
                    MA/EMA periods
                    <input
                      value={draft.movingAveragePeriods}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          movingAveragePeriods: event.target.value.replace(
                            /[^0-9,]/g,
                            ''
                          )
                        })
                      }
                      placeholder="5,10,20"
                    />
                  </label>
                  <label>
                    Horizontal line color
                    <input
                      type="color"
                      value={draft.horizontalLineColor}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          horizontalLineColor: event.target.value
                        })
                      }
                    />
                  </label>
                  <label>
                    Horizontal line width
                    <select
                      value={draft.horizontalLineWidth}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          horizontalLineWidth: Number(event.target.value)
                        })
                      }
                    >
                      <option value="1">1px</option>
                      <option value="2">2px</option>
                      <option value="3">3px</option>
                      <option value="4">4px</option>
                    </select>
                  </label>
                  <label>
                    Trend line color
                    <input
                      type="color"
                      value={draft.trendLineColor}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          trendLineColor: event.target.value
                        })
                      }
                    />
                  </label>
                  <label>
                    Trend line width
                    <select
                      value={draft.trendLineWidth}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          trendLineWidth: Number(event.target.value)
                        })
                      }
                    >
                      <option value="1">1px</option>
                      <option value="2">2px</option>
                      <option value="3">3px</option>
                      <option value="4">4px</option>
                    </select>
                  </label>
                  <label>
                    Other drawing line
                    <input
                      type="color"
                      value={draft.drawingLineColor}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          drawingLineColor: event.target.value
                        })
                      }
                    />
                  </label>
                  <label>
                    Other drawing width
                    <select
                      value={draft.drawingLineWidth}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          drawingLineWidth: Number(event.target.value)
                        })
                      }
                    >
                      <option value="1">1px</option>
                      <option value="2">2px</option>
                      <option value="3">3px</option>
                      <option value="4">4px</option>
                    </select>
                  </label>
                  <label>
                    Shape fill color
                    <input
                      type="color"
                      value={draft.drawingFillColor}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          drawingFillColor: event.target.value
                        })
                      }
                    />
                  </label>
                  <label>
                    Shape fill opacity{' '}
                    <input
                      type="range"
                      min="0"
                      max="0.8"
                      step="0.02"
                      value={draft.drawingFillOpacity}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          drawingFillOpacity: Number(event.target.value)
                        })
                      }
                    />
                    {Math.round(draft.drawingFillOpacity * 100)}%
                  </label>
                <label>
                  <span>
                    <input
                      type="checkbox"
                      checked={draft.showChartInfo}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          showChartInfo: event.target.checked
                        })
                      }
                    />{' '}
                    Show OHLC and indicator information
                  </span>
                </label>
                </div>
               </div>
              </section>
              <section hidden={tab !== 'Drawing & Display'} className="settings-page">
               <div className="settings-card">
                <header className="settings-card-head"><div><h3>Target P&amp;L levels indicator</h3></div></header>
                <div className="settings-card-body settings-rows">
                  <label title="Comma-separated numbers, e.g. 0,3,6,10,15,18. Percent of session capital when P&L display is Percentage, rupees when Currency. Each line marks the price where exiting the whole position makes the day's net P&L equal that value. Shown only while a position is open.">
                    Target P&amp;L values
                    <input
                      aria-label="Target P&L values"
                      placeholder="0,3,6,10,15,18"
                      value={String(userDraft.pnl_target_levels ?? '')}
                      onChange={(event) =>
                        setUserDraft({
                          ...userDraft,
                          pnl_target_levels: event.target.value
                        })
                      }
                    />
                  </label>
                </div>
               </div>
              </section>
              {sharedSettingsSections[tab] && (
                <SettingsPage intro={tabIntro}>
                  {sharedGroups.map((group) =>
                    group.title === 'Order sizing' ? (
                      <SettingsCard
                        key={group.title}
                        title="Order sizing"
                        hint="Applies to new sessions. The L / M / H presets are the three sizes on the order ticket."
                      >
                        {group.fields
                          .filter((field) => !/_[lmh](_pct)?$/.test(field.key))
                          .map((field) => (
                            <SettingControl key={field.key} field={field} displayLabel={field.key === 'desktop_order_size_mode' ? 'Sizing mode' : undefined} value={userDraft[field.key]} disabled={saving || loading || loadFailed} onChange={(value) => setSetting(field, value)} />
                          ))}
                        <div className="settings-tier-table">
                          <span />
                          {['L', 'M', 'H'].map((size) => <b key={size}>{size}</b>)}
                          {tierGroups.map(([lowKey, midKey, highKey, label]) => (
                            <Fragment key={label}>
                              <span>{label}</span>
                              {[lowKey, midKey, highKey].map((key) => {
                                const field = group.fields.find((candidate) => candidate.key === key)
                                return field ? (
                                  <SettingInput key={key} field={field} value={userDraft[key]} disabled={saving || loading || loadFailed} onChange={(value) => setSetting(field, value)} />
                                ) : null
                              })}
                            </Fragment>
                          ))}
                        </div>
                      </SettingsCard>
                    ) : (
                      <SettingsCard key={group.title} title={group.title}>
                        {group.fields.map((field) => (
                          <SettingControl key={field.key} field={field} value={userDraft[field.key]} disabled={saving || loading || loadFailed} onChange={(value) => setSetting(field, value)} />
                        ))}
                      </SettingsCard>
                    )
                  )}
                  {tab === 'Analytics' && (
                    <SettingsCard title="Trade labelling" hint="How you are asked to label closed trades in each kind of session.">
                      {([['sim', 'Replay'], ['stepwise', 'Stepwise'], ['paper', 'Paper'], ['real', 'Real']] as const).map(([kind, name]) => {
                        const modes = (userDraft.trade_labeling_mode_by_type ?? {}) as Record<string, string>
                        return (
                          <SettingControl
                            key={kind}
                            displayLabel={name}
                            field={{ key: kind, label: `${kind} trade labeling`, type: 'select', options: ['off', 'popup', 'button'] }}
                            value={modes[kind]}
                            onChange={(value) =>
                              setUserDraft((current) => ({
                                ...current,
                                trade_labeling_mode_by_type: { ...modes, [kind]: value }
                              }))
                            }
                          />
                        )
                      })}
                    </SettingsCard>
                  )}
                  {tab === 'Analytics' && behaviorApi && (
                    <SettingsCard
                      title="Behavior questions"
                      hint="Yes/no questions you answer per trade: entry questions when you label an entry, exit questions when you label a closed trade. Archive a question to stop asking it; its past answers stay."
                    >
                      <div className="settings-section-pad tl-desktop">
                        <BehaviorQuestionsManager api={behaviorApi} />
                      </div>
                    </SettingsCard>
                  )}
                  {tab === 'General' && (
                    <SettingsCard
                      title={walletResetContext ?? 'Wallet'}
                      hint={walletResetDisabled ? 'Wallet reset is unavailable during an active session or while the Paper wallet is locked.' : 'Sets the starting amount of this mode and date.'}
                    >
                      <SettingRow label="Reset amount (₹)">
                        <input
                          aria-label="Reset amount (₹)"
                          type="number"
                          min="0"
                          value={walletAmount}
                          onChange={(e) => setWalletAmount(e.target.value)}
                        />
                        <button
                          type="button"
                          disabled={
                            walletResetDisabled ||
                            !walletAmount.trim() ||
                            !Number.isFinite(Number(walletAmount)) ||
                            Number(walletAmount) < 0
                          }
                          onClick={() => void action(() => resetWallet(Number(walletAmount)), 'Wallet reset')}
                        >
                          Reset wallet
                        </button>
                      </SettingRow>
                    </SettingsCard>
                  )}
                  {tab === 'General' && profile?.real_trading_enabled && brokerControls}
                </SettingsPage>
              )}
              {tab === 'GuardRails' && (
                <GuardrailFields draft={userDraft} onChange={setUserDraft} />
              )}
              {tab === 'Holidays' && profile?.is_admin && <SettingsPage><HolidaysAdmin api={holidayApi} /></SettingsPage>}
              {tab === 'Scripts' && profile?.is_admin && <ScriptsCatalogue load={() => accountRequest('admin/scripts', 'GET')} />}
              {tab === 'Admin' && profile?.is_admin && (
                <SettingsPage intro="Data source changes use the same account-wide policies as the website.">
                  <RealBrokerRestrictionSetting request={(method, body) => accountRequest('admin/real-broker-restrictions', method, body)} />
                  <SettingsCard title="Broker tokens" hint="Paste a new token to replace it; empty fields are left as they are.">
                    {['icici_session', 'kite_access', 'fyers_access', 'fyers_refresh'].map((key) => (
                      <SettingRow key={key} label={tokenLabels[key]} hint={tokens[key] ?? 'Not configured'}>
                        <input
                          aria-label={tokenLabels[key]}
                          type="password"
                          autoComplete="off"
                          value={tokenDraft[key] ?? ''}
                          onChange={(e) => setTokenDraft((current) => ({ ...current, [key]: e.target.value }))}
                        />
                      </SettingRow>
                    ))}
                    <div className="settings-card-actions">
                      <button
                        type="button"
                        disabled={!Object.values(tokenDraft).some((value) => value.trim())}
                        onClick={() =>
                          void action(async () => {
                            const values = Object.fromEntries(
                              Object.entries(tokenDraft).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()])
                            )
                            setTokens(await accountRequest('admin/tokens', 'PUT', values))
                            setTokenDraft({})
                          }, 'Tokens saved')
                        }
                      >
                        Save broker tokens
                      </button>
                    </div>
                  </SettingsCard>
                  <SettingsCard title="Live streaming source">
                    <SettingRow label="Live streaming source">
                      <select aria-label="Live streaming source" value={streamSource} onChange={(e) => setStreamSource(e.target.value)}>
                        {['kite', 'fyers', 'kotak', 'breeze'].map((source) => (
                          <option key={source}>{source}</option>
                        ))}
                      </select>
                    </SettingRow>
                    <div className="settings-card-actions">
                      <button
                        type="button"
                        onClick={() =>
                          void action(async () => {
                            const value = await accountRequest<{ source: string }>('admin/stream-source', 'PUT', { source: streamSource })
                            setStreamSource(value.source)
                          }, 'Streaming source saved')
                        }
                      >
                        Save streaming source
                      </button>
                    </div>
                  </SettingsCard>
                  <SettingsCard title="Historical data source" hint="Previous days reuse complete Breeze caches first. Today uses the selected provider. Replay and stepwise always use Breeze.">
                    <SettingRow label="Paper / real historical source">
                      <select
                        aria-label="Paper/real historical source"
                        value={historical.source}
                        onChange={(e) => setHistorical((current) => ({ ...current, source: e.target.value }))}
                      >
                        <option value="breeze">ICICI Breeze (1 second)</option>
                        <option value="kite">Kite (1 minute)</option>
                        <option value="kotak">Kotak Neo (1 minute)</option>
                      </select>
                    </SettingRow>
                    <SettingRow label="Allow historical fallback">
                      <Switch label="Allow historical fallback" checked={historical.allow_fallback} onChange={(value) => setHistorical((current) => ({ ...current, allow_fallback: value }))} />
                    </SettingRow>
                    <div className="settings-card-actions">
                      <button
                        type="button"
                        onClick={() =>
                          void action(
                            async () => setHistorical(await accountRequest('admin/historical-source', 'PUT', historical)),
                            'Historical source saved'
                          )
                        }
                      >
                        Save historical source
                      </button>
                    </div>
                  </SettingsCard>
                  <SettingsCard title="Real trading access" hint="Accounts allowed to use Real trading.">
                    <SettingRow label="Email">
                      <input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                      <button
                        type="button"
                        disabled={!email.trim()}
                        onClick={() =>
                          void action(async () => {
                            await accountRequest('admin/real-trading/whitelist', 'POST', { email })
                            setWhitelist(await accountRequest('admin/real-trading/whitelist', 'GET'))
                            setEmail('')
                          }, 'Real trading access granted')
                        }
                      >
                        Add user
                      </button>
                    </SettingRow>
                    {whitelist.map((item) => (
                      <div className="settings-row" key={item.email}>
                        <span className="settings-row-text"><span className="settings-row-label">{item.email}</span></span>
                        <span className="settings-row-control">
                          <button
                            type="button"
                            onClick={() =>
                              void action(async () => {
                                await accountRequest(`admin/real-trading/whitelist/${encodeURIComponent(item.email)}`, 'DELETE')
                                setWhitelist((current) => current.filter((entry) => entry.email !== item.email))
                              }, 'Real trading access removed')
                            }
                          >
                            Remove
                          </button>
                        </span>
                      </div>
                    ))}
                  </SettingsCard>
                  {profile.real_trading_enabled && brokerControls}
                </SettingsPage>
              )}
              {tab === 'Sharing' && <SettingsPage><div className="settings-card"><div className="settings-section-pad"><HistorySharingSettings request={sharingRequest} /></div></div></SettingsPage>}
              {tab === 'Profile' && (
                <SettingsPage>
                  <SettingsCard title="Account" hint={profile?.email}>
                    {(['old', 'next', 'confirm'] as const).map((key) => {
                      const label = key === 'old' ? 'Current password' : key === 'next' ? 'New password' : 'Confirm new password'
                      return (
                        <SettingRow key={key} label={label} hint={key === 'next' ? 'At least 6 characters.' : undefined}>
                          <input
                            aria-label={label}
                            type="password"
                            autoComplete={key === 'old' ? 'current-password' : 'new-password'}
                            value={passwords[key]}
                            onChange={(e) => setPasswords((current) => ({ ...current, [key]: e.target.value }))}
                          />
                        </SettingRow>
                      )
                    })}
                    <div className="settings-card-actions">
                      <button
                        type="button"
                        disabled={!passwords.old || passwords.next.length < 6 || passwords.next !== passwords.confirm}
                        onClick={() =>
                          void action(async () => {
                            await accountRequest('change-password', 'POST', { old_password: passwords.old, new_password: passwords.next })
                            setPasswords({ old: '', next: '', confirm: '' })
                          }, 'Password changed')
                        }
                      >
                        Change password
                      </button>
                    </div>
                  </SettingsCard>
                </SettingsPage>
              )}
            </fieldset>
          </div>
          {loading && <p role="status">Loading settings…</p>}
          {status && <p role={loadFailed ? 'alert' : 'status'}>{status}</p>}
          {loadFailed && (
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Retry loading settings
            </button>
          )}
          <footer>
            <button type="button" onClick={onClose}>
              Close
            </button>
            {preferenceTab && (
              <button
                type="submit"
                className="selected"
                disabled={loading || loadFailed || saving}
              >
                {saving ? 'Saving…' : 'Save settings'}
              </button>
            )}
          </footer>
        </form>
      </section>
    </div>
  )
}
