import WebsiteChartAppearanceSettings from './WebsiteChartAppearanceSettings'
import type { PnlDisplayMode } from '../../../shared/pnlMilestone'
import { publishAnalysisPnlMode } from '../services/analysisPnlModePreference'
import SettingHelp from './SettingHelp'
import { cachedTradingDisplaySettings, publishTradingDisplaySettings } from '../hooks/useTradingDisplaySettings'
import { HISTORY_TOOLS_CHOICES, readHistoryTools, type HistoryToolsSetting } from '../../../shared/charts/historyTools'
import { parsePnlTargets } from '../indicators/positionPnlLevels'
import { unlockAlertAudio, playAlertBeep } from '../../../shared/alertSound'
import { CANDLE_ALERT_INTERVALS } from '../../../shared/candleAlert'
import { useWebsiteChartRenderer } from '../hooks/useWebsiteChartRenderer'
import { useAnalysisChartRenderer } from '../hooks/useAnalysisChartRenderer'
import DisplaySettings from './DisplaySettings'
import RealBrokerRestrictionSetting from '../../../shared/RealBrokerRestrictionSetting'
import ScriptsCatalogue from '../../../shared/admin/ScriptsCatalogue'
import HolidaysAdmin from '../../../shared/admin/HolidaysAdmin'
import FuturesRiskSettings from "./FuturesRiskSettings"
import RealSessionList, { type RealBookRequest } from '../../../shared/RealSessionList'
import { NIFTY_PREMIUM_PRESETS as THRESHOLD_VALUES_NIFTY, SENSEX_PREMIUM_PRESETS as THRESHOLD_VALUES_SENSEX, withSavedPremium } from '../../../shared/optionPremiumPresets'
import BehaviorQuestionsManager from '../../../shared/analysis/behavior/BehaviorQuestionsManager'
import HistorySharingSettings, { type HistorySharingState } from '../../../shared/analysis/HistorySharingSettings'
import { BACKEND_URL } from '../config'
import { _authHeaders } from '../services/api'
import { useFlashError } from '../hooks/useFlashError'
import { clearChartDataCache } from '../services/chartDataCache'
import { Fragment, useCallback, useState, useEffect, useRef } from 'react'
import api, { ApiError, type GuardRailSettings, type UserSettingsResponse } from '../services/api'
import { cacheSharedSettings } from '../services/sharedSettings'
import KotakTOTPModal from './KotakTOTPModal'
import { RocRatioMode } from '../indicators/optionsRoc'


function ThresholdSelect({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const presets = [...new Set([...THRESHOLD_VALUES_NIFTY, ...THRESHOLD_VALUES_SENSEX])].sort((a, b) => a - b)
  const values = withSavedPremium(presets, value)
  return (
    <select
      value={value}
      onChange={e => onChange(Number(e.target.value))}
      style={{
        padding: '4px 8px', background: '#0d1117', border: '1px solid #30363d',
        borderRadius: 4, color: '#e6edf3', fontSize: 12,
      }}
    >
      {values.map(v => (
        <option key={v} value={v}>₹{v}{!presets.includes(v) ? ' (saved)' : ''}</option>
      ))}
    </select>
  )
}

export interface FundsRatios {
  l: number  // percentage 0-100
  m: number
  h: number
}

export interface RiskRatios {
  l: number  // percentage 0-100
  m: number
  h: number
}

export interface QuantityTiers {
  l: number
  m: number
  h: number
}

export type SizingMode = 'quantity' | 'fundsRatio' | 'riskRatio'

const DEFAULT_FUNDS_RATIOS: FundsRatios = { l: 3, m: 6, h: 12 }
const DEFAULT_RISK_RATIOS: RiskRatios = { l: 1, m: 2, h: 4 }
const DEFAULT_QUANTITY_TIERS: QuantityTiers = { l: 1, m: 2, h: 5 }
const FUNDS_RATIO_MODE_KEY = 'fundsRatioMode'
const FUNDS_RATIOS_KEY = 'fundsRatios'
const SIZING_MODE_KEY = 'sizingMode'
const RISK_RATIOS_KEY = 'riskRatios'
const QUANTITY_TIERS_KEY = 'quantityTiers'
const DEFAULT_SL_PCT_KEY = 'defaultSlPct'
const CONTEXT_MENU_SL_MODE_KEY = 'contextMenuSLMode'
const TARGET_DEVIATION_KEY = 'targetDeviationPct'
const BROKERAGE_KEY = 'brokeragePerOrder'
const STRATEGY_INTERVAL_KEY = 'strategyIntervalSecs'
const AUTOSTOP_TRIGGER_TYPE_KEY = 'autostopTriggerType'
const AUTOSTOP_DEVIATION_PCT_KEY = 'autostopDeviationPct'
const HISTORICAL_DAYS_KEY = 'historicalDays'
const PNL_PCT_MODE_KEY = 'pnlPctMode'
const TRADING_ROC_RATIO_MODE_KEY = 'tradingRocRatioMode'
const BREAKEVEN_MODE_KEY = 'breakevenMode'
const TARGET_PROFIT_BUFFER_TICKS_KEY = 'targetProfitBufferTicks'
const AGGR_SL_ONLY_IN_PROFIT_KEY = 'aggrSlOnlyInProfit'
const AUTO_START_SNAPSHOTS_KEY = 'autoStartEventSnapshots'
const STEPWISE_LABELING_POPUP_KEY = 'stepwiseLabelingPopupEnabled'
const TRADE_LABELING_MODE_KEY = 'tradeLabelingModeByType'

export type LabelingMode = 'off' | 'popup' | 'button'
export type LabelingModeByType = Record<'stepwise' | 'sim' | 'paper' | 'real', LabelingMode>

const DEFAULT_LABELING_MODE_BY_TYPE: LabelingModeByType = {
  stepwise: 'popup',
  sim: 'button',
  paper: 'button',
  real: 'button',
}

export function loadLabelingModeByType(): LabelingModeByType {
  // Migrate from old stepwise-only key on first load.
  if (!localStorage.getItem(TRADE_LABELING_MODE_KEY)) {
    const oldVal = localStorage.getItem(STEPWISE_LABELING_POPUP_KEY)
    if (oldVal === 'false') {
      const migrated = { ...DEFAULT_LABELING_MODE_BY_TYPE, stepwise: 'off' as LabelingMode }
      localStorage.setItem(TRADE_LABELING_MODE_KEY, JSON.stringify(migrated))
      return migrated
    }
    localStorage.setItem(TRADE_LABELING_MODE_KEY, JSON.stringify(DEFAULT_LABELING_MODE_BY_TYPE))
    return DEFAULT_LABELING_MODE_BY_TYPE
  }
  try {
    const parsed = JSON.parse(localStorage.getItem(TRADE_LABELING_MODE_KEY)!)
    return { ...DEFAULT_LABELING_MODE_BY_TYPE, ...parsed }
  } catch {
    return DEFAULT_LABELING_MODE_BY_TYPE
  }
}

export function saveLabelingModeByType(modes: LabelingModeByType): void {
  localStorage.setItem(TRADE_LABELING_MODE_KEY, JSON.stringify(modes))
}

const GUARDRAIL_BLOCK_BARS_KEY = 'guardrailBlockBars'
const GUARDRAIL_COOLDOWN_BLOCK_BARS_KEY = 'guardrailCooldownBlockBars'
const GUARDRAIL_COOLDOWN_LOSSES_KEY = 'guardrailCooldownLosses'
const GUARDRAIL_BAN_CAPITAL_PCT_KEY = 'guardrailBanCapitalPct'
const GUARDRAIL_BAN_LOSS_TRADE_PCT_KEY = 'guardrailBanLossTradePct'
const GUARDRAIL_BAN_MIN_TRADES_KEY = 'guardrailBanMinTrades'
const GUARDRAIL_BAN_ENABLED_KEY = 'guardrailBanEnabled'
const GUARDRAIL_COOLDOWN_ENABLED_KEY = 'guardrailCooldownEnabled'
const GUARDRAIL_MAXSIZE_ENABLED_KEY = 'guardrailMaxSizeEnabled'
const GUARDRAIL_MAXSIZE_MODE_KEY = 'guardrailMaxSizeMode'
const GUARDRAIL_MAXSIZE_PCT_KEY = 'guardrailMaxSizePct'
const GUARDRAIL_MAXSIZE_VALUE_KEY = 'guardrailMaxSizeValue'
const GUARDRAIL_MAXENTRY_ENABLED_KEY = 'guardrailMaxEntryEnabled'
const GUARDRAIL_MAXENTRY_MODE_KEY = 'guardrailMaxEntryMode'
const GUARDRAIL_MAXENTRY_PCT_KEY = 'guardrailMaxEntryPct'
const GUARDRAIL_MAXENTRY_VALUE_KEY = 'guardrailMaxEntryValue'
const GUARDRAIL_AVERAGING_ENABLED_KEY = 'guardrailAveragingEnabled'
const GUARDRAIL_AVERAGING_MODE_KEY = 'guardrailAveragingMode'
const GUARDRAIL_MINGAP_ENABLED_KEY = 'guardrailMinGapEnabled'
const GUARDRAIL_MINGAP_MINUTES_KEY = 'guardrailMinGapMinutes'
const GUARDRAIL_TIMING_ENABLED_KEY = 'guardrailTimingEnabled'
const GUARDRAIL_TIMING_INTERVAL_KEY = 'guardrailTimingIntervalMin'
const GUARDRAIL_TIMING_WINDOW_KEY = 'guardrailTimingWindowSecs'
const GUARDRAIL_TIMING_EXIT_EDITS_KEY = 'guardrailTimingExitEdits'
export const GUARDRAIL_TIMING_WINDOW_OPTIONS = [10, 15, 20, 25, 30] as const

const ENTRY_AUTO_SL_DELAY_KEY = 'entryAutoSlDelay'

const MAX_PRICE_MODE_KEY = 'maxPriceMode'
const MAX_PRICE_THRESHOLD_CE_KEY = 'maxPriceThresholdCE'
const MAX_PRICE_THRESHOLD_PE_KEY = 'maxPriceThresholdPE'
const OVERRIDE_SESSION_ENABLED_KEY = 'overrideSessionEnabled'

export function loadOverrideSessionEnabled(): boolean {
  return localStorage.getItem(OVERRIDE_SESSION_ENABLED_KEY) === 'true'
}

export function loadGuardRailBlockBars(): number {
  const v = parseInt(localStorage.getItem(GUARDRAIL_BLOCK_BARS_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 20 ? 3 : v
}
export function loadGuardRailCooldownBlockBars(): number {
  const v = parseInt(localStorage.getItem(GUARDRAIL_COOLDOWN_BLOCK_BARS_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 20 ? 3 : v
}
export function loadGuardRailCooldownLosses(): number {
  const v = parseInt(localStorage.getItem(GUARDRAIL_COOLDOWN_LOSSES_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 20 ? 3 : v
}
export function loadGuardRailBanCapitalPct(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_BAN_CAPITAL_PCT_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 100 ? 10.0 : v
}
export function loadGuardRailBanLossTradePct(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_BAN_LOSS_TRADE_PCT_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 100 ? 60.0 : v
}
export function loadGuardRailBanMinTrades(): number {
  const v = parseInt(localStorage.getItem(GUARDRAIL_BAN_MIN_TRADES_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 100 ? 5 : v
}
export function loadGuardRailBanEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_BAN_ENABLED_KEY) === 'true'
}
export function loadGuardRailCooldownEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_COOLDOWN_ENABLED_KEY) === 'true'
}
export function loadGuardRailMaxSizeEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_MAXSIZE_ENABLED_KEY) === 'true'
}
export function loadGuardRailMaxSizeMode(): string {
  return localStorage.getItem(GUARDRAIL_MAXSIZE_MODE_KEY) ?? 'percentage'
}
export function loadGuardRailMaxSizePct(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_MAXSIZE_PCT_KEY) ?? '')
  return isNaN(v) || v <= 0 ? 20 : v
}
export function loadGuardRailMaxSizeValue(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_MAXSIZE_VALUE_KEY) ?? '')
  return isNaN(v) || v < 0 ? 0 : v
}

export function loadGuardRailMaxEntryEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_MAXENTRY_ENABLED_KEY) === 'true'
}
export function loadGuardRailMaxEntryMode(): 'percentage' | 'value' {
  return localStorage.getItem(GUARDRAIL_MAXENTRY_MODE_KEY) === 'value' ? 'value' : 'percentage'
}
export function loadGuardRailMaxEntryPct(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_MAXENTRY_PCT_KEY) ?? '')
  return isNaN(v) || v <= 0 ? 12 : v
}
export function loadGuardRailMaxEntryValue(): number {
  const v = parseFloat(localStorage.getItem(GUARDRAIL_MAXENTRY_VALUE_KEY) ?? '')
  return isNaN(v) || v < 0 ? 0 : v
}
export function loadGuardRailAveragingEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_AVERAGING_ENABLED_KEY) === 'true'
}
export function loadGuardRailAveragingMode(): 'block' | 'cap' {
  return localStorage.getItem(GUARDRAIL_AVERAGING_MODE_KEY) === 'cap' ? 'cap' : 'block'
}
export function loadGuardRailMinGapEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_MINGAP_ENABLED_KEY) === 'true'
}
export function loadGuardRailMinGapMinutes(): number {
  const v = parseInt(localStorage.getItem(GUARDRAIL_MINGAP_MINUTES_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 390 ? 5 : v
}
export function loadGuardRailTimingEnabled(): boolean {
  return localStorage.getItem(GUARDRAIL_TIMING_ENABLED_KEY) === 'true'
}
export function loadGuardRailTimingExitEdits(): boolean {
  return localStorage.getItem(GUARDRAIL_TIMING_EXIT_EDITS_KEY) === 'true'
}
export function loadGuardRailTimingInterval(): 3 | 5 {
  return localStorage.getItem(GUARDRAIL_TIMING_INTERVAL_KEY) === '5' ? 5 : 3
}
export function cleanGuardRailTimingWindow(value: unknown): number {
  const n = Number(value)
  return (GUARDRAIL_TIMING_WINDOW_OPTIONS as readonly number[]).includes(n) ? n : 10
}
export function loadGuardRailTimingWindow(): number {
  return cleanGuardRailTimingWindow(localStorage.getItem(GUARDRAIL_TIMING_WINDOW_KEY))
}

export function loadEntryAutoSlDelay(): number {
  const v = parseInt(localStorage.getItem(ENTRY_AUTO_SL_DELAY_KEY) ?? '')
  return isNaN(v) || v < 2 || v > 30 ? 3 : v
}

export function loadMaxPriceMode(): string {
  return localStorage.getItem(MAX_PRICE_MODE_KEY) ?? 'otm'
}

export function loadMaxPriceThresholdCE(): number {
  const v = parseFloat(localStorage.getItem(MAX_PRICE_THRESHOLD_CE_KEY) ?? '')
  return isNaN(v) || v <= 0 ? 50 : v
}

export function loadMaxPriceThresholdPE(): number {
  const v = parseFloat(localStorage.getItem(MAX_PRICE_THRESHOLD_PE_KEY) ?? '')
  return isNaN(v) || v <= 0 ? 50 : v
}

export function loadPnlPctMode(): boolean {
  return localStorage.getItem(PNL_PCT_MODE_KEY) === 'true'
}

export function loadTradingRocRatioMode(): RocRatioMode {
  return localStorage.getItem(TRADING_ROC_RATIO_MODE_KEY) === 'raw' ? 'raw' : 'normalized'
}

export function loadFundsRatioMode(): boolean {
  return localStorage.getItem(FUNDS_RATIO_MODE_KEY) === 'true'
}

export function loadFundsRatios(): FundsRatios {
  try {
    const stored = localStorage.getItem(FUNDS_RATIOS_KEY)
    if (stored) return { ...DEFAULT_FUNDS_RATIOS, ...JSON.parse(stored) }
  } catch { /* ignore */ }
  return { ...DEFAULT_FUNDS_RATIOS }
}

export function loadSizingMode(): SizingMode {
  // Migration: if old fundsRatioMode=true, map to 'fundsRatio'
  const old = localStorage.getItem(FUNDS_RATIO_MODE_KEY)
  if (old === 'true') return 'fundsRatio'
  const stored = localStorage.getItem(SIZING_MODE_KEY)
  if (stored === 'fundsRatio' || stored === 'riskRatio') return stored
  return 'quantity'
}

export function saveSizingMode(mode: SizingMode): void {
  localStorage.setItem(SIZING_MODE_KEY, mode)
  // Keep legacy key in sync
  localStorage.setItem(FUNDS_RATIO_MODE_KEY, String(mode === 'fundsRatio'))
}

export function loadRiskRatios(): RiskRatios {
  try {
    const stored = localStorage.getItem(RISK_RATIOS_KEY)
    if (stored) return { ...DEFAULT_RISK_RATIOS, ...JSON.parse(stored) }
  } catch { /* ignore */ }
  return { ...DEFAULT_RISK_RATIOS }
}

export function loadQuantityTiers(): QuantityTiers {
  try {
    const stored = localStorage.getItem(QUANTITY_TIERS_KEY)
    if (stored) return { ...DEFAULT_QUANTITY_TIERS, ...JSON.parse(stored) }
  } catch { /* ignore */ }
  return { ...DEFAULT_QUANTITY_TIERS }
}

export function loadDefaultSlPct(): number {
  const v = parseFloat(localStorage.getItem(DEFAULT_SL_PCT_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 50 ? 20 : v
}

export function loadContextMenuSLMode(): 'longOnly' | 'both' {
  return localStorage.getItem(CONTEXT_MENU_SL_MODE_KEY) === 'both' ? 'both' : 'longOnly'
}

// Returns deviation as a fraction (0.01 = 1%)
export function loadTargetDeviationPct(): number {
  const v = parseFloat(localStorage.getItem(TARGET_DEVIATION_KEY) ?? '')
  return isNaN(v) || v < 0 ? 0.01 : v / 100
}

// Returns brokerage per order in rupees (default ₹1)
export function loadBrokeragePerOrder(): number {
  const v = parseFloat(localStorage.getItem(BROKERAGE_KEY) ?? '')
  return isNaN(v) || v < 0 ? 1 : v
}

// Strategy interval in seconds (180 = 3min, 300 = 5min)
export function loadStrategyIntervalSecs(): number {
  const v = parseInt(localStorage.getItem(STRATEGY_INTERVAL_KEY) ?? '')
  return isNaN(v) ? 180 : v
}

// AutoStop trigger type: "bar" (high/low) or "deviation" (% from close)
export function loadAutostopTriggerType(): 'bar' | 'deviation' {
  const v = localStorage.getItem(AUTOSTOP_TRIGGER_TYPE_KEY)
  return v === 'deviation' ? 'deviation' : 'bar'
}

// AutoStop deviation % (used when trigger type = deviation; e.g. 1.0 = 1%)
export function loadAutostopDeviationPct(): number {
  const v = parseFloat(localStorage.getItem(AUTOSTOP_DEVIATION_PCT_KEY) ?? '')
  return isNaN(v) || v < 0 ? 1.0 : v
}

// Historical days for chart context (default 2)
export function loadHistoricalDays(): number {
  const v = parseInt(localStorage.getItem(HISTORICAL_DAYS_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 5 ? 2 : v
}

// Breakeven mode: "shift_sl" (default) or "limit_order"
export function loadBreakevenMode(): 'shift_sl' | 'limit_order' {
  const v = localStorage.getItem(BREAKEVEN_MODE_KEY)
  return v === 'limit_order' ? 'limit_order' : 'shift_sl'
}

// TargetProfit buffer ticks (1–5, default 3)
export function loadTargetProfitBufferTicks(): number {
  const v = parseInt(localStorage.getItem(TARGET_PROFIT_BUFFER_TICKS_KEY) ?? '')
  return isNaN(v) || v < 1 || v > 5 ? 3 : v
}

// AggressiveStoploss: only update SL when position is in profit (default false)
export function loadAggrSlOnlyInProfit(): boolean {
  return localStorage.getItem(AGGR_SL_ONLY_IN_PROFIT_KEY) === 'true'
}

export function loadAutoStartEventSnapshots(): boolean {
  return localStorage.getItem(AUTO_START_SNAPSHOTS_KEY) === 'true'
}

export function loadStepwiseLabelingPopupEnabled(): boolean {
  return localStorage.getItem(STEPWISE_LABELING_POPUP_KEY) !== 'false'
}

export interface GuardRailSettingsLocal {
  blockBars: number
  cooldownBlockBars: number
  cooldownLosses: number
  banCapitalPct: number
  banLossTradePct: number
  banMinTrades: number
  banEnabled: boolean
  banHalfwayAlertEnabled: boolean
  highTierPnlThresholdPct: number
  cooldownEnabled: boolean
  maxSizeEnabled: boolean
  maxSizeMode: "percentage" | "value"
  maxSizePct: number
  maxSizeValue: number
  maxSizeAlertEnabled: boolean
}

interface Props {
  date: string
  isAdmin?: boolean
  isRealTradingUser?: boolean
  sessionActive?: boolean
  onWalletReset: () => void
  /** 'stepwise' when the Stepwise start switch is on (Replay and Stepwise have separate wallets); omitted for Replay / today. */
  walletMode?: 'stepwise'
  onAttachRealSession?: (id: string) => Promise<void>
  onSizingModeChange: (mode: SizingMode, fundsRatios: FundsRatios, riskRatios: RiskRatios, defaultSlPct: number, quantityTiers: QuantityTiers) => void
  onTargetDeviationChange: (pct: number) => void  // fraction e.g. 0.01
  onBrokerageChange: (brokerage: number) => void  // rupees per order
  onStrategySettingsChange: (intervalSecs: number, triggerType: 'bar' | 'deviation', deviationPct: number, breakevenMode: 'shift_sl' | 'limit_order', bufferTicks: number, aggrSlOnlyInProfit: boolean) => void
  onHistoricalDaysChange?: (days: number) => void
  onPnlPctModeChange?: (enabled: boolean) => void
  onGuardRailSettingsChange?: (settings: GuardRailSettingsLocal) => void
  onAutoStartSnapshotsChange?: (enabled: boolean) => void
  onAutoStartRecordingChange?: (enabled: boolean) => void
  onStepwiseLabelingPopupChange?: (enabled: boolean) => void
  onLabelingModeChange?: (modes: LabelingModeByType) => void
  onTradingIndicatorSettingsChange?: (ratioMode: RocRatioMode) => void
}

export default function SettingsModal({ date, isAdmin, isRealTradingUser, sessionActive, onWalletReset, walletMode, onAttachRealSession, onSizingModeChange, onTargetDeviationChange, onBrokerageChange, onStrategySettingsChange, onHistoricalDaysChange, onPnlPctModeChange, onGuardRailSettingsChange, onAutoStartSnapshotsChange, onAutoStartRecordingChange, onStepwiseLabelingPopupChange, onLabelingModeChange, onTradingIndicatorSettingsChange }: Props) {
  const renderer = useWebsiteChartRenderer()
  const analysisRenderer = useAnalysisChartRenderer()
  const [open, setOpen] = useState(false)
  const sharingRequest = useCallback(async (method: 'GET'|'PUT', emails?: string[]): Promise<HistorySharingState> => {
    const response = await fetch(`${BACKEND_URL}/api/users/real-history-sharing`, {method,headers:{..._authHeaders(),'Content-Type':'application/json'},body:method==='PUT'?JSON.stringify({emails}):undefined})
    if(!response.ok) throw new Error(`Sharing settings failed (${response.status}): ${await response.text()}`)
    return response.json()
  },[])
  const [settingsLoading, setSettingsLoading] = useState(false)
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false)
  const [preferenceSaving, setPreferenceSaving] = useState(false)
  const [executionBroker, setExecutionBroker] = useState<"kotak" | "kite">("kotak")
  const [realActiveSession, setRealActiveSession] = useState(false)
  const realBookRequest = useCallback<RealBookRequest>(async <T,>(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>) => {
    const response = await fetch(`${BACKEND_URL}/api/brokers/${path}`, { method, headers: { ..._authHeaders(), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const value = await response.json()
    if (!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : 'Could not update Real session')
    return value as T
  }, [])
  const [kotakProtectionEnabled, setKotakProtectionEnabled] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [customAmount, setCustomAmount] = useState('')
  const [walletResetBusy, setWalletResetBusy] = useState(false)
  const [walletResetLocked, setWalletResetLocked] = useState(false)
  const walletDate = useRef(date)
  walletDate.current = date
  const [walletKind, setWalletKind] = useState<string | null>(null)
  const [walletResetReason, setWalletResetReason] = useState<string | null>(null)
  useEffect(() => { setWalletResetLocked(false); setWalletResetBusy(false); setWalletResetReason(null); setWalletKind(null) }, [date])
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api.getWallet(date, undefined, walletMode, true).then(wallet => {
      if (!cancelled) { setWalletKind(wallet.ledger_kind ?? null); setWalletResetLocked(wallet.reset_allowed === false); setWalletResetReason(wallet.reset_reason ?? null) }
    }).catch(error => { if (!cancelled) { setWalletResetLocked(true); setWalletResetReason(error instanceof Error ? error.message : 'Could not read wallet status') } })
    return () => { cancelled = true }
  }, [open, date, sessionActive, walletMode])
  const [status, setStatus] = useState<string | null>(null)
  useFlashError(status && !/saved|success|connected|added|updated|deleted|^Streaming source set to:|^Reset to /i.test(status) ? status : null, 'Settings')

  const [pnlMode, setPnlMode] = useState<PnlDisplayMode>(() => cachedTradingDisplaySettings().pnl.mode)
  const [pnlMaxWinInput, setPnlMaxWinInput] = useState(() => String(cachedTradingDisplaySettings().pnl.maxWinPct))
  const [showBarPnl, setShowBarPnl] = useState(() => cachedTradingDisplaySettings().pnl.showBarLabel)
  const [historyTools, setHistoryTools] = useState<HistoryToolsSetting>(() => cachedTradingDisplaySettings().historyTools)
  const [pnlMaxLoss, setPnlMaxLoss] = useState(() => cachedTradingDisplaySettings().pnl.maxLossPct)
  const [pnlTargetsInput, setPnlTargetsInput] = useState(() => cachedTradingDisplaySettings().pnlTargetLevels)
  const [candleAlertEnabled, setCandleAlertEnabled] = useState(() => cachedTradingDisplaySettings().candleAlert.enabled)
  const [nextExpiryOnExpiryDay, setNextExpiryOnExpiryDay] = useState(false)
  const [candleAlertInterval, setCandleAlertInterval] = useState(() => cachedTradingDisplaySettings().candleAlert.intervalMin)
  const [candleAlertSecondsInput, setCandleAlertSecondsInput] = useState(() => String(cachedTradingDisplaySettings().candleAlert.secondsBefore))
  const [tradingRocRatioMode, setTradingRocRatioMode] = useState<RocRatioMode>(loadTradingRocRatioMode)
  const [sizingModeSaving, setSizingModeSaving] = useState(false)
  const [sizingMode, setSizingMode] = useState<SizingMode>(loadSizingMode)
  const [riskRatios, setRiskRatios] = useState<RiskRatios>(loadRiskRatios)
  const [riskRatioInputs, setRiskRatioInputs] = useState<{ l: string; m: string; h: string }>(() => {
    const r = loadRiskRatios()
    return { l: String(r.l), m: String(r.m), h: String(r.h) }
  })
  const [defaultSlPct, setDefaultSlPct] = useState(loadDefaultSlPct)
  const [defaultSlPctInput, setDefaultSlPctInput] = useState<string>(() => String(loadDefaultSlPct()))
  const [contextMenuSLMode, setContextMenuSLMode] = useState<'longOnly' | 'both'>(loadContextMenuSLMode)
  const [ratios, setRatios] = useState<FundsRatios>(loadFundsRatios)
  const [ratioInputs, setRatioInputs] = useState<{ l: string; m: string; h: string }>(() => {
    const r = loadFundsRatios()
    return { l: String(r.l), m: String(r.m), h: String(r.h) }
  })
  const [quantityTiers, setQuantityTiers] = useState<QuantityTiers>(loadQuantityTiers)
  const [quantityTierInputs, setQuantityTierInputs] = useState<{ l: string; m: string; h: string }>(() => {
    const q = loadQuantityTiers()
    return { l: String(q.l), m: String(q.m), h: String(q.h) }
  })

  // TARGET deviation state (stored as % 0-100 in localStorage, exposed as fraction)
  const [deviationInput, setDeviationInput] = useState<string>(() => {
    const stored = parseFloat(localStorage.getItem(TARGET_DEVIATION_KEY) ?? '')
    return String(isNaN(stored) ? 1 : stored)
  })

  const [stoplossGapInput, setStoplossGapInput] = useState("1.5")
  const [gapSaving, setGapSaving] = useState(false)

  // Brokerage per order in rupees
  const [brokerageInput, setBrokerageInput] = useState<string>(() => {
    const v = parseFloat(localStorage.getItem(BROKERAGE_KEY) ?? '')
    return String(isNaN(v) || v < 0 ? 1 : v)
  })

  // Strategy settings
  const [stratIntervalSecs, setStratIntervalSecs] = useState(loadStrategyIntervalSecs)
  const [autostopTriggerType, setAutostopTriggerType] = useState(loadAutostopTriggerType)
  const [autostopDeviationPctInput, setAutostopDeviationPctInput] = useState<string>(() =>
    String(loadAutostopDeviationPct())
  )

  // Historical days
  const [historicalDays, setHistoricalDays] = useState(loadHistoricalDays)

  // Trade analysis price source: "options" (CE/PE OHLC) or "underlying" (NIFTY OHLC)
  const [analysisPriceSource, setAnalysisPriceSource] = useState<'options' | 'underlying'>('options')
  const [analysisLabelView, setAnalysisLabelView] = useState<'one_by_one' | 'all'>('one_by_one')

  // Experimental: live pattern detection
  const [experimentalPatternsEnabled, setExperimentalPatternsEnabled] = useState(false)
  const [patternShareEmails, setPatternShareEmails] = useState('')
  const [fineStructureShareEmails, setFineStructureShareEmails] = useState('')

  // Strategies settings
  const [breakevenMode, setBreakevenMode] = useState(loadBreakevenMode)
  const [targetProfitBufferTicks, setTargetProfitBufferTicks] = useState(loadTargetProfitBufferTicks)
  const [aggrSlOnlyInProfit, setAggrSlOnlyInProfit] = useState(loadAggrSlOnlyInProfit)

  // Active tab
  const [activeTab, setActiveTab] = useState<'general' | 'display' | 'trading' | 'analytics' | 'strategies' | 'guardrails' | 'admin' | 'holidays' | 'scripts' | 'profile' | 'sharing'>('general')

  // GuardRails settings state
  const [grBanEnabled, setGrBanEnabled] = useState(loadGuardRailBanEnabled)
  const [grBanHalfwayAlertEnabled, setGrBanHalfwayAlertEnabled] = useState(false)
  const [grMaxSizeAlertEnabled, setGrMaxSizeAlertEnabled] = useState(() => cachedTradingDisplaySettings().maxSize.alertEnabled)
  const [grHighTierThresholdInput, setGrHighTierThresholdInput] = useState('0')
  const [grCooldownEnabled, setGrCooldownEnabled] = useState(loadGuardRailCooldownEnabled)
  const [autoStartSnapshots, setAutoStartSnapshots] = useState(loadAutoStartEventSnapshots)
  const [autoStartRecording, setAutoStartRecording] = useState(false)
  const [, setStepwiseLabelingPopup] = useState(loadStepwiseLabelingPopupEnabled)
  const [labelingModeByType, setLabelingModeByType] = useState<LabelingModeByType>(loadLabelingModeByType)
  const [entryAutoSlDelay, setEntryAutoSlDelay] = useState(loadEntryAutoSlDelay)
  const [maxPriceMode, setMaxPriceMode] = useState(loadMaxPriceMode)
  const [maxPriceThresholdCE, setMaxPriceThresholdCE] = useState(loadMaxPriceThresholdCE)
  const [maxPriceThresholdPE, setMaxPriceThresholdPE] = useState(loadMaxPriceThresholdPE)
  const [overrideSessionEnabled, setOverrideSessionEnabled] = useState(loadOverrideSessionEnabled)
  const [grBlockBarsInput, setGrBlockBarsInput] = useState(() => String(loadGuardRailBlockBars()))
  const [grCooldownBlockBarsInput, setGrCooldownBlockBarsInput] = useState(() => String(loadGuardRailCooldownBlockBars()))
  const [grCooldownLossesInput, setGrCooldownLossesInput] = useState(() => String(loadGuardRailCooldownLosses()))
  const [grBanCapitalInput, setGrBanCapitalInput] = useState(() => String(loadGuardRailBanCapitalPct()))
  const [grBanLossTradeInput, setGrBanLossTradeInput] = useState(() => String(loadGuardRailBanLossTradePct()))
  const [grBanMinTradesInput, setGrBanMinTradesInput] = useState(() => String(loadGuardRailBanMinTrades()))
  const [grMaxSizeEnabled, setGrMaxSizeEnabled] = useState(loadGuardRailMaxSizeEnabled)
  const [grMaxSizeMode, setGrMaxSizeMode] = useState<"percentage" | "value">(loadGuardRailMaxSizeMode() as "percentage" | "value")
  const [grMaxSizePctInput, setGrMaxSizePctInput] = useState(() => String(loadGuardRailMaxSizePct()))
  const [grMaxSizeValueInput, setGrMaxSizeValueInput] = useState(() => String(loadGuardRailMaxSizeValue()))
  const [grMaxEntryEnabled, setGrMaxEntryEnabled] = useState(loadGuardRailMaxEntryEnabled)
  const [grMaxEntryMode, setGrMaxEntryMode] = useState<'percentage' | 'value'>(loadGuardRailMaxEntryMode)
  const [grMaxEntryPctInput, setGrMaxEntryPctInput] = useState(() => String(loadGuardRailMaxEntryPct()))
  const [grMaxEntryValueInput, setGrMaxEntryValueInput] = useState(() => String(loadGuardRailMaxEntryValue()))
  const [grAveragingEnabled, setGrAveragingEnabled] = useState(loadGuardRailAveragingEnabled)
  const [grAveragingMode, setGrAveragingMode] = useState<'block' | 'cap'>(loadGuardRailAveragingMode)
  const [grMinGapEnabled, setGrMinGapEnabled] = useState(loadGuardRailMinGapEnabled)
  const [grMinGapMinutesInput, setGrMinGapMinutesInput] = useState(() => String(loadGuardRailMinGapMinutes()))
  const [grTimingEnabled, setGrTimingEnabled] = useState(loadGuardRailTimingEnabled)
  const [grTimingInterval, setGrTimingInterval] = useState<3 | 5>(loadGuardRailTimingInterval)
  const [grTimingWindow, setGrTimingWindow] = useState<number>(loadGuardRailTimingWindow)
  const [grTimingExitEdits, setGrTimingExitEdits] = useState(loadGuardRailTimingExitEdits)
  // Label before restart: which session types wait for the earlier ones' labels (the server stamps when each box was ticked).
  const [grLabels, setGrLabels] = useState<Record<'sim' | 'stepwise' | 'paper', boolean>>({ sim: false, stepwise: false, paper: false })

  // Admin section — broker tokens
  const [iciciInput, setIciciInput] = useState('')
  const [kiteInput, setKiteInput] = useState('')
  const [fyersInput, setFyersInput] = useState('')
  const [fyersRefreshInput, setFyersRefreshInput] = useState('')
  const [iciciMasked, setIciciMasked] = useState<string | null>(null)
  const [kiteMasked, setKiteMasked] = useState<string | null>(null)
  const [fyersAccessMasked, setFyersAccessMasked] = useState<string | null>(null)
  const [fyersRefreshMasked, setFyersRefreshMasked] = useState<string | null>(null)

  // Admin section — live streaming source
  const [streamSource, setStreamSource] = useState<'fyers' | 'kite' | 'kotak' | 'breeze'>('kite')

  const [historicalSource, setHistoricalSource] = useState<'breeze' | 'kite' | 'kotak'>('breeze')
  const [historicalFallback, setHistoricalFallback] = useState(false)
  const [historicalSaving, setHistoricalSaving] = useState(false)

  // Real trading whitelist (admin)
  const [whitelistOpen, setWhitelistOpen] = useState(false)
  const [whitelist, setWhitelist] = useState<{ email: string; added_at?: string }[]>([])
  const [whitelistEmailInput, setWhitelistEmailInput] = useState('')
  const [whitelistLoading, setWhitelistLoading] = useState(false)

  // Broker connection (real trading users)
  const [kotakAuthenticated, setKotakAuthenticated] = useState<boolean | null>(null)
  const [breezeAuthenticated, setBreezeAuthenticated] = useState<boolean | null>(null)
  const [showKotakTOTP, setShowKotakTOTP] = useState(false)

  // Change password
  const [pwOld, setPwOld] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwConfirm, setPwConfirm] = useState('')
  const [pwVisible, setPwVisible] = useState(false)
  const [pwStatus, setPwStatus] = useState<{ msg: string; ok: boolean } | null>(null)
  useFlashError(pwStatus && !pwStatus.ok ? pwStatus.msg : null, 'Password')
  const [pwLoading, setPwLoading] = useState(false)

  // Applies the signed-in user's server settings to the UI state and to the localStorage cache that
  // order panels, start-option rules, sizing and strategy defaults read. Used when the modal opens and once at login.
  const applyUserSettings = (s: UserSettingsResponse, guardrails: GuardRailSettings) => {
    setBrokerageInput(String(s.brokerage_per_order ?? 1))
    onBrokerageChange(s.brokerage_per_order ?? 1)
    const interval = s.strategy_interval_secs ?? 180
    const trigger = s.autostop_trigger_type ?? 'bar'
    const deviation = s.autostop_deviation_pct ?? 1
    const breakeven = s.breakeven_mode ?? 'shift_sl'
    const buffer = s.target_profit_buffer_ticks ?? 3
    const profitOnly = s.aggr_sl_only_in_profit ?? false
    setStratIntervalSecs(interval); setAutostopTriggerType(trigger); setAutostopDeviationPctInput(String(deviation))
    setBreakevenMode(breakeven); setTargetProfitBufferTicks(buffer); setAggrSlOnlyInProfit(profitOnly)
    onStrategySettingsChange(interval, trigger, deviation, breakeven, buffer, profitOnly)
    setTradingRocRatioMode(s.trading_roc_ratio_mode ?? 'normalized')
    onTradingIndicatorSettingsChange?.(s.trading_roc_ratio_mode ?? 'normalized')
    setAutoStartSnapshots(s.auto_start_event_snapshots ?? false)
    onAutoStartSnapshotsChange?.(s.auto_start_event_snapshots ?? false)
    setAutoStartRecording(s.auto_start_recording ?? false)
    onAutoStartRecordingChange?.(s.auto_start_recording ?? false)
    const labels = s.trade_labeling_mode_by_type ?? DEFAULT_LABELING_MODE_BY_TYPE
    setLabelingModeByType(labels); onLabelingModeChange?.(labels)
    setStepwiseLabelingPopup(labels.stepwise !== 'off'); onStepwiseLabelingPopupChange?.(labels.stepwise !== 'off')
    onHistoricalDaysChange?.(s.historical_days)

    const targetGap = s.target_deviation_pct ?? 0.01
    setDeviationInput(String(targetGap * 100))
    setStoplossGapInput(String((s.stoploss_limit_gap_pct ?? 0.015) * 100))
    onTargetDeviationChange(targetGap)
    setHistoricalDays(s.historical_days)
    localStorage.setItem(HISTORICAL_DAYS_KEY, String(s.historical_days))
    if (s.desktop_pnl_display_mode === 'currency' || s.desktop_pnl_display_mode === 'percent' || s.desktop_pnl_display_mode === 'milestones') {
      setPnlMode(s.desktop_pnl_display_mode)
      // Older browser key: true only for % of capital; Analysis reads it for its first paint.
      localStorage.setItem(PNL_PCT_MODE_KEY, String(s.desktop_pnl_display_mode === 'percent'))
      onPnlPctModeChange?.(s.desktop_pnl_display_mode === 'percent')
    }
    if (typeof s.pnl_max_win_pct === 'number') setPnlMaxWinInput(String(s.pnl_max_win_pct))
    if (typeof s.show_bar_pnl_label === 'boolean') setShowBarPnl(s.show_bar_pnl_label)
    if (s.history_tools_on_trading_charts !== undefined) setHistoryTools(readHistoryTools(s.history_tools_on_trading_charts))
    if (s.desktop_order_size_mode === 'quantity' || s.desktop_order_size_mode === 'funds_ratio' || s.desktop_order_size_mode === 'risk_ratio') {
      const mode = s.desktop_order_size_mode === 'funds_ratio' ? 'fundsRatio' : s.desktop_order_size_mode === 'risk_ratio' ? 'riskRatio' : 'quantity'
      setSizingMode(mode)
      saveSizingMode(mode)
    }
    // Sync ratio settings from backend (overrides localStorage if backend has values)
    if (s.funds_ratio_l_pct != null && s.funds_ratio_m_pct != null && s.funds_ratio_h_pct != null) {
      const synced = {
        l: Math.round(s.funds_ratio_l_pct * 100 * 100) / 100,
        m: Math.round(s.funds_ratio_m_pct * 100 * 100) / 100,
        h: Math.round(s.funds_ratio_h_pct * 100 * 100) / 100,
      }
      setRatios(synced)
      setRatioInputs({ l: String(synced.l), m: String(synced.m), h: String(synced.h) })
      localStorage.setItem(FUNDS_RATIOS_KEY, JSON.stringify(synced))
    }
    if (s.analysis_price_source === 'underlying' || s.analysis_price_source === 'options') {
      setAnalysisPriceSource(s.analysis_price_source)
    }
    if (s.analysis_label_view === 'one_by_one' || s.analysis_label_view === 'all') {
      setAnalysisLabelView(s.analysis_label_view)
    }
    if (s.experimental_patterns_enabled != null) {
      setExperimentalPatternsEnabled(s.experimental_patterns_enabled)
    }
    if (s.pattern_share_emails != null) {
      setPatternShareEmails(s.pattern_share_emails)
    }
    if (s.fine_structure_share_emails != null) {
      setFineStructureShareEmails(s.fine_structure_share_emails)
    }
    // Sync entry auto-stoploss settings
    setExecutionBroker(s.real_execution_broker ?? "kotak")
    setKotakProtectionEnabled(s.kotak_automated_protection_enabled ?? true)
    setPnlTargetsInput(s.pnl_target_levels ?? '')
    setCandleAlertEnabled(s.candle_alert_enabled ?? false)
    setNextExpiryOnExpiryDay(s.next_expiry_on_expiry_day ?? false)
    setCandleAlertInterval(s.candle_alert_interval_min ?? 3)
    setCandleAlertSecondsInput(String(s.candle_alert_seconds_before ?? 15))
    publishTradingDisplaySettings(s)
    if (s.entry_auto_sl_delay_sec != null) {
      setEntryAutoSlDelay(s.entry_auto_sl_delay_sec)
      localStorage.setItem(ENTRY_AUTO_SL_DELAY_KEY, String(s.entry_auto_sl_delay_sec))
    }
    if (s.max_price_mode != null) {
      setMaxPriceMode(s.max_price_mode)
      localStorage.setItem(MAX_PRICE_MODE_KEY, s.max_price_mode)
    }
    if (s.max_price_threshold_ce != null) {
      setMaxPriceThresholdCE(s.max_price_threshold_ce)
      localStorage.setItem(MAX_PRICE_THRESHOLD_CE_KEY, String(s.max_price_threshold_ce))
    }
    if (s.max_price_threshold_pe != null) {
      setMaxPriceThresholdPE(s.max_price_threshold_pe)
      localStorage.setItem(MAX_PRICE_THRESHOLD_PE_KEY, String(s.max_price_threshold_pe))
    }
    if (s.override_session_enabled != null) {
      setOverrideSessionEnabled(s.override_session_enabled)
      localStorage.setItem(OVERRIDE_SESSION_ENABLED_KEY, String(s.override_session_enabled))
    }
    // Sync risk ratio settings from backend
    if (s.risk_ratio_l_pct != null && s.risk_ratio_m_pct != null && s.risk_ratio_h_pct != null) {
      const synced = {
        l: s.risk_ratio_l_pct,
        m: s.risk_ratio_m_pct,
        h: s.risk_ratio_h_pct,
      }
      setRiskRatios(synced)
      setRiskRatioInputs({ l: String(synced.l), m: String(synced.m), h: String(synced.h) })
      localStorage.setItem(RISK_RATIOS_KEY, JSON.stringify(synced))
    }
    if (s.quantity_l != null && s.quantity_m != null && s.quantity_h != null) {
      const synced = { l: s.quantity_l, m: s.quantity_m, h: s.quantity_h }
      setQuantityTiers(synced)
      setQuantityTierInputs({ l: String(synced.l), m: String(synced.m), h: String(synced.h) })
      localStorage.setItem(QUANTITY_TIERS_KEY, JSON.stringify(synced))
    }
    if (s.default_sl_pct != null) {
      const pct = Math.round(s.default_sl_pct * 100)
      setDefaultSlPct(pct)
      setDefaultSlPctInput(String(pct))
      localStorage.setItem(DEFAULT_SL_PCT_KEY, String(pct))
    }
    if (s.context_menu_sl_mode === 'longOnly' || s.context_menu_sl_mode === 'both') {
      setContextMenuSLMode(s.context_menu_sl_mode)
      localStorage.setItem(CONTEXT_MENU_SL_MODE_KEY, s.context_menu_sl_mode)
    }
    {
      const s = guardrails
      setGrBlockBarsInput(String(s.guardrail_block_bars))
      setGrCooldownBlockBarsInput(String(s.guardrail_cooldown_block_bars))
      setGrCooldownLossesInput(String(s.guardrail_cooldown_losses))
      setGrBanCapitalInput(String(s.guardrail_ban_capital_pct))
      setGrBanLossTradeInput(String(s.guardrail_ban_loss_trade_pct))
      setGrBanMinTradesInput(String(s.guardrail_ban_min_trades ?? 5))
      setGrBanEnabled(s.guardrail_ban_enabled)
      setGrBanHalfwayAlertEnabled(s.guardrail_ban_halfway_alert_enabled ?? false)
      setGrMaxSizeAlertEnabled(s.guardrail_maxsize_alert_enabled ?? false)
      publishTradingDisplaySettings(s)
      setGrHighTierThresholdInput(String(s.high_tier_pnl_threshold_pct ?? 0))
      setGrCooldownEnabled(s.guardrail_cooldown_enabled)
      localStorage.setItem(GUARDRAIL_BLOCK_BARS_KEY, String(s.guardrail_block_bars))
      localStorage.setItem(GUARDRAIL_COOLDOWN_BLOCK_BARS_KEY, String(s.guardrail_cooldown_block_bars))
      localStorage.setItem(GUARDRAIL_COOLDOWN_LOSSES_KEY, String(s.guardrail_cooldown_losses))
      localStorage.setItem(GUARDRAIL_BAN_CAPITAL_PCT_KEY, String(s.guardrail_ban_capital_pct))
      localStorage.setItem(GUARDRAIL_BAN_LOSS_TRADE_PCT_KEY, String(s.guardrail_ban_loss_trade_pct))
      localStorage.setItem(GUARDRAIL_BAN_MIN_TRADES_KEY, String(s.guardrail_ban_min_trades ?? 5))
      localStorage.setItem(GUARDRAIL_BAN_ENABLED_KEY, String(s.guardrail_ban_enabled))
      localStorage.setItem(GUARDRAIL_COOLDOWN_ENABLED_KEY, String(s.guardrail_cooldown_enabled))
      if (s.guardrail_maxsize_enabled !== undefined) setGrMaxSizeEnabled(s.guardrail_maxsize_enabled)
      if (s.guardrail_maxsize_mode !== undefined) setGrMaxSizeMode(s.guardrail_maxsize_mode)
      if (s.guardrail_maxsize_pct !== undefined) setGrMaxSizePctInput(String(s.guardrail_maxsize_pct))
      if (s.guardrail_maxsize_value !== undefined) setGrMaxSizeValueInput(String(s.guardrail_maxsize_value))
      localStorage.setItem(GUARDRAIL_MAXSIZE_ENABLED_KEY, String(s.guardrail_maxsize_enabled ?? ''))
      localStorage.setItem(GUARDRAIL_MAXSIZE_MODE_KEY, s.guardrail_maxsize_mode ?? '')
      localStorage.setItem(GUARDRAIL_MAXSIZE_PCT_KEY, String(s.guardrail_maxsize_pct ?? ''))
      localStorage.setItem(GUARDRAIL_MAXSIZE_VALUE_KEY, String(s.guardrail_maxsize_value ?? ''))
      if (s.guardrail_maxentry_enabled !== undefined) setGrMaxEntryEnabled(s.guardrail_maxentry_enabled)
      if (s.guardrail_maxentry_mode !== undefined) setGrMaxEntryMode(s.guardrail_maxentry_mode)
      if (s.guardrail_maxentry_pct !== undefined) setGrMaxEntryPctInput(String(s.guardrail_maxentry_pct))
      if (s.guardrail_maxentry_value !== undefined) setGrMaxEntryValueInput(String(s.guardrail_maxentry_value))
      if (s.guardrail_averaging_enabled !== undefined) setGrAveragingEnabled(s.guardrail_averaging_enabled === true)
      if (s.guardrail_averaging_mode !== undefined) setGrAveragingMode(s.guardrail_averaging_mode === 'cap' ? 'cap' : 'block')
      if (s.guardrail_mingap_enabled !== undefined) setGrMinGapEnabled(s.guardrail_mingap_enabled)
      if (s.guardrail_mingap_minutes !== undefined) setGrMinGapMinutesInput(String(s.guardrail_mingap_minutes))
      if (s.guardrail_timing_enabled !== undefined) setGrTimingEnabled(s.guardrail_timing_enabled)
      if (s.guardrail_timing_interval_min !== undefined) setGrTimingInterval(s.guardrail_timing_interval_min === 5 ? 5 : 3)
      if (s.guardrail_timing_window_secs !== undefined) setGrTimingWindow(cleanGuardRailTimingWindow(s.guardrail_timing_window_secs))
      if (s.guardrail_timing_exit_edits_enabled !== undefined) setGrTimingExitEdits(s.guardrail_timing_exit_edits_enabled === true)
      setGrLabels({ sim: s.guardrail_labels_sim === true, stepwise: s.guardrail_labels_stepwise === true, paper: s.guardrail_labels_paper === true })
      localStorage.setItem(GUARDRAIL_MAXENTRY_ENABLED_KEY, String(s.guardrail_maxentry_enabled ?? ''))
      localStorage.setItem(GUARDRAIL_MAXENTRY_MODE_KEY, s.guardrail_maxentry_mode ?? '')
      localStorage.setItem(GUARDRAIL_MAXENTRY_PCT_KEY, String(s.guardrail_maxentry_pct ?? ''))
      localStorage.setItem(GUARDRAIL_MAXENTRY_VALUE_KEY, String(s.guardrail_maxentry_value ?? ''))
      localStorage.setItem(GUARDRAIL_AVERAGING_ENABLED_KEY, String(s.guardrail_averaging_enabled === true))
      localStorage.setItem(GUARDRAIL_AVERAGING_MODE_KEY, s.guardrail_averaging_mode === 'cap' ? 'cap' : 'block')
      localStorage.setItem(GUARDRAIL_MINGAP_ENABLED_KEY, String(s.guardrail_mingap_enabled ?? ''))
      localStorage.setItem(GUARDRAIL_MINGAP_MINUTES_KEY, String(s.guardrail_mingap_minutes ?? ''))
      localStorage.setItem(GUARDRAIL_TIMING_ENABLED_KEY, String(s.guardrail_timing_enabled ?? ''))
      localStorage.setItem(GUARDRAIL_TIMING_INTERVAL_KEY, String(s.guardrail_timing_interval_min ?? ''))
      localStorage.setItem(GUARDRAIL_TIMING_WINDOW_KEY, String(s.guardrail_timing_window_secs ?? ''))
      localStorage.setItem(GUARDRAIL_TIMING_EXIT_EDITS_KEY, String(s.guardrail_timing_exit_edits_enabled === true))
    }
    if (typeof guardrails.guardrail_ban_capital_pct === 'number') setPnlMaxLoss(guardrails.guardrail_ban_capital_pct)
    onGuardRailSettingsChange?.({ blockBars: guardrails.guardrail_block_bars, cooldownBlockBars: guardrails.guardrail_cooldown_block_bars, cooldownLosses: guardrails.guardrail_cooldown_losses, banCapitalPct: guardrails.guardrail_ban_capital_pct, banLossTradePct: guardrails.guardrail_ban_loss_trade_pct, banMinTrades: guardrails.guardrail_ban_min_trades ?? 5, banEnabled: guardrails.guardrail_ban_enabled, banHalfwayAlertEnabled: guardrails.guardrail_ban_halfway_alert_enabled ?? false, highTierPnlThresholdPct: guardrails.high_tier_pnl_threshold_pct ?? 0, cooldownEnabled: guardrails.guardrail_cooldown_enabled, maxSizeEnabled: guardrails.guardrail_maxsize_enabled ?? false, maxSizeMode: guardrails.guardrail_maxsize_mode ?? 'percentage', maxSizePct: guardrails.guardrail_maxsize_pct ?? 20, maxSizeValue: guardrails.guardrail_maxsize_value ?? 0, maxSizeAlertEnabled: guardrails.guardrail_maxsize_alert_enabled ?? false })
  }

  // At login the modal is closed, so without this the order panels, start-option rule (OTM / max price),
  // sizing mode and strategy defaults would run on localStorage left by the previous user (or defaults)
  // until Settings was opened once. Load this user's saved settings now. Browser values are NOT imported here.
  const openRef = useRef(open)
  openRef.current = open
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, guardrails] = await Promise.all([api.getUserSettings(), api.getGuardRailSettings()])
        if (cancelled || openRef.current) return // the open effect loads and applies its own copy
        cacheSharedSettings(s, localStorage)
        applyUserSettings(s, guardrails)
      } catch (error) { console.warn('Could not load saved settings at login', error) }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!open) {
      setPwOld(''); setPwNew(''); setPwConfirm(''); setPwVisible(false); setPwStatus(null)
      return
    }
    let active = true
    setSettingsLoading(true); setSettingsLoadFailed(false); setStatus(null)
    void (async () => {
      try {
        const [s, guardrails, tokens, stream, history, kotak, breeze] = await Promise.all([
          api.getUserSettings(true), api.getGuardRailSettings(),
          isAdmin ? api.getAdminTokens() : Promise.resolve(null),
          isAdmin ? api.getStreamSource() : Promise.resolve(null),
          isAdmin ? api.getHistoricalSource() : Promise.resolve(null),
          isRealTradingUser || isAdmin ? api.kotakStatus().catch(error => { if (active) setStatus(`Could not load Kotak status: ${String(error)}`); return null }) : Promise.resolve(null),
          isRealTradingUser || isAdmin ? api.breezeStatus().catch(error => { if (active) setStatus(`Could not load Breeze status: ${String(error)}`); return null }) : Promise.resolve(null),
        ])
        if (!active) return
        applyUserSettings(s, guardrails)
        if (isRealTradingUser || isAdmin) void api.executionBrokerStatus().then(v => { if (active) setRealActiveSession(Boolean(v.active_session_id)) }).catch(() => { if (active) setRealActiveSession(true) })
        if (tokens) { setIciciMasked(tokens.icici_session); setKiteMasked(tokens.kite_access); setFyersAccessMasked(tokens.fyers_access); setFyersRefreshMasked(tokens.fyers_refresh) }
        if (stream) setStreamSource(stream.source)
        if (history) { setHistoricalSource(history.source); setHistoricalFallback(history.allow_fallback) }
        if (kotak) setKotakAuthenticated(kotak.authenticated)
        if (breeze) setBreezeAuthenticated(breeze.authenticated)
      } catch (error) { if (active) { setSettingsLoadFailed(true); setStatus(`Could not load settings: ${String(error)}`) } }
      finally { if (active) setSettingsLoading(false) }
    })()
    return () => { active = false }
  }, [open, loadAttempt, isAdmin, isRealTradingUser])

  useEffect(() => {
    saveSizingMode(sizingMode)
    localStorage.setItem(FUNDS_RATIOS_KEY, JSON.stringify(ratios))
    localStorage.setItem(RISK_RATIOS_KEY, JSON.stringify(riskRatios))
    localStorage.setItem(QUANTITY_TIERS_KEY, JSON.stringify(quantityTiers))
    localStorage.setItem(DEFAULT_SL_PCT_KEY, String(defaultSlPct))
    localStorage.setItem(CONTEXT_MENU_SL_MODE_KEY, contextMenuSLMode)
    onSizingModeChange(sizingMode, ratios, riskRatios, defaultSlPct, quantityTiers)
  }, [sizingMode, ratios, riskRatios, quantityTiers, defaultSlPct, contextMenuSLMode])

  const savePreference = async (values: Partial<UserSettingsResponse>, apply: () => void) => {
    setPreferenceSaving(true)
    try {
      const saved = await api.updateUserSettings(values)
      if (values.kotak_automated_protection_enabled !== undefined && saved.kotak_automated_protection_enabled !== values.kotak_automated_protection_enabled) {
        throw new Error('Backend did not confirm the Kotak automation switch; update the backend before using this setting.')
      }
      apply()
    }
    catch (error) { setStatus(`Could not save settings: ${String(error)}`) }
    finally { setPreferenceSaving(false) }
  }

  const choosePnlMode = (next: PnlDisplayMode) => {
    void savePreference({ desktop_pnl_display_mode: next }, () => {
      setPnlMode(next); localStorage.setItem(PNL_PCT_MODE_KEY, String(next === 'percent')); onPnlPctModeChange?.(next === 'percent')
      publishTradingDisplaySettings({ desktop_pnl_display_mode: next })
      publishAnalysisPnlMode(next)
    })
  }
  const saveMaxWin = () => {
    const value = parseFloat(pnlMaxWinInput)
    if (!Number.isFinite(value) || value < 1 || value > 100) { setStatus('Max win must be 1–100 % of capital'); return }
    if (value === cachedTradingDisplaySettings().pnl.maxWinPct) { setPnlMaxWinInput(String(value)); return }
    void savePreference({ pnl_max_win_pct: value }, () => { setPnlMaxWinInput(String(value)); publishTradingDisplaySettings({ pnl_max_win_pct: value }); setStatus('Max win saved'); setTimeout(() => setStatus(null), 2000) })
  }
  const chooseHistoryTools = (next: HistoryToolsSetting) => {
    void savePreference({ history_tools_on_trading_charts: next }, () => { setHistoryTools(next); publishTradingDisplaySettings({ history_tools_on_trading_charts: next }) })
  }
  const toggleBarPnl = () => {
    const next = !showBarPnl
    void savePreference({ show_bar_pnl_label: next }, () => { setShowBarPnl(next); publishTradingDisplaySettings({ show_bar_pnl_label: next }) })
  }

  const saveRatios = async () => {
    const l = parseFloat(ratioInputs.l)
    const m = parseFloat(ratioInputs.m)
    const h = parseFloat(ratioInputs.h)
    if ([l, m, h].some(v => isNaN(v) || v <= 0 || v > 100)) {
      setStatus('Ratios must be 1–100')
      return
    }
    if (!(l < m && m < h)) {
      setStatus('Capital % tiers must be strictly increasing: Low < Medium < High')
      return
    }
    try {
      await api.updateUserSettings({
        funds_ratio_l_pct: l / 100,
        funds_ratio_m_pct: m / 100,
        funds_ratio_h_pct: h / 100,
      })
    } catch (error) {
      setStatus(`Failed to save sizing presets: ${String(error)}`)
      return
    }
    setRatios({ l, m, h })
    setStatus('Saved')
    setTimeout(() => setStatus(null), 2000)
  }

  const saveRiskRatiosFn = async () => {
    const l = parseFloat(riskRatioInputs.l)
    const m = parseFloat(riskRatioInputs.m)
    const h = parseFloat(riskRatioInputs.h)
    if ([l, m, h].some(v => isNaN(v) || v <= 0 || v > 100)) {
      setStatus('Risk ratios must be 1–100')
      return
    }
    if (!(l < m && m < h)) {
      setStatus('Risk % tiers must be strictly increasing: Low < Medium < High')
      return
    }
    try {
      await api.updateUserSettings({
        risk_ratio_l_pct: l,
        risk_ratio_m_pct: m,
        risk_ratio_h_pct: h,
      })
    } catch (error) {
      setStatus(`Failed to save sizing presets: ${String(error)}`)
      return
    }
    setRiskRatios({ l, m, h })
    setStatus('Saved')
    setTimeout(() => setStatus(null), 2000)
  }

  const saveQuantityTiersFn = async () => {
    const l = parseInt(quantityTierInputs.l, 10)
    const m = parseInt(quantityTierInputs.m, 10)
    const h = parseInt(quantityTierInputs.h, 10)
    if ([l, m, h].some(v => isNaN(v) || v <= 0)) {
      setStatus('Quantity tiers must be positive whole numbers')
      return
    }
    if (!(l < m && m < h)) {
      setStatus('Quantity tiers must be strictly increasing: Low < Medium < High')
      return
    }
    try {
      await api.updateUserSettings({
        quantity_l: l,
        quantity_m: m,
        quantity_h: h,
      })
    } catch (error) {
      setStatus(`Failed to save sizing presets: ${String(error)}`)
      return
    }
    setQuantityTiers({ l, m, h })
    setStatus('Saved')
    setTimeout(() => setStatus(null), 2000)
  }

  const saveDefaultSlPctFn = async () => {
    const v = parseFloat(defaultSlPctInput)
    if (isNaN(v) || v < 1 || v > 50) {
      setStatus('Default SL % must be 1–50')
      return
    }
    try { await api.updateUserSettings({ default_sl_pct: v / 100 }) } catch (error) { setStatus(String(error)); return }
    setDefaultSlPct(v)
    setStatus(`Default SL saved: ${v}%`)
    setTimeout(() => setStatus(null), 2000)
  }

  const saveDeviation = async () => {
    const pct = Number(deviationInput)
    const slPct = Number(stoplossGapInput)
    if (!deviationInput.trim() || !stoplossGapInput.trim() || !Number.isFinite(pct) || !Number.isFinite(slPct) || pct < 0 || pct > 10 || slPct < 0 || slPct > 10) {
      setStatus('Limit gaps must be 0–10%')
      return
    }
    setGapSaving(true)
    try {
      const settings = await api.updateUserSettings({ target_deviation_pct: pct / 100, stoploss_limit_gap_pct: slPct / 100 })
      const gap = settings.target_deviation_pct ?? pct / 100
      localStorage.setItem(TARGET_DEVIATION_KEY, String(gap * 100))
      onTargetDeviationChange(gap)
      setStatus('Limit gaps saved')
    } catch (error) { setStatus(String(error)) }
    finally { setGapSaving(false) }
  }

  const saveStrategySettings = async () => {
    const devPct = parseFloat(autostopDeviationPctInput)
    if (isNaN(devPct) || devPct < 0 || devPct > 20) {
      setStatus('Deviation must be 0–20%')
      return
    }
    try { await api.updateUserSettings({ strategy_interval_secs: stratIntervalSecs as 120 | 180 | 300, autostop_trigger_type: autostopTriggerType, autostop_deviation_pct: devPct, breakeven_mode: breakevenMode, target_profit_buffer_ticks: targetProfitBufferTicks, aggr_sl_only_in_profit: aggrSlOnlyInProfit }) }
    catch (error) { setStatus(String(error)); return }
    localStorage.setItem(STRATEGY_INTERVAL_KEY, String(stratIntervalSecs))
    localStorage.setItem(AUTOSTOP_TRIGGER_TYPE_KEY, autostopTriggerType)
    localStorage.setItem(AUTOSTOP_DEVIATION_PCT_KEY, String(devPct))
    localStorage.setItem(BREAKEVEN_MODE_KEY, breakevenMode)
    localStorage.setItem(TARGET_PROFIT_BUFFER_TICKS_KEY, String(targetProfitBufferTicks))
    localStorage.setItem(AGGR_SL_ONLY_IN_PROFIT_KEY, String(aggrSlOnlyInProfit))
    onStrategySettingsChange(stratIntervalSecs, autostopTriggerType, devPct, breakevenMode, targetProfitBufferTicks, aggrSlOnlyInProfit)
    setStatus('Strategy settings saved')
    setTimeout(() => setStatus(null), 2000)
  }

  const handleChangePassword = async () => {
    setPwStatus(null)
    if (pwNew !== pwConfirm) {
      setPwStatus({ msg: 'New passwords do not match', ok: false })
      return
    }
    if (pwNew.length < 6) {
      setPwStatus({ msg: 'New password must be at least 6 characters', ok: false })
      return
    }
    setPwLoading(true)
    try {
      await api.changePassword(pwOld, pwNew)
      setPwOld(''); setPwNew(''); setPwConfirm('')
      setPwStatus({ msg: 'Password changed successfully', ok: true })
    } catch (e: unknown) {
      setPwStatus({ msg: e instanceof Error ? e.message : 'Failed to change password', ok: false })
    } finally {
      setPwLoading(false)
    }
  }

  const saveGuardRailSettings = async () => {
    const blockBars = parseInt(grBlockBarsInput)
    const cooldownBlockBars = parseInt(grCooldownBlockBarsInput)
    const cooldownLosses = parseInt(grCooldownLossesInput)
    const banCapitalPct = parseFloat(grBanCapitalInput)
    const banLossTradePct = parseFloat(grBanLossTradeInput)
    const banMinTrades = parseInt(grBanMinTradesInput)
    const maxSizePct = parseFloat(grMaxSizePctInput)
    const maxSizeValue = parseFloat(grMaxSizeValueInput)
    const maxEntryPct = parseFloat(grMaxEntryPctInput)
    const maxEntryValue = parseFloat(grMaxEntryValueInput)
    const minGapMinutes = parseInt(grMinGapMinutesInput)
    const highTierPnlThresholdPct = parseFloat(grHighTierThresholdInput)
    if (isNaN(blockBars) || blockBars < 0 || blockBars > 20) { setStatus('Block bars must be 0–20'); return }
    if (isNaN(cooldownBlockBars) || cooldownBlockBars < 1 || cooldownBlockBars > 20) { setStatus('Cooldown block bars must be 1–20'); return }
    if (isNaN(cooldownLosses) || cooldownLosses < 1 || cooldownLosses > 20) { setStatus('Cooldown losses must be 1–20'); return }
    if (isNaN(banCapitalPct) || banCapitalPct < 1 || banCapitalPct > 100) { setStatus('Capital % must be 1–100'); return }
    if (isNaN(banLossTradePct) || banLossTradePct < 1 || banLossTradePct > 100) { setStatus('Loss trade % must be 1–100'); return }
    if (isNaN(banMinTrades) || banMinTrades < 1 || banMinTrades > 100) { setStatus('Min trades must be 1–100'); return }
    if (isNaN(highTierPnlThresholdPct) || highTierPnlThresholdPct < -100 || highTierPnlThresholdPct > 100) { setStatus('High tier P&L % threshold must be -100–100'); return }
    if (grMaxSizeMode === 'percentage' && (isNaN(maxSizePct) || maxSizePct < 1 || maxSizePct > 100)) { setStatus('Max size % must be 1–100'); return }
    if (grMaxSizeMode === 'value' && (isNaN(maxSizeValue) || maxSizeValue < 0)) { setStatus('Max size value must be ≥ 0'); return }
    if (grMaxEntryMode === 'percentage' && (isNaN(maxEntryPct) || maxEntryPct < 1 || maxEntryPct > 100)) { setStatus('Max per entry % must be 1–100'); return }
    if (grMaxEntryMode === 'value' && (isNaN(maxEntryValue) || maxEntryValue < 0)) { setStatus('Max per entry value must be ≥ 0'); return }
    if (isNaN(minGapMinutes) || minGapMinutes < 1 || minGapMinutes > 390) { setStatus('Minimum gap must be 1–390 minutes'); return }
    try {
      await api.updateGuardRailSettings({
        guardrail_block_bars: blockBars,
        guardrail_cooldown_block_bars: cooldownBlockBars,
        guardrail_cooldown_losses: cooldownLosses,
        guardrail_ban_capital_pct: banCapitalPct,
        guardrail_ban_loss_trade_pct: banLossTradePct,
        guardrail_ban_min_trades: banMinTrades,
        guardrail_ban_enabled: grBanEnabled,
        guardrail_ban_halfway_alert_enabled: grBanHalfwayAlertEnabled,
        high_tier_pnl_threshold_pct: highTierPnlThresholdPct,
        guardrail_cooldown_enabled: grCooldownEnabled,
        guardrail_maxsize_enabled: grMaxSizeEnabled,
        guardrail_maxsize_alert_enabled: grMaxSizeAlertEnabled,
        guardrail_maxsize_mode: grMaxSizeMode,
        guardrail_maxsize_pct: maxSizePct,
        guardrail_maxsize_value: maxSizeValue,
        guardrail_maxentry_enabled: grMaxEntryEnabled,
        guardrail_maxentry_mode: grMaxEntryMode,
        guardrail_maxentry_pct: isNaN(maxEntryPct) ? 12 : maxEntryPct,
        guardrail_maxentry_value: isNaN(maxEntryValue) ? 0 : maxEntryValue,
        guardrail_averaging_enabled: grAveragingEnabled,
        guardrail_averaging_mode: grAveragingMode,
        guardrail_mingap_enabled: grMinGapEnabled,
        guardrail_mingap_minutes: minGapMinutes,
        guardrail_timing_enabled: grTimingEnabled,
        guardrail_timing_interval_min: grTimingInterval,
        guardrail_timing_window_secs: grTimingWindow as 10 | 15 | 20 | 25 | 30,
        guardrail_timing_exit_edits_enabled: grTimingExitEdits,
        guardrail_labels_sim: grLabels.sim,
        guardrail_labels_stepwise: grLabels.stepwise,
        guardrail_labels_paper: grLabels.paper,
      })
      localStorage.setItem(GUARDRAIL_BLOCK_BARS_KEY, String(blockBars))
      localStorage.setItem(GUARDRAIL_COOLDOWN_BLOCK_BARS_KEY, String(cooldownBlockBars))
      localStorage.setItem(GUARDRAIL_COOLDOWN_LOSSES_KEY, String(cooldownLosses))
      localStorage.setItem(GUARDRAIL_BAN_CAPITAL_PCT_KEY, String(banCapitalPct))
      localStorage.setItem(GUARDRAIL_BAN_LOSS_TRADE_PCT_KEY, String(banLossTradePct))
      localStorage.setItem(GUARDRAIL_BAN_MIN_TRADES_KEY, String(banMinTrades))
      localStorage.setItem(GUARDRAIL_BAN_ENABLED_KEY, String(grBanEnabled))
      localStorage.setItem(GUARDRAIL_COOLDOWN_ENABLED_KEY, String(grCooldownEnabled))
      localStorage.setItem(GUARDRAIL_MAXSIZE_ENABLED_KEY, String(grMaxSizeEnabled))
      localStorage.setItem(GUARDRAIL_MAXSIZE_MODE_KEY, grMaxSizeMode)
      localStorage.setItem(GUARDRAIL_MAXSIZE_PCT_KEY, String(maxSizePct))
      localStorage.setItem(GUARDRAIL_MAXSIZE_VALUE_KEY, String(maxSizeValue))
      localStorage.setItem(GUARDRAIL_MAXENTRY_ENABLED_KEY, String(grMaxEntryEnabled))
      localStorage.setItem(GUARDRAIL_MAXENTRY_MODE_KEY, grMaxEntryMode)
      localStorage.setItem(GUARDRAIL_MAXENTRY_PCT_KEY, String(isNaN(maxEntryPct) ? 12 : maxEntryPct))
      localStorage.setItem(GUARDRAIL_MAXENTRY_VALUE_KEY, String(isNaN(maxEntryValue) ? 0 : maxEntryValue))
      localStorage.setItem(GUARDRAIL_AVERAGING_ENABLED_KEY, String(grAveragingEnabled))
      localStorage.setItem(GUARDRAIL_AVERAGING_MODE_KEY, grAveragingMode)
      localStorage.setItem(GUARDRAIL_MINGAP_ENABLED_KEY, String(grMinGapEnabled))
      localStorage.setItem(GUARDRAIL_MINGAP_MINUTES_KEY, String(minGapMinutes))
      localStorage.setItem(GUARDRAIL_TIMING_ENABLED_KEY, String(grTimingEnabled))
      localStorage.setItem(GUARDRAIL_TIMING_INTERVAL_KEY, String(grTimingInterval))
      localStorage.setItem(GUARDRAIL_TIMING_WINDOW_KEY, String(grTimingWindow))
      localStorage.setItem(GUARDRAIL_TIMING_EXIT_EDITS_KEY, String(grTimingExitEdits))
      onGuardRailSettingsChange?.({ blockBars, cooldownBlockBars, cooldownLosses, banCapitalPct, banLossTradePct, banMinTrades, banEnabled: grBanEnabled, banHalfwayAlertEnabled: grBanHalfwayAlertEnabled, highTierPnlThresholdPct, cooldownEnabled: grCooldownEnabled, maxSizeEnabled: grMaxSizeEnabled, maxSizeMode: grMaxSizeMode, maxSizePct, maxSizeValue, maxSizeAlertEnabled: grMaxSizeAlertEnabled })
      setPnlMaxLoss(banCapitalPct)
      publishTradingDisplaySettings({ guardrail_ban_capital_pct: banCapitalPct, guardrail_maxsize_enabled: grMaxSizeEnabled, guardrail_maxsize_alert_enabled: grMaxSizeAlertEnabled, guardrail_maxsize_mode: grMaxSizeMode, guardrail_maxsize_pct: maxSizePct, guardrail_maxsize_value: maxSizeValue })
      setStatus('GuardRail settings saved')
      setTimeout(() => setStatus(null), 2000)
    } catch {
      setStatus('Failed to save GuardRail settings')
    }
  }

  const saveBrokerage = async () => {
    const val = parseFloat(brokerageInput)
    if (isNaN(val) || val < 0) {
      setStatus('Brokerage must be ≥ 0')
      return
    }
    try { await api.updateUserSettings({ brokerage_per_order: val }) } catch (error) { setStatus(String(error)); return }
    localStorage.setItem(BROKERAGE_KEY, String(val))
    onBrokerageChange(val)
    setStatus(`Brokerage saved: ₹${val}`)
    setTimeout(() => setStatus(null), 2000)
  }

  const saveAdminTokens = async () => {
    const tokens: { icici_session?: string; kite_access?: string; fyers_access?: string; fyers_refresh?: string } = {}
    if (iciciInput.trim()) tokens.icici_session = iciciInput.trim()
    if (kiteInput.trim()) tokens.kite_access = kiteInput.trim()
    if (fyersInput.trim()) tokens.fyers_access = fyersInput.trim()
    if (fyersRefreshInput.trim()) tokens.fyers_refresh = fyersRefreshInput.trim()
    if (!tokens.icici_session && !tokens.kite_access && !tokens.fyers_access && !tokens.fyers_refresh) {
      setStatus('Enter at least one token')
      return
    }
    try {
      const result = await api.setAdminTokens(tokens)
      setIciciMasked(result.icici_session)
      setKiteMasked(result.kite_access)
      setFyersAccessMasked(result.fyers_access)
      setFyersRefreshMasked(result.fyers_refresh)
      setIciciInput('')
      setKiteInput('')
      setFyersInput('')
      setFyersRefreshInput('')
      setStatus('Tokens saved')
      setTimeout(() => setStatus(null), 2000)
    } catch {
      setStatus('Failed to save tokens')
    }
  }

  const saveHistoricalSource = async (source: 'breeze' | 'kite' | 'kotak', fallback: boolean) => {
    setHistoricalSaving(true)
    try {
      const saved = await api.setHistoricalSource(source, fallback)
      clearChartDataCache()
      setHistoricalSource(saved.source)
      setHistoricalFallback(saved.allow_fallback)
      setStatus("Today's historical settings saved")
      setTimeout(() => setStatus(null), 2500)
    } catch (error) {
      setStatus(String(error))
    } finally { setHistoricalSaving(false) }
  }

  const saveStreamSource = async (src: 'fyers' | 'kite' | 'kotak' | 'breeze') => {
    try {
      await api.setStreamSource(src)
      setStreamSource(src)
      const label = src === 'fyers' ? 'Fyers' : src === 'kite' ? 'Kite' : src === 'kotak' ? 'Kotak Neo' : 'ICICI Breeze'
      setStatus(`Streaming source set to: ${label}`)
      setTimeout(() => setStatus(null), 2500)
    } catch {
      setStatus('Failed to save streaming source')
    }
  }

  const loadWhitelist = async () => {
    setWhitelistLoading(true)
    try {
      const list = await api.getRealTradingWhitelist()
      setWhitelist(list)
    } catch { /* ignore */ } finally {
      setWhitelistLoading(false)
    }
  }

  const addToWhitelist = async () => {
    const email = whitelistEmailInput.trim().toLowerCase()
    if (!email || !email.includes('@')) { setStatus('Invalid email'); return }
    try {
      await api.addToRealTradingWhitelist(email)
      setWhitelistEmailInput('')
      await loadWhitelist()
      setStatus('Added to whitelist')
      setTimeout(() => setStatus(null), 2000)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Failed to add')
    }
  }

  const removeFromWhitelist = async (email: string) => {
    try {
      await api.removeFromRealTradingWhitelist(email)
      setWhitelist(w => w.filter(e => e.email !== email))
    } catch {
      setStatus('Failed to remove')
    }
  }

  const reset = async (amount?: number) => {
    if (sessionActive || walletResetBusy || walletResetLocked) return
    const targetDate = date
    setWalletResetBusy(true)
    try {
      await api.resetWallet(targetDate, amount, walletMode)
      if (walletDate.current !== targetDate) return
      setStatus(amount ? `Reset to ₹${amount.toLocaleString('en-IN')}` : 'Reset to ₹1,50,000')
      onWalletReset()
      setTimeout(() => { if (walletDate.current === targetDate) setStatus(null) }, 2000)
    } catch (error) {
      if (walletDate.current !== targetDate) return
      setStatus(error instanceof Error ? error.message : 'Wallet reset failed')
      if (error instanceof ApiError && error.status === 409) { setWalletResetLocked(true); setWalletResetReason(error.message) }
    } finally {
      if (walletDate.current === targetDate) setWalletResetBusy(false)
    }
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="Settings"
        aria-label="Settings"
        style={{
          background: 'none', border: 'none', color: '#8b949e',
          cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: '2px 4px',
        }}
      >
        ⚙
      </button>

      {open && (
        <div
          onClick={e => { if (e.target === e.currentTarget) setOpen(false) }}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div role="dialog" aria-modal="true" aria-label="Settings" style={{
            background: '#161b22', border: '1px solid #30363d', borderRadius: 10,
            padding: 24, width: 'min(960px, calc(100vw - 32px))', display: 'flex', flexDirection: 'column', gap: 16,
            height: 'min(720px, 90vh)', boxSizing: 'border-box',
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: '#e6edf3' }}>Settings</span>
              <button
                aria-label="Close settings"
                onClick={() => setOpen(false)}
                style={{ background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 16 }}
              >✕</button>
            </div>

            {/* Tabs (left) + content (right) */}
            <div style={{ display: 'flex', gap: 16, flex: 1, minHeight: 0 }}>
              <nav aria-label="Settings sections" style={{
                width: 150, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 2,
                borderRight: '1px solid #21262d', paddingRight: 8, overflowY: 'auto',
              }}>
                {(isAdmin
                  ? ['general', 'display', 'trading', 'analytics', 'strategies', 'guardrails', 'sharing', 'admin', 'holidays', 'scripts', 'profile'] as const
                  : ['general', 'display', 'trading', 'analytics', 'strategies', 'guardrails', 'sharing', 'profile'] as const
                ).map(tab => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    style={{
                      textAlign: 'left',
                      padding: '8px 10px',
                      background: activeTab === tab ? '#1f3a5f' : 'none',
                      border: 'none',
                      borderLeft: activeTab === tab ? '2px solid #1f6feb' : '2px solid transparent',
                      borderRadius: 6,
                      color: activeTab === tab ? '#79c0ff' : '#8b949e',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      textTransform: 'uppercase',
                      letterSpacing: 0.3,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      transition: 'color 0.15s, background 0.15s',
                    }}
                  >
                    {tab}
                  </button>
                ))}
              </nav>

              <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {activeTab === 'sharing' && <HistorySharingSettings request={sharingRequest} />}
            {settingsLoading && <p role="status">Loading settings…</p>}
            {status && <p role="status">{status}</p>}
            {settingsLoadFailed && <button onClick={() => setLoadAttempt(value => value + 1)}>Retry loading settings</button>}
            <fieldset disabled={settingsLoading || settingsLoadFailed || preferenceSaving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>

            {/* ── Display tab content (chart appearance) ── */}
            {activeTab === 'display' && <>
              <div>
                <div className="settings-block-title">Chart renderer</div>
                <label className="settings-field-row">
                  <span>Trading chart</span>
                  <select className="settings-control" aria-label="Website trading chart renderer" value={renderer}
                    onChange={event => void savePreference({ website_chart_renderer: event.target.value as 'lightweight' | 'kline' }, () => {})}>
                    <option value="lightweight">Lightweight</option><option value="kline">KLine</option>
                  </select>
                  <SettingHelp text={"Applies to website Day and Swing charts. Your session keeps running. Choose Lightweight here if KLine fails."} />
                </label>
                <label className="settings-field-row">
                  <span>Analysis &amp; Patterns chart</span>
                  <select className="settings-control" aria-label="Website analysis chart renderer" value={analysisRenderer}
                    onChange={event => void savePreference({ website_analysis_chart_renderer: event.target.value as 'lightweight' | 'kline' }, () => {})}>
                    <option value="lightweight">Lightweight</option><option value="kline">KLine</option>
                  </select>
                  <SettingHelp text={"Chart used in Trade Analysis and the Trade-vs-Pattern view. KLine adds more drawing tools and indicators, and its drawings are saved to your account and shared with the KLine trading chart. Lightweight uses the same tools as the Lightweight trading chart. Independent of the trading chart setting."} />
                </label>
              </div>

              <div>
                <div className="settings-block-title">Target P&amp;L levels indicator</div>
                <label className="settings-field-row">
                  <span>Target P&amp;L values</span>
                  <input className="settings-control" aria-label="Target P&L values" placeholder="0,3,6,10,15,18" value={pnlTargetsInput}
                    onChange={event => setPnlTargetsInput(event.target.value)}
                    onBlur={() => {
                      const normalized = parsePnlTargets(pnlTargetsInput).join(',')
                      if (normalized === cachedTradingDisplaySettings().pnlTargetLevels) { setPnlTargetsInput(normalized); return }
                      void savePreference({ pnl_target_levels: normalized }, () => { setPnlTargetsInput(normalized); publishTradingDisplaySettings({ pnl_target_levels: normalized }) })
                    }} />
                  <SettingHelp text={"Comma-separated numbers, e.g. 0,3,6,10,15,18. With P&L display in % of Capital they are percentages of session capital; with Monetary they are rupee amounts. Turn on Indicators → Target P&L levels on a chart: each line marks the price where exiting the whole position would make the day's total P&L (booked trades plus this position, after exit charges) equal that value. Lines show only while a position is open and never rescale the chart."} />
                </label>
              </div>

            <WebsiteChartAppearanceSettings />

            {/* Rectangle drawing fill (shared drawingFillColor/Opacity) */}
            <DisplaySettings />

            {/* Trading Chart Indicators */}
            <div className="settings-block">
              <div className="settings-block-title">
                Trading chart indicators
              </div>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d' }}>
                  {(['normalized', 'raw'] as RocRatioMode[]).map(mode => (
                    <button
                      key={mode}
                      onClick={() => {
                        void savePreference({ trading_roc_ratio_mode: mode }, () => {
                          setTradingRocRatioMode(mode)
                          localStorage.setItem(TRADING_ROC_RATIO_MODE_KEY, mode)
                          onTradingIndicatorSettingsChange?.(mode)
                        })
                      }}
                      style={{
                        padding: '5px 12px', fontSize: 12, fontWeight: 600,
                        border: 'none', cursor: 'pointer', textTransform: 'capitalize',
                        background: tradingRocRatioMode === mode ? '#1f3a5f' : '#161b22',
                        color: tradingRocRatioMode === mode ? '#79c0ff' : '#484f58',
                      }}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
              <SettingHelp text={"Selected ratio indicators share a compact band below each trading chart"} />
            </div>

            </> /* end Display tab */}

            {activeTab === 'sharing' && <>
            {[
              { title: 'Pattern sharing', value: patternShareEmails, set: setPatternShareEmails, key: 'pattern_share_emails', done: 'Pattern sharing saved', fail: 'Failed to save pattern sharing', note: 'Shared users must already have a TradeMatangi account.' },
              { title: 'Fine structure sharing', value: fineStructureShareEmails, set: setFineStructureShareEmails, key: 'fine_structure_share_emails', done: 'Fine structure sharing saved', fail: 'Failed to save fine structure sharing', note: 'Shared users can view and search your definitions and flows (read-only).' },
            ].map(block => (
              <div key={block.key} className="settings-block">
                <div className="settings-block-title">{block.title}</div>
                <textarea
                  className="settings-control"
                  aria-label={`${block.title} emails`}
                  value={block.value}
                  onChange={e => block.set(e.target.value)}
                  placeholder="Comma-separated email addresses"
                  rows={3}
                  style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 72, padding: '8px 10px', fontSize: 13, lineHeight: 1.4 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  <button
                    className="settings-primary-btn"
                    onClick={() => {
                      api.updateUserSettings({ [block.key]: block.value }).then(() => {
                        setStatus(block.done)
                        setTimeout(() => setStatus(null), 2000)
                      }).catch((e: unknown) => {
                        setStatus(e instanceof Error ? e.message : block.fail)
                        setTimeout(() => setStatus(null), 2500)
                      })
                    }}
                  >Save</button>
                  <span style={{ fontSize: 11, color: '#6e7681' }}>{block.note}</span>
                </div>
              </div>
            ))}
            </> /* end Sharing tab (preference-backed part) */}


            {/* ── General tab content ── */}
            {activeTab === 'general' && <>
            {/* P&L Display Mode */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>P&L DISPLAY MODE</div>
              <div role="group" aria-label="P&L display mode" style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', width: 'fit-content' }}>
                {([{ label: '₹ Monetary', value: 'currency' }, { label: '% of Capital', value: 'percent' }, { label: 'Milestones', value: 'milestones' }] as const).map(opt => (
                  <button
                    key={opt.value}
                    aria-pressed={pnlMode === opt.value}
                    disabled={preferenceSaving}
                    onClick={() => { if (pnlMode !== opt.value) choosePnlMode(opt.value) }}
                    style={{
                      padding: '5px 16px', fontSize: 12, fontWeight: 600,
                      border: 'none', cursor: 'pointer',
                      background: pnlMode === opt.value ? '#1f3a5f' : '#161b22',
                      color: pnlMode === opt.value ? '#79c0ff' : '#484f58',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <SettingHelp text={"Pos P&L and Session P&L show % of session capital in % of Capital. Milestones shows no numbers: every P&L display shows only how far the day is towards Max win or Max loss, in thirds (Win 1/3, Win 2/3, Max win, Loss 1/3, Loss 2/3, Max loss), so size and P&L % do not pull your attention. Order-line and trade-history P&L are hidden in Milestones."} />
              <label className="settings-field-row" style={{ marginTop: 10 }}>
                <span>Milestones: max win (% of capital)</span>
                <input className="settings-control" type="number" min={1} max={100} step={0.5} aria-label="Milestones max win percent" value={pnlMaxWinInput} disabled={preferenceSaving}
                  onChange={event => setPnlMaxWinInput(event.target.value)} onBlur={saveMaxWin} />
              </label>
              <div className="settings-field-row" style={{ color: '#8b949e' }}>
                <span>Milestones: max loss (% of capital)</span>
                <span aria-label="Milestones max loss percent">{pnlMaxLoss}% — the GuardRails capital loss limit</span>
              </div>
              <label className="settings-field-row" style={{ marginTop: 10 }}>
                <span>Show position P&L above the bar</span>
                <input type="checkbox" aria-label="Show position P&L above the bar" checked={showBarPnl} disabled={preferenceSaving} onChange={toggleBarPnl} />
                <SettingHelp text={"Draws the live position's P&L above the current bar on the chart. Turn off to hide it in every P&L display mode, for every kind of session."} />
              </label>
            </div>

            {/* Historical Days */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                HISTORICAL DAYS
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="number"
                  value={historicalDays}
                  onChange={e => {
                    const v = parseInt(e.target.value)
                    if (!isNaN(v) && v >= 1 && v <= 5) setHistoricalDays(v)
                  }}
                  min={1} max={5} step={1}
                  style={{
                    width: 70, padding: '5px 8px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 6,
                    color: '#e6edf3', fontSize: 13, textAlign: 'center',
                  }}
                />
                <span style={{ fontSize: 12, color: '#8b949e' }}>days (1–5)</span>
                <button
                  onClick={() => {
                    void savePreference({ historical_days: historicalDays }, () => {
                      localStorage.setItem(HISTORICAL_DAYS_KEY, String(historicalDays))
                      onHistoricalDaysChange?.(historicalDays)
                      setStatus(`Historical days saved: ${historicalDays}`)
                      setTimeout(() => setStatus(null), 2000)
                    })
                  }}
                  style={{
                    padding: '5px 12px', background: '#1f6feb',
                    border: 'none', borderRadius: 6, color: '#fff',
                    cursor: 'pointer', fontSize: 12,
                  }}
                >
                  Save
                </button>
              </div>
              <SettingHelp text={"Prior trading days of chart context loaded at session start"} />
            </div>

            {/* History tools on trading charts (the fail-safe) */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                HISTORY TOOLS ON TRADING CHARTS
              </div>
              <div role="group" aria-label="History tools on trading charts" style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', flexWrap: 'wrap' }}>
                {HISTORY_TOOLS_CHOICES.map(choice => (
                  <button
                    key={choice.value}
                    aria-pressed={historyTools === choice.value}
                    disabled={preferenceSaving}
                    onClick={() => { if (historyTools !== choice.value) chooseHistoryTools(choice.value) }}
                    style={{
                      padding: '5px 14px', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer',
                      background: historyTools === choice.value ? '#1f3a5f' : '#161b22',
                      color: historyTools === choice.value ? '#79c0ff' : '#484f58',
                    }}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
              <SettingHelp text={"A Day / Week history view and scroll-back to earlier days on the trading charts. Off leaves every trading chart as it was; use it as a fail-safe for real trading. Analysis, Patterns and Browse are not affected."} />
            </div>

            {/* Override Previous Sessions */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                OVERRIDE PREVIOUS SESSIONS
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                <div
                  onClick={() => {
                    const next = !overrideSessionEnabled
                    void savePreference({ override_session_enabled: next }, () => {
                      setOverrideSessionEnabled(next)
                      localStorage.setItem(OVERRIDE_SESSION_ENABLED_KEY, String(next))
                    })
                  }}
                  style={{
                    width: 36, height: 20, borderRadius: 10,
                    background: overrideSessionEnabled ? '#1f6feb' : '#30363d',
                    position: 'relative', cursor: 'pointer', transition: 'background 0.15s',
                    flexShrink: 0,
                  }}
                >
                  <div style={{
                    position: 'absolute', top: 2,
                    left: overrideSessionEnabled ? 18 : 2,
                    width: 16, height: 16, borderRadius: '50%',
                    background: '#e6edf3', transition: 'left 0.15s',
                  }} />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: '#e6edf3' }}>Prompt to override on duplicate session</div>
                  <SettingHelp text={"When starting a session, checks for previous data with the same symbol, date, session, and instrument type"} />
                </div>
              </label>
            </div>

            {/* Wallet */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>{walletKind === 'paper' ? 'PAPER WALLET' : walletKind === 'sim' ? 'REPLAY WALLET' : walletKind === 'stepwise' ? 'STEPWISE WALLET' : 'WALLET'} — {date}</div>
              <div style={{ opacity: sessionActive ? 0.4 : 1, pointerEvents: sessionActive ? 'none' : 'auto' }}>
                <button
                  onClick={() => reset()}
                  disabled={Boolean(sessionActive || walletResetBusy || walletResetLocked)}
                  style={{
                    width: '100%', padding: '8px 12px', background: '#21262d',
                    border: '1px solid #30363d', borderRadius: 6, color: '#e6edf3',
                    cursor: 'pointer', fontSize: 13, marginBottom: 10,
                  }}
                >
                  {walletResetBusy ? 'Updating…' : 'Reset to ₹1,50,000'}
                </button>

                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="number"
                    value={customAmount}
                    onChange={e => setCustomAmount(e.target.value)}
                    placeholder="Custom amount"
                    disabled={Boolean(sessionActive || walletResetBusy || walletResetLocked)}
                    style={{
                      flex: 1, padding: '6px 10px', background: '#0d1117',
                      border: '1px solid #30363d', borderRadius: 6,
                      color: '#e6edf3', fontSize: 13,
                    }}
                  />
                  <button
                    onClick={() => {
                      const amt = parseFloat(customAmount)
                      if (amt > 0) reset(amt)
                    }}
                    disabled={Boolean(sessionActive || walletResetBusy || walletResetLocked || !customAmount || parseFloat(customAmount) <= 0)}
                    style={{
                      padding: '6px 12px', background: '#1f6feb',
                      border: 'none', borderRadius: 6, color: '#fff',
                      cursor: 'pointer', fontSize: 13,
                    }}
                  >
                    Set
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginTop: 8 }}>
                Paper and Replay/Stepwise funds are separate. Reset is allowed when no session is on; future starts and resumes use the saved amount.
              </div>
              {walletResetLocked && <div role="status" style={{ fontSize: 11, color: '#fca5a5', marginTop: 8 }}>{walletResetReason ?? 'Wallet reset is unavailable while a session is on.'}</div>}
              {sessionActive && (
                <div style={{ fontSize: 11, color: '#8b949e', marginTop: 8 }}>
                  Wallet cannot be changed during an active session
                </div>
              )}
            </div>

            {/* Broker connection (for real trading users) */}
            {(isRealTradingUser || isAdmin) && (
              <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                <div className="settings-block-title">Broker</div>
                <label className="settings-field-row"><span>Real execution broker</span><select className="settings-control" value={executionBroker} disabled={settingsLoading || settingsLoadFailed || preferenceSaving} onChange={event => { const broker = event.target.value as 'kotak' | 'kite'; void savePreference({ real_execution_broker: broker }, () => setExecutionBroker(broker)) }}><option value="kotak">Kotak Neo</option><option value="kite">Kite (Zerodha)</option></select></label>
                {realActiveSession && <small className="settings-note">Changing the default broker affects new sessions. Existing sessions keep their broker.</small>}
                <RealSessionList key={executionBroker} request={realBookRequest} onAttach={onAttachRealSession ? id => { void onAttachRealSession(id).catch(reason => window.alert(String(reason))) } : undefined} />
                <div className="settings-field-row">
                  <span>Kotak Neo</span>
                  {kotakAuthenticated === null ? (
                    <span style={{ fontSize: 12, color: '#484f58' }}>checking…</span>
                  ) : kotakAuthenticated ? (
                    <span style={{
                      fontSize: 12, color: '#3fb950',
                      background: 'rgba(63,185,80,0.1)', border: '1px solid rgba(63,185,80,0.3)',
                      borderRadius: 12, padding: '3px 10px',
                    }}>Connected</span>
                  ) : (
                    <>
                      <span style={{
                        fontSize: 12, color: '#f85149',
                        background: 'rgba(248,81,73,0.1)', border: '1px solid rgba(248,81,73,0.3)',
                        borderRadius: 12, padding: '3px 10px',
                      }}>Not connected</span>
                      <button
                        onClick={() => setShowKotakTOTP(true)}
                        style={{
                          padding: '5px 14px', background: '#1f6feb', border: 'none',
                          borderRadius: 6, color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                        }}
                      >Connect</button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Option Strike Mode */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                OPTION STRIKE MODE (indices only)
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', width: 'fit-content' }}>
                  {([{ label: 'OTM Offset', value: 'otm' }, { label: 'Max Price', value: 'threshold' }] as const).map(opt => (
                    <button
                      key={opt.value}
                      onClick={() => {
                        void savePreference({ max_price_mode: opt.value }, () => {
                          setMaxPriceMode(opt.value)
                          localStorage.setItem(MAX_PRICE_MODE_KEY, opt.value)
                        })
                      }}
                      style={{
                        padding: '5px 16px', fontSize: 12, fontWeight: 600,
                        border: 'none', cursor: 'pointer',
                        background: maxPriceMode === opt.value ? '#1f6feb' : '#161b22',
                        color: maxPriceMode === opt.value ? '#fff' : '#8b949e',
                      }}
                    >{opt.label}</button>
                  ))}
                </div>
                {maxPriceMode === 'threshold' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11, color: '#484f58' }}>
                      CE/PE strike with premium ≤ threshold (ATM scan outward)
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 11, color: '#8b949e' }}>CE max price:</span>
                      <ThresholdSelect value={maxPriceThresholdCE} onChange={v => {
                        void savePreference({ max_price_threshold_ce: v }, () => {
                          setMaxPriceThresholdCE(v)
                          localStorage.setItem(MAX_PRICE_THRESHOLD_CE_KEY, String(v))
                        })
                      }} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 11, color: '#8b949e' }}>PE max price:</span>
                      <ThresholdSelect value={maxPriceThresholdPE} onChange={v => {
                        void savePreference({ max_price_threshold_pe: v }, () => {
                          setMaxPriceThresholdPE(v)
                          localStorage.setItem(MAX_PRICE_THRESHOLD_PE_KEY, String(v))
                        })
                      }} />
                    </div>
                  </div>
                )}
              </div>
            </div>

            </> /* end General tab */}

            {/* ── Trading tab content ── */}
            {activeTab === 'trading' && <>

            {/* Trading Mode */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>TRADING MODE</div>
              <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d' }}>
                {(['quantity', 'fundsRatio', 'riskRatio'] as const).map(mode => (
                  <button
                    key={mode}
                    disabled={sizingModeSaving}
                    onClick={async () => {
                      setSizingModeSaving(true)
                      try {
                        await api.updateUserSettings({ desktop_order_size_mode: mode === 'fundsRatio' ? 'funds_ratio' : mode === 'riskRatio' ? 'risk_ratio' : 'quantity' })
                        setSizingMode(mode)
                        saveSizingMode(mode)
                        setStatus('Saved')
                      } catch (error) {
                        setStatus(`Failed to save sizing mode: ${String(error)}`)
                      } finally {
                        setSizingModeSaving(false)
                      }
                    }}
                    style={{
                      flex: 1, padding: '6px 0', fontSize: 11, fontWeight: 600,
                      border: 'none', cursor: 'pointer',
                      background: sizingMode === mode ? '#1f3a5f' : '#161b22',
                      color: sizingMode === mode ? '#79c0ff' : '#484f58',
                      transition: 'background 0.15s',
                    }}
                  >
                    {mode === 'quantity' ? 'Quantity' : mode === 'fundsRatio' ? 'Capital %' : 'Risk %'}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 11, color: '#484f58', marginTop: 6 }}>
                {sizingMode === 'fundsRatio'
                  ? 'Orders sized by % of session capital (L/M/H)'
                  : sizingMode === 'riskRatio'
                  ? 'Quantity so loss at SL = this % of capital (L/M/H)'
                  : 'Orders sized by explicit quantity (L/M/H)'}
              </div>
            </div>

            {status && <div role="status" style={{ color: status.startsWith('Failed') ? '#f85149' : '#3fb950', marginTop: 8 }}>{status}</div>}
            {/* Quantity tiers */}
            {sizingMode === 'quantity' && (
              <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                  QUANTITY
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  {(['l', 'm', 'h'] as const).map(key => (
                    <div key={key} style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3, textAlign: 'center' }}>
                        {key.toUpperCase()}
                      </div>
                      <input
                        type="number"
                        value={quantityTierInputs[key]}
                        onChange={e => setQuantityTierInputs(r => ({ ...r, [key]: e.target.value }))}
                        min={1} step={1}
                        style={{
                          width: '100%', padding: '5px 6px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 13, textAlign: 'center',
                        }}
                      />
                    </div>
                  ))}
                  <button
                    onClick={saveQuantityTiersFn}
                    style={{
                      marginTop: 16, padding: '5px 12px', background: '#1f6feb',
                      border: 'none', borderRadius: 6, color: '#fff',
                      cursor: 'pointer', fontSize: 12, alignSelf: 'flex-end',
                    }}
                  >
                    Save
                  </button>
                </div>
                <div style={{ fontSize: 11, color: '#484f58' }}>
                  Current: L={quantityTiers.l} · M={quantityTiers.m} · H={quantityTiers.h}
                </div>
              </div>
            )}
            {/* FundsRatio % settings */}
            {sizingMode === 'fundsRatio' && (
              <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                  FUNDS RATIO (% of session capital)
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  {(['l', 'm', 'h'] as const).map(key => (
                    <div key={key} style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3, textAlign: 'center' }}>
                        {key.toUpperCase()}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <input
                          type="number"
                          value={ratioInputs[key]}
                          onChange={e => setRatioInputs(r => ({ ...r, [key]: e.target.value }))}
                          min={1} max={100} step={1}
                          style={{
                            width: '100%', padding: '5px 6px', background: '#0d1117',
                            border: '1px solid #30363d', borderRadius: 6,
                            color: '#e6edf3', fontSize: 13, textAlign: 'center',
                          }}
                        />
                        <span style={{ fontSize: 11, color: '#484f58' }}>%</span>
                      </div>
                    </div>
                  ))}
                  <button
                    onClick={saveRatios}
                    style={{
                      marginTop: 16, padding: '5px 12px', background: '#1f6feb',
                      border: 'none', borderRadius: 6, color: '#fff',
                      cursor: 'pointer', fontSize: 12, alignSelf: 'flex-end',
                    }}
                  >
                    Save
                  </button>
                </div>
                <div style={{ fontSize: 11, color: '#484f58' }}>
                  Current: L={ratios.l}% · M={ratios.m}% · H={ratios.h}%
                </div>
              </div>
            )}

            {/* Risk Ratio % settings */}
            {sizingMode === 'riskRatio' && (
              <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                  RISK RATIO (% of capital at risk per trade)
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  {(['l', 'm', 'h'] as const).map(key => (
                    <div key={key} style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3, textAlign: 'center' }}>
                        {key.toUpperCase()}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <input
                          type="number"
                          value={riskRatioInputs[key]}
                          onChange={e => setRiskRatioInputs(r => ({ ...r, [key]: e.target.value }))}
                          min={0.1} max={100} step={0.5}
                          style={{
                            width: '100%', padding: '5px 6px', background: '#0d1117',
                            border: '1px solid #30363d', borderRadius: 6,
                            color: '#e6edf3', fontSize: 13, textAlign: 'center',
                          }}
                        />
                        <span style={{ fontSize: 11, color: '#484f58' }}>%</span>
                      </div>
                    </div>
                  ))}
                  <button
                    onClick={saveRiskRatiosFn}
                    style={{
                      marginTop: 16, padding: '5px 12px', background: '#1f6feb',
                      border: 'none', borderRadius: 6, color: '#fff',
                      cursor: 'pointer', fontSize: 12, alignSelf: 'flex-end',
                    }}
                  >
                    Save
                  </button>
                </div>
                <div style={{ fontSize: 11, color: '#484f58' }}>
                  Current: L={riskRatios.l}% · M={riskRatios.m}% · H={riskRatios.h}%
                </div>

                {/* Default SL % */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12, marginTop: 12 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 8, fontWeight: 600 }}>
                    DEFAULT STOPLOSS %
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="number"
                      value={defaultSlPctInput}
                      onChange={e => setDefaultSlPctInput(e.target.value)}
                      min={1} max={50} step={1}
                      style={{
                        width: 80, padding: '5px 8px', background: '#0d1117',
                        border: '1px solid #30363d', borderRadius: 6,
                        color: '#e6edf3', fontSize: 13, textAlign: 'center',
                      }}
                    />
                    <span style={{ fontSize: 12, color: '#8b949e' }}>%</span>
                    <button
                      onClick={saveDefaultSlPctFn}
                      style={{
                        padding: '5px 12px', background: '#1f6feb',
                        border: 'none', borderRadius: 6, color: '#fff',
                        cursor: 'pointer', fontSize: 12,
                      }}
                    >
                      Save
                    </button>
                  </div>
                  <div style={{ fontSize: 11, color: '#484f58', marginTop: 6 }}>
                    If no stoploss is set, default SL = entry ± {defaultSlPctInput}%
                  </div>
                </div>
              </div>
            )}

            {/* Shared execution gaps */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              {([
                ['Target / Market Limit Gap', deviationInput, setDeviationInput],
                ['Stoploss Trigger-to-Limit Gap', stoplossGapInput, setStoplossGapInput],
              ] as const).map(([label, value, update]) => <label key={label} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, color: '#8b949e', fontSize: 12 }}>
                <span style={{ flex: 1 }}>{label}</span>
                <input aria-label={`${label} percent`} type="number" value={value} onChange={e => update(e.target.value)} min={0} max={10} step={0.1}
                  style={{ width: 80, padding: '5px 8px', background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, color: '#e6edf3', textAlign: 'center' }} /> %
              </label>)}
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 8 }}>BUY limit = base + gap; SELL limit = base − gap. Target and real stoploss use their trigger; market uses the current quote. Existing pending orders keep their prices until edited.</div>
              <button disabled={gapSaving} onClick={() => void saveDeviation()} style={{ padding: '5px 12px', background: '#1f6feb', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer' }}>{gapSaving ? 'Saving…' : 'Save limit gaps'}</button>
            </div>

            {/* Brokerage */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                BROKERAGE
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: '#8b949e' }}>₹</span>
                <input
                  type="number"
                  value={brokerageInput}
                  onChange={e => setBrokerageInput(e.target.value)}
                  min={0} step={0.5}
                  style={{
                    width: 80, padding: '5px 8px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 6,
                    color: '#e6edf3', fontSize: 13, textAlign: 'center',
                  }}
                />
                <span style={{ fontSize: 12, color: '#8b949e' }}>per order</span>
                <button
                  onClick={saveBrokerage}
                  style={{
                    padding: '5px 12px', background: '#1f6feb',
                    border: 'none', borderRadius: 6, color: '#fff',
                    cursor: 'pointer', fontSize: 12,
                  }}
                >
                  Save
                </button>
              </div>
              <div style={{ fontSize: 11, color: '#484f58', marginTop: 6 }}>
                Flat brokerage per order + exchange charges (STT, GST) computed per trade
              </div>
            </div>

            {/* Entry Auto-Stoploss */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                ENTRY AUTO-STOPLOSS
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 11, color: '#8b949e' }}>
                  Paper/replay entry protection stays enabled.{(isRealTradingUser || isAdmin) && ' Kotak real trading uses the switch below.'}
                </div>
                {(isRealTradingUser || isAdmin) && <>
                <label style={{ fontSize: 12, color: '#e6edf3', display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={kotakProtectionEnabled} disabled={settingsLoading || settingsLoadFailed || preferenceSaving}
                    onChange={e => { const enabled = e.target.checked; void savePreference({ kotak_automated_protection_enabled: enabled }, () => setKotakProtectionEnabled(enabled)) }} />
                  Automatic Kotak SL placement and cancelled-exit recovery
                </label>
                <div style={{ fontSize: 11, color: '#8b949e' }}>
                  Changes apply during trading after saving. When off, add and manage stoplosses manually; existing broker orders stay active. Trade History Refresh respects this switch. Orders already sent may still complete.
                </div>
                </>}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11, color: '#8b949e' }}>Real trading delay:</span>
                  <input
                    type="number"
                    value={entryAutoSlDelay}
                    min={1} max={30}
                    onChange={e => {
                      const v = Math.min(30, Math.max(1, parseInt(e.target.value) || 3))
                      void savePreference({ entry_auto_sl_delay_sec: v }, () => {
                        setEntryAutoSlDelay(v)
                        localStorage.setItem(ENTRY_AUTO_SL_DELAY_KEY, String(v))
                      })
                    }}
                    style={{
                      width: 48, padding: '3px 6px', background: '#0d1117',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: '#e6edf3', fontSize: 12, textAlign: 'center',
                    }}
                  />
                  <span style={{ fontSize: 11, color: '#484f58' }}>seconds</span>
                </div>
              </div>
            </div>
            {/* Options contract on expiry days */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, color: '#8b949e', fontWeight: 600 }}>
                <input type="checkbox" aria-label="Next expiry on expiry days" checked={nextExpiryOnExpiryDay} disabled={preferenceSaving} onChange={e => {
                  const enabled = e.target.checked
                  void savePreference({ next_expiry_on_expiry_day: enabled }, () => setNextExpiryOnExpiryDay(enabled))
                }} />
                NEXT EXPIRY ON EXPIRY DAYS
                <SettingHelp text="On the day an options contract expires, new Paper, Real, Replay and Stepwise sessions use the next expiry's contracts instead, because expiry days are volatile. Sessions already started keep their contracts. Browse and the analysis screens always show the real expiry." />
              </label>
            </div>
            {/* Candle-close sound alert */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                CANDLE-CLOSE SOUND ALERT
                <SettingHelp text={"Plays a short beep this many seconds before each candle of the chosen interval closes, e.g. 3 min and 15 s beeps at 09:26:45. Works in Replay, Paper and Real sessions (not Stepwise). Replay follows the session clock, so it fires at the same market time at any speed."} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 11, color: '#8b949e' }}>
                  <input type="checkbox" checked={candleAlertEnabled} onChange={e => {
                    const enabled = e.target.checked
                    unlockAlertAudio()
                    void savePreference({ candle_alert_enabled: enabled }, () => { setCandleAlertEnabled(enabled); publishTradingDisplaySettings({ candle_alert_enabled: enabled }) })
                  }} />
                  Enabled
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#8b949e' }}>
                  Candle
                  <select aria-label="Alert candle interval" value={candleAlertInterval} style={{ background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '3px 6px', fontSize: 12 }}
                    onChange={e => {
                      const interval = Number(e.target.value)
                      const seconds = Number(candleAlertSecondsInput)
                      if (!(seconds >= 1 && seconds < interval * 60)) { setStatus('Alert seconds must be at least 1 and less than the candle interval'); return }
                      void savePreference({ candle_alert_interval_min: interval, candle_alert_seconds_before: seconds }, () => { setCandleAlertInterval(interval); publishTradingDisplaySettings({ candle_alert_interval_min: interval, candle_alert_seconds_before: seconds }) })
                    }}>
                    {CANDLE_ALERT_INTERVALS.map(minutes => <option key={minutes} value={minutes}>{minutes} min</option>)}
                  </select>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#8b949e' }}>
                  Seconds before
                  <input aria-label="Alert seconds before candle end" type="number" min={1} max={600} value={candleAlertSecondsInput}
                    onChange={e => setCandleAlertSecondsInput(e.target.value)}
                    onBlur={() => {
                      const seconds = Math.floor(Number(candleAlertSecondsInput))
                      if (!(seconds >= 1 && seconds < candleAlertInterval * 60)) { setStatus('Alert seconds must be at least 1 and less than the candle interval'); return }
                      void savePreference({ candle_alert_interval_min: candleAlertInterval, candle_alert_seconds_before: seconds }, () => { setCandleAlertSecondsInput(String(seconds)); publishTradingDisplaySettings({ candle_alert_interval_min: candleAlertInterval, candle_alert_seconds_before: seconds }) })
                    }}
                    style={{ width: 60, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '3px 6px', fontSize: 12, textAlign: 'center' }} />
                </label>
                <button type="button" onClick={() => { unlockAlertAudio(); if (!playAlertBeep()) setStatus('Sound is not available in this browser') }}
                  style={{ background: '#21262d', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '3px 10px', fontSize: 11, cursor: 'pointer' }}>Test sound</button>
              </div>
            </div>
            {/* Right-Click SL Direction */}
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
              <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                RIGHT-CLICK SL DIRECTION
              </div>
              <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', width: 'fit-content' }}>
                {([{ label: 'Long Only', value: 'longOnly' }, { label: 'Both Long & Short', value: 'both' }] as const).map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => void savePreference({ context_menu_sl_mode: opt.value }, () => setContextMenuSLMode(opt.value))}
                    style={{
                      padding: '5px 16px', fontSize: 12, fontWeight: 600,
                      border: 'none', cursor: 'pointer',
                      background: contextMenuSLMode === opt.value ? '#1f3a5f' : '#161b22',
                      color: contextMenuSLMode === opt.value ? '#79c0ff' : '#484f58',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 11, color: '#484f58', marginTop: 6 }}>
                {contextMenuSLMode === 'longOnly'
                  ? 'Right-click "Use as SL" only places BUY orders'
                  : 'Right-click shows both Long SL (BUY) and Short SL (SELL) options'}
              </div>
            </div>

            </> /* end Trading tab */}

            {/* ── Analytics tab content ── */}
            {activeTab === 'analytics' && <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>

                {/* Auto-Start Event Snapshots */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>EVENT SNAPSHOTS</div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: '#c9d1d9' }}>
                    <input
                      type="checkbox"
                      checked={autoStartSnapshots}
                      onChange={e => {
                        const val = e.target.checked
                        void savePreference({ auto_start_event_snapshots: val }, () => {
                          setAutoStartSnapshots(val)
                          localStorage.setItem(AUTO_START_SNAPSHOTS_KEY, String(val))
                          onAutoStartSnapshotsChange?.(val)
                        })
                      }}
                      style={{ width: 16, height: 16, accentColor: '#1f6feb' }}
                    />
                    Auto-start event capture on session start
                  </label>
                  <SettingHelp text={"When enabled, event snapshots automatically begin when you start any session (sim, paper, or real)"} />
                </div>

                {/* Auto-start screen recording */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16, marginTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>SCREEN RECORDING</div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: '#c9d1d9' }}>
                    <input
                      type="checkbox"
                      aria-label="Start screen recording when a session starts"
                      checked={autoStartRecording}
                      onChange={e => {
                        const val = e.target.checked
                        void savePreference({ auto_start_recording: val }, () => {
                          setAutoStartRecording(val)
                          onAutoStartRecordingChange?.(val)
                        })
                      }}
                      style={{ width: 16, height: 16, accentColor: '#1f6feb' }}
                    />
                    Start screen recording when a session starts
                  </label>
                  <SettingHelp text={"When enabled, the browser's screen-share picker opens as soon as you press Start (sim, stepwise, paper or real) so you can choose what to record; recording then stops by itself shortly after the session ends. The picker still has to be answered each time."} />
                </div>

                {/* Trade Labeling Mode (per session type) */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>TRADE LABELING MODE</div>
                  <div style={{ fontSize: 11, color: '#484f58', marginBottom: 8 }}>
                    Choose how trade labels are captured per session type.
                    <br />• <b>Popup</b> — a modal asks you to label trades after each round-trip.
                    <br />• <b>Button</b> — a side panel lets you click Save while a trade is open, and queues exit labels for closed trades.
                    <br />• <b>Off</b> — no in-session capture (post-hoc labeling still works in Trade Analysis).
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr 1fr 1fr', gap: 6, fontSize: 12, alignItems: 'center' }}>
                    <div style={{ color: '#8b949e', fontWeight: 600 }}></div>
                    <div style={{ color: '#8b949e', textAlign: 'center' }}>Off</div>
                    <div style={{ color: '#8b949e', textAlign: 'center' }}>Popup</div>
                    <div style={{ color: '#8b949e', textAlign: 'center' }}>Button</div>

                    {(['stepwise', 'sim', 'paper', 'real'] as const).map(sessionType => (
                      <Fragment key={sessionType}>
                        <div style={{ color: '#c9d1d9' }}>{sessionType.charAt(0).toUpperCase() + sessionType.slice(1)}</div>
                        {(['off', 'popup', 'button'] as LabelingMode[]).map(mode => {
                          const checked = labelingModeByType[sessionType] === mode
                          return (
                            <label key={mode} style={{ display: 'flex', justifyContent: 'center', cursor: 'pointer' }}>
                              <input
                                type="radio"
                                name={`label-mode-${sessionType}`}
                                checked={checked}
                                onChange={() => {
                                  const next: LabelingModeByType = { ...labelingModeByType, [sessionType]: mode }
                                  void savePreference({ trade_labeling_mode_by_type: next }, () => {
                                    setLabelingModeByType(next)
                                    saveLabelingModeByType(next)
                                    onLabelingModeChange?.(next)
                                    if (sessionType === 'stepwise') {
                                    const enabled = mode !== 'off'
                                    setStepwiseLabelingPopup(enabled)
                                    localStorage.setItem(STEPWISE_LABELING_POPUP_KEY, String(enabled))
                                    onStepwiseLabelingPopupChange?.(enabled)
                                    }
                                  })
                                }}
                                style={{ accentColor: '#1f6feb' }}
                              />
                            </label>
                          )
                        })}
                      </Fragment>
                    ))}
                  </div>
                </div>

                {/* Trade Analysis Price Source */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>TRADE ANALYSIS PRICE SOURCE</div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    {(['options', 'underlying'] as const).map(src => (
                      <button
                        key={src}
                        onClick={() => {
                          void savePreference({ analysis_price_source: src }, () => {
                            setAnalysisPriceSource(src)
                          })
                        }}
                        style={{
                          padding: '5px 14px',
                          background: analysisPriceSource === src ? '#1f6feb' : '#21262d',
                          border: `1px solid ${analysisPriceSource === src ? '#1f6feb' : '#30363d'}`,
                          borderRadius: 6, color: '#e6edf3', cursor: 'pointer', fontSize: 12,
                        }}
                      >
                        {src === 'options' ? 'Options (CE/PE)' : 'Underlying'}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: '#484f58' }}>
                    OHLC data used for Trade Analysis pattern detection in options sessions
                  </div>
                </div>

                {/* Label Trades view */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>LABEL TRADES VIEW</div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    {([['one_by_one', 'One trade at a time'], ['all', 'All trades together']] as const).map(([view, text]) => (
                      <button
                        key={view}
                        onClick={() => {
                          void savePreference({ analysis_label_view: view }, () => {
                            setAnalysisLabelView(view)
                          })
                        }}
                        style={{
                          padding: '5px 14px',
                          background: analysisLabelView === view ? '#1f6feb' : '#21262d',
                          border: `1px solid ${analysisLabelView === view ? '#1f6feb' : '#30363d'}`,
                          borderRadius: 6, color: '#e6edf3', cursor: 'pointer', fontSize: 12,
                        }}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: '#484f58' }}>
                    Analysis → Label Trades: step through round trips with Prev/Next (changes save automatically), or list every trade with a Save button
                  </div>
                </div>

                {/* Behavior questions */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 6, fontWeight: 600 }}>BEHAVIOR QUESTIONS</div>
                  <div style={{ fontSize: 11, color: '#484f58', marginBottom: 10 }}>
                    Yes/no questions you answer per trade — entry questions when you label an entry, exit questions when you label a closed trade. Archive a question to stop asking it; its past answers stay in your stats.
                  </div>
                  <BehaviorQuestionsManager api={api} />
                </div>

                {/* Experimental Features */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>
                    EXPERIMENTAL FEATURES
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <div
                      onClick={() => {
                        const next = !experimentalPatternsEnabled
                        void savePreference({ experimental_patterns_enabled: next }, () => {
                          setExperimentalPatternsEnabled(next)
                        })
                      }}
                      style={{
                        width: 36, height: 20, borderRadius: 10,
                        background: experimentalPatternsEnabled ? '#1f6feb' : '#30363d',
                        position: 'relative', cursor: 'pointer', transition: 'background 0.15s',
                        flexShrink: 0,
                      }}
                    >
                      <div style={{
                        position: 'absolute', top: 2,
                        left: experimentalPatternsEnabled ? 18 : 2,
                        width: 16, height: 16, borderRadius: '50%',
                        background: '#e6edf3', transition: 'left 0.15s',
                      }} />
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#e6edf3' }}>Live pattern detection</div>
                      <SettingHelp text={"Detects chart patterns and behavioral signals in real-time during sessions"} />
                    </div>
                  </label>
                </div>

                {status && (
                  <div style={{
                    fontSize: 12,
                    color: /fail|invalid|must|error|not match/i.test(status) ? '#f85149' : '#3fb950',
                  }}>{status}</div>
                )}
              </div>
            </> /* end Analytics tab */}

            {/* ── Strategies tab content ── */}
            {activeTab === 'strategies' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>

                {/* Strategy Candle Interval */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>STRATEGY CANDLE INTERVAL</div>
                  <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', width: 'fit-content' }}>
                    {([{ label: '2 min', value: 120 }, { label: '3 min', value: 180 }, { label: '5 min', value: 300 }] as const).map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setStratIntervalSecs(opt.value)}
                        style={{
                          padding: '5px 16px', fontSize: 12, fontWeight: 600,
                          border: 'none', cursor: 'pointer',
                          background: stratIntervalSecs === opt.value ? '#1f3a5f' : '#161b22',
                          color: stratIntervalSecs === opt.value ? '#79c0ff' : '#484f58',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* AutoStop Trigger Type */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>AUTOSTOP TRIGGER</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                    {([
                      { value: 'bar', label: 'Bar High / Low' },
                      { value: 'deviation', label: '% from Close' },
                    ] as const).map(opt => (
                      <label key={opt.value} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input
                          type="radio"
                          name="autostopTriggerStrat"
                          checked={autostopTriggerType === opt.value}
                          onChange={() => setAutostopTriggerType(opt.value)}
                          style={{ accentColor: '#79c0ff' }}
                        />
                        <span style={{ fontSize: 12, color: autostopTriggerType === opt.value ? '#e6edf3' : '#8b949e' }}>
                          {opt.label}
                        </span>
                      </label>
                    ))}
                  </div>
                  {autostopTriggerType === 'deviation' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e' }}>Deviation</span>
                      <input
                        type="number"
                        value={autostopDeviationPctInput}
                        onChange={e => setAutostopDeviationPctInput(e.target.value)}
                        min={0} max={20} step={0.1}
                        style={{
                          width: 70, padding: '4px 8px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 13, textAlign: 'center',
                        }}
                      />
                      <span style={{ fontSize: 12, color: '#8b949e' }}>%</span>
                    </div>
                  )}
                </div>

                {/* Breakeven Mode */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>BREAKEVEN MODE</div>
                  <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d', width: 'fit-content' }}>
                    {([
                      { label: 'Shift SL', value: 'shift_sl' as const },
                      { label: 'Limit Order', value: 'limit_order' as const },
                    ]).map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setBreakevenMode(opt.value)}
                        style={{
                          padding: '5px 16px', fontSize: 12, fontWeight: 600,
                          border: 'none', cursor: 'pointer',
                          background: breakevenMode === opt.value ? '#1f3a5f' : '#161b22',
                          color: breakevenMode === opt.value ? '#79c0ff' : '#484f58',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: '#484f58', marginTop: 6 }}>
                    {breakevenMode === 'shift_sl'
                      ? 'Moves stoploss trigger to breakeven + buffer when price reaches threshold'
                      : 'Cancels stoploss and places immediate limit order at breakeven + buffer'}
                  </div>
                </div>

                {/* TargetProfit Buffer Ticks */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>TARGET PROFIT BUFFER TICKS</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="number"
                      value={targetProfitBufferTicks}
                      onChange={e => {
                        const v = parseInt(e.target.value)
                        if (!isNaN(v) && v >= 1 && v <= 5) setTargetProfitBufferTicks(v)
                      }}
                      min={1} max={5} step={1}
                      style={{
                        width: 70, padding: '5px 8px', background: '#0d1117',
                        border: '1px solid #30363d', borderRadius: 6,
                        color: '#e6edf3', fontSize: 13, textAlign: 'center',
                      }}
                    />
                    <span style={{ fontSize: 12, color: '#8b949e' }}>ticks (1–5)</span>
                  </div>
                  <SettingHelp text={"Extra ticks past target price before limit order triggers (each tick = \u20b90.05)"} />
                </div>

                {/* Aggressive SL: only in profit */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>AGGRESSIVE SL</div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={aggrSlOnlyInProfit}
                      onChange={e => setAggrSlOnlyInProfit(e.target.checked)}
                      style={{ accentColor: '#79c0ff' }}
                    />
                    <span style={{ fontSize: 12, color: '#e6edf3' }}>Only update SL when in profit</span>
                  </label>
                  <SettingHelp text={"Skip SL shift when bar closes below avg entry price"} />
                </div>

                {/* Save button for all strategy settings */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <button
                    onClick={saveStrategySettings}
                    style={{
                      padding: '5px 14px', background: '#1f6feb',
                      border: 'none', borderRadius: 6, color: '#fff',
                      cursor: 'pointer', fontSize: 12,
                    }}
                  >
                    Save
                  </button>
                  {status && (
                    <span style={{ fontSize: 12, color: '#3fb950', marginLeft: 10 }}>{status}</span>
                  )}
                </div>

              </div>
            )}

            {/* ── GuardRails tab content ── */}
            {activeTab === 'guardrails' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ fontSize: 11, color: '#8b949e', background: '#0d1117', borderRadius: 6, padding: '8px 12px' }}>
                  Settings apply to new sessions. Use the BLOCK button during a session for immediate pause.
                </div>

                {/* BLOCK guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>BLOCK</div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Manual trigger. Stops trading for <strong style={{ color: '#e6edf3' }}>n</strong> bars from the triggered bar.
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Block bars (n)</span>
                    <input
                      type="number" min={0} max={20}
                      value={grBlockBarsInput}
                      onChange={e => setGrBlockBarsInput(e.target.value)}
                      style={{ width: 60, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                    />
                  </div>
                </div>

                {/* COOLDOWN guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, flex: 1 }}>COOLDOWN</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={grCooldownEnabled}
                        onChange={e => setGrCooldownEnabled(e.target.checked)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Triggers a trading pause after <strong style={{ color: '#e6edf3' }}>p</strong> consecutive loss trades for <strong style={{ color: '#e6edf3' }}>n</strong> bars.
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Consecutive losses (p)</span>
                      <input
                        type="number" min={1} max={20}
                        value={grCooldownLossesInput}
                        onChange={e => setGrCooldownLossesInput(e.target.value)}
                        style={{ width: 60, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Cooldown block bars (n)</span>
                      <input
                        type="number" min={1} max={20}
                        value={grCooldownBlockBarsInput}
                        onChange={e => setGrCooldownBlockBarsInput(e.target.value)}
                        style={{ width: 60, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                    </div>
                  </div>
                </div>

                {/* BAN guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#f85149', fontWeight: 600, flex: 1 }}>BAN</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={grBanEnabled}
                        onChange={e => setGrBanEnabled(e.target.checked)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Permanently stops trading when capital loss exceeds x% <em>or</em> y% of trades in the session are losses (evaluated after z trades). No override.
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Capital loss limit (x%) — from trade 1</span>
                      <input
                        type="number" min={1} max={100} step={0.5}
                        value={grBanCapitalInput}
                        onChange={e => setGrBanCapitalInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                      <label title="Turn the top bar red once this session's closed-trade loss reaches 50% of this limit" style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={grBanHalfwayAlertEnabled}
                          onChange={e => setGrBanHalfwayAlertEnabled(e.target.checked)}
                          style={{ cursor: 'pointer' }}
                        />
                        <span style={{ fontSize: 10, color: '#8b949e' }}>Alert at 50%</span>
                      </label>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }} title="Closed-trade P&amp;L % of capital above which the High sizing tier is enabled. Can be negative — e.g. -6 enables High once loss is less than 6%. Only applies while Ban is enabled.">
                        High tier enabled above P&L % (closed trades)
                      </span>
                      <input
                        type="number" min={-100} max={100} step={0.5}
                        value={grHighTierThresholdInput}
                        onChange={e => setGrHighTierThresholdInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Losing trades limit (y%)</span>
                      <input
                        type="number" min={1} max={100} step={1}
                        value={grBanLossTradeInput}
                        onChange={e => setGrBanLossTradeInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Min trades before y% check (z)</span>
                      <input
                        type="number" min={1} max={100} step={1}
                        value={grBanMinTradesInput}
                        onChange={e => setGrBanMinTradesInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                    </div>
                  </div>
                </div>

                {/* MAXSIZE guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, flex: 1 }}>MAX SIZE</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={grMaxSizeEnabled}
                        onChange={e => setGrMaxSizeEnabled(e.target.checked)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                    <label title="Turn the top bar orange once capital in use reaches 50% of MAX SIZE. Red BAN alerts take priority." style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={grMaxSizeAlertEnabled}
                        onChange={e => setGrMaxSizeAlertEnabled(e.target.checked)}
                        style={{ cursor: 'pointer' }}
                      />
                      <span style={{ fontSize: 10, color: '#8b949e' }}>Alert at 50%</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Limits total capital tied up in open positions to a % of session capital or an exact rupee value.
                    Equity capital usage follows the capital allocation selected for longs and shorts. A new trade is rejected if it would push capital-in-use above the limit.
                  </div>
                  <div style={{ display: 'flex', gap: 16, marginBottom: 10 }}>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="radio"
                        name="maxsizeMode"
                        checked={grMaxSizeMode === 'percentage'}
                        onChange={() => setGrMaxSizeMode('percentage')}
                        style={{ cursor: 'pointer' }}
                      />
                      Percentage of Capital
                    </label>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="radio"
                        name="maxsizeMode"
                        checked={grMaxSizeMode === 'value'}
                        onChange={() => setGrMaxSizeMode('value')}
                        style={{ cursor: 'pointer' }}
                      />
                      Exact Value
                    </label>
                  </div>
                  {grMaxSizeMode === 'percentage' ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Max capital usage</span>
                      <input
                        type="number" min={1} max={100} step={0.5}
                        value={grMaxSizePctInput}
                        onChange={e => setGrMaxSizePctInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12, color: '#8b949e' }}>%</span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Max capital usage</span>
                      <input
                        type="number" min={0} step={100}
                        value={grMaxSizeValueInput}
                        onChange={e => setGrMaxSizeValueInput(e.target.value)}
                        style={{ width: 100, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12, color: '#8b949e' }}>₹</span>
                    </div>
                  )}
                </div>

                {/* MAX PER ENTRY guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, flex: 1 }}>MAX PER ENTRY</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={grMaxEntryEnabled} onChange={e => setGrMaxEntryEnabled(e.target.checked)} style={{ cursor: 'pointer' }} />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Caps the size of a single new entry. An entry larger than the cap is reduced to it (24% requested with a 12% cap places 12%).
                    Exits are never reduced. If even one lot costs more than the cap, the entry is rejected.
                  </div>
                  <div style={{ display: 'flex', gap: 16, marginBottom: 10 }}>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" name="maxentryMode" checked={grMaxEntryMode === 'percentage'} onChange={() => setGrMaxEntryMode('percentage')} style={{ cursor: 'pointer' }} />
                      Percentage of Capital
                    </label>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" name="maxentryMode" checked={grMaxEntryMode === 'value'} onChange={() => setGrMaxEntryMode('value')} style={{ cursor: 'pointer' }} />
                      Exact Value
                    </label>
                  </div>
                  {grMaxEntryMode === 'percentage' ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Max capital per entry</span>
                      <input
                        type="number" min={1} max={100} step={0.5}
                        value={grMaxEntryPctInput}
                        onChange={e => setGrMaxEntryPctInput(e.target.value)}
                        style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12, color: '#8b949e' }}>%</span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Max capital per entry</span>
                      <input
                        type="number" min={0} step={100}
                        value={grMaxEntryValueInput}
                        onChange={e => setGrMaxEntryValueInput(e.target.value)}
                        style={{ width: 100, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12, color: '#8b949e' }}>₹</span>
                    </div>
                  )}
                </div>

                {/* MIN GAP BETWEEN ORDERS guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, flex: 1 }}>MIN GAP BETWEEN ORDERS</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={grMinGapEnabled} onChange={e => setGrMinGapEnabled(e.target.checked)} style={{ cursor: 'pointer' }} />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    A new entry must wait this many minutes after the previous entry was filled (session time, so it follows replay time).
                    The wait starts over once every open position (CE and PE) is closed, so you can enter again straight after a full exit.
                    Exits and stoplosses are never held back.
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Minutes between entries</span>
                    <input
                      type="number" min={1} max={390} step={1}
                      value={grMinGapMinutesInput}
                      onChange={e => setGrMinGapMinutesInput(e.target.value)}
                      style={{ width: 70, background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                    />
                    <span style={{ fontSize: 12, color: '#8b949e' }}>min</span>
                  </div>
                </div>

                {/* BAN AVERAGING guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, flex: 1 }}>BAN AVERAGING</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={grAveragingEnabled} onChange={e => setGrAveragingEnabled(e.target.checked)} style={{ cursor: 'pointer' }} data-testid="guardrail-averaging-enabled" />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    When enabled, every new session starts with BAN Averaging on for each CE and PE chart (the one chart of an equity session). Adding to a
                    position that is in loss is then refused or trimmed, as chosen below. Adds in profit, entries on a flat book and exits are never touched.
                    When disabled, a new session starts with it off and you switch it on per chart from the Guards menu beside Maximize. With a position open on a
                    chart it cannot be switched off or change mode; with no position you can still turn it off on that chart.
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" name="averagingMode" checked={grAveragingMode === 'block'} onChange={() => setGrAveragingMode('block')} style={{ cursor: 'pointer' }} data-testid="guardrail-averaging-mode-block" />
                      Refuse adds while in loss
                    </label>
                    <label style={{ fontSize: 12, color: '#e6edf3', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" name="averagingMode" checked={grAveragingMode === 'cap'} onChange={() => setGrAveragingMode('cap')} style={{ cursor: 'pointer' }} data-testid="guardrail-averaging-mode-cap" />
                      Trim adds in loss to the first entry size
                    </label>
                  </div>
                </div>

                {/* ORDER TIMING guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, flex: 1 }}>ORDER TIMING</div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={grTimingEnabled} onChange={e => setGrTimingEnabled(e.target.checked)} style={{ cursor: 'pointer' }} data-testid="guardrail-timing-enabled" />
                      <span style={{ fontSize: 11, color: '#8b949e' }}>Enabled</span>
                    </label>
                  </div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    Orders, stoploss and strategy changes are allowed only from {grTimingWindow} seconds before to {grTimingWindow} seconds after each bar closes,
                    so there are {grTimingWindow * 2} seconds per bar to act. Cancelling, Flatten / Exit All, AI Helper orders and starting an AutoStop (it only fires at a bar boundary) always work, and stoplosses,
                    targets and strategies already placed still execute. In Stepwise the pause at a bar end counts as inside the window.
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Candle interval</span>
                    <select
                      value={grTimingInterval}
                      onChange={e => setGrTimingInterval(e.target.value === '5' ? 5 : 3)}
                      data-testid="guardrail-timing-interval"
                      style={{ background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                    >
                      <option value={3}>3 min</option>
                      <option value={5}>5 min</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <span style={{ fontSize: 12, color: '#8b949e', flex: 1 }}>Window either side of the bar close</span>
                    <select
                      value={grTimingWindow}
                      onChange={e => setGrTimingWindow(cleanGuardRailTimingWindow(e.target.value))}
                      data-testid="guardrail-timing-window"
                      style={{ background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', padding: '4px 8px', fontSize: 12 }}
                    >
                      {GUARDRAIL_TIMING_WINDOW_OPTIONS.map(secs => (
                        <option key={secs} value={secs}>{secs} seconds ({secs * 2} s in all)</option>
                      ))}
                    </select>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 10, cursor: 'pointer' }}>
                    <input type="checkbox" checked={grTimingExitEdits} onChange={e => setGrTimingExitEdits(e.target.checked)} style={{ cursor: 'pointer', marginTop: 2 }} data-testid="guardrail-timing-exit-edits" />
                    <span style={{ fontSize: 12, color: '#8b949e' }}>
                      Allow exit actions outside the window: you can still edit, convert (stoploss to limit or market), combine or split pending exit orders,
                      place a reduce-only exit order, and add or shift exit strategies (target, underlying) at any time. Entries and entry strategies still wait for the window.
                    </span>
                  </label>
                </div>

                {/* LABEL BEFORE RESTART guardrail */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
                  <div style={{ fontSize: 12, color: '#79c0ff', fontWeight: 600, marginBottom: 10 }}>LABEL BEFORE RESTART</div>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10 }}>
                    A new session of a ticked type cannot be started while an earlier finished session of the same type has a closed trade
                    without a label. Label them in Analysis &gt; Label Trades first. Only sessions created after you tick a box count, and
                    Real trading is never held back.
                  </div>
                  <div style={{ display: 'flex', gap: 18 }}>
                    {([['sim', 'Replay'], ['stepwise', 'Stepwise'], ['paper', 'Paper']] as const).map(([kind, label]) => (
                      <label key={kind} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input type="checkbox" checked={grLabels[kind]} onChange={e => setGrLabels(old => ({ ...old, [kind]: e.target.checked }))} style={{ cursor: 'pointer' }} data-testid={`guardrail-labels-${kind}`} />
                        <span style={{ fontSize: 12, color: '#e6edf3' }}>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Save */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    onClick={saveGuardRailSettings}
                    style={{
                      background: '#21262d', border: '1px solid #30363d', color: '#e6edf3',
                      borderRadius: 6, padding: '7px 18px', fontSize: 12, cursor: 'pointer',
                    }}
                  >
                    Save GuardRail Settings
                  </button>
                  {status && (
                    <span style={{ fontSize: 12, color: status.startsWith('Failed') ? '#f85149' : '#3fb950' }}>{status}</span>
                  )}
                </div>
              </div>
            )}

            {/* ── Admin tab content (admin only) ── */}
            {activeTab === 'holidays' && isAdmin && <HolidaysAdmin api={api.holidayAdmin} />}
            {activeTab === 'scripts' && isAdmin && <ScriptsCatalogue load={() => api.getAdminScripts()} />}
            {activeTab === 'admin' && isAdmin && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

                <RealBrokerRestrictionSetting request={(method, body) => api.realBrokerRestrictions(method, body)} />
                {/* Broker Tokens */}
                <div>
                  <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>
                    BROKER TOKENS
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>
                        ICICI Session Token
                        {iciciMasked && (
                          <span style={{ color: '#484f58', marginLeft: 6 }}>current: {iciciMasked}</span>
                        )}
                      </div>
                      <input
                        type="password"
                        value={iciciInput}
                        onChange={e => setIciciInput(e.target.value)}
                        placeholder="Paste new token…"
                        style={{
                          width: '100%', padding: '6px 8px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 12, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>
                        Kite Access Token
                        {kiteMasked && (
                          <span style={{ color: '#484f58', marginLeft: 6 }}>current: {kiteMasked}</span>
                        )}
                      </div>
                      <input
                        type="password"
                        value={kiteInput}
                        onChange={e => setKiteInput(e.target.value)}
                        placeholder="Paste new token…"
                        style={{
                          width: '100%', padding: '6px 8px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 12, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>
                        Fyers Access Token
                        {fyersAccessMasked && (
                          <span style={{ color: '#484f58', marginLeft: 6 }}>current: {fyersAccessMasked}</span>
                        )}
                      </div>
                      <input
                        type="password"
                        value={fyersInput}
                        onChange={e => setFyersInput(e.target.value)}
                        placeholder="Paste new token…"
                        style={{
                          width: '100%', padding: '6px 8px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 12, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4 }}>
                        Fyers Refresh Token
                        {fyersRefreshMasked && (
                          <span style={{ color: '#484f58', marginLeft: 6 }}>current: {fyersRefreshMasked}</span>
                        )}
                      </div>
                      <input
                        type="password"
                        value={fyersRefreshInput}
                        onChange={e => setFyersRefreshInput(e.target.value)}
                        placeholder="Paste new token…"
                        style={{
                          width: '100%', padding: '6px 8px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 12, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <button
                      onClick={saveAdminTokens}
                      style={{
                        padding: '6px 14px', background: '#b08800',
                        border: 'none', borderRadius: 6, color: '#fff',
                        cursor: 'pointer', fontSize: 12, alignSelf: 'flex-start',
                      }}
                    >
                      Save Tokens
                    </button>
                    <div style={{ fontSize: 11, color: '#484f58' }}>
                      Tokens rotate daily. DDB values override accesskeys.ini.
                    </div>
                  </div>
                </div>

                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>
                    PAPER/REAL HISTORICAL DATA
                  </div>
                  <select value={historicalSource} disabled={historicalSaving}
                    onChange={e => void saveHistoricalSource(e.target.value as 'breeze' | 'kite' | 'kotak', historicalFallback)}
                    style={{ background: '#161b22', color: '#c9d1d9', border: '1px solid #30363d', borderRadius: 6, padding: '6px 10px' }}>
                    <option value="breeze">ICICI Breeze (1 second)</option>
                    <option value="kite">Kite (1 minute)</option>
                    <option value="kotak">Kotak Neo (1 minute)</option>
                  </select>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                      <input type="checkbox" checked={historicalFallback} disabled={historicalSaving}
                        onChange={e => void saveHistoricalSource(historicalSource, e.target.checked)} />
                      Allow historical provider fallback
                    </label>
                    <SettingHelp text={"Paper/real history uses this provider independently of live streaming. Previous days reuse complete Breeze caches first. Today keeps providers separate. Replay and stepwise always use Breeze."} />
                  </div>
                </div>

                <FuturesRiskSettings />
                {/* Live Streaming Source */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>
                    LIVE STREAMING SOURCE
                  </div>
                  <div style={{
                    display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden',
                    border: '1px solid #30363d', width: 'fit-content',
                  }}>
                    {([
                      { key: 'fyers' as const, label: 'Fyers' },
                      { key: 'kite' as const, label: 'Kite' },
                      { key: 'kotak' as const, label: 'Kotak Neo' },
                      { key: 'breeze' as const, label: 'ICICI Breeze' },
                    ]).map(({ key, label }) => (
                      <button
                        key={key}
                        onClick={() => saveStreamSource(key)}
                        style={{
                          padding: '6px 20px',
                          fontSize: 12,
                          fontWeight: 600,
                          border: 'none',
                          cursor: 'pointer',
                          background: streamSource === key ? '#1f3a5f' : '#161b22',
                          color: streamSource === key ? '#79c0ff' : '#484f58',
                          transition: 'background 0.15s',
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <SettingHelp text={"Applies to all new paper and real sessions. Fyers supports NSE/BSE equities, indices, and F&O. Kotak Neo requires TOTP login. Breeze requires a valid ICICI Direct session token. Falls back to the next available source if the selected one is unavailable."} />

                  {/* Show Kotak connection status inline when Kotak is selected */}
                  {streamSource === 'kotak' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <span style={{ fontSize: 12, color: '#8b949e' }}>Kotak status:</span>
                      {kotakAuthenticated === null ? (
                        <span style={{ fontSize: 12, color: '#484f58' }}>checking…</span>
                      ) : kotakAuthenticated ? (
                        <span style={{
                          fontSize: 12, color: '#3fb950',
                          background: 'rgba(63,185,80,0.1)', border: '1px solid rgba(63,185,80,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>Connected</span>
                      ) : (
                        <>
                          <span style={{
                            fontSize: 12, color: '#f85149',
                            background: 'rgba(248,81,73,0.1)', border: '1px solid rgba(248,81,73,0.3)',
                            borderRadius: 4, padding: '2px 8px',
                          }}>Not connected</span>
                          <button
                            onClick={() => setShowKotakTOTP(true)}
                            style={{
                              padding: '3px 10px', background: '#d4a017', border: 'none',
                              borderRadius: 6, color: '#0d1117', cursor: 'pointer',
                              fontSize: 11, fontWeight: 600,
                            }}
                          >Connect</button>
                        </>
                      )}
                    </div>
                  )}

                  {/* Show Fyers connection status inline when Fyers is selected */}
                  {streamSource === 'fyers' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <span style={{ fontSize: 12, color: '#8b949e' }}>Fyers status:</span>
                      {fyersAccessMasked ? (
                        <span style={{
                          fontSize: 12, color: '#3fb950',
                          background: 'rgba(63,185,80,0.1)', border: '1px solid rgba(63,185,80,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>Token configured</span>
                      ) : (
                        <span style={{
                          fontSize: 12, color: '#f85149',
                          background: 'rgba(248,81,73,0.1)', border: '1px solid rgba(248,81,73,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>No token set</span>
                      )}
                    </div>
                  )}

                  {/* Show Breeze connection status inline when Breeze is selected */}
                  {streamSource === 'breeze' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <span style={{ fontSize: 12, color: '#8b949e' }}>Breeze status:</span>
                      {breezeAuthenticated === null ? (
                        <span style={{ fontSize: 12, color: '#484f58' }}>checking…</span>
                      ) : breezeAuthenticated ? (
                        <span style={{
                          fontSize: 12, color: '#3fb950',
                          background: 'rgba(63,185,80,0.1)', border: '1px solid rgba(63,185,80,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>Connected</span>
                      ) : (
                        <span style={{
                          fontSize: 12, color: '#f85149',
                          background: 'rgba(248,81,73,0.1)', border: '1px solid rgba(248,81,73,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>Not connected (check session token)</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Real Trading Whitelist */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <button
                    onClick={() => { setWhitelistOpen(o => !o); if (!whitelistOpen) loadWhitelist() }}
                    style={{
                      background: 'none', border: 'none', cursor: 'pointer', padding: 0,
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
                    }}
                  >
                    <span style={{ fontSize: 12, color: '#f0883e', fontWeight: 600 }}>REAL TRADING ACCESS</span>
                    <span style={{ fontSize: 11, color: '#8b949e' }}>{whitelistOpen ? '▲' : '▼'}</span>
                  </button>
                  {whitelistOpen && (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {whitelistLoading ? (
                        <span style={{ fontSize: 11, color: '#484f58' }}>Loading…</span>
                      ) : whitelist.length === 0 ? (
                        <span style={{ fontSize: 11, color: '#484f58' }}>No whitelisted users</span>
                      ) : (
                        whitelist.map(entry => (
                          <div key={entry.email} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: '#e6edf3' }}>
                            <span>{entry.email}</span>
                            <button
                              onClick={() => removeFromWhitelist(entry.email)}
                              style={{ background: 'none', border: 'none', color: '#f85149', cursor: 'pointer', fontSize: 12 }}
                            >✕</button>
                          </div>
                        ))
                      )}
                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                        <input
                          type="email"
                          value={whitelistEmailInput}
                          onChange={e => setWhitelistEmailInput(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && addToWhitelist()}
                          placeholder="user@example.com"
                          style={{
                            flex: 1, padding: '5px 8px', background: '#0d1117',
                            border: '1px solid #30363d', borderRadius: 6,
                            color: '#e6edf3', fontSize: 12,
                          }}
                        />
                        <button
                          onClick={addToWhitelist}
                          style={{
                            padding: '5px 10px', background: '#1f6feb', border: 'none',
                            borderRadius: 6, color: '#fff', cursor: 'pointer', fontSize: 12,
                          }}
                        >Add</button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Broker connection (connect Kotak for real trading / admin) */}
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 10 }}>
                    BROKER CONNECTION
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 13, color: '#e6edf3' }}>Kotak Neo</span>
                    {kotakAuthenticated === null ? (
                      <span style={{ fontSize: 12, color: '#484f58' }}>checking…</span>
                    ) : kotakAuthenticated ? (
                      <span style={{
                        fontSize: 12, color: '#3fb950',
                        background: 'rgba(63,185,80,0.1)', border: '1px solid rgba(63,185,80,0.3)',
                        borderRadius: 4, padding: '2px 8px',
                      }}>Connected</span>
                    ) : (
                      <>
                        <span style={{
                          fontSize: 12, color: '#f85149',
                          background: 'rgba(248,81,73,0.1)', border: '1px solid rgba(248,81,73,0.3)',
                          borderRadius: 4, padding: '2px 8px',
                        }}>Not connected</span>
                        <button
                          onClick={() => setShowKotakTOTP(true)}
                          style={{
                            padding: '4px 12px', background: '#d4a017', border: 'none',
                            borderRadius: 6, color: '#0d1117', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                          }}
                        >Connect</button>
                      </>
                    )}
                  </div>
                </div>

                {status && (
                  <div style={{ fontSize: 12, color: '#3fb950' }}>{status}</div>
                )}
              </div>
            )}

            {/* ── Profile tab content ── */}
            {activeTab === 'profile' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ borderTop: '1px solid #21262d', paddingTop: 16 }}>
                  <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 10, fontWeight: 600 }}>CHANGE PASSWORD</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>Current password</div>
                      <input
                        type="password"
                        value={pwOld}
                        onChange={e => setPwOld(e.target.value)}
                        placeholder="Current password"
                        style={{
                          width: '100%', padding: '6px 10px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 13, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>New password</div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type={pwVisible ? 'text' : 'password'}
                          value={pwNew}
                          onChange={e => setPwNew(e.target.value)}
                          placeholder="New password"
                          style={{
                            flex: 1, padding: '6px 10px', background: '#0d1117',
                            border: '1px solid #30363d', borderRadius: 6,
                            color: '#e6edf3', fontSize: 13,
                          }}
                        />
                        <button
                          onClick={() => setPwVisible(v => !v)}
                          style={{
                            padding: '6px 10px', background: '#21262d', border: '1px solid #30363d',
                            borderRadius: 6, color: '#8b949e', cursor: 'pointer', fontSize: 12,
                            flexShrink: 0,
                          }}
                        >{pwVisible ? 'Hide' : 'Show'}</button>
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>Confirm new password</div>
                      <input
                        type="password"
                        value={pwConfirm}
                        onChange={e => setPwConfirm(e.target.value)}
                        placeholder="Confirm new password"
                        style={{
                          width: '100%', padding: '6px 10px', background: '#0d1117',
                          border: '1px solid #30363d', borderRadius: 6,
                          color: '#e6edf3', fontSize: 13, boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <button
                      onClick={handleChangePassword}
                      disabled={pwLoading || !pwOld || !pwNew || !pwConfirm}
                      style={{
                        padding: '6px 14px', background: pwLoading || !pwOld || !pwNew || !pwConfirm ? '#21262d' : '#1f6feb',
                        border: 'none', borderRadius: 6,
                        color: pwLoading || !pwOld || !pwNew || !pwConfirm ? '#484f58' : '#fff',
                        cursor: pwLoading || !pwOld || !pwNew || !pwConfirm ? 'not-allowed' : 'pointer',
                        fontSize: 12, fontWeight: 600, alignSelf: 'flex-start',
                      }}
                    >{pwLoading ? 'Changing…' : 'Change Password'}</button>
                    {pwStatus && (
                      <div style={{ fontSize: 12, color: pwStatus.ok ? '#3fb950' : '#f85149' }}>
                        {pwStatus.msg}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            </fieldset>{/* end scrollable tab content */}
              </div>
            </div>
          </div>
        </div>
      )}
      {showKotakTOTP && (
        <KotakTOTPModal
          onSuccess={() => {
            setShowKotakTOTP(false)
            setKotakAuthenticated(true)
          }}
          onCancel={() => setShowKotakTOTP(false)}
        />
      )}
    </>
  )
}
