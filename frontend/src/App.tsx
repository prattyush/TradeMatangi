import { feedNotice } from '../../shared/liveFeedNotice'
import type { TargetSize } from '../../shared/charts/targetSize'
import { shouldResetLabelTracking } from './hooks/roundTripIndexer'
import { AppWindowControls } from '../../shared/AppWindowControls'
import { InstallAppControl } from '../../webapp/src/InstallApp'
import AccountNamePopup from './components/AccountNamePopup'
import { useAccountProfile, type AccountProfile } from './hooks/useAccountProfile'
import { buildDayChartContextMenu, type DayChartMenuContext } from "./services/dayChartContextMenu";
import { chartPaneHeight } from "./services/chartLayout";
import { useWebsiteChartRenderer } from "./hooks/useWebsiteChartRenderer";
import { chartEntryError, chartMarketPrice, matchesChartContract } from "./services/chartOrderContext";
import TradingChartHost from './components/TradingChartHost'
import { useTradingDisplaySettings } from './hooks/useTradingDisplaySettings'
import { historyToolsAllowed } from '../../shared/charts/historyTools'
import { useCandleAlert, type CandleAlertClock } from '../../shared/useCandleAlert'
import { headerAlertColor, maxSizeAlertActive, type SizedPosition } from '../../shared/maxSizeAlert'
import { effectiveDisplayMode } from '../../shared/pnlMilestone'
import { useRiskSwitch } from '../../shared/useRiskSwitch'
import { browserSwingSubscribe } from "../../shared/swingStream";
import KotakTOTPModal from './components/KotakTOTPModal'
import SwingChart from './components/SwingChart'
import ChartRendererSetting from './components/ChartRendererSetting'
import SwingPortfolioPanel, { type SwingRequest } from '../../shared/SwingPortfolioPanel'
import { _authHeaders } from './services/api'
import ChartEntryTicket, { type EntryTicket as ContextMenuEntryTicket } from './components/ChartEntryTicket'
import TradingSafetyActions from './components/TradingSafetyActions'
import NotificationCenter, { NotificationHeadline, type HistoryRequest } from './components/NotificationCenter'
import { useFlashError } from './hooks/useFlashError'
import { flashError, flashGuardrail, flashMessage, flashPatternAlert, setNotificationAccount, setNotificationContext } from './services/notifications'
import { BACKEND_URL } from './config'
import { contractPosition, unrealizedPnl } from './services/positionAccounting'
import { applyRecoveryEvent, pruneRecoveryNotices, RecoveryNotices } from './services/protectionRecoveryState'
import { IndicatorHistoryRequests } from './services/tradingChartState'
import { startPerformanceDiagnostics, recordPerformance } from './services/performanceDiagnostics'
import { formatPnlDisplay, pnlDisplayColor } from './pnlFormat'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import React from 'react'
import { BROWSE_HEADER_SLOT } from './components/browse/browseSlot'
// Browse (read-only charts, a symbol per pane) is the landing view when no session is running; loaded on first use.
const BrowseWorkspace = lazy(() => import('./components/browse/BrowseWorkspace'))
// Games (Phase 25): a lazy overlay like Browse; nothing loads until it is opened.
const GamesWorkspace = lazy(() => import('./components/games/GamesWorkspace'))
import PatternLibrary from './pages/PatternLibrary'
import type { PracticeMode, PracticePlan } from '../../shared/practice/types'
import { practiceStartConfig } from '../../shared/practice/startConfig'
import { snapStartTime } from '../../shared/practice/model'
import ChartStructures from './pages/ChartStructures'
import Playbook from './pages/Playbook'
import type { ChartVisibleRange, PaneType } from './components/Chart'
import ChartContextMenu, { ContextMenuAction } from './components/ChartContextMenu'
import SessionControls, { OptionsReadyConfig, START_STEPWISE_KEY, todayIST } from './components/SessionControls'
import TradePanel from './components/TradePanel'
import TradeHistory from './components/TradeHistory'
import OrderPanel from './components/OrderPanel'
import WalletWidget from './components/WalletWidget'
import SessionSwitcher from './components/SessionSwitcher'
import GuardRailPopup from './components/GuardRailPopup'
import GuardrailMenu from '../../shared/GuardrailMenu'
import ChartGuardrailMenu, { chartGuardrailKey, type AveragingMode, type BarLockWant, type ChartGuardrailKey, type ChartGuardrailsState } from '../../shared/ChartGuardrailMenu'
import { armBlockRect, blockRectBounds, blockRectTarget, disarmBlockRect, isBlockRectArmed, onBlockRectArmChange } from '../../shared/charts/blockRectArm'
import SettingsModal, { loadFundsRatios, loadTargetDeviationPct, loadBrokeragePerOrder, loadStrategyIntervalSecs, loadAutostopTriggerType, loadAutostopDeviationPct, loadHistoricalDays, loadBreakevenMode, loadTargetProfitBufferTicks, loadAggrSlOnlyInProfit, loadAutoStartEventSnapshots, loadStepwiseLabelingPopupEnabled, loadLabelingModeByType, loadTradingRocRatioMode, FundsRatios, SizingMode, RiskRatios, QuantityTiers, GuardRailSettingsLocal, loadSizingMode, loadRiskRatios, loadQuantityTiers, loadDefaultSlPct } from './components/SettingsModal'
import { StrategyResponse, StartStrategyRequest, OpenOptionContract, BrokerOrder } from './services/api'
import LoginScreen from './components/LoginScreen'
import TradeAnalysis from './components/TradeAnalysis'
import StepwiseLabelPopup from './components/StepwiseLabelPopup'
import AIChatPanel from './components/AIChatPanel'
import { useSimulation, InstrumentConfig } from './hooks/useSimulation'
import { useMultiSSE } from './hooks/useSSE'
import { activeSessionSubscriptions } from './services/sessionSubscriptions'
import { useRecording } from './hooks/useRecording'
import { websiteRecordingSessions } from '../../shared/recordingClocks'
import { useSnapshot } from './hooks/useSnapshot'
import api, { ApiError, OHLCCandle } from './services/api'
import { IndicatorCandle, RocRatioMode, RocComparisonKey } from './indicators/optionsRoc'
import { selectPaperResumePanes } from './paperResume'
import { buildReselectBody, paneStrikeErrorMessage, reselectOutcome, type StrikeRule } from './strikeRule'
import ConfirmModal from './components/ConfirmModal'
import NavIconButton from './components/NavIconButton'
import { isBrokerSnapshot, brokerSnapshotSessionId } from './brokerSnapshot'

const FIXED_USER = { userId: 'abc12300-0000-0000-0000-000000000001', username: 'abc123' }

// ── Pane config ──────────────────────────────────────────────────────────────
interface PaneConfig {
  id: number
  type: PaneType
  intervalMinutes: number
  // Options fields (only for type='options')
  strike?: number
  expiry?: string
  right?: 'CE' | 'PE'
  liveFromTs?: number
  reloadKey?: number
}

type LayoutPreset = 1 | 2 | 3 | 4 | 5 | 6 | 7
const INTERVAL_OPTIONS = [1, 2, 3, 5, 15, 30]
let nextPaneId = 10
type WorkspaceView = 'trading' | 'analysis' | 'patterns' | 'structures' | 'playbook'

interface WorkspaceSnapshot {
  view?: WorkspaceView
  analysisOpen?: boolean
  sessionId?: string | null
  sessionType?: string
  panes?: PaneConfig[]
  layoutPreset?: LayoutPreset
  activePaneId?: number | null
  maximizedPaneId?: number | null
  instrumentType?: 'equity' | 'options'
  optionsReady?: OptionsReadyConfig | null
  sessionControlsVisible?: boolean
}

interface DraftWorkspace {
  panes: PaneConfig[]
  layoutPreset: LayoutPreset
  activePaneId: number | null
  maximizedPaneId: number | null
  instrumentType: 'equity' | 'options'
  optionsReady: OptionsReadyConfig | null
}

type IndicatorLeg = 'underlying' | 'CE' | 'PE'

interface IndicatorCacheDescriptor {
  leg: IndicatorLeg
  intervalMinutes: number
  strike?: number
  expiry?: string
}

function toIndicatorCandle(candle: OHLCCandle): IndicatorCandle {
  return {
    time: candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }
}

function formatTimeFromTs(ts: number): string {
  const totalSecs = ts % 86400
  const h = Math.floor(totalSecs / 3600)
  const m = Math.floor((totalSecs % 3600) / 60)
  const s = totalSecs % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function makeEquityPane(intervalMinutes: number): PaneConfig {
  return { id: nextPaneId++, type: 'equity', intervalMinutes }
}

function makeOptionsPane(right: 'CE' | 'PE', strike: number, expiry: string, intervalMinutes = 3): PaneConfig {
  return { id: nextPaneId++, type: 'options', intervalMinutes, right, strike, expiry }
}

function isLayoutPreset(value: unknown): value is LayoutPreset {
  return typeof value === 'number' && value >= 1 && value <= 7
}

function chartRangeKey(sessionId: string, pane: PaneConfig, paneIndex: number): string {
  return [
    sessionId,
    paneIndex,
    pane.type,
    pane.intervalMinutes,
    pane.right ?? 'EQ',
    pane.strike ?? '',
    pane.expiry ?? '',
  ].join(':')
}

function isChartVisibleRange(value: unknown): value is ChartVisibleRange {
  if (!value || typeof value !== 'object') return false
  const range = value as { from?: unknown; to?: unknown }
  return typeof range.from === 'number' && Number.isFinite(range.from) &&
    typeof range.to === 'number' && Number.isFinite(range.to) && range.from < range.to
}

// Default pane sets
const DEFAULT_EQUITY_PANES: PaneConfig[] = [
  { id: 1, type: 'equity', intervalMinutes: 3 },
  { id: 2, type: 'equity', intervalMinutes: 5 },
]

// ── Layout helpers ───────────────────────────────────────────────────────────
const LAYOUT_PANE_COUNT: Record<LayoutPreset, number> = {
  1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 5, 7: 4,
}

function defaultPanesForLayout(preset: LayoutPreset, current: PaneConfig[]): PaneConfig[] {
  const n = LAYOUT_PANE_COUNT[preset]
  if (current.length >= n) return current.slice(0, n)
  const extras: PaneConfig[] = []
  const intervals = [15, 30, 1, 5]
  while (current.length + extras.length < n) {
    extras.push(makeEquityPane(intervals[extras.length] ?? 3))
  }
  return [...current, ...extras]
}

export default function App({ showInstall = false }: { showInstall?: boolean }) {
  const [messageHistory,setMessageHistory]=useState<HistoryRequest|null>(null)
  const openMessages=useCallback((id?:string)=>{setMessageHistory({notificationId:id})},[])
  // ── Auth state ──────────────────────────────────────────────────────────────
  const { authUser, login, logout, saveAccountName } = useAccountProfile()
  useEffect(() => { setNotificationAccount(authUser?.userId ?? null, BACKEND_URL); setMessageHistory(null) }, [authUser?.userId])
  const handleLogin = useCallback((userId: string, email: string, isAdmin = false, accountName?: string) => {
    login(userId, email, isAdmin, accountName)
    setNotificationAccount(userId, BACKEND_URL)
  }, [login])
  const handleLogout = useCallback(() => { setNotificationAccount(null); logout() }, [logout])

  if (!authUser) {
    return <><LoginScreen onLogin={handleLogin} showInstall={showInstall} /><NotificationCenter /></>
  }

  return <><AppInner showInstall={showInstall} authUser={authUser} onLogout={handleLogout} onOpenMessages={openMessages} /><AccountNamePopup key={authUser.userId} user={authUser} onSave={saveAccountName} /><NotificationCenter key={authUser.userId} request={messageHistory} onRequestChange={setMessageHistory} showLauncher={false} /></>
}

function AppInner({ authUser, onLogout, onOpenMessages, showInstall }: { showInstall: boolean; onOpenMessages:(id?:string)=>void; authUser: AccountProfile; onLogout: () => void }) {
  const sim = useSimulation()
  const websiteChartRenderer = useWebsiteChartRenderer()
  const [showSwing, setShowSwing] = useState(false)
  // The Replay / Stepwise start switch: the wallet shown (and reset in Settings) before a session starts is that mode's own wallet.
  const [startStepwise, setStartStepwise] = useState(() => localStorage.getItem(START_STEPWISE_KEY) === 'true')
  const walletMode: 'stepwise' | undefined = sim.sessionId ? (sim.sessionType === 'stepwise' ? 'stepwise' : undefined) : (startStepwise && sim.date !== todayIST() ? 'stepwise' : undefined)
  const [showSwingKotakLogin,setShowSwingKotakLogin]=useState(false),[swingBrokerRevision,setSwingBrokerRevision]=useState(0)
  const swingRequest = useCallback<SwingRequest>(async <T,>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: Record<string, unknown>) => {
    const response = await fetch(`${BACKEND_URL}/api/swing/portfolios${path ? '/' + path : ''}`, {
      method, headers: { ..._authHeaders(), 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    })
    if (!response.ok) throw new Error((await response.json()).detail ?? `Swing request failed (${response.status})`)
    return response.json() as Promise<T>
  }, [])
  const swingSubscribe = useMemo(() => browserSwingSubscribe(`${BACKEND_URL}/api/swing/portfolios`, _authHeaders), []);
  const swingSymbols = useCallback(() => api.getSymbols(), [])
  const workspaceStorageKey = `tradematangi_workspace_${authUser.userId}`
  const chartRangeStorageKey = `${workspaceStorageKey}_ranges`
  const [chartRanges, setChartRanges] = useState<Record<string, ChartVisibleRange>>(() => {
    try {
      const raw = localStorage.getItem(chartRangeStorageKey)
      const parsed = raw ? JSON.parse(raw) : {}
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return Object.fromEntries(
        Object.entries(parsed).filter(([, range]) => isChartVisibleRange(range)),
      ) as Record<string, ChartVisibleRange>
    } catch {
      return {}
    }
  })
  const workspaceRestoredRef = useRef(false)
  const [workspaceRestoreError, setWorkspaceRestoreError] = useState<string | null>(null)
  const [workspaceRestoreAttempt, setWorkspaceRestoreAttempt] = useState(0)
  const workspaceReadySessionRef = useRef<string | null>(null)
  // Clock for the `.rec.json` saved beside each recording. Read through a ref inside the hook.
  const recordingClock = useCallback(() => websiteRecordingSessions({
    sessionId: sim.sessionId, sessionState: sim.sessionState, sessionType: sim.sessionType,
    symbol: sim.symbol, date: sim.date,
    tickTimes: [sim.latestEquityTick?.time, sim.latestCETick?.time, sim.latestPETick?.time],
    candleSeconds: stratIntervalSecsRef.current, speed: sim.group?.speed, stepwise: sim.stepwise,
  }), [sim.sessionId, sim.sessionState, sim.sessionType, sim.symbol, sim.date, sim.latestEquityTick, sim.latestCETick, sim.latestPETick, sim.group?.speed, sim.stepwise])
  const { recordingState, recordingError, recordingNotice, startRecording, pauseRecording, resumeRecording, stopRecording } = useRecording(recordingClock, 'website')
  // The "start screen recording when a session starts" setting (kept from the user's settings, read when Start is pressed).
  const [autoStartRecording, setAutoStartRecording] = useState(false)
  const simRef = useRef(sim)
  const { snapshotActive, startSnapshots, stopSnapshots, captureSnapshot, notifyCommit } = useSnapshot(simRef)
  // Keep simRef in sync with latest sim state for useSnapshot; tell it a commit has landed so
  // pending event snapshots are built from the state the event produced, not the one before it.
  useEffect(() => { simRef.current = sim; notifyCommit() }, [sim, notifyCommit])
  const [recDropdownOpen, setRecDropdownOpen] = useState(false)
  const [sizingMode, setSizingMode] = useState<SizingMode>(loadSizingMode)
  const [fundsRatios, setFundsRatios] = useState<FundsRatios>(loadFundsRatios)
  const [riskRatios, setRiskRatios] = useState<RiskRatios>(loadRiskRatios)
  const [quantityTiers, setQuantityTiers] = useState<QuantityTiers>(loadQuantityTiers)
  const [guardRailSettings, setGuardRailSettings] = useState<GuardRailSettingsLocal | null>(null)
  const [defaultSlPct, setDefaultSlPct] = useState(loadDefaultSlPct)
  const [targetDeviationPct, setTargetDeviationPct] = useState(loadTargetDeviationPct)
  useEffect(() => {
    let disposed = false
    const sync = (event: Event) => {
      const gap = (event as CustomEvent<{ target_deviation_pct?: number }>).detail?.target_deviation_pct
      if (!disposed && gap != null) setTargetDeviationPct(gap)
    }
    const refresh = () => { void api.getUserSettings().then(settings => setAutoStartRecording(Boolean(settings.auto_start_recording))).catch(error => console.warn('Could not load execution gaps', error)) }
    window.addEventListener('execution-gap-settings', sync)
    window.addEventListener('focus', refresh)
    refresh()
    return () => { disposed = true; window.removeEventListener('execution-gap-settings', sync); window.removeEventListener('focus', refresh) }
  }, [authUser.userId])
  const [brokeragePerOrder, setBrokeragePerOrder] = useState(loadBrokeragePerOrder)
  const [stratIntervalSecs, setStratIntervalSecs] = useState(loadStrategyIntervalSecs)
  const stratIntervalSecsRef = useRef(stratIntervalSecs)
  stratIntervalSecsRef.current = stratIntervalSecs
  const [autostopTriggerType, setAutostopTriggerType] = useState(loadAutostopTriggerType)
  const [autostopDeviationPct, setAutostopDeviationPct] = useState(loadAutostopDeviationPct)
  const [breakevenMode, setBreakevenMode] = useState(loadBreakevenMode)
  const [targetProfitBufferTicks, setTargetProfitBufferTicks] = useState(loadTargetProfitBufferTicks)
  const [aggrSlOnlyInProfit, setAggrSlOnlyInProfit] = useState(loadAggrSlOnlyInProfit)
  const [historicalDays, setHistoricalDays] = useState(loadHistoricalDays)
  const [tradingRocRatioMode, setTradingRocRatioMode] = useState<RocRatioMode>(loadTradingRocRatioMode)
  const [runningStrategies, setRunningStrategies] = useState<StrategyResponse[]>([])
  const strategySyncVersionRef = useRef(0)
  const [liveFeed, setLiveFeed] = useState<{ selected_provider?: string; actual_provider?: string; connection?: string } | null>(null)
  useEffect(() => setLiveFeed(null), [sim.sessionId])
  const [brokerOrdersSnapshot, setBrokerOrdersSnapshot] = useState<{ sessionId: string; orders: BrokerOrder[] } | null>(null)
  const [brokerError, setBrokerError] = useState<string | null>(null)
  useFlashError(brokerError, 'Broker')
  useFlashError(sim.orderError, 'Order')
  useFlashError(recordingError, 'Recording')
  useEffect(() => { if (recordingNotice) flashMessage(recordingNotice, 'info', 'Recording') }, [recordingNotice])
  useEffect(() => { setNotificationContext({ sessionId: sim.sessionId ?? undefined, symbol: sim.symbol, mode: sim.sessionType }); return () => setNotificationContext({}) }, [sim.sessionId, sim.symbol, sim.sessionType])
  useEffect(() => { if (brokerError) setBrokerError(null) }, [brokerError])
  useEffect(() => { if (sim.orderError) sim.clearOrderError() }, [sim.orderError, sim.clearOrderError])
  const [, setConversionNotices] = useState<Record<string, string>>({})
  useEffect(() => setConversionNotices({}), [sim.sessionId])
  const [, setProtectionRecovery] = useState<RecoveryNotices>({})
  useEffect(() => { setProtectionRecovery({}) }, [sim.sessionId])
  const [isRealTradingUser, setIsRealTradingUser] = useState(false)
  // Live on / off of the guardrails that can be switched during a session (the header Guardrails menu), read from the backend session.
  const [guardrailFlags, setGuardrailFlags] = useState<Record<string, boolean>>({})
  const [blockRect, setBlockRect] = useState<import('./services/api').BlockRect | null>(null)
  // Per-chart guardrails (BAN Averaging): the dropdown beside each chart's Maximize button.
  const [chartGuardrails, setChartGuardrails] = useState<ChartGuardrailsState>({})
  const [blockRectArmed, setBlockRectArmed] = useState(isBlockRectArmed)
  useEffect(() => onBlockRectArmChange(() => setBlockRectArmed(isBlockRectArmed())), [])
  const [guardrailPopup, setGuardrailPopupState] = useState<{ type: 'BLOCK' | 'COOLDOWN' | 'BAN' | 'TIMING' | 'RECTANGLE' | 'AVERAGING' | 'BARLOCK'; reason: string } | null>(null)
  // A BAN lasts the session and keeps its corner notice; a BLOCK or COOLDOWN is a toast that vanishes by itself (and never replaces a BAN).
  const setGuardrailPopup = useCallback((next: { type: 'BLOCK' | 'COOLDOWN' | 'BAN' | 'TIMING' | 'RECTANGLE' | 'AVERAGING' | 'BARLOCK'; reason: string } | null) => {
    if (next && next.type !== 'BAN') { flashGuardrail(next.type, next.reason); return }
    setGuardrailPopupState(next)
  }, [])
  // Read the session's live guardrail flags when a session is running, and again whenever a guardrail fires (a BAN locks its own toggle).
  const guardrailEventTick = guardrailPopup?.type
  const guardrailSessionId = sim.sessionState === 'running' || sim.sessionState === 'paused' ? sim.sessionId : null
  useEffect(() => {
    if (!guardrailSessionId) { setGuardrailFlags({}); setBlockRect(null); setChartGuardrails({}); disarmBlockRect(); return }
    let cancelled = false
    api.getGuardRailStatus(guardrailSessionId).then(status => {
      if (cancelled) return
      setGuardrailFlags(status.active ?? {})
      setBlockRect(status.block_rect ?? null)
      setChartGuardrails(status.chart_guardrails ?? {})
    }).catch(() => { /* the menu keeps its last state; a failed read is not worth a toast */ })
    return () => { cancelled = true }
  }, [guardrailSessionId, guardrailEventTick])
  const [combinedPnlOpen, setCombinedPnlOpen] = useState(false)
  const [autoStartSnapshots, setAutoStartSnapshots] = useState(loadAutoStartEventSnapshots)
  const [stepwiseLabelingPopup, setStepwiseLabelingPopup] = useState(loadStepwiseLabelingPopupEnabled)
  const [roundTrips, setRoundTrips] = useState<import('./services/api').RoundTrip[]>([])
  const closedTradePnl = roundTrips.reduce((sum, rt) => sum + rt.pnl, 0)
  // Signed % of session capital from CLOSED trades only — never running/unrealized P&L.
  const closedPnlPct = sim.sessionCapital > 0 ? (closedTradePnl / sim.sessionCapital) * 100 : 0
  const closedLossPct = closedPnlPct < 0 ? Math.abs(closedPnlPct) : 0
  const guardRailAlertActive = Boolean(guardRailSettings?.banHalfwayAlertEnabled) && closedLossPct >= 0.5 * (guardRailSettings?.banCapitalPct ?? Infinity)
  const highTierDisabled = Boolean(guardRailSettings?.banEnabled) && closedPnlPct <= (guardRailSettings?.highTierPnlThresholdPct ?? -Infinity)
  const [tradeLabels, setTradeLabels] = useState<import('./services/api').TradeLabel[]>([])

  // ── Context menu state ─────────────────────────────────────────────────────
  const [contextMenu, setContextMenu] = useState<DayChartMenuContext | null>(null)

  // ── Trade Analysis modal ────────────────────────────────────────────────────
  const [swingAnalysisPortfolio,setSwingAnalysisPortfolio]=useState<string|undefined>()
  const [showAnalysis, setShowAnalysis] = useState(false)
  // Browse is where a visit starts unless a session was running when the page was last used (decided for certain by the restore below).
  const [showBrowse, setShowBrowse] = useState(() => {
    try { return !JSON.parse(localStorage.getItem(`tradematangi_workspace_${authUser.userId}`) ?? '{}')?.sessionId } catch { return true }
  })
  // Games overlay (opened from the header). Opening Analysis closes it; opening Browse closes it.
  const [showGames, setShowGames] = useState(false)
  useEffect(() => { if (showAnalysis) setShowGames(false) }, [showAnalysis])
  // Starting or attaching a session always leaves Browse for the trading screen.
  useEffect(() => { if (sim.sessionState !== 'idle' && sim.sessionState !== 'ended') setShowBrowse(false) }, [sim.sessionState])

  // ── Pattern Library page ─────────────────────────────────────────────────────
  const [showPatternLibrary, setShowPatternLibrary] = useState(false)
  // Strategy Practice: the run whose review the Pattern Library's Practice tab should open (set by the Review button after Stop).
  const [practiceReviewId, setPracticeReviewId] = useState<string | null>(null)
  // The Playbook's Drill this: opens the Pattern Library on the Practice tab with that strategy chosen.
  const [practiceDrill, setPracticeDrill] = useState<{ category: string; strategy: string } | null>(null)
  const [showChartStructures, setShowChartStructures] = useState(false)
  // The Playbook (Phase 28): the researched strategies, a full page like the Pattern Library.
  const [showPlaybook, setShowPlaybook] = useState(false)
  const [sessionControlsVisible, setSessionControlsVisible] = useState(true)
  const [addingSession, setAddingSession] = useState(false)
  const [addSessionSymbol, setAddSessionSymbol] = useState('NIFTY')
  const [addSessionDate, setAddSessionDate] = useState('2026-05-06')
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(false)
  // Stepwise trade labeling: compute completed round-trips at bar boundary.
  // Stepwise popup state (kept for backward compat — only populated when
  // stepwise mode is on AND the user's setting is 'popup'; otherwise the
  // PendingLabelPanel in TradePanel handles capture).
  const [stepwiseLabels, setStepwiseLabels] = useState<{ right: string; session_id: string; round_trip_index: number }[] | null>(null)

  // ── Trade labeling mode per session type ────────────────────────────────────
  const [labelModeByType, setLabelModeByType] = useState(loadLabelingModeByType)
  const currentLabelMode = useCallback((sessionType: string): 'popup' | 'button' | 'off' => {
    if (sessionType === 'stepwise') return labelModeByType.stepwise
    if (sessionType === 'paper') return labelModeByType.paper
    if (sessionType === 'real') return labelModeByType.real
    return labelModeByType.sim
  }, [labelModeByType])

  // ── Price-pick state ────────────────────────────────────────────────────────
  const [pricePickOrderId, setPricePickOrderId] = useState<string | null>(null)
  const [injectedEditPrice, setInjectedEditPrice] = useState<{ orderId: string; price: number } | null>(null)
  const [tpPickActive, setTpPickActive] = useState(false)
  const [injectedTpPrice, setInjectedTpPrice] = useState<number | null>(null)
  const [utpPickActive, setUtpPickActive] = useState(false)
  const [injectedUtpPrice, setInjectedUtpPrice] = useState<number | null>(null)
  const [lpPickActive, setLpPickActive] = useState(false)
  const [injectedLpPrice, setInjectedLpPrice] = useState<number | null>(null)
  const [missingSlPick, setMissingSlPick] = useState<{ sessionId: string; paneId: number; right?: string; strike?: number; expiry?: string; quantity: number; requestId: string } | null>(null)
  const [pricePickOrigin, setPricePickOrigin] = useState<{sessionId: string; type: string; right?: string | null; strike?: number | null; expiry?: string | null} | null>(null)
  const cancelPricePick = useCallback(() => {
    setMissingSlPick(null); setContextMenuOrderPick(null); setContextMenuEntryTicket(null)
    setPricePickOrderId(null); setTpPickActive(false); setUtpPickActive(false); setLpPickActive(false); setPricePickOrigin(null)
  }, [])
  const missingSlSubmitting = useRef(false)
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') cancelPricePick() }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [])
  const [contextMenuOrderPick, setContextMenuOrderPick] = useState<{
    sessionId: string; paneId?: number; side: 'BUY' | 'SELL'; orderType: 'TARGET' | 'LIMIT' | 'TARGET_PERCENT'; targetProfitPct?: number; slPrice: number;
    quantity: number | null; fundsRatioPct?: number; riskRatioPct?: number; right?: string; strike?: number; expiry?: string;
  } | null>(null)
  const [contextMenuEntryTicket, setContextMenuEntryTicket] = useState<ContextMenuEntryTicket | null>(null)
  useEffect(() => {cancelPricePick();setContextMenu(null)}, [sim.sessionId, sim.sessionState, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry])
  const contextMenuOrderSubmitting = useRef(false)
  const contextMenuEntryTicketRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!contextMenuEntryTicket) return
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!contextMenuEntryTicketRef.current?.contains(event.target as Node)) setContextMenuEntryTicket(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenuEntryTicket(null) }
    document.addEventListener('mousedown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => { document.removeEventListener('mousedown', closeOnOutsideClick); document.removeEventListener('keydown', closeOnEscape) }
  }, [contextMenuEntryTicket])

  useEffect(() => {
    if (!localStorage.getItem('user')) {
      localStorage.setItem('user', JSON.stringify(FIXED_USER))
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let checking = false
    let failureReported = false
    let retry: ReturnType<typeof setTimeout> | null = null
    setIsRealTradingUser(false)
    const refresh = async () => {
      if (disposed || checking) return
      checking = true
      if (retry) clearTimeout(retry)
      retry = null
      try {
        const result = await api.checkRealTradingAccess()
        if (!disposed) {
          setIsRealTradingUser(result.has_access)
          failureReported = false
        }
      } catch (error) {
        if (!disposed) {
          if (!failureReported) console.warn('Could not refresh real trading access; will retry.', error)
          failureReported = true
          retry = setTimeout(() => { void refresh() }, 5000)
        }
      } finally {
        checking = false
      }
    }
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    void refresh()
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      disposed = true
      if (retry) clearTimeout(retry)
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [authUser.userId])

  // Auto-show session controls when session ends/stops
  useEffect(() => {
    if (sim.sessionState === 'idle' || sim.sessionState === 'ended') {
      setSessionControlsVisible(true)
      setStepwiseLabels(null)
    }
  }, [sim.sessionState])

  // Reset RT tracking when a different session becomes active (all session types). Pausing and resuming the same
  // session must NOT reset it: that wiped pending labels and restarted round-trip numbering at 0, so later trades
  // overwrote earlier labels.
  const labelTrackedSession = useRef<string | null>(null)
  useEffect(() => {
    if (!shouldResetLabelTracking(labelTrackedSession.current, sim.sessionId)) return
    labelTrackedSession.current = sim.sessionId
    sim.resetLabelTracking()
    setStepwiseLabels(null)
  }, [sim.sessionId, sim.resetLabelTracking])

  // RT open/close detection is now handled inline in buy/sell/addTradeFromSSE
  // (addTradeAndDetectLabels) — no effect needed here.

  // Stepwise-popup path: only fire when stepwise AND mode is 'popup'.
  useEffect(() => {
    if (!sim.stepwise || !sim.barPaused) return
    if (!sim.sessionId) return
    if (currentLabelMode('stepwise') !== 'popup') return
    const justCompleted = sim.pendingExitLabels
    if (!justCompleted || justCompleted.length === 0) return
    setStepwiseLabels(justCompleted.map(p => ({
      right: p.right ?? '',
      session_id: sim.sessionId!,
      round_trip_index: p.round_trip_index,
    })))
  }, [sim.barPaused, sim.stepwise, sim.sessionId, sim.pendingExitLabels, currentLabelMode])

  // ── Wrapped nextBar: show popup instead of advancing ───────────────────────
  const wrappedNextBar = useCallback(async () => {
    if (stepwiseLabels) return // popup already showing
    await sim.nextBar()
  }, [sim.nextBar, stepwiseLabels])

  // ── In-session trade labeling handlers ─────────────────────────────────────
  const handleSaveEntry = useCallback(async (
    rtIndex: number,
    right: string | null,
    fields: { expected_category: string; expected_strategy: string; entry_tag: string },
  ) => {
    if (!sim.sessionId) return
    await api.saveLabels([{
      session_id: sim.sessionId,
      round_trip_index: rtIndex,
      expected_category: fields.expected_category,
      expected_strategy: fields.expected_strategy,
      actual_category: '',
      actual_strategy: '',
      entry_tag: fields.entry_tag,
      exit_tag: 'AS_PER_PATTERN',
    }])
    sim.recordSavedEntry(sim.sessionId, rtIndex, right, {
      expected_category: fields.expected_category,
      expected_strategy: fields.expected_strategy,
    })
  }, [sim.sessionId, sim.recordSavedEntry])

  const handleSaveExit = useCallback(async (
    rtIndex: number,
    right: string | null,
    fields: { actual_category: string; actual_strategy: string; exit_tag: string; expected_category?: string; expected_strategy?: string; entry_tag?: string },
  ) => {
    if (!sim.sessionId) return
    // Fetch existing label for this RT so we preserve expected_* and entry_tag
    // values that were saved during entry — the backend upsert overwrites all
    // fields, so we must re-send them.
    let existingExpected: { expected_category: string; expected_strategy: string; entry_tag: string } = {
      expected_category: '', expected_strategy: '', entry_tag: 'AS_PER_PATTERN',
    }
    try {
      const labels = await api.getLabels(sim.sessionId)
      const existing = labels.find(
        (l: { round_trip_index: number }) => l.round_trip_index === rtIndex,
      )
      if (existing) {
        existingExpected = {
          expected_category: existing.expected_category ?? '',
          expected_strategy: existing.expected_strategy ?? '',
          entry_tag: existing.entry_tag ?? 'AS_PER_PATTERN',
        }
      }
    } catch { /* ignore — proceed with empty defaults */ }

    const expectedCategory = fields.expected_category ?? existingExpected.expected_category
    const expectedStrategy = fields.expected_strategy ?? existingExpected.expected_strategy
    await api.saveLabels([{
      session_id: sim.sessionId,
      round_trip_index: rtIndex,
      // An Expected entered in the exit popup (Phase 28 Sprint 17) replaces the blank one saved at entry.
      expected_category: expectedCategory,
      expected_strategy: expectedStrategy,
      actual_category: fields.actual_category,
      actual_strategy: fields.actual_strategy,
      entry_tag: fields.entry_tag ?? existingExpected.entry_tag,
      exit_tag: fields.exit_tag,
    }])
    // The pending exit row goes only when the Expected pattern is there too; with just the Actual it stays until the Expected is entered.
    sim.recordSavedExit(sim.sessionId, rtIndex, right, Boolean(expectedCategory || expectedStrategy))
  }, [sim.sessionId, sim.recordSavedExit])

  // ── Pane state ──────────────────────────────────────────────────────────────
  const [panes, setPanes] = useState<PaneConfig[]>(DEFAULT_EQUITY_PANES)
  const [openOptionContracts, setOpenOptionContracts] = useState<OpenOptionContract[]>([])

  // ── Per-user chart/alert preferences: target P&L lines, candle sound, MAX SIZE alert ──
  const tradingDisplay = useTradingDisplaySettings()
  const configuredPnlDisplay = tradingDisplay.pnl
  const candleAlertClock = useMemo<CandleAlertClock>(() => {
    if (!sim.sessionId || (sim.sessionState !== 'running' && sim.sessionState !== 'paused')) return { kind: 'off' }
    if (sim.sessionType === 'sim') return { kind: 'market', time: sim.latestEquityTick?.time }
    if (sim.sessionType === 'paper' || sim.sessionType === 'real') return sim.sessionState === 'running' ? { kind: 'wall' } : { kind: 'off' }
    return { kind: 'off' } // Stepwise has no continuous clock.
  }, [sim.sessionId, sim.sessionState, sim.sessionType, sim.latestEquityTick?.time])
  useCandleAlert(candleAlertClock, tradingDisplay.candleAlert, sim.sessionId)
  const maxSizePositions = useMemo<SizedPosition[]>(() => {
    const sized = (p: { side: 'LONG' | 'SHORT' | 'FLAT'; quantity: number; avg_entry_price: number }, isOption: boolean): SizedPosition =>
      ({ side: p.side, quantity: p.quantity, avg_entry_price: p.avg_entry_price, isOption })
    if (sim.sessionInstrumentType !== 'options') return [sized(sim.position, false)]
    if (sim.sessionType === 'real') return sim.contractPositions.filter(p => p.right).map(p => sized(p, true))
    if (sim.sessionType === 'paper') return openOptionContracts.map(c => sized(c.position, true))
    return [sized(sim.positionCE, true), sized(sim.positionPE, true)]
  }, [sim.sessionInstrumentType, sim.sessionType, sim.position, sim.positionCE, sim.positionPE, sim.contractPositions, openOptionContracts])
  const maxSizeAlert = sim.sessionState === 'running' && maxSizeAlertActive(tradingDisplay.maxSize, maxSizePositions, sim.sessionCapital, sim.sessionInstrumentType)
  const baseHeaderAlert = headerAlertColor({ redAlert: guardRailAlertActive, banActive: guardrailPopup?.type === 'BAN', maxSizeAlert })
  const [layoutPreset, setLayoutPreset] = useState<LayoutPreset>(2)
  const [activePaneId, setActivePaneId] = useState<number | null>(1)
  useEffect(() => {
    const exists = (value: {paneId?:number;right?:string|null;strike?:number|null;expiry?:string|null}) => panes.some(p => p.id === value.paneId && matchesChartContract(value,p))
    if (contextMenuEntryTicket && !exists(contextMenuEntryTicket)) setContextMenuEntryTicket(null)
    if (contextMenuOrderPick && !exists(contextMenuOrderPick)) setContextMenuOrderPick(null)
    if (missingSlPick && !exists(missingSlPick)) setMissingSlPick(null)
  }, [panes, contextMenuEntryTicket, contextMenuOrderPick, missingSlPick])

  useEffect(() => { setMissingSlPick(null);setContextMenuOrderPick(null);setContextMenuEntryTicket(null) }, [sim.sessionId, activePaneId, panes])
  const [maximizedPaneId, setMaximizedPaneId] = useState<number | null>(null)
  useEffect(startPerformanceDiagnostics, [])
  const [paneCandles, setPaneCandles] = useState<Record<number, IndicatorCandle[]>>({})
  const [indicatorCandleCache, setIndicatorCandleCache] = useState<Record<string, IndicatorCandle[]>>({})
  const indicatorRequestsRef = useRef(new IndicatorHistoryRequests())
  const [paneRatioIndicators, setPaneRatioIndicators] = useState<Record<number, RocComparisonKey[]>>({})
  const historyContext = `${sim.sessionId}|${sim.symbol}|${sim.date}|${sim.sessionType}|${historicalDays}`
  const handleRatioIndicatorsChange = useCallback((paneId: number, keys: RocComparisonKey[]) => {
    setPaneRatioIndicators(prev => {
      if ((prev[paneId] ?? []).join('|') === keys.join('|')) return prev
      return { ...prev, [paneId]: keys }
    })
  }, [])
  const draftWorkspaceRef = useRef<DraftWorkspace | null>(null)

  // ── Options mode state ──────────────────────────────────────────────────────
  const [instrumentType, setInstrumentType] = useState<'equity' | 'options'>('equity')
  const [optionsReady, setOptionsReady] = useState<OptionsReadyConfig | null>(null)
  // Add-pane UI state
  const [addPaneType, setAddPaneType] = useState<'equity' | 'CE' | 'PE'>('equity')
  const [addInterval, setAddInterval] = useState(15)
  const [addOffset, setAddOffset] = useState(0)
  // Per-pane "Re-select strike": start-time rule + guards (see reselectPaneStrike)
  const strikeRuleRef = useRef<StrikeRule | null>(null)
  const skipWorkspaceResetKeyRef = useRef<string | null>(null)
  const [reselectConfirm, setReselectConfirm] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null)

  const resetWorkspaceToIdle = useCallback(() => {
    setShowPatternLibrary(false)
    setShowChartStructures(false)
    setShowPlaybook(false)
    setShowAnalysis(false)
    setSessionControlsVisible(true)
    setLayoutPreset(2)
    setActivePaneId(1)
    setMaximizedPaneId(null)
    setInstrumentType('equity')
    setOptionsReady(null)
    setPanes(DEFAULT_EQUITY_PANES)
  }, [])

  useEffect(() => {
    let cancelled = false
    const restore = async () => {
      workspaceRestoredRef.current = false
      setWorkspaceRestoreError(null)
      let failed = false
      try {
        const raw = localStorage.getItem(workspaceStorageKey)
        let saved: WorkspaceSnapshot = {}
        try {
          const parsed: unknown = raw ? JSON.parse(raw) : {}
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid workspace')
          saved = parsed as WorkspaceSnapshot
        }
        catch { localStorage.removeItem(workspaceStorageKey) }

        let attached = false
        let attachedSession = await sim.restoreActiveGroup()
        if (attachedSession) {
          attached = true
        } else if (saved.sessionId) {
          try { attachedSession = await sim.attachToActiveSession(saved.sessionId) }
          catch (error) { if (!(error instanceof ApiError) || ![404, 410].includes(error.status)) throw error }
          attached = !!attachedSession
        }

        if (!attached) {
          resetWorkspaceToIdle()
          localStorage.removeItem(workspaceStorageKey)
          // No session is running: open on Browse. (With a live session the screen stays on Trading, as before.)
          if (!cancelled) setShowBrowse(true)
          return
        }

        if (cancelled) return
        setShowBrowse(false) // a session is running: Trading, never hidden behind Browse
        if (saved.view === 'patterns') setShowPatternLibrary(true)
        if (saved.view === 'structures') setShowChartStructures(true)
        if (saved.view === 'playbook') setShowPlaybook(true)
        if (saved.analysisOpen || saved.view === 'analysis') setShowAnalysis(true)
        if (typeof saved.sessionControlsVisible === 'boolean') {
          setSessionControlsVisible(saved.sessionControlsVisible)
        }
        // Paper option panes are restored per session below, after the actual
        // attached session and its open contracts are known.
        const paperOptions = attachedSession?.session_type === 'paper' && attachedSession.instrument_type === 'options'
        if (!paperOptions && isLayoutPreset(saved.layoutPreset)) setLayoutPreset(saved.layoutPreset)
        if (!paperOptions && (typeof saved.activePaneId === 'number' || saved.activePaneId === null)) setActivePaneId(saved.activePaneId)
        if (!paperOptions && (typeof saved.maximizedPaneId === 'number' || saved.maximizedPaneId === null)) setMaximizedPaneId(saved.maximizedPaneId)
        if (!paperOptions && (saved.instrumentType === 'equity' || saved.instrumentType === 'options')) setInstrumentType(saved.instrumentType)
        if (!paperOptions && saved.optionsReady !== undefined) setOptionsReady(saved.optionsReady)
        if (!paperOptions && Array.isArray(saved.panes) && saved.panes.length > 0) {
          const restoredPanes = saved.panes.filter(p => typeof p.id === 'number' && (p.type === 'equity' || p.type === 'options'))
          if (restoredPanes.length > 0) {
            nextPaneId = Math.max(nextPaneId, ...restoredPanes.map(p => p.id + 1))
            setPanes(restoredPanes)
          }
        }
      } catch (error) {
        failed = true
        if (!cancelled) setShowBrowse(false)
        if (!cancelled) setWorkspaceRestoreError(`Session restoration needs attention: ${String(error)}`)
      } finally {
        if (!cancelled && !failed) workspaceRestoredRef.current = true
      }
    }
    restore()
    return () => { cancelled = true }
  }, [workspaceStorageKey, resetWorkspaceToIdle, workspaceRestoreAttempt]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!workspaceRestoredRef.current) return
    if (addingSession) return
    if (sim.sessionId && sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options' && workspaceReadySessionRef.current !== sim.sessionId) return
    const view: WorkspaceView = showPatternLibrary
      ? 'patterns'
      : showChartStructures
        ? 'structures'
        : showPlaybook
          ? 'playbook'
          : showAnalysis
          ? 'analysis'
          : 'trading'
    const snapshot: WorkspaceSnapshot = {
      view,
      analysisOpen: showAnalysis,
      sessionId: sim.sessionId,
      sessionType: sim.sessionType,
      panes,
      layoutPreset,
      activePaneId,
      maximizedPaneId,
      instrumentType,
      optionsReady,
      sessionControlsVisible,
    }
    localStorage.setItem(workspaceStorageKey, JSON.stringify(snapshot))
    if (sim.sessionId && sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options' && workspaceReadySessionRef.current === sim.sessionId) {
      localStorage.setItem(`${workspaceStorageKey}:paper:${sim.sessionId}`, JSON.stringify(snapshot))
    }
  }, [
    workspaceStorageKey, showPatternLibrary, showChartStructures, showPlaybook, showAnalysis,
    sim.sessionId, sim.sessionType, sim.sessionInstrumentType, panes, layoutPreset, activePaneId, maximizedPaneId,
    instrumentType, optionsReady, sessionControlsVisible, addingSession,
  ])

  useEffect(() => {
    if (!sim.sessionId || sim.sessionType !== 'paper' || sim.sessionInstrumentType !== 'options') {
      workspaceReadySessionRef.current = null
      setOpenOptionContracts([])
      return
    }
    const sessionId = sim.sessionId
    workspaceReadySessionRef.current = null
    let cancelled = false
    const restore = async () => {
      let positions: OpenOptionContract[]
      try {
        positions = await api.getOpenOptionContracts(sessionId)
      } catch (error) {
        if (!cancelled) setBrokerError(`Could not restore open option positions: ${String(error)}`)
        return
      }
      if (cancelled) return
      setOpenOptionContracts(positions)
      let saved: WorkspaceSnapshot | null = null
      try {
        const raw = localStorage.getItem(`${workspaceStorageKey}:paper:${sessionId}`)
        if (raw) saved = JSON.parse(raw) as WorkspaceSnapshot
        else {
          const legacy = localStorage.getItem(workspaceStorageKey)
          const candidate = legacy ? JSON.parse(legacy) as WorkspaceSnapshot : null
          if (candidate?.sessionId === sessionId) saved = candidate
        }
      } catch { /* use backend contracts */ }
      const expiry = sim.sessionExpiry
      const ceStrike = sim.sessionStrikeCE
      const peStrike = sim.sessionStrikePE
      const defaults: PaneConfig[] = [{ id: 1, type: 'equity', intervalMinutes: 3 }]
      if (expiry && ceStrike != null) defaults.push(makeOptionsPane('CE', ceStrike, expiry))
      if (expiry && peStrike != null) defaults.push(makeOptionsPane('PE', peStrike, expiry))
      const base = Array.isArray(saved?.panes)
        ? saved.panes.filter(p => typeof p.id === 'number' && (p.type === 'equity' || p.type === 'options'))
        : defaults
      const { panes: restored, chosen } = selectPaperResumePanes(
        base, positions, { CE: ceStrike, PE: peStrike, expiry },
        (right, strike, contractExpiry) => makeOptionsPane(right, strike, contractExpiry),
      )
      if (cancelled) return
      nextPaneId = Math.max(nextPaneId, ...restored.map(p => p.id + 1))
      setPanes(restored)
      setInstrumentType('options')
      const savedLayout = isLayoutPreset(saved?.layoutPreset) ? saved.layoutPreset : 3
      const layoutCapacity = savedLayout >= 5 ? 5 : savedLayout
      setLayoutPreset(layoutCapacity >= restored.length ? savedLayout : Math.min(5, restored.length) as LayoutPreset)
      setActivePaneId(restored.some(p => p.id === saved?.activePaneId) ? saved!.activePaneId! : null)
      setMaximizedPaneId(restored.some(p => p.id === saved?.maximizedPaneId) ? saved!.maximizedPaneId! : null)
      if (expiry && ceStrike != null && peStrike != null) {
        setOptionsReady({ strike: sim.sessionStrike ?? ceStrike, ceStrike: chosen.CE?.strike ?? ceStrike,
          peStrike: chosen.PE?.strike ?? peStrike, expiry, atmStrike: sim.sessionStrike ?? ceStrike, underlyingPrice: 0 })
      }
      for (const right of ['CE', 'PE'] as const) {
        const target = chosen[right]
        const current = right === 'CE' ? ceStrike : peStrike
        if (target && target.strike != null && target.strike !== current) {
          try {
            await api.updatePaneStrike(sessionId, right, target.strike)
            if (!cancelled) sim.updateSessionStrike(right, target.strike)
          } catch (error) {
            if (!cancelled) setBrokerError(paneStrikeErrorMessage(error, right, 'restore'))
          }
        }
      }
      if (!cancelled) {
        workspaceReadySessionRef.current = sessionId
        setPanes(current => [...current])
      }
    }
    void restore()
    return () => { cancelled = true }
  }, [sim.sessionId, sim.sessionType, sim.sessionInstrumentType, workspaceStorageKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sim.sessionId || sim.sessionType !== 'paper' || sim.sessionInstrumentType !== 'options' || sim.trades.length === 0) return
    let cancelled = false
    void api.getOpenOptionContracts(sim.sessionId).then(positions => {
      if (!cancelled) setOpenOptionContracts(positions)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [sim.sessionId, sim.sessionType, sim.sessionInstrumentType, sim.trades.length])

  useEffect(() => {
    localStorage.setItem(chartRangeStorageKey, JSON.stringify(chartRanges))
  }, [chartRangeStorageKey, chartRanges])

  useEffect(() => {
    setPaneCandles({})
    setIndicatorCandleCache({})
    indicatorRequestsRef.current.clear()
  }, [sim.sessionId, sim.symbol, sim.date, sim.sessionType, historicalDays])

  // ── Chart container height ──────────────────────────────────────────────────
  const mainContentRef = useRef<HTMLDivElement>(null)
  const [columnHeight, setColumnHeight] = useState(window.innerHeight - 160)
  const measureChartArea = useCallback(() => {
    const h = mainContentRef.current?.getBoundingClientRect().height
    if (h && h > 0) setColumnHeight(Math.max(160, h - 8))
  }, [])

  useEffect(() => {
    let frame: number | undefined
    const obs = new ResizeObserver(entries => {
      const h = entries[0]?.contentRect.height
      if (!h || h <= 0) return
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = undefined
        const next = Math.max(160, Math.floor(h - 8))
        setColumnHeight(previous => previous === next ? previous : next)
      })
    })
    if (mainContentRef.current) obs.observe(mainContentRef.current)
    return () => { obs.disconnect(); if (frame !== undefined) cancelAnimationFrame(frame) }
  }, [])

  useEffect(() => {
    if (!showPatternLibrary && !showChartStructures && !showPlaybook) {
      measureChartArea()
      const raf = requestAnimationFrame(measureChartArea)
      return () => cancelAnimationFrame(raf)
    }
  }, [showPatternLibrary, showChartStructures, showPlaybook, measureChartArea])

  // ── Options ready: switch to 3-pane options default ─────────────────────────
  const handleOptionsReady = useCallback((cfg: OptionsReadyConfig | null) => {
    setOptionsReady(cfg)
    strikeRuleRef.current = cfg?.strikeRule ?? null
    if (cfg) {
      setInstrumentType('options')
      setLayoutPreset(3)
      setPanes([
        { id: 1, type: 'equity', intervalMinutes: 3 },
        makeOptionsPane('CE', cfg.ceStrike, cfg.expiry),
        makeOptionsPane('PE', cfg.peStrike, cfg.expiry),
      ])
      setActivePaneId(null)  // user must click a CE/PE pane to trade
    } else {
      setInstrumentType('equity')
      setLayoutPreset(2)
      setPanes(DEFAULT_EQUITY_PANES)
      setActivePaneId(1)
    }
  }, [])

  const applyWorkspaceForSessionConfig = useCallback((cfg: {
    instrument_type?: 'equity' | 'options'
    strike?: number | null
    expiry?: string | null
    strike_ce?: number | null
    strike_pe?: number | null
  }) => {
    if (cfg.instrument_type === 'options' && cfg.expiry && cfg.strike_ce != null && cfg.strike_pe != null) {
      setOptionsReady({
        strike: cfg.strike ?? cfg.strike_ce,
        ceStrike: cfg.strike_ce,
        peStrike: cfg.strike_pe,
        expiry: cfg.expiry,
        atmStrike: cfg.strike ?? cfg.strike_ce,
        underlyingPrice: 0,
      })
      setInstrumentType('options')
      setLayoutPreset(3)
      setPanes([
        { id: 1, type: 'equity', intervalMinutes: 3 },
        makeOptionsPane('CE', cfg.strike_ce, cfg.expiry),
        makeOptionsPane('PE', cfg.strike_pe, cfg.expiry),
      ])
      setActivePaneId(null)
      return
    }
    setOptionsReady(null)
    setInstrumentType('equity')
    setLayoutPreset(2)
    setPanes(DEFAULT_EQUITY_PANES)
    setActivePaneId(1)
  }, [])

  useEffect(() => {
    if (!sim.sessionId || addingSession) return
    if (sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options') return
    // A per-pane Re-select already updated just that pane; don't rebuild the whole layout.
    if (skipWorkspaceResetKeyRef.current === `${sim.sessionStrikeCE}:${sim.sessionStrikePE}`) {
      skipWorkspaceResetKeyRef.current = null
      return
    }
    applyWorkspaceForSessionConfig({
      instrument_type: sim.sessionInstrumentType,
      strike: sim.sessionStrike,
      expiry: sim.sessionExpiry,
      strike_ce: sim.sessionStrikeCE,
      strike_pe: sim.sessionStrikePE,
    })
  }, [
    sim.sessionId,
    sim.sessionInstrumentType,
    sim.sessionStrike,
    sim.sessionExpiry,
    sim.sessionStrikeCE,
    sim.sessionStrikePE,
    sim.sessionType,
    addingSession,
    applyWorkspaceForSessionConfig,
  ])

  const beginAddSession = useCallback(() => {
    draftWorkspaceRef.current = {
      panes,
      layoutPreset,
      activePaneId,
      maximizedPaneId,
      instrumentType,
      optionsReady,
    }
    setAddSessionSymbol(sim.symbol)
    setAddSessionDate(sim.group?.date ?? sim.date)
    setPanes(DEFAULT_EQUITY_PANES.map(p => ({ ...p })))
    setLayoutPreset(2)
    setActivePaneId(1)
    setMaximizedPaneId(null)
    setInstrumentType('equity')
    setOptionsReady(null)
    setPaneCandles({})
    setAddingSession(true)
    setSessionControlsVisible(true)
  }, [activePaneId, instrumentType, layoutPreset, maximizedPaneId, optionsReady, panes, sim.date, sim.group?.date, sim.symbol])

  const cancelAddSession = useCallback(() => {
    const draft = draftWorkspaceRef.current
    if (draft) {
      setPanes(draft.panes)
      setLayoutPreset(draft.layoutPreset)
      setActivePaneId(draft.activePaneId)
      setMaximizedPaneId(draft.maximizedPaneId)
      setInstrumentType(draft.instrumentType)
      setOptionsReady(draft.optionsReady)
    }
    draftWorkspaceRef.current = null
    setPaneCandles({})
    setAddingSession(false)
  }, [])

  // ── Layout preset change ────────────────────────────────────────────────────
  const handleLayoutChange = useCallback((preset: LayoutPreset) => {
    setLayoutPreset(preset)
    setPanes(p => defaultPanesForLayout(preset, p))
  }, [])

  // ── Add pane ────────────────────────────────────────────────────────────────
  // Helper: get the current reference time string (HH:MM:SS in IST) for threshold
  // strike queries during mid-session pane adds
  const currentTimeForStrikeQuery = () => {
    // Use the simulation clock when available (sim/stepwise), otherwise
    // real wall-clock time (paper/real).  The sim tick timestamps are
    // IST-as-UTC Unix seconds — convert back to HH:MM:SS IST.
    const tickTs = sim.latestEquityTick?.time
    if (tickTs && sim.sessionState === 'running') {
      const h = Math.floor((tickTs % 86400) / 3600)
      const m = Math.floor((tickTs % 3600) / 60)
      const s = tickTs % 60
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    }
    const now = new Date()
    const istMins = (now.getUTCHours() * 60 + now.getUTCMinutes() + 5 * 60 + 30) % (24 * 60)
    return `${String(Math.floor(istMins / 60)).padStart(2, '0')}:${String(istMins % 60).padStart(2, '0')}:00`
  }

  const addPane = useCallback(async () => {
    // Allow adding CE/PE panes when optionsReady is set OR when a running options session provides the expiry
    const effectiveExpiry = optionsReady?.expiry ?? sim.sessionExpiry
    const isOptionsAdd = (instrumentType === 'options' || sim.sessionInstrumentType === 'options')
                         && addPaneType !== 'equity'
                         && !!effectiveExpiry
    if (isOptionsAdd && effectiveExpiry) {
      const interval = { NIFTY: 50, BSESEN: 100, RELIND: 5, TATMOT: 5, TATPOW: 5 }[sim.symbol] ?? 50
      const basePrice = sim.currentPrice > 0 ? sim.currentPrice : (optionsReady?.underlyingPrice ?? 0)
      const currentAtm = Math.round(basePrice / interval) * interval

      // Check if threshold mode is active (indices only)
      const strikeMode = localStorage.getItem('maxPriceMode') ?? 'otm'
      const isIndex = sim.symbol === 'NIFTY' || sim.symbol === 'BSESEN'
      let strike: number

      if (isIndex && strikeMode === 'threshold') {
        const thresholdCE = parseFloat(localStorage.getItem('maxPriceThresholdCE') ?? '50')
        const thresholdPE = parseFloat(localStorage.getItem('maxPriceThresholdPE') ?? '50')
        const threshold = addPaneType === 'CE' ? thresholdCE : thresholdPE
        const refTime = currentTimeForStrikeQuery()
        try {
          const res = await api.findStrikeByPrice(
            sim.symbol, sim.date, effectiveExpiry, addPaneType as 'CE' | 'PE', threshold, refTime, sim.sessionType === 'paper' || sim.sessionType === 'real' ? 'live' : 'replay')
          strike = res.strike
        } catch {
          // fallback to OTM offset if API fails
          const directedOffset = addPaneType === 'PE' ? -addOffset : addOffset
          strike = currentAtm + directedOffset * interval
        }
      } else {
        const directedOffset = addPaneType === 'PE' ? -addOffset : addOffset
        strike = currentAtm + directedOffset * interval
      }

      const right = addPaneType as 'CE' | 'PE'
      const liveFromTs = sim.latestEquityTick?.time ?? undefined
      const activeInterval = panes.find(p => p.id === activePaneId)?.intervalMinutes ?? addInterval
      const newPane = { ...makeOptionsPane(right, strike, effectiveExpiry, activeInterval), liveFromTs }
      setPanes(p => [...p, newPane])

      if (sim.sessionId && (sim.sessionState === 'running' || sim.sessionState === 'paused')) {
        api.updatePaneStrike(sim.sessionId, right, strike)
          .then(() => {
            sim.updateSessionStrike(right, strike)
            // Increment pane's reloadKey now that the backend has cached the data,
            // so the Chart re-fetches historical candles for the new strike.
            setPanes(p => p.map(x => x.id === newPane.id ? { ...x, reloadKey: (x.reloadKey ?? 0) + 1 } : x))
          })
          .catch((err: unknown) => {
            console.error('Failed to update streaming strike:', err)
            // The session kept its previous strike, so a pane for the new contract would show no live ticks.
            setPanes(p => p.filter(x => x.id !== newPane.id))
            setBrokerError(paneStrikeErrorMessage(err, right, 'add'))
          })
      }
    } else {
      setPanes(p => [...p, makeEquityPane(addInterval)])
    }
  }, [instrumentType, addPaneType, addInterval, addOffset, optionsReady, sim.symbol,
      sim.currentPrice, sim.latestEquityTick, sim.sessionId, sim.sessionState,
      sim.sessionInstrumentType, sim.sessionExpiry, sim.updateSessionStrike, panes, activePaneId])

  const reselectPaneStrike = useCallback(async (paneId: number): Promise<string | void> => {
    const pane = panes.find(p => p.id === paneId)
    const sessionId = sim.sessionId
    if (!pane || pane.type !== 'options' || !pane.right || !sessionId) return
    if (sim.sessionState !== 'running' && sim.sessionState !== 'paused') throw new Error('Session is not running')
    const right = pane.right as 'CE' | 'PE'
    if (sim.sessionType === 'real') {
      const ok = await new Promise<boolean>(resolve => setReselectConfirm({
        message: `Switch the ${right} chart to a newly selected strike? Live ${right} prices will follow the new strike.`,
        resolve,
      }))
      if (!ok) return
    }
    const parse = (v: string | null) => { const n = v == null ? NaN : parseFloat(v); return Number.isFinite(n) ? n : null }
    const body = buildReselectBody(right, strikeRuleRef.current, {
      storedMode: localStorage.getItem('maxPriceMode'),
      storedThresholdCE: parse(localStorage.getItem('maxPriceThresholdCE')),
      storedThresholdPE: parse(localStorage.getItem('maxPriceThresholdPE')),
      offset: addOffset,
      isIndex: sim.symbol === 'NIFTY' || sim.symbol === 'BSESEN',
    })
    const res = await api.reselectStrike(sessionId, body)
    const outcome = reselectOutcome(res, right, { ce: sim.sessionStrikeCE, pe: sim.sessionStrikePE },
      sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options')
    if (outcome.notice) return outcome.notice
    if (outcome.skipKey) skipWorkspaceResetKeyRef.current = outcome.skipKey
    sim.updateSessionStrike(right, res.strike)
    const liveFromTs = sim.latestEquityTick?.time ?? undefined
    // The Chart is keyed by strike, so it remounts and loads the new contract's history.
    setPanes(prev => prev.map(p => p.id === paneId
      ? { ...p, strike: res.strike, liveFromTs, reloadKey: (p.reloadKey ?? 0) + 1 }
      : p))
    setOptionsReady(o => o ? { ...o, ceStrike: outcome.ce ?? o.ceStrike, peStrike: outcome.pe ?? o.peStrike } : o)
  }, [panes, sim.sessionId, sim.sessionState, sim.sessionType, sim.sessionInstrumentType, sim.symbol,
      sim.sessionStrikeCE, sim.sessionStrikePE, sim.latestEquityTick, sim.updateSessionStrike, addOffset])

  const removePane = useCallback((id: number) => {
    setPanes(p => {
      const next = p.filter(x => x.id !== id)
      return next.length === 0 ? p : next  // keep at least one pane
    })
    setPaneCandles(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setActivePaneId(a => a === id ? null : a)
    setMaximizedPaneId(m => m === id ? null : m)
  }, [])

  const swapPanes = useCallback((indexA: number, indexB: number) => {
    setPanes(p => {
      if (indexA < 0 || indexA >= p.length || indexB < 0 || indexB >= p.length) return p
      if (indexA === indexB) return p
      const next = [...p]
      ;[next[indexA], next[indexB]] = [next[indexB], next[indexA]]
      return next
    })
  }, [])

  const handlePaneIntervalChange = useCallback((paneId: number, minutes: number) => {
    setPanes(prev => prev.map(p => p.id === paneId ? { ...p, intervalMinutes: minutes } : p))
  }, [])

  const indicatorCacheKey = useCallback((descriptor: IndicatorCacheDescriptor) => {
    const parts = [
      sim.sessionType === 'paper' || sim.sessionType === 'real' ? 'live' : 'replay',
      sim.symbol,
      sim.date,
      descriptor.leg,
      `${descriptor.intervalMinutes}m`,
      descriptor.strike ?? '',
      descriptor.expiry ?? '',
    ]
    return parts.join('|')
  }, [sim.symbol, sim.date, sim.sessionType])

  const descriptorForPane = useCallback((pane: PaneConfig): IndicatorCacheDescriptor => ({
    leg: pane.type === 'equity' ? 'underlying' : pane.right ?? 'underlying',
    intervalMinutes: pane.intervalMinutes,
    strike: pane.strike,
    expiry: pane.expiry,
  }), [])

  const getCachedCandles = useCallback((descriptor: IndicatorCacheDescriptor): IndicatorCandle[] | null => {
    return indicatorCandleCache[indicatorCacheKey(descriptor)] ?? null
  }, [indicatorCacheKey, indicatorCandleCache])

  const handlePaneCandlesChange = useCallback((paneId: number, candles: IndicatorCandle[]) => {
    setPaneCandles(prev => {
      const current = prev[paneId]
      const lastCurrent = current?.[current.length - 1]
      const lastNext = candles[candles.length - 1]
      if (current?.length === candles.length && lastCurrent?.time === lastNext?.time && lastCurrent?.close === lastNext?.close) {
        return prev
      }
      return { ...prev, [paneId]: candles }
    })
    const pane = panes.find(p => p.id === paneId)
    if (!pane) return
    const key = indicatorCacheKey(descriptorForPane(pane))
    setIndicatorCandleCache(prev => {
      const current = prev[key]
      const lastCurrent = current?.[current.length - 1]
      const lastNext = candles[candles.length - 1]
      if (current?.length === candles.length && lastCurrent?.time === lastNext?.time && lastCurrent?.close === lastNext?.close) {
        return prev
      }
      return { ...prev, [key]: candles }
    })
  }, [descriptorForPane, indicatorCacheKey, panes])

  const demandedIndicatorDescriptors = useMemo(() => {
    const descriptors = new Map<string, IndicatorCacheDescriptor>()
    const expiry = sim.sessionExpiry ?? optionsReady?.expiry
    for (const pane of panes) {
      const keys = paneRatioIndicators[pane.id] ?? []
      const legs = new Set<IndicatorCacheDescriptor['leg']>()
      for (const key of keys) {
        if (key !== 'ce_pe') legs.add('underlying')
        if (key !== 'underlying_pe') legs.add('CE')
        if (key !== 'underlying_ce') legs.add('PE')
      }
      for (const leg of legs) {
        const optionPane = panes.find(candidate => candidate.type === 'options' && candidate.right === leg && candidate.intervalMinutes === pane.intervalMinutes)
        const descriptor: IndicatorCacheDescriptor = {
          leg, intervalMinutes: pane.intervalMinutes,
          strike: leg === 'underlying' ? undefined : (pane.right === leg ? pane.strike : optionPane?.strike) ?? (leg === 'CE' ? sim.sessionStrikeCE : sim.sessionStrikePE) ?? undefined,
          expiry: leg === 'underlying' ? undefined : (pane.right === leg ? pane.expiry : optionPane?.expiry) ?? expiry ?? undefined,
        }
        descriptors.set(indicatorCacheKey(descriptor), descriptor)
      }
    }
    return [...descriptors.values()]
  }, [panes, paneRatioIndicators, sim.sessionExpiry, sim.sessionStrikeCE, sim.sessionStrikePE, optionsReady?.expiry, indicatorCacheKey])
  const demandedKeys = useMemo(() => new Set(demandedIndicatorDescriptors.map(indicatorCacheKey)), [demandedIndicatorDescriptors, indicatorCacheKey])
  indicatorRequestsRef.current.configure(historyContext, demandedKeys)

  useEffect(() => {
    const paneIds = new Set(panes.map(pane => pane.id))
    setPaneRatioIndicators(prev => Object.keys(prev).some(id => !paneIds.has(Number(id)))
      ? Object.fromEntries(Object.entries(prev).filter(([id]) => paneIds.has(Number(id)))) : prev)
    const retainedKeys = new Set([...demandedKeys, ...panes.map(pane => indicatorCacheKey(descriptorForPane(pane)))])
    setPaneCandles(prev => Object.keys(prev).some(id => !paneIds.has(Number(id)))
      ? Object.fromEntries(Object.entries(prev).filter(([id]) => paneIds.has(Number(id)))) : prev)
    setIndicatorCandleCache(prev => Object.keys(prev).some(key => !retainedKeys.has(key))
      ? Object.fromEntries(Object.entries(prev).filter(([key]) => retainedKeys.has(key))) : prev)
  }, [panes, demandedKeys, indicatorCacheKey, descriptorForPane])

  useEffect(() => {
    if (instrumentType !== 'options' && sim.sessionInstrumentType !== 'options') return
    const descriptors = demandedIndicatorDescriptors

    const liveTs = sim.latestEquityTick?.time ?? null
    const startTime = sim.startTime

    descriptors.forEach(descriptor => {
      const key = indicatorCacheKey(descriptor)
      const intervalSecs = descriptor.intervalMinutes * 60
      const cutoffTs = liveTs != null
        ? Math.floor(liveTs / intervalSecs) * intervalSecs
        : startTime
          ? Math.floor(new Date(`${sim.date}T${startTime.length === 5 ? startTime + ':00' : startTime}Z`).getTime() / 1000 / intervalSecs) * intervalSecs
          : null
      const cached = indicatorCandleCache[key]
      const lastCachedTime = cached?.[cached.length - 1]?.time
      if (
        cached &&
        (cached.length > 0 && (cutoffTs == null || (lastCachedTime != null && lastCachedTime >= cutoffTs - intervalSecs)))
      ) return
      if (descriptor.leg !== 'underlying' && (!descriptor.strike || !descriptor.expiry || !startTime)) return
      const request = indicatorRequestsRef.current.begin(key)
      if (!request) return
      recordPerformance('indicator-history-request')
      const { current } = request

      ;(async () => {
        try {
          if (descriptor.leg === 'underlying') {
            const cutoffTime = liveTs != null ? formatTimeFromTs(liveTs) : startTime
            const [historical, preSession] = await Promise.all([
              api.getHistorical(sim.symbol, sim.date, descriptor.intervalMinutes, historicalDays, sim.sessionType === 'paper' || sim.sessionType === 'real' ? 'live' : 'replay').catch(() => ({ candles: [] })),
              cutoffTime
                ? api.getPreSession(sim.symbol, sim.date, cutoffTime, descriptor.intervalMinutes, false, sim.sessionType === 'paper' || sim.sessionType === 'real' ? 'live' : 'replay')
                : Promise.resolve([]),
            ])
            const allCandles = [...historical.candles, ...preSession]
            const indicatorCandles = (cutoffTs != null ? allCandles.filter(c => c.time < cutoffTs) : allCandles).map(toIndicatorCandle)
            if (!current()) return
            setIndicatorCandleCache(prev => {
              const currentLast = prev[key]?.[prev[key].length - 1]?.time ?? -Infinity
              const nextLast = indicatorCandles[indicatorCandles.length - 1]?.time ?? -Infinity
              return nextLast <= currentLast ? prev : { ...prev, [key]: indicatorCandles }
            })
          } else {
            const { candles } = await api.getOptionsHistorical(
              sim.symbol,
              sim.date,
              descriptor.strike!,
              descriptor.expiry!,
              descriptor.leg,
              descriptor.intervalMinutes,
              historicalDays,
              false,
              sim.sessionType === 'paper' || sim.sessionType === 'real' ? 'live' : 'replay',
            )
            const indicatorCandles = candles.filter(c => cutoffTs == null || c.time < cutoffTs).map(toIndicatorCandle)
            if (!current()) return
            setIndicatorCandleCache(prev => {
              const currentLast = prev[key]?.[prev[key].length - 1]?.time ?? -Infinity
              const nextLast = indicatorCandles[indicatorCandles.length - 1]?.time ?? -Infinity
              return nextLast <= currentLast ? prev : {
                ...prev,
                [key]: indicatorCandles,
              }
            })
          }
        } catch (err) {
          if (current()) console.warn('Indicator history load failed:', err)
        } finally {
          request.finish()
        }
      })()
    })
  }, [
    instrumentType,
    sim.sessionInstrumentType,
    sim.sessionExpiry,
    sim.sessionStrikeCE,
    sim.sessionStrikePE,
    sim.latestEquityTick?.time,
    sim.startTime,
    sim.symbol,
    sim.date,
    optionsReady?.expiry,
    panes,
    indicatorCandleCache,
    indicatorCacheKey,
    historicalDays,
    historyContext,
    demandedIndicatorDescriptors,
  ])

  const getRatioCandlesForPane = useCallback((pane: PaneConfig) => {
    if (instrumentType !== 'options' && sim.sessionInstrumentType !== 'options') return null
    const findPane = (predicate: (candidate: PaneConfig) => boolean) =>
      panes.find(candidate => candidate.intervalMinutes === pane.intervalMinutes && predicate(candidate))
    const underlyingPane = pane.type === 'equity' ? pane : findPane(candidate => candidate.type === 'equity')
    const cePane = pane.right === 'CE' ? pane : findPane(candidate => candidate.type === 'options' && candidate.right === 'CE')
    const pePane = pane.right === 'PE' ? pane : findPane(candidate => candidate.type === 'options' && candidate.right === 'PE')
    const expiry = sim.sessionExpiry ?? optionsReady?.expiry
    const ceStrike = cePane?.strike ?? sim.sessionStrikeCE ?? undefined
    const peStrike = pePane?.strike ?? sim.sessionStrikePE ?? undefined
    const underlying = underlyingPane
      ? paneCandles[underlyingPane.id] ?? getCachedCandles(descriptorForPane(underlyingPane)) ?? []
      : getCachedCandles({ leg: 'underlying', intervalMinutes: pane.intervalMinutes }) ?? []
    return {
      underlying,
      ce: cePane
        ? paneCandles[cePane.id] ?? getCachedCandles(descriptorForPane(cePane)) ?? null
        : ceStrike && expiry
          ? getCachedCandles({ leg: 'CE', intervalMinutes: pane.intervalMinutes, strike: ceStrike, expiry })
          : null,
      pe: pePane
        ? paneCandles[pePane.id] ?? getCachedCandles(descriptorForPane(pePane)) ?? null
        : peStrike && expiry
          ? getCachedCandles({ leg: 'PE', intervalMinutes: pane.intervalMinutes, strike: peStrike, expiry })
          : null,
      anchor: paneCandles[pane.id] ?? [],
    }
  }, [
    instrumentType,
    sim.sessionInstrumentType,
    sim.sessionExpiry,
    sim.sessionStrikeCE,
    sim.sessionStrikePE,
    optionsReady?.expiry,
    panes,
    paneCandles,
    descriptorForPane,
    getCachedCandles,
  ])

  const ratioCandlesByPane = useMemo(() => new Map(panes.map(pane => [pane.id, getRatioCandlesForPane(pane)])), [panes, getRatioCandlesForPane])

  // ── Active pane derivations ─────────────────────────────────────────────────
  const activePane = panes.find(p => p.id === activePaneId) ?? null
  const activeRight: 'CE' | 'PE' | null = activePane?.type === 'options' ? (activePane.right ?? null) : null

  // For equity sessions: any pane is the "active trading pane"
  const tradingActiveRight = instrumentType === 'equity' ? undefined : activeRight ?? undefined

  const activeLabel = (() => {
    if (!activePane) return undefined
    if (activePane.type === 'options' && activePane.right)
      return `${sim.symbol} ${activePane.right} ${activePane.strike} | ${activePane.expiry}`
    return undefined
  })()

  // Open-leg labels for the labeling panel — keyed by right-or-EQ for stable lookup.
  const openLegLabels: Record<string, string> = (() => {
    const m: Record<string, string> = {}
    m['EQ'] = `${sim.symbol} (equity)`
    if (sim.sessionStrikeCE) m['CE'] = `${sim.symbol} ${sim.sessionStrikeCE} CE`
    if (sim.sessionStrikePE) m['PE'] = `${sim.symbol} ${sim.sessionStrikePE} PE`
    return m
  })()

  // Derive open legs directly from live position state (always up-to-date).
  // Each open leg becomes an entry form in PendingLabelPanel.
  const openLegs = (() => {
    const legs: { right: string | null; rtIndex: number; label: string; action: 'BUY' | 'SELL' }[] = []
    // The side of the order that opened the leg (a long position was bought, a short one sold): the label popup reads the position's direction from it.
    const opened = (side: string) => (side === 'SHORT' ? 'SELL' : 'BUY') as 'BUY' | 'SELL'
    if (sim.position.side !== 'FLAT' && sim.position.quantity > 0) {
      legs.push({ right: null, rtIndex: sim.getOpenRtIndex(null), label: openLegLabels['EQ'], action: opened(sim.position.side) })
    }
    if (sim.positionCE.side !== 'FLAT' && sim.positionCE.quantity > 0) {
      legs.push({ right: 'CE', rtIndex: sim.getOpenRtIndex('CE'), label: openLegLabels['CE'] ?? `${sim.symbol} CE`, action: opened(sim.positionCE.side) })
    }
    if (sim.positionPE.side !== 'FLAT' && sim.positionPE.quantity > 0) {
      legs.push({ right: 'PE', rtIndex: sim.getOpenRtIndex('PE'), label: openLegLabels['PE'] ?? `${sim.symbol} PE`, action: opened(sim.positionPE.side) })
    }
    return legs
  })()

  // Price shown in TradePanel = active contract price (or equity)
  const tradePanelPrice = (() => {
    if (instrumentType === 'options') {
      if ((sim.sessionType === 'paper' || sim.sessionType === 'real') && activePane?.type === 'options' &&
          (activePane.expiry !== sim.sessionExpiry || activePane.strike !== (activePane.right === 'CE' ? sim.sessionStrikeCE : sim.sessionStrikePE))) return 0
      if (activeRight === 'CE') return sim.currentPriceCE
      if (activeRight === 'PE') return sim.currentPricePE
      return sim.currentPrice  // underlying pane selected — show index price
    }
    return sim.currentPrice
  })()

  // Position shown in TradePanel
  const tradePanelPosition = (() => {
    if (instrumentType === 'options') {
      if (sim.sessionType === 'real' && activePane?.type === 'options') {
        return contractPosition(sim.symbol, sim.contractPositions, activePane.right ?? null, activePane.strike ?? null, activePane.expiry ?? null)
      }
      if (sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options' && activePane?.type === 'options') {
        return openOptionContracts.find(p => p.right === activePane.right && p.strike === activePane.strike && p.expiry === activePane.expiry)?.position
          ?? { symbol: sim.symbol, quantity: 0, avg_entry_price: 0, side: 'FLAT' as const, entry_commission: 0 }
      }
      if (activeRight === 'CE') return sim.positionCE
      if (activeRight === 'PE') return sim.positionPE
      return { symbol: sim.symbol, quantity: 0, avg_entry_price: 0, side: 'FLAT' as const, entry_commission: 0 }
    }
    return sim.position
  })()

  // TradePanel P&L = active contract only (options) or total (equity)
  const tradePanelPnlAvailable = sim.sessionType !== 'real' || tradePanelPosition.side === 'FLAT' || tradePanelPrice > 0
  const tradePanelPnl = (() => {
    if (sim.sessionType === 'real') return unrealizedPnl(tradePanelPosition, tradePanelPrice > 0 ? tradePanelPrice : null, sim.brokeragePerOrder) ?? 0
    if (instrumentType === 'options') {
      if (activeRight === 'CE') return sim.pnlCE
      if (activeRight === 'PE') return sim.pnlPE
      return sim.pnlOptions
    }
    return sim.pnlEquity
  })()

  // ── Per-pane tick routing ────────────────────────────────────────────────────
  // Each tick type has its own state field so React batching doesn't drop earlier
  // ticks when equity + CE + PE all arrive within the same render cycle.
  // CE and PE may stream at different strikes (when OTM offset != 0), so each is
  // checked against its own per-right session strike. A pane with a non-matching
  // strike receives no live ticks and shows history only.
  const getTickForPane = useCallback((pane: PaneConfig) => {
    if (pane.type === 'equity') return sim.latestEquityTick
    if (pane.expiry !== sim.sessionExpiry) return null
    if (pane.right === 'CE') {
      if (sim.sessionStrikeCE !== null && pane.strike !== sim.sessionStrikeCE) return null
      return sim.latestCETick
    }
    if (pane.right === 'PE') {
      if (sim.sessionStrikePE !== null && pane.strike !== sim.sessionStrikePE) return null
      return sim.latestPETick
    }
    return null
  }, [sim.latestEquityTick, sim.latestCETick, sim.latestPETick, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry])

  const getCompletedBarForPane = useCallback((pane: PaneConfig) => {
    if (pane.type === 'equity') return sim.lastCompletedBarEquity
    if (pane.expiry !== sim.sessionExpiry) return null
    if (pane.right === 'CE') return sim.sessionStrikeCE !== null && pane.strike === sim.sessionStrikeCE ? sim.lastCompletedBarCE : null
    if (pane.right === 'PE') return sim.sessionStrikePE !== null && pane.strike === sim.sessionStrikePE ? sim.lastCompletedBarPE : null
    return null
  }, [sim.lastCompletedBarEquity, sim.lastCompletedBarCE, sim.lastCompletedBarPE, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry])

  const streamSessionIds = useMemo(() =>
    activeSessionSubscriptions(sim.group, sim.sessionId, sim.sessionState),
  [sim.group, sim.sessionId, sim.sessionState])

  const refreshRunningStrategies = useCallback(async (sessionId: string) => {
    const version = ++strategySyncVersionRef.current
    try {
      const strategies = await api.listStrategies(sessionId)
      if (version === strategySyncVersionRef.current) setRunningStrategies(strategies)
    } catch { /* Keep the current list if reconciliation fails. */ }
  }, [])

  const activeStrategySessionId = sim.sessionState === 'running' || sim.sessionState === 'paused'
    ? sim.sessionId : null

  useEffect(() => {
    setRunningStrategies([])
    if (activeStrategySessionId) void refreshRunningStrategies(activeStrategySessionId)
    return () => { strategySyncVersionRef.current++ }
  }, [activeStrategySessionId, refreshRunningStrategies])

  // ── SSE at app level ─────────────────────────────────────────────────────────
  const handleSSEMessage = useCallback((event: Record<string, unknown>) => {
    const eventSessionId = typeof event.session_id === 'string' ? event.session_id : sim.sessionId ?? undefined
    const isActiveSessionEvent = !eventSessionId || eventSessionId === sim.sessionId
    if (event.type === 'tick') {
      sim.setLatestTick(event as unknown as Parameters<typeof sim.setLatestTick>[0])
      if (!isActiveSessionEvent) return
    } else if (event.type === 'real_session_status' && isActiveSessionEvent) {
      if (typeof event.closing === 'boolean') sim.setRealClosing(event.closing)
      if (event.message) setBrokerError(String(event.message))
    } else if (event.type === 'session_ended') {
      sim.handleSessionEnded(eventSessionId)
      if (!isActiveSessionEvent) return
      setGuardrailPopup(null)
    } else if (!isActiveSessionEvent && event.type !== 'bar_paused') {
      return
    } else if (event.type === 'bar_lock_lifted') {
      const chart = String(event.chart) as ChartGuardrailKey
      setChartGuardrails(current => { const { [chart]: _lifted, ...rest } = current.bar_locks ?? {}; return { ...current, bar_locks: rest } })
      flashMessage(`Bar lock lifted: a ${String(event.want)} ${Math.round(Number(event.interval_secs) / 60)}-min bar closed${chart === 'UL' ? ' on the underlying' : ` on ${chart}`}. Entries are open again.`, 'success', 'Guardrails')
    } else if (event.type === 'block_rect_lifted') {
      setBlockRect(null)
      flashMessage('Block rectangle lifted: a bar closed outside the box. Trading is open again.', 'success', 'Guardrails')
    } else if (event.type === 'guardrail_activated') {
      const grType = (event.guardrail_type as string ?? 'BLOCK').toUpperCase() as 'BLOCK' | 'COOLDOWN' | 'BAN'
      const grReason = (event.reason as string) ?? 'Trading paused by guardrail'
      setGuardrailPopup({ type: grType, reason: grReason })
    } else if (event.type === 'order_filled') {
      const fillApplied = sim.handleOrderFilled(event.order_id as string, event.right as string | null | undefined)
      // Snapshot waits for the fill's position/trade refetch so it shows the fill's own effect.
      captureSnapshot({
        type: 'order_filled',
        description: `${event.side} FILLED @ ${event.filled_price}${event.right ? ` ${event.right}` : ''}`,
        details: {
          side: event.side,
          filled_price: event.filled_price,
          trigger_price: event.trigger_price,
          quantity: event.quantity,
          right: event.right,
        },
      }, fillApplied)
    } else if (event.type === 'order_placed') {
      // Strategy-placed orders (e.g. AutoStop TARGET) surfaced so the UI shows them
      // in the open orders panel and the SL tab can be used after they fill.
      sim.addOpenOrder(event as unknown as import('./services/api').Order)
    } else if (event.type === 'order_cancelled') {
      // Kotak rejected a forwarded order — remove it from open orders and credit wallet back
      sim.handleOrderCancelled(event.order_id as string)
    } else if (event.type === 'order_converted') {
      sim.handleOrderConverted(event.order_id as string, event.new_order_type as string, event.trigger_price as number, event.limit_price as number, event.is_stoploss as boolean, event.broker_conversion as import('./services/api').Order['broker_conversion'])
    } else if (event.type === 'strategy_completed') {
      strategySyncVersionRef.current++
      setRunningStrategies(prev => prev.filter(s => s.strategy_id !== (event.strategy_id as string)))
    } else if (event.type === 'feed_status') {
      setLiveFeed(event)
    } else if (event.type === 'strategy_updated') {
      if (sim.sessionId) void refreshRunningStrategies(sim.sessionId)
    } else if (event.type === 'order_updated') {
      if (sim.sessionId) void sim.refreshOpenOrders(sim.sessionId)
    } else if (event.type === 'position_snapshot') {
      sim.applyPositionSnapshot(event as unknown as import('./services/positionAccounting').PositionSnapshot)
    } else if (event.type === 'broker_snapshot') {
      if (!isBrokerSnapshot(event)) { setBrokerError('Incomplete broker history response; existing trading state retained'); return }
      const snapshotSessionId = brokerSnapshotSessionId(event, simRef.current.sessionId)
      if (snapshotSessionId) {
        const snapshot = event as unknown as import('./services/api').BrokerSnapshot
        sim.applyBrokerSnapshot(snapshotSessionId, snapshot)
        setProtectionRecovery(previous => pruneRecoveryNotices(previous, simRef.current.symbol, snapshot.positions))
        setBrokerOrdersSnapshot({ sessionId: snapshotSessionId, orders: snapshot.orders })
        setBrokerError(snapshot.wallet_error ?? null)
      }
    } else if (event.type === 'protection_recovery') {
      if (typeof event.message === 'string' && ['pending', 'restored', 'needs_attention'].includes(String(event.state))) flashMessage(`Exit protection · ${[event.symbol, event.right ?? 'EQ', event.strike, event.expiry].filter(v => v != null && v !== '').join(' ')} · ${event.message}`, event.state === 'needs_attention' ? 'warning' : event.state === 'restored' ? 'success' : 'info', 'Exit protection')
      setProtectionRecovery(previous => applyRecoveryEvent(previous, event))
    } else if (event.type === 'broker_conversion_status') {
      const operation = String(event.operation_id ?? '')
      flashMessage(String(event.message ?? (event.state === 'confirmed' ? 'Conversion confirmed by Kotak' : 'Conversion pending Kotak confirmation')), event.state === 'confirmed' ? 'success' : event.state === 'failed' ? 'error' : event.original_cancelled || event.state === 'unknown' ? 'warning' : 'info', 'Kotak exit conversion')
      if (operation) setConversionNotices(previous => {
        const next = { ...previous }
        if (event.state === 'confirmed') delete next[operation]
        else if (event.original_cancelled) next[operation] = String(event.message ?? 'Original exit cancelled; replacement is unconfirmed')
        return next
      })
    } else if (event.type === 'real_trading_day_status') {
      window.dispatchEvent(new CustomEvent('real-trading-day-status', { detail: event }))
      flashMessage(String(event.message ?? 'Real trading day status updated'), event.state === 'done' ? 'success' : 'info', 'Done for day')
    } else if (event.type === 'broker_error') {
      setBrokerError(event.message as string)
    } else if (event.type === 'new_trade') {
      sim.addTradeFromSSE(event as unknown as import('./services/api').Trade)
    } else if (event.type === 'pattern_alert') {
      flashPatternAlert({
        title: String(event.title ?? 'Pattern Detected'),
        pattern: String(event.pattern ?? ''), category: String(event.category ?? 'info'),
        severity: String(event.severity ?? 'info'), description: String(event.description ?? ''),
        trade_suggestion: event.trade_suggestion == null ? null : String(event.trade_suggestion),
      })
    } else if (event.type === 'bar_paused') {
      const mkCandle = (o: unknown, h: unknown, l: unknown, c: unknown, t: unknown) =>
        (o != null && h != null && l != null && c != null && t != null)
          ? { time: t as number, open: o as number, high: h as number, low: l as number, close: c as number }
          : null
      const eqBar = mkCandle(event.bar_open, event.bar_high, event.bar_low, event.bar_close, event.bar_time)
      const ceBar = mkCandle(event.bar_open_ce, event.bar_high_ce, event.bar_low_ce, event.bar_close_ce, event.bar_time)
      const peBar = mkCandle(event.bar_open_pe, event.bar_high_pe, event.bar_low_pe, event.bar_close_pe, event.bar_time)
      sim.handleBarPaused(event.bar_index as number, event.total_bars as number, eqBar, ceBar, peBar, eventSessionId)
    }
  }, [sim.sessionId, sim.applyBrokerSnapshot, sim.applyPositionSnapshot, sim.setLatestTick, sim.handleSessionEnded, sim.handleOrderFilled, sim.handleOrderCancelled, sim.addOpenOrder, sim.addTradeFromSSE, sim.handleBarPaused, setGuardrailPopup, setRunningStrategies, captureSnapshot])

  const handleSSEReconnect = useCallback((sessionId?: string) => {
    if (sessionId && sessionId !== sim.sessionId) return
    sim.refreshSessionData()
    if (sim.sessionId && sim.sessionType === 'real') void api.realHeartbeat(sim.sessionId).catch(error => flashError(error, 'Session connection'))
    if (sim.sessionId) void refreshRunningStrategies(sim.sessionId)
    setPanes(prev => prev.map(p => ({ ...p, reloadKey: (p.reloadKey ?? 0) + 1 })))
  }, [sim.refreshSessionData, sim.sessionId, sim.sessionType, refreshRunningStrategies])

  const handleSSEUnavailable = useCallback((sessionId: string) => {
    sim.handleSessionEnded(sessionId)
    if (sessionId === sim.sessionId) {
      setBrokerError('Session is no longer active. Start the session again.')
      setLiveFeed(null)
    }
  }, [sim.handleSessionEnded, sim.sessionId])

  useMultiSSE(streamSessionIds, handleSSEMessage, handleSSEReconnect, handleSSEUnavailable, [...(sim.group?.members.filter(member => member.session_type === 'real').map(member => member.session_id) ?? []), ...(sim.sessionType === 'real' && sim.sessionId ? [sim.sessionId] : [])])

  // Fetch round-trips and labels for trade history when session is active.
  // Real/swing round-trips are cycle-based and can transiently 500 if a
  // write races the read right as a position goes flat -- retry a couple of
  // times instead of silently leaving closedTradePnl (and the GuardRails
  // High-tier gate) stuck on stale, pre-flattening data for the rest of the
  // session.
  useEffect(() => {
    if (!sim.sessionId) { setRoundTrips([]); setTradeLabels([]); return }
    let cancelled = false
    const fetch = async () => {
      for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
        try {
          const [rts, lbs] = await Promise.all([
            api.getRoundTrips(sim.sessionId!),
            api.getLabels(sim.sessionId!),
          ])
          if (!cancelled) { setRoundTrips(rts); setTradeLabels(lbs) }
          return
        } catch {
          if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400))
        }
      }
    }
    fetch()
    return () => { cancelled = true }
  }, [sim.sessionId, sim.trades.length])

  const handleStart = useCallback(async (startTime: string, speed: number, instrumentConfig: InstrumentConfig) => {
    // Recording first, before any await: the browser only opens the screen picker for a recent click. The first session of a screen only
    // (a session added to the group, or a recording already running, leaves it alone).
    const autoRecording = autoStartRecording && !addingSession && recordingState === 'idle'
    if (autoRecording) {
      void startRecording(`TradeMatangi_${instrumentConfig.symbol ?? sim.symbol}_${instrumentConfig.date ?? sim.date}_${instrumentConfig.session_type ?? 'sim'}.webm`, { automatic: true })
    }
    setRunningStrategies([])
    const effectiveSpeed = sim.group?.speed ?? speed
    let startedSessionId: string
    try {
      startedSessionId = await sim.startSession(startTime, effectiveSpeed, {
        ...instrumentConfig,
        brokerage_per_order: brokeragePerOrder,
        strategy_interval_secs: stratIntervalSecs,
        ...(addingSession && sim.groupId ? { group_id: sim.groupId } : {}),
      })
    } catch (error) {
      // The session never started: do not leave a recording of nothing running.
      if (autoRecording) stopRecording()
      throw error
    }
    if (instrumentConfig.session_type === 'real') {
      const guardrails = await api.getGuardRailStatus(startedSessionId).catch(() => null)
      if (guardrails) setGuardrailPopup(guardrails.ban_active
        ? { type: 'BAN', reason: 'Trading suspended: the session still exceeds a configured risk limit.' }
        : null)
    }
    setAddingSession(false)
    if (autoStartSnapshots) startSnapshots()
  }, [sim.startSession, sim.groupId, sim.group?.speed, addingSession, brokeragePerOrder, stratIntervalSecs, autoStartSnapshots, startSnapshots, autoStartRecording, recordingState, startRecording, stopRecording, sim.symbol, sim.date])

  // ── Strategy Practice (Phase 26): a replay on a day marked in a Deep Dive, started from the Pattern Library's Practice tab ──
  // The day, start minute and strikes come from the server's pick; the trading screen is the ordinary replay screen.
  const startPractice = useCallback(async (plan: PracticePlan, { mode, speed }: { mode: PracticeMode; speed: number }) => {
    const sessionType = mode === 'stepwise' ? 'stepwise' : 'sim'
    const c = await practiceStartConfig(plan, {
      getExpiry: (symbol, date) => api.getExpiry(symbol, date),
      getPriceAt: (symbol, date, time) => api.getPriceAt(symbol, date, time, 'replay'),
    })
    let config: InstrumentConfig
    if (c.instrument_type === 'options' && c.expiry && c.strike_ce != null && c.strike_pe != null) {
      handleOptionsReady({ strike: c.strike_ce, ceStrike: c.strike_ce, peStrike: c.strike_pe, expiry: c.expiry, atmStrike: c.strike_ce, underlyingPrice: c.underlyingPrice })
      config = { symbol: c.symbol, date: c.date, instrument_type: 'options', strike: c.strike_ce, expiry: c.expiry, strike_ce: c.strike_ce, strike_pe: c.strike_pe, session_type: sessionType }
    } else {
      handleOptionsReady(null)
      config = { symbol: c.symbol, date: c.date, instrument_type: 'equity', session_type: sessionType }
    }
    // No override: earlier replays of the day are never deleted, and a practice run is kept apart from them.
    // A Stepwise run advances by whole bars (the user's own Stepwise bar), so it starts on a bar boundary: the first bar is a full one.
    // The server snaps it the same way and records the start it used.
    const startTime = mode === 'stepwise' ? snapStartTime(plan.start_time, stratIntervalSecs) : plan.start_time
    await handleStart(startTime, mode === 'stepwise' ? 1 : speed, { ...config, practice: plan.practice })
    setShowPatternLibrary(false)
  }, [handleStart, handleOptionsReady, stratIntervalSecs])
  const practiceBlockedReason = sim.sessionState !== 'idle' && sim.sessionState !== 'ended'
    ? 'A session is running. Stop it before you start a practice run.' : null

  // ── Price pick: chart clicked in pick mode ───────────────────────────────────
  const handleChartPriceSelect = useCallback((price: number, sourcePane: PaneConfig) => {
    if (!Number.isFinite(price) || price <= 0 || !panes.some(p=>p.id===sourcePane.id && matchesChartContract(sourcePane,p))) return
    if (contextMenuOrderPick && (contextMenuOrderPick.sessionId !== sim.sessionId || !matchesChartContract(contextMenuOrderPick, sourcePane))) return
    if (pricePickOrigin && (pricePickOrigin.sessionId !== sim.sessionId || !matchesChartContract(pricePickOrigin, sourcePane))) return
    if (utpPickActive && sourcePane.type !== 'equity') return
    if (missingSlPick) {
      if (missingSlPick.sessionId !== sim.sessionId || missingSlPick.paneId !== sourcePane.id) return
      if (missingSlSubmitting.current) return
      missingSlSubmitting.current = true
      const pick = missingSlPick
      void api.fillMissingStoploss({ session_id: pick.sessionId, trigger_price: price, request_id: pick.requestId, right: pick.right, strike: pick.strike, expiry: pick.expiry }).then(() => {
        if(simRef.current.sessionId !== pick.sessionId)return
        void sim.refreshOpenOrders(pick.sessionId).catch(error => setBrokerError(String(error)))
        setMissingSlPick(null)
        setBrokerError(null)
      }).catch(error => {
        setBrokerError(String(error))
        void sim.refreshOpenOrders(pick.sessionId).catch(() => {})
        if (error.status === 409 || error.status === 502 || error.status === 404) setMissingSlPick(null)
      }).finally(() => { missingSlSubmitting.current = false })
      return
    }
    if (tpPickActive) {
      setInjectedTpPrice(price)
      setTpPickActive(false)
    } else if (utpPickActive) {
      setInjectedUtpPrice(price)
      setUtpPickActive(false)
    } else if (lpPickActive) {
      setInjectedLpPrice(price)
      setLpPickActive(false)
    } else if (contextMenuOrderPick) {
      if (contextMenuOrderSubmitting.current) return
      const p = contextMenuOrderPick
      if (p.sessionId !== sim.sessionId) {setContextMenuOrderPick(null);return}
      if (sim.sessionType !== 'real' && p.right &&
          (p.strike !== (p.right === 'CE' ? sim.sessionStrikeCE : sim.sessionStrikePE) || p.expiry !== sim.sessionExpiry)) {
        setBrokerError('Select a live option contract before placing an order')
        setContextMenuOrderPick(null)
        return
      }
      const opts: Record<string, unknown> = {
        entry_sl_price: p.slPrice,
        group_id: crypto.randomUUID(),
      }
      if (p.right) opts.right = p.right
      if (p.right) { opts.strike = p.strike; opts.expiry = p.expiry }
      if (p.fundsRatioPct != null) opts.funds_ratio_pct = p.fundsRatioPct
      if (p.riskRatioPct != null) opts.risk_pct = p.riskRatioPct
      if (p.orderType === 'TARGET') opts.target_deviation_pct = targetDeviationPct
      if (p.orderType === 'TARGET_PERCENT') {
        opts.target_profit_pct = p.targetProfitPct; opts.sizing_target_price = price;
        opts.market_order = true; opts.execute_immediately = sim.sessionType === 'real';
      }
      contextMenuOrderSubmitting.current = true
      sim.placeOrder(p.side, p.orderType === 'TARGET_PERCENT' ? 'LIMIT' : p.orderType, price, p.quantity, opts as Parameters<typeof sim.placeOrder>[4]).catch(error => setBrokerError(String(error))).finally(() => {contextMenuOrderSubmitting.current=false})
      setContextMenuOrderPick(null)
    } else if (pricePickOrderId) {
      setInjectedEditPrice({ orderId: pricePickOrderId, price })
      setPricePickOrderId(null)
    }
  }, [panes, pricePickOrigin, missingSlPick, sim.sessionId, sim.refreshOpenOrders, pricePickOrderId, tpPickActive, utpPickActive, lpPickActive, contextMenuOrderPick, targetDeviationPct, sim.placeOrder, sim.sessionType, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry])

  // ── Strategy callbacks ────────────────────────────────────────────────────────
  // Show a newly started strategy in the left panel (and drop any older AutoStop it replaced).
  // Used by the panel's Start buttons and by the chart right-click AS / ASL entries.
  const addStartedStrategy = useCallback((resp: StrategyResponse) => {
    strategySyncVersionRef.current++
    const replaced = new Set(resp.replaced_strategy_ids ?? [])
    setRunningStrategies(prev => [...prev.filter(s => !replaced.has(s.strategy_id) && s.strategy_id !== resp.strategy_id), resp])
  }, [])

  const handleStartStrategy = useCallback(async (
    strategyType: StartStrategyRequest['strategy_type'],
    right: 'CE' | 'PE' | null,
    opts: Record<string, unknown>,
  ) => {
    if (!sim.sessionId) return
    const resp = await api.startStrategy({
      session_id: sim.sessionId,
      strategy_type: strategyType,
      right: right ?? undefined,
      quantity: opts.quantity as number | undefined,
      funds_ratio_pct: opts.fundsRatioPct as number | undefined,
      risk_ratio_pct: opts.riskRatioPct as number | undefined,
      direction: opts.direction as 'BUY' | 'SELL' | undefined,
      autostop_order_type: opts.autostop_order_type as 'TARGET' | 'LIMIT' | undefined,
      autostop_trigger_type: autostopTriggerType,
      autostop_deviation_pct: autostopDeviationPct,
      only_in_profit: (opts.onlyInProfit as boolean) ?? aggrSlOnlyInProfit,
      breakeven_mode: breakevenMode,
      target_profit_value: opts.targetProfitValue as number | undefined,
      target_profit_is_pct: (opts.targetProfitIsPct as boolean) ?? false,
      target_profit_size: (opts.targetProfitSize as TargetSize) ?? 'full',
      target_profit_buffer_ticks: targetProfitBufferTicks,
      lock_profit_value: opts.lockProfitValue as number | undefined,
      lock_profit_is_pct: (opts.lockProfitIsPct as boolean) ?? false,
      risk_free_target_price: opts.riskFreeTargetPrice as number | undefined,
      entry_sl_price: opts.entry_sl_price as number | undefined,
      underlying_sl_price: opts.underlyingSlPrice as number | undefined,
      underlying_stoploss_size: opts.underlyingStoplossSize as TargetSize | undefined,
    })
    addStartedStrategy(resp)
  }, [sim.sessionId, autostopTriggerType, autostopDeviationPct, breakevenMode, targetProfitBufferTicks, aggrSlOnlyInProfit, addStartedStrategy])

  const handleCancelAllStrategies = useCallback(async () => {
    if (!sim.sessionId) return
    await api.cancelAllStrategies(sim.sessionId)
    strategySyncVersionRef.current++
    setRunningStrategies([])
  }, [sim.sessionId])

  const handleCancelStrategy = useCallback(async (strategyId: string) => {
    if (!sim.sessionId) return
    await api.cancelStrategy(strategyId, sim.sessionId)
    strategySyncVersionRef.current++
    setRunningStrategies(prev => prev.filter(s => s.strategy_id !== strategyId))
  }, [sim.sessionId])

  const strategyPricePendingRef = useRef(new Set<string>())
  const [pendingStrategyIds, setPendingStrategyIds] = useState<ReadonlySet<string>>(new Set())
  const handleUpdateStrategyPrice = useCallback(async (strategyId: string, price: number) => {
    const sessionId = sim.sessionId
    if (!sessionId) return
    const key = `${sessionId}:${strategyId}`
    if (strategyPricePendingRef.current.has(key)) throw new Error('This strategy is updating; wait for it to finish')
    strategyPricePendingRef.current.add(key)
    setPendingStrategyIds(new Set(strategyPricePendingRef.current))
    try {
      await api.updateStrategyPrice(strategyId, sessionId, price)
      if (simRef.current.sessionId !== sessionId) return
      strategySyncVersionRef.current++
      setRunningStrategies(prev => prev.map(s =>
        s.strategy_id === strategyId
          ? { ...s, price, triggered: false, ...(s.strategy_type === 'TargetProfit'
            ? { target_profit_value: price, target_profit_is_pct: false } : {}) }
          : s
      ))
    } finally {
      strategyPricePendingRef.current.delete(key)
      setPendingStrategyIds(new Set(strategyPricePendingRef.current))
    }
  }, [sim.sessionId])

  const chartPendingStrategyIds = useMemo(() => new Set(
    [...pendingStrategyIds].filter(key => key.startsWith(`${sim.sessionId}:`)).map(key => key.slice(`${sim.sessionId}:`.length))
  ), [pendingStrategyIds, sim.sessionId])

  const handleBulkUpdateSL = useCallback(async (triggerPrice: number, right: string | null, merge: boolean) => {
    if (!sim.sessionId) return { updated: 0, orders: [] }
    const res = await api.bulkUpdateSL(sim.sessionId, triggerPrice, right, merge)
    if (res.orders.length > 0) {
      sim.bulkUpdateOrders(res.orders)
    }
    return res
  }, [sim.sessionId, sim.bulkUpdateOrders])

  const handleBulkConvert = useCallback(async (newOrderType: 'TARGET' | 'LIMIT' | 'STOPLOSS', right: string | null, price: number | undefined, merge: boolean) => {
    if (!sim.sessionId) return { converted: 0, orders: [] }
    const res = await api.bulkConvertOrders(sim.sessionId, newOrderType, right, price, merge)
    if (res.orders.length > 0) {
      sim.bulkUpdateOrders(res.orders)
    }
    return res
  }, [sim.sessionId, sim.bulkUpdateOrders])

  const submitContextMenuEntry = useCallback((ticket: ContextMenuEntryTicket, quantity: number | null, fundsRatioPct?: number, riskRatioPct?: number, targetProfitPct?: number) => {
    if (!sim.sessionId || !ticket.side || !ticket.orderType || ticket.sessionId !== sim.sessionId) return
    const entryError = chartEntryError({type: ticket.right ? 'options' : 'equity', ...ticket}, {instrumentType:sim.sessionInstrumentType, sessionType:sim.sessionType, strikeCE:sim.sessionStrikeCE, strikePE:sim.sessionStrikePE, expiry:sim.sessionExpiry})
    if (entryError) { setBrokerError(entryError); return }
    if (ticket.orderType === 'MARKET') {
      let panePrice: number
      try { panePrice = chartMarketPrice(ticket.right, {equity:sim.currentPrice,ce:sim.currentPriceCE,pe:sim.currentPricePE}) }
      catch (error) { setBrokerError(String(error)); return }
      const marketablePrice = ticket.side === 'BUY' ? panePrice * (1 + targetDeviationPct) : panePrice * (1 - targetDeviationPct)
      const opts: Record<string, unknown> = { market_order: true, execute_immediately: sim.sessionType === 'real', entry_sl_price: ticket.price, group_id: crypto.randomUUID() }
      if (fundsRatioPct != null) opts.funds_ratio_pct = fundsRatioPct
      if (riskRatioPct != null) opts.risk_pct = riskRatioPct
      if (ticket.right) opts.right = ticket.right
      if (ticket.right) { opts.strike = ticket.strike; opts.expiry = ticket.expiry }
      sim.placeOrder(ticket.side, 'LIMIT', marketablePrice, quantity, opts as Parameters<typeof sim.placeOrder>[4]).catch(error => setBrokerError(String(error)))
    } else if (ticket.orderType === 'AUTO_STOP' || ticket.orderType === 'AUTO_STOP_LIMIT') {
      api.startStrategy({
        session_id: sim.sessionId,
        strategy_type: 'AutoStop',
        autostop_order_type: ticket.orderType === 'AUTO_STOP_LIMIT' ? 'LIMIT' : 'TARGET',
        autostop_trigger_type: autostopTriggerType,
        autostop_deviation_pct: autostopDeviationPct,
        direction: ticket.side,
        right: ticket.right,
        strike: ticket.strike, expiry: ticket.expiry,
        entry_sl_price: ticket.price,
        risk_ratio_pct: riskRatioPct != null ? riskRatioPct / 100 : undefined,
        funds_ratio_pct: fundsRatioPct,
        quantity: quantity ?? undefined,
      }).then(addStartedStrategy).catch(error => setBrokerError(String(error)))
    } else {
      setContextMenuOrderPick({ sessionId: sim.sessionId, paneId: ticket.paneId, side: ticket.side, orderType: ticket.orderType, slPrice: ticket.price, quantity, fundsRatioPct, riskRatioPct, targetProfitPct, right: ticket.right, strike: ticket.strike, expiry: ticket.expiry })
    }
    setContextMenuEntryTicket(null)
  }, [instrumentType, sim.sessionInstrumentType, sim.sessionId, sim.sessionType, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry, sim.currentPrice, sim.currentPriceCE, sim.currentPricePE, sim.placeOrder, targetDeviationPct, autostopTriggerType, autostopDeviationPct, addStartedStrategy])

  // ── Context menu handler ───────────────────────────────────────────────────
  const handleChartContextMenu = useCallback((price: number, screenX: number, screenY: number, _ctx: {
    paneType: string; right?: 'CE' | 'PE'; hasPosition: boolean; hasOpenOrders: boolean; hasSLOrders: boolean
  }, paneId: number) => {
    if (!sim.sessionId || !Number.isFinite(price) || price<=0 || (sim.sessionState !== 'running' && sim.sessionState !== 'paused')) return
    cancelPricePick()
    setActivePaneId(paneId)
    const source = panes.find(p => p.id === paneId)
    if (!source) return
    setContextMenu({ sessionId:sim.sessionId!, x:screenX, y:screenY, price, paneType:source.type, right:source.right, strike:source.strike, expiry:source.expiry, paneId })
  }, [panes, sim.sessionId, sim.sessionState, activePaneId, cancelPricePick])

  // ── Context menu actions ───────────────────────────────────────────────────
  const contextMenuActions = useMemo((): ContextMenuAction[] => {
    return buildDayChartContextMenu({contextMenu,sim,simRef,panes,sizingMode,cancelPricePick,setMissingSlPick,setContextMenuEntryTicket,setBrokerError,strategySyncVersionRef,setRunningStrategies,setBrokerOrdersSnapshot,targetDeviationPct})
  }, [panes, sim.trades, sim.sessionInstrumentType, sim.sessionStrikeCE, sim.sessionStrikePE, sim.sessionExpiry, contextMenu, sim.sessionId, sim.sessionState, sim.openOrders, sim.position, sim.positionCE, sim.positionPE, sim.currentPrice, sim.currentPriceCE, sim.currentPricePE, sim.placeOrder, sim.bulkUpdateOrders, sim.handleOrderConverted, sizingMode, fundsRatios, riskRatios, instrumentType, sim.sessionType, sim.applyBrokerSnapshot, sim.updateOrder, targetDeviationPct, cancelPricePick])

  // Net session P&L = gross dayPnl minus per-trade commissions (computed by backend)
  const netDayPnl = sim.dayPnl - sim.trades.reduce((s, t) => s + (t.commission ?? 0), 0)
  // Total day P&L includes realized P&L from previous sessions for same user+symbol+date+type
  const totalDayPnl = netDayPnl + sim.prevDayPnl

  // Risk switch (Milestones only): once the day loss is half way to Max loss the whole screen shows P&L % and the header turns red.
  const riskSwitch = useRiskSwitch({
    enabled: configuredPnlDisplay.mode === 'milestones' && sim.sessionState !== 'idle',
    dayPnl: totalDayPnl, capital: sim.sessionCapital, maxLossPct: configuredPnlDisplay.maxLossPct,
  })
  const pnlDisplay = useMemo(
    () => (riskSwitch ? { ...configuredPnlDisplay, mode: effectiveDisplayMode(configuredPnlDisplay.mode, true) } : configuredPnlDisplay),
    [configuredPnlDisplay, riskSwitch],
  )
  const pnlPctMode = pnlDisplay.mode === 'percent'
  const milestonesMode = pnlDisplay.mode === 'milestones'
  const headerAlert = riskSwitch ? 'red' : baseHeaderAlert

  // ── Trades filtered per pane for markers ─────────────────────────────────────
  const paneTradingData = useMemo(() => new Map(panes.map(pane => [pane.id, {
    trades: pane.type === 'equity' ? sim.trades : sim.trades.filter(t => t.right === pane.right && t.strike === pane.strike && (!t.expiry || t.expiry === pane.expiry)),
    orders: sim.openOrders.filter(o => pane.type === 'equity' ? !o.right
      : o.right === pane.right && (o.strike == null || o.strike === pane.strike) && (!o.expiry || o.expiry === pane.expiry)),
  }])), [panes, sim.trades, sim.openOrders])

  const getPositionForPane = useCallback((pane: PaneConfig) => {
    if (pane.type === 'equity') return sim.position
    if (sim.sessionType === 'real') return contractPosition(sim.symbol, sim.contractPositions, pane.right ?? null, pane.strike ?? null, pane.expiry ?? null)
    if (sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options') {
      return openOptionContracts.find(p => p.right === pane.right && p.strike === pane.strike && p.expiry === pane.expiry)?.position
        ?? { symbol: sim.symbol, quantity: 0, avg_entry_price: 0, side: 'FLAT' as const, entry_commission: 0 }
    }
    if (pane.right === 'CE') return sim.positionCE
    if (pane.right === 'PE') return sim.positionPE
    return sim.position
  }, [sim.position, sim.positionCE, sim.positionPE, sim.contractPositions, sim.sessionType, sim.sessionInstrumentType, sim.symbol, openOptionContracts])

  const getPnlForPane = useCallback((pane: PaneConfig) => {
    if (pane.type === 'equity') {
      // Show equity P&L only on the first equity pane
      const firstEq = panes.find(p => p.type === 'equity')
      return pane.id === firstEq?.id ? sim.pnlEquity : 0
    }
    if (sim.sessionType === 'real') return unrealizedPnl(getPositionForPane(pane), getTickForPane(pane)?.close ?? null, sim.brokeragePerOrder) ?? 0
    if (pane.right === 'CE') return sim.pnlCE
    if (pane.right === 'PE') return sim.pnlPE
    return 0
  }, [sim.pnlEquity, sim.pnlCE, sim.pnlPE, sim.sessionType, sim.brokeragePerOrder, getPositionForPane, getTickForPane, panes])

  // ── Layout rendering helpers ──────────────────────────────────────────────────
  const rowHeight = chartPaneHeight(columnHeight, websiteChartRenderer, 2)

  const setChartAveraging = async (chart: ChartGuardrailKey, enabled: boolean, mode: AveragingMode) => {
    if (!sim.sessionId) return
    try { setChartGuardrails(await api.setChartAveraging(sim.sessionId, chart, enabled, mode)) } catch (e) { flashError(e, 'Guardrails') }
  }

  const armChartBarLock = async (chart: ChartGuardrailKey, want: BarLockWant, intervalMin: number) => {
    if (!sim.sessionId) return
    try {
      setChartGuardrails(await api.armBarLock(sim.sessionId, chart, want, intervalMin))
      flashMessage(`Bar lock on: new ${chart === 'UL' ? '' : `${chart} `}entries are refused until a ${want} ${intervalMin}-min bar closes${chart === 'UL' ? ' on the underlying' : ''}.`, 'warning', 'Guardrails')
    } catch (e) { flashError(e, 'Guardrails') }
  }

  const renderPane = (pane: PaneConfig, height: number, style?: React.CSSProperties) => {
    const isMaximized = maximizedPaneId === pane.id
    const paneIndex = panes.findIndex(p => p.id === pane.id)
    const draft = addingSession
    const chartSymbol = draft ? addSessionSymbol : sim.symbol
    const chartDate = draft ? addSessionDate : sim.date
    const chartSessionKey = draft ? `draft:${addSessionSymbol}:${addSessionDate}` : (sim.sessionId ?? 'no-session')
    const savedChartRangeKey = !draft && sim.sessionId
      ? chartRangeKey(sim.sessionId, pane, paneIndex)
      : null

    // Compute valid swap targets based on layout and position
    const swapTargets: { dir: string; onClick: () => void }[] = []
    if (panes.length > 1 && paneIndex >= 0) {
      const add = (dir: string, target: number) => {
        swapTargets.push({ dir, onClick: () => swapPanes(paneIndex, target) })
      }
      if (layoutPreset === 4) {
        // 2×2: panes[0]=TL, panes[1]=TR, panes[2]=BL, panes[3]=BR
        if (paneIndex === 0) { add('→', 1); add('↓', 2) }
        else if (paneIndex === 1) { add('←', 0); add('↓', 3) }
        else if (paneIndex === 2) { add('→', 3); add('↑', 0) }
        else if (paneIndex === 3) { add('←', 2); add('↑', 1) }
      } else if (layoutPreset === 3) {
        // Top full-width + 2 bottom: panes[0]=Top, panes[1]=BL, panes[2]=BR
        if (paneIndex === 0) { add('↓', 1) }
        else if (paneIndex === 1) { add('→', 2); add('↑', 0) }
        else if (paneIndex === 2) { add('←', 1); add('↑', 0) }
      } else if (layoutPreset === 2) {
        // Vertical stack: panes[0]=Top, panes[1]=Bottom
        if (paneIndex === 0) { add('↓', 1) }
        else if (paneIndex === 1) { add('↑', 0) }
      } else if (layoutPreset === 5 || layoutPreset === 6) {
        // 5-pane variants: panes[0]=TL, panes[1]=TC, panes[2]=TR, panes[3]=BL, panes[4]=BR
        if (paneIndex === 0) { add('→', 1); add('↓', 3) }
        else if (paneIndex === 1) { add('←', 0); add('→', 2); add('↓', 4) }
        else if (paneIndex === 2) { add('←', 1); add('↓', 4) }
        else if (paneIndex === 3) { add('→', 4); add('↑', 0) }
        else if (paneIndex === 4) { add('←', 3); add('↑', 1) }
      } else if (layoutPreset === 7) {
        // 1+3: panes[0]=Top, panes[1]=BL, panes[2]=BC, panes[3]=BR
        if (paneIndex === 0) { add('↓', 1) }
        else if (paneIndex === 1) { add('→', 2); add('↑', 0) }
        else if (paneIndex === 2) { add('←', 1); add('→', 3); add('↑', 0) }
        else if (paneIndex === 3) { add('←', 2); add('↑', 0) }
      }
    }

    return (
      <div key={pane.id} style={{ position: 'relative', minHeight: height, minWidth: 0, ...style }}>
        {panes.length > 1 && !isMaximized && (
          <button
            onClick={e => { e.stopPropagation(); removePane(pane.id) }}
            title="Remove pane"
            style={{
              position: 'absolute', top: 8, right: 8, zIndex: 10,
              background: 'rgba(13,17,23,0.8)', border: 'none',
              color: '#484f58', cursor: 'pointer', fontSize: 13, lineHeight: 1, borderRadius: 4,
              padding: '1px 5px',
            }}
          >✕</button>
        )}
        <TradingChartHost
          realTrading={sim.sessionType==='real'}
          onBrokerSnapshot={(sessionId,snapshot)=>{if(simRef.current.sessionId!==sessionId)return;sim.applyBrokerSnapshot(sessionId,snapshot);setBrokerOrdersSnapshot({sessionId,orders:snapshot.orders});setBrokerError(snapshot.wallet_error??null)}}
          onOrderDrag={async (order,price)=>{ if(order.session_id!==simRef.current.sessionId)throw new Error('Session changed'); return await sim.updateOrder(order.order_id,order.order_type==='LIMIT'?undefined:price,order.order_type==='LIMIT'?price:undefined,targetDeviationPct) }}
          historyEnabled={!draft && historyToolsAllowed(tradingDisplay.historyTools, sim.sessionType)}
          pendingStrategyIds={chartPendingStrategyIds}
          onStrategyDrag={handleUpdateStrategyPrice}
          onStrategyCancel={handleCancelStrategy}
          key={`${chartSessionKey}:${pane.id}:${pane.type}:${pane.right ?? 'EQ'}:${pane.strike ?? ''}:${pane.expiry ?? ''}`}
          symbol={chartSymbol}
          tradingDate={chartDate}
          historyMode={!draft && (sim.sessionType === 'paper' || sim.sessionType === 'real') ? 'live' : 'replay'}
          startTime={draft ? null : sim.startTime}
          intervalMinutes={pane.intervalMinutes}
          latestTick={draft ? null : getTickForPane(pane)}
          completedBar={draft ? null : getCompletedBarForPane(pane)}
          height={height}
          paneType={pane.type}
          strike={pane.strike}
          expiry={pane.expiry}
          right={pane.right as 'CE' | 'PE' | undefined}
          liveFromTs={pane.liveFromTs}
          reloadKey={pane.reloadKey ?? 0}
          onReselectStrike={!draft && pane.type === 'options' && sim.sessionInstrumentType === 'options'
            && (sim.sessionState === 'running' || sim.sessionState === 'paused')
            ? () => reselectPaneStrike(pane.id) : undefined}
          onManualRefresh={!draft && sim.sessionType === 'real' && sim.sessionId ? () => {
            const sessionId = sim.sessionId!
            void api.refreshRealWallet(sessionId)
              .then(wallet => { sim.applyWalletSnapshot(sessionId, wallet); sim.incrementWalletRefreshKey() })
              .catch(error => setBrokerError(String(error)))
          } : undefined}
          currentSimTime={draft ? null : (sim.latestEquityTick?.time ?? null)}
          isActive={pane.id === activePaneId}
          onActivate={() => { setActivePaneId(pane.id) }}
          trades={draft ? [] : paneTradingData.get(pane.id)?.trades}
          markerSessionKey={chartSessionKey}
          openOrders={draft ? [] : paneTradingData.get(pane.id)?.orders}
          targetProfitStrategies={runningStrategies}
          strategyPaneActive={!draft && (sim.sessionState === 'running' || sim.sessionState === 'paused') && (
            pane.type === 'equity' || (pane.expiry === sim.sessionExpiry &&
              pane.strike === (pane.right === 'CE' ? sim.sessionStrikeCE : sim.sessionStrikePE))
          )}
          strategyPosition={pane.type === 'equity' ? sim.position : pane.right === 'CE' ? sim.positionCE : sim.positionPE}
          strategyPositionCE={sim.positionCE}
          strategyPositionPE={sim.positionPE}
          onCancelPricePick={cancelPricePick}
          onPriceSelect={((missingSlPick?.paneId === pane.id && missingSlPick.sessionId === sim.sessionId)
            || (contextMenuOrderPick && contextMenuOrderPick.sessionId === sim.sessionId && matchesChartContract(contextMenuOrderPick,pane))
            || ((pricePickOrderId || tpPickActive || utpPickActive || lpPickActive) && pricePickOrigin?.sessionId === sim.sessionId && matchesChartContract(pricePickOrigin,pane)))
            ? price => { setActivePaneId(pane.id); handleChartPriceSelect(price, pane) }
            : null}
          pricePickLabel={missingSlPick?.paneId === pane.id ? `Click stop-loss price for ${missingSlPick.quantity}` : contextMenuOrderPick ? `⊕ Click for ${contextMenuOrderPick.orderType === 'TARGET_PERCENT' ? 'Sizing Target (market entry)' : contextMenuOrderPick.orderType === 'TARGET' ? 'Target' : 'Limit'} Price` : undefined}
          onContextMenu={draft ? undefined : (price, screenX, screenY, ctx) => handleChartContextMenu(price, screenX, screenY, ctx, pane.id)}
          historicalDays={historicalDays}
          onMaximize={() => setMaximizedPaneId(isMaximized ? null : pane.id)}
          isMaximized={isMaximized}
          headerEnd={!draft && guardrailSessionId ? (
            <ChartGuardrailMenu
              chart={chartGuardrailKey(pane.type === 'options' ? pane.right : null)}
              optionsSession={sim.sessionInstrumentType === 'options'}
              state={chartGuardrails}
              onSetAveraging={(enabled, mode) => setChartAveraging(chartGuardrailKey(pane.type === 'options' ? pane.right : null), enabled, mode)}
              onArmBarLock={(want, intervalMin) => armChartBarLock(chartGuardrailKey(pane.type === 'options' ? pane.right : null), want, intervalMin)}
            />
          ) : undefined}
          swapTargets={swapTargets.length > 0 ? swapTargets : undefined}
          position={draft ? undefined : getPositionForPane(pane)}
          positionLevelsMatch={!draft && (pane.type === 'equity'
            ? sim.sessionInstrumentType === 'equity'
            : sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options'
              ? true
              : pane.expiry === sim.sessionExpiry && pane.strike === (pane.right === 'CE' ? sim.sessionStrikeCE : sim.sessionStrikePE))}
          pnl={draft ? 0 : getPnlForPane(pane)}
          pnlAvailable={sim.sessionType !== 'real' || getPositionForPane(pane).side === 'FLAT' || getTickForPane(pane) !== null}
          pnlPctMode={pnlPctMode}
          pnlDisplay={pnlDisplay}
          pnlTargetLevels={tradingDisplay.pnlTargetLevels}
          sessionCapital={draft ? 0 : sim.sessionCapital}
          brokeragePerOrder={sim.brokeragePerOrder}
          aggregatePnl={draft ? undefined : totalDayPnl}
          onIntervalChange={(minutes) => handlePaneIntervalChange(pane.id, minutes)}
          onCandlesChange={draft ? undefined : (candles) => handlePaneCandlesChange(pane.id, candles)}
          ratioCandles={draft ? null : ratioCandlesByPane.get(pane.id)}
          ratioMode={tradingRocRatioMode}
          onRatioIndicatorsChange={keys => handleRatioIndicatorsChange(pane.id, keys)}
          initialVisibleRange={savedChartRangeKey ? chartRanges[savedChartRangeKey] ?? null : null}
          onVisibleRangeChange={savedChartRangeKey ? (range) => {
            setChartRanges(current => {
              if (current[savedChartRangeKey]?.from === range.from && current[savedChartRangeKey]?.to === range.to) {
                return current
              }
              return { ...current, [savedChartRangeKey]: range }
            })
          } : undefined}
        />
      </div>
    )
  }

  if (showChartStructures) {
    return <ChartStructures onClose={() => setShowChartStructures(false)} />
  }

  if (showPlaybook) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: 'var(--app-height, 100vh)', overflow: 'hidden', background: '#0d1117' }}>
        <Playbook onClose={() => setShowPlaybook(false)} onDrill={(category, strategy) => { setPracticeDrill({ category, strategy }); setShowPlaybook(false); setShowPatternLibrary(true) }} />
      </div>
    )
  }

  const renderLayout = () => {
    const gap = 4
    const maxH = chartPaneHeight(columnHeight, websiteChartRenderer, 1)

    // Maximize is handled inline per-layout rather than with a separate top-level
    // branch. Keeping the same flex container structure means the pane wrapper div's
    // DOM parent never changes, so React never unmounts/remounts Chart components.
    // Non-maximized panes get display:none — still mounted, liveWindowRef preserved.

    if (layoutPreset === 1) {
      const h = maxH
      return panes[0] ? renderPane(panes[0], Math.max(160, h)) : null
    }

    if (layoutPreset === 2) {
      const h = rowHeight
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap }}>
          {panes.slice(0, 2).map(p => {
            if (maximizedPaneId === null) return renderPane(p, h)
            return renderPane(p, maxH, p.id === maximizedPaneId ? undefined : { display: 'none' })
          })}
        </div>
      )
    }

    if (layoutPreset === 3) {
      // Row 1: full-width top pane; Row 2: two half-width panes
      if (maximizedPaneId !== null) {
        const maxInRow2 = panes[1]?.id === maximizedPaneId || panes[2]?.id === maximizedPaneId
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap }}>
            {panes[0] && renderPane(panes[0], maxH, panes[0].id === maximizedPaneId ? undefined : { display: 'none' })}
            <div style={{ display: maxInRow2 ? 'flex' : 'none', gap }}>
              {panes[1] && renderPane(panes[1], maxH, panes[1].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
              {panes[2] && renderPane(panes[2], maxH, panes[2].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
            </div>
          </div>
        )
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap }}>
          {panes[0] && renderPane(panes[0], rowHeight)}
          <div style={{ display: 'flex', gap }}>
            {panes[1] && renderPane(panes[1], rowHeight, { flex: 1 })}
            {panes[2] && renderPane(panes[2], rowHeight, { flex: 1 })}
          </div>
        </div>
      )
    }

    // layout 4: 2×2 grid
    if (layoutPreset === 4) {
      if (maximizedPaneId !== null) {
        const maxInRow1 = panes[0]?.id === maximizedPaneId || panes[1]?.id === maximizedPaneId
        const maxInRow2 = panes[2]?.id === maximizedPaneId || panes[3]?.id === maximizedPaneId
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap }}>
            <div style={{ display: maxInRow1 ? 'flex' : 'none', gap }}>
              {panes[0] && renderPane(panes[0], maxH, panes[0].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
              {panes[1] && renderPane(panes[1], maxH, panes[1].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
            </div>
            <div style={{ display: maxInRow2 ? 'flex' : 'none', gap }}>
              {panes[2] && renderPane(panes[2], maxH, panes[2].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
              {panes[3] && renderPane(panes[3], maxH, panes[3].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' })}
            </div>
          </div>
        )
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap }}>
          <div style={{ display: 'flex', gap }}>
            {panes[0] && renderPane(panes[0], rowHeight, { flex: 1 })}
            {panes[1] && renderPane(panes[1], rowHeight, { flex: 1 })}
          </div>
          <div style={{ display: 'flex', gap }}>
            {panes[2] && renderPane(panes[2], rowHeight, { flex: 1 })}
            {panes[3] && renderPane(panes[3], rowHeight, { flex: 1 })}
          </div>
        </div>
      )
    }

    // Helper: maximize-aware wrapper for a 2-row layout
    const render2RowLayout = (
      topPanes: number[], bottomPanes: number[],
      topRowStyle?: React.CSSProperties, topPaneStyles?: Record<number, React.CSSProperties>,
    ) => {
      if (maximizedPaneId !== null) {
        const maxInTop = topPanes.some(i => panes[i]?.id === maximizedPaneId)
        const maxInBottom = bottomPanes.some(i => panes[i]?.id === maximizedPaneId)
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap }}>
            <div style={{ display: maxInTop ? 'flex' : 'none', gap, ...topRowStyle }}>
              {topPanes.map(i => panes[i] && renderPane(panes[i], maxH,
                { ...(topPaneStyles?.[i] ?? { flex: 1 }), ...(panes[i].id === maximizedPaneId ? {} : { display: 'none' }) }))}
            </div>
            <div style={{ display: maxInBottom ? 'flex' : 'none', gap }}>
              {bottomPanes.map(i => panes[i] && renderPane(panes[i], maxH,
                panes[i].id === maximizedPaneId ? { flex: 1 } : { flex: 1, display: 'none' }))}
            </div>
          </div>
        )
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap }}>
          <div style={{ display: 'flex', gap, ...topRowStyle }}>
            {topPanes.map(i => panes[i] && renderPane(panes[i], rowHeight, topPaneStyles?.[i] ?? { flex: 1 }))}
          </div>
          <div style={{ display: 'flex', gap }}>
            {bottomPanes.map(i => panes[i] && renderPane(panes[i], rowHeight, { flex: 1 }))}
          </div>
        </div>
      )
    }

    // layout 5: Equal — top row 3 equal, bottom row 2 equal
    // ┌─────┬─────┬─────┐
    // │  1  │  2  │  3  │
    // ├─────┴─────┼─────┤
    // │     4     │  5  │
    // └───────────┴─────┘
    if (layoutPreset === 5) return render2RowLayout([0, 1, 2], [3, 4])

    // layout 6: Wide Right — top [left half=1 pane, right half=2 side-by-side], bottom 2 equal
    // ┌───────┬───┬───┐
    // │       │ 2 │ 3 │
    // │   1   ├───┴───┤
    // ├───────┼───────┤
    // │   4   │   5   │
    // └───────┴───────┘
    if (layoutPreset === 6) {
      return render2RowLayout([0, 1, 2], [3, 4], undefined, { 0: { flex: 1 }, 1: { flex: 0.5 }, 2: { flex: 0.5 } })
    }

    // layout 7: 1+3 — top 1 full-width, bottom 3 equal
    // ┌─────────────────┐
    // │        1        │
    // ├───────┬─────┬───┤
    // │   2   │  3  │ 4 │
    // └───────┴─────┴───┘
    if (layoutPreset === 7) return render2RowLayout([0], [1, 2, 3])
  } // end renderLayout

  const idle = sim.sessionState === 'idle' || sim.sessionState === 'ended'

  if (showSwing) return <><SwingPortfolioPanel key={authUser.userId} request={swingRequest} subscribe={swingSubscribe} brokerRevision={swingBrokerRevision} onConnectBroker={broker=>{if(broker==='kotak')setShowSwingKotakLogin(true)}} loadSymbols={swingSymbols} renderChart={SwingChart} paneBarExtras={<ChartRendererSetting />} surface="website" onAnalyse={id=>{setSwingAnalysisPortfolio(id);setShowAnalysis(true)}} onDetach={() => {setShowSwing(false);setShowAnalysis(false)}} />{showSwingKotakLogin&&<KotakTOTPModal onCancel={()=>setShowSwingKotakLogin(false)} onSuccess={()=>{setShowSwingKotakLogin(false);setSwingBrokerRevision(n=>n+1)}}/>}{showAnalysis&&<TradeAnalysis key={swingAnalysisPortfolio} initialPortfolioId={swingAnalysisPortfolio} onClose={()=>setShowAnalysis(false)} historicalDays={historicalDays}/>}</>

  if (showPatternLibrary) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: 'var(--app-height, 100vh)', overflow: 'hidden' }}>
        {/* Minimal header for Pattern Library */}
        <div style={{
          padding: '8px 16px', background: '#161b22', borderBottom: '1px solid #30363d',
          display: 'flex', alignItems: 'center', gap: 12,
        }}>
          <span style={{ fontSize: 16, fontWeight: 700, color: '#58a6ff' }}>TradeMatangi</span>
          <AppWindowControls />
          <button
            onClick={() => setShowPatternLibrary(false)}
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#8b949e', borderRadius: 6, padding: '4px 10px',
              fontSize: 12, cursor: 'pointer',
            }}
          >
            ← Back to Trading
          </button>
          <NotificationHeadline onOpenHistory={onOpenMessages} />
          <span style={{ fontSize: 12, color: '#484f58' }}>{authUser.accountName?.trim() || authUser.email}</span>
          <button onClick={onLogout}
            style={{ background: 'none', border: '1px solid #30363d', color: '#8b949e', borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer' }}>
            Sign out
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <PatternLibrary practice={{ startPractice, blockedReason: practiceBlockedReason, reviewSessionId: practiceReviewId, onReviewOpened: () => setPracticeReviewId(null), drill: practiceDrill, onDrillUsed: () => setPracticeDrill(null) }} />
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'var(--app-height, 100vh)', overflow: 'hidden' }}>
      {sim.realClosing && <div role="status" style={{ padding: '8px 20px', background: '#442b16', color: '#ffd8a8' }}>Closing Real session… Waiting for broker confirmation.</div>}
      {workspaceRestoreError && <div role="alert" style={{ padding: '8px 20px', background: '#442b16', color: '#ffd8a8' }}>
        {workspaceRestoreError} <button onClick={() => setWorkspaceRestoreAttempt(value => value + 1)}>Retry recovery</button>
      </div>}
      {/* Header */}
      <div className="website-header" style={{
        padding: '10px 20px', background: headerAlert === 'red' ? '#7f1d1d' : headerAlert === 'orange' ? '#9a4a0b' : '#161b22', borderBottom: '1px solid #30363d',
        display: 'flex', alignItems: 'center', gap: 12,
      }}>
        <span style={{ fontSize: 18, fontWeight: 700, color: '#58a6ff' }}>TradeMatangi</span>
        <AppWindowControls />
        {sim.group && <SessionSwitcher group={sim.group} selectedSessionId={sim.sessionId}
          onSelect={(id) => { if (addingSession) cancelAddSession(); sim.selectGroupMember(id).catch(() => {}) }}
          onRename={async (id, alias) => { if (!sim.groupId) return; await api.renameSessionGroupMember(sim.groupId, id, alias); await sim.refreshGroup() }}
          onAdd={beginAddSession} />}
        {sim.sessionState !== 'idle' && !sim.group && (
          <button onClick={beginAddSession} style={{ color: '#58a6ff', background: '#161b22', border: '1px dashed #30363d', borderRadius: 5, padding: '4px 7px', cursor: 'pointer', fontSize: 11 }}>
            + Add Session
          </button>
        )}
        <NotificationHeadline onOpenHistory={onOpenMessages} />
        {sim.practice && sim.sessionState !== 'idle' && (
          <div data-testid="practice-badge" style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#0d2238', border: '1px solid #1f6feb', borderRadius: 6, padding: '4px 10px', fontSize: 12, color: '#79c0ff' }}
            title="A practice run: its trades are kept apart from your normal replays and Performance totals">
            <span>Practice: {sim.practice.strategy}{sim.stepwise ? ' · Stepwise' : ''}</span>
            {sim.sessionState === 'ended' && sim.sessionId && (
              <button onClick={() => { setPracticeReviewId(sim.sessionId); setShowPatternLibrary(true) }}
                style={{ background: '#1f6feb', border: 'none', color: '#fff', borderRadius: 4, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>
                Review practice
              </button>
            )}
          </div>
        )}
        {sim.sessionState !== 'idle' && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6,
            background: '#161b22', border: '1px solid #30363d',
            borderRadius: 6, padding: '4px 10px', fontSize: 12,
          }}>
            <span style={{ color: '#8b949e' }}>Day P&L</span>
            <span style={{
              fontWeight: 700, fontVariantNumeric: 'tabular-nums',
              color: pnlDisplayColor(totalDayPnl, pnlDisplay, sim.sessionCapital, totalDayPnl),
            }}>
              {formatPnlDisplay(totalDayPnl, pnlDisplay, sim.sessionCapital, totalDayPnl)}
            </span>
            {sim.prevDayPnl !== 0 && !milestonesMode && (
              <span style={{ color: '#484f58', fontSize: 10, fontVariantNumeric: 'tabular-nums' }}>
                (prev {formatPnlDisplay(sim.prevDayPnl, pnlDisplay, sim.sessionCapital, totalDayPnl)})
              </span>
            )}
          </div>
        )}
        <NavIconButton icon={showBrowse ? 'trading' : 'browse'} active={showBrowse} onClick={() => { setShowGames(false); setShowBrowse(value => !value) }}
          label={showBrowse ? 'Back to Trading' : 'Browse — read-only charts: any symbol, any day, side by side'} />
        <span id={BROWSE_HEADER_SLOT} style={{ display: 'inline-flex' }} />
        <NavIconButton icon="games" active={showGames} onClick={() => { setShowBrowse(false); setShowGames(value => !value) }}
          label={showGames ? 'Close Games' : 'Games — practice tools for speed, memory, attention and trading skills'} />
        <NavIconButton icon="swing" onClick={() => setShowSwing(true)} label="Swing portfolio — hold positions across days" />
        {sim.sessionId && (sim.sessionState === 'running' || sim.sessionState === 'paused') && <TradingSafetyActions sessionId={sim.sessionId} sessionType={sim.sessionType} onOrdersRequested={async sessionId => { if (simRef.current.sessionId === sessionId) await simRef.current.refreshOpenOrders(sessionId) }} />}
        {(sim.sessionState === 'running' || sim.sessionState === 'paused') && sim.sessionId && (
          <GuardrailMenu
            flags={guardrailFlags}
            onToggle={async (name, active) => {
              try { setGuardrailFlags(await api.setSessionGuardrails(sim.sessionId!, { [name]: active })) } catch (e) { flashError(e, 'Guardrails') }
            }}
            blockRect={blockRect}
            blockRectArmed={blockRectArmed}
            onDrawBlockRect={() => {
              const sessionId = sim.sessionId!
              armBlockRect(async drawn => {
                try {
                  setBlockRect(await api.setBlockRect(sessionId, { ...blockRectTarget(drawn.instrument), ...blockRectBounds(drawn.points), interval_secs: drawn.intervalSecs }))
                  flashMessage('Block rectangle on: orders are blocked until a bar closes outside the box.', 'warning', 'Guardrails')
                } catch (e) { flashError(e, 'Guardrails') }
              })
              flashMessage('Block rectangle: pick the Rectangle tool and draw the box on a chart, around the current price.', 'info', 'Guardrails')
            }}
            onCancelBlockRect={disarmBlockRect}
            onClearBlockRect={async () => {
              try { await api.clearBlockRect(sim.sessionId!); setBlockRect(null) } catch (e) { flashError(e, 'Guardrails') }
            }}
          />
        )}
        {(sim.sessionState === 'running' || sim.sessionState === 'paused') && !guardrailPopup?.type && (
          <button
            onClick={async () => {
              if (!sim.sessionId) return
              try {
                const result = await api.triggerBlock(sim.sessionId)
                setGuardrailPopup({ type: 'BLOCK', reason: result.reason })
              } catch (e) {
                const msg = e instanceof Error ? e.message : 'Block failed'
                flashError(e, 'Guardrails')
                if (msg.includes('BAN')) setGuardrailPopup({ type: 'BAN', reason: msg })
              }
            }}
            title="Trigger BLOCK guardrail — pause trading for n bars"
            style={{
              background: '#3d1f1f', border: '1px solid #f0883e', color: '#f0883e',
              borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer', fontWeight: 600,
            }}
          >
            BLOCK
          </button>
        )}
        <WalletWidget date={sim.date} mode={walletMode} sessionId={sim.sessionState === 'running' || sim.sessionState === 'paused' ? sim.sessionId : null} refreshKey={sim.walletRefreshKey} onWalletSnapshot={sim.applyWalletSnapshot} />
        <NavIconButton icon="analysis" onClick={() => setShowAnalysis(true)} label="Trade Analysis" />
        <NavIconButton icon="patterns" active={showPatternLibrary} onClick={() => setShowPatternLibrary(p => !p)}
          label="Pattern Library — annotate and study trade setups" />
        <NavIconButton icon="structures" active={showChartStructures} onClick={() => setShowChartStructures(p => !p)}
          label="Chart Structures — browse daily market structure classifications" />
        <NavIconButton icon="playbook" active={showPlaybook} onClick={() => setShowPlaybook(p => !p)}
          label="Playbook — your researched strategies: define, measure, improve" />
        {/* Show/hide session controls — only when session is active */}
        {(sim.sessionState === 'running' || sim.sessionState === 'paused') && (
          <>
            {!sessionControlsVisible && (
              <>
                {sim.sessionState === 'running' && !sim.stepwise && (
                  <button onClick={sim.pauseSession} style={{
                    background: '#161b22', border: '1px solid #30363d', color: '#8b949e',
                    borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer',
                  }}>⏸ Pause</button>
                )}
                {sim.sessionState === 'paused' && (
                  <button onClick={sim.resumeSession} style={{
                    background: '#161b22', border: '1px solid #30363d', color: '#8b949e',
                    borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer',
                  }}>▶ Resume</button>
                )}
                <button onClick={sim.stopSession} style={{
                  background: '#3d1010', border: '1px solid #8b1a1a', color: '#f85149',
                  borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer',
                }}>■ Stop</button>
              </>
            )}
            <button
              onClick={() => setSessionControlsVisible(v => !v)}
              title={sessionControlsVisible ? 'Hide session controls for more chart space' : 'Show session controls'}
              style={{
                background: '#161b22', border: '1px solid #30363d',
                color: '#8b949e', borderRadius: 6, padding: '4px 10px',
                fontSize: 12, cursor: 'pointer',
              }}
            >
              {sessionControlsVisible ? '▲ Controls' : '▼ Controls'}
            </button>
          </>
        )}
        {/* Recording + Snapshot controls — only shown when a session is active */}
        {(sim.sessionState === 'running' || sim.sessionState === 'paused') && sim.sessionId && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, position: 'relative' }}>
            {/* Dropdown toggle */}
            <button
              onClick={() => setRecDropdownOpen(v => !v)}
              title="Recording & Snapshot options"
              style={{
                background: '#161b22', border: '1px solid #30363d',
                color: '#8b949e', borderRadius: 6, padding: '4px 10px',
                fontSize: 12, cursor: 'pointer', fontWeight: 600,
              }}
            >
              📸 REC ▼
            </button>
            {/* Dropdown menu */}
            {recDropdownOpen && (
              <div style={{
                position: 'absolute', top: '100%', left: 0, zIndex: 100,
                background: '#161b22', border: '1px solid #30363d',
                borderRadius: 6, padding: '4px 0', minWidth: 160,
                marginTop: 4, boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
              }}>
                {recordingState === 'idle' && (
                  <button
                    onClick={() => {
                      setRecDropdownOpen(false)
                      const filename = `TradeMatangi_${sim.symbol}_${sim.date}_${sim.sessionType}.webm`
                      startRecording(filename)
                    }}
                    style={{
                      display: 'block', width: '100%', textAlign: 'left',
                      background: 'none', border: 'none',
                      color: '#f85149', padding: '6px 12px',
                      fontSize: 12, cursor: 'pointer',
                    }}
                  >
                    ● Screen Recording
                  </button>
                )}
                <button
                  onClick={() => {
                    setRecDropdownOpen(false)
                    if (snapshotActive) stopSnapshots()
                    else startSnapshots()
                  }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    background: 'none', border: 'none',
                    color: snapshotActive ? '#3fb950' : '#d29922',
                    padding: '6px 12px',
                    fontSize: 12, cursor: 'pointer',
                  }}
                >
                  {snapshotActive ? '⏹' : '📸'} Event Snapshot
                </button>
              </div>
            )}
            {/* Screen recording active controls */}
            {(recordingState === 'recording' || recordingState === 'paused') && (
              <>
                <span style={{
                  fontSize: 14,
                  color: recordingState === 'recording' ? '#f85149' : '#d29922',
                  animation: recordingState === 'recording' ? 'recBlink 1s step-start infinite' : 'none',
                }}>
                  {recordingState === 'recording' ? '●' : '⏸'}
                </span>
                {recordingState === 'recording' ? (
                  <button onClick={pauseRecording} title="Pause recording"
                    style={{
                      background: '#21262d', border: '1px solid #30363d',
                      color: '#c9d1d9', borderRadius: 6, padding: '4px 8px',
                      fontSize: 12, cursor: 'pointer',
                    }}>
                    ⏸ Pause
                  </button>
                ) : (
                  <button onClick={resumeRecording} title="Resume recording"
                    style={{
                      background: '#21262d', border: '1px solid #30363d',
                      color: '#c9d1d9', borderRadius: 6, padding: '4px 8px',
                      fontSize: 12, cursor: 'pointer',
                    }}>
                    ▶ Resume
                  </button>
                )}
                <button onClick={stopRecording} title="Stop recording and save file"
                  style={{
                    background: '#3d1010', border: '1px solid #8b1a1a',
                    color: '#f85149', borderRadius: 6, padding: '4px 8px',
                    fontSize: 12, cursor: 'pointer',
                  }}>
                  ⏹ Stop
                </button>
              </>
            )}
            {recordingState === 'requesting' && (
              <button disabled
                style={{
                  background: '#21262d', border: '1px solid #30363d',
                  color: '#484f58', borderRadius: 6, padding: '4px 10px',
                  fontSize: 12, cursor: 'not-allowed',
                }}>
                Requesting…
              </button>
            )}
            {/* Snapshot active indicator */}
            {snapshotActive && (
              <span style={{ fontSize: 11, color: '#3fb950', fontWeight: 600 }}>📸 Snapping</span>
            )}
          </div>
        )}
        {showInstall && <InstallAppControl />}
        <SettingsModal
          date={sim.date}
          isAdmin={authUser.isAdmin}
          isRealTradingUser={isRealTradingUser}
          sessionActive={sim.sessionState === 'running' || sim.sessionState === 'paused'}
          onWalletReset={sim.incrementWalletRefreshKey}
          walletMode={walletMode}
          onAttachRealSession={async id => { await sim.attachToActiveSession(id, true) }}
          onSizingModeChange={(mode, fr, rr, slPct, qt) => {
            setSizingMode(mode)
            setFundsRatios(fr)
            setRiskRatios(rr)
            setDefaultSlPct(slPct)
            setQuantityTiers(qt)
          }}
          onTargetDeviationChange={setTargetDeviationPct}
          onBrokerageChange={setBrokeragePerOrder}
          onStrategySettingsChange={(intervalSecs, triggerType, deviationPct, bkMode, bufTicks, onlyInProfit) => {
            setStratIntervalSecs(intervalSecs)
            setAutostopTriggerType(triggerType)
            setAutostopDeviationPct(deviationPct)
            setBreakevenMode(bkMode)
            setTargetProfitBufferTicks(bufTicks)
            setAggrSlOnlyInProfit(onlyInProfit)
          }}
          onHistoricalDaysChange={setHistoricalDays}
          onGuardRailSettingsChange={setGuardRailSettings}
          onAutoStartSnapshotsChange={setAutoStartSnapshots}
          onAutoStartRecordingChange={setAutoStartRecording}
          onStepwiseLabelingPopupChange={setStepwiseLabelingPopup}
          onLabelingModeChange={setLabelModeByType}
          onTradingIndicatorSettingsChange={(ratioMode) => {
            setTradingRocRatioMode(ratioMode)
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#484f58' }}>
          <span>{authUser.accountName?.trim() || authUser.email}</span>
          <button
            onClick={onLogout}
            style={{ background: 'none', border: '1px solid #30363d', color: '#8b949e', borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer' }}
          >
            Sign out
          </button>
        </div>
      </div>

      {/* Browse: read-only charts, a symbol and a day per pane (the landing view when no session is running) */}
      {/* (Not mounted while Analysis is open on top of it: one set of charts on screen at a time.) */}
      {showBrowse && !showAnalysis && <Suspense fallback={null}><BrowseWorkspace userId={authUser.userId} /></Suspense>}
      {/* Games: a fixed overlay like Browse. The trading layout below stays mounted while a session runs. */}
      {showGames && !showAnalysis && <Suspense fallback={null}><GamesWorkspace sessionKind={idle ? 'none' : sim.sessionType === 'real' ? 'real' : sim.sessionType === 'paper' ? 'paper' : 'sim'} /></Suspense>}

      {/* Trade Analysis modal */}
      {showAnalysis && (
        <TradeAnalysis onClose={() => setShowAnalysis(false)} historicalDays={historicalDays} />
      )}

      {/* Stepwise Label Popup — shown at bar boundary when a round-trip completed.
          Only renders when the user's labeling mode for stepwise is 'popup'. */}
      {stepwiseLabels && stepwiseLabels.length > 0 && sim.sessionId
        && stepwiseLabelingPopup
        && currentLabelMode('stepwise') === 'popup' && (
        <StepwiseLabelPopup
          sid={sim.sessionId}
          date={sim.date}
          symbol={sim.symbol}
          roundTrips={stepwiseLabels.map(l => ({ right: l.right, pnl: 0, round_trip_index: l.round_trip_index }))}
          onDone={() => setStepwiseLabels(null)}
        />
      )}

      {/* Session Controls — layout/pane controls injected inline via extraControls */}
      <div style={{ display: sessionControlsVisible ? 'block' : 'none' }}>
      <SessionControls
        onStepwiseModeChange={setStartStepwise}
        key={addingSession ? `add:${addSessionSymbol}` : `active:${sim.sessionId ?? 'idle'}:${sim.symbol}`}
        sessionState={addingSession ? 'idle' : sim.sessionState}
        activeSessionType={addingSession ? undefined : sim.sessionType}
        currentSymbol={addingSession ? addSessionSymbol : sim.symbol}
        currentDate={addingSession ? addSessionDate : sim.date}
        onSymbolChange={addingSession ? setAddSessionSymbol : sim.updateSymbol}
        onDateChange={addingSession ? setAddSessionDate : sim.updateDate}
        onStart={handleStart}
        onStop={sim.stopSession}
        onPause={sim.pauseSession}
        onResume={sim.resumeSession}
        onOptionsReady={addingSession ? (() => {}) : handleOptionsReady}
        lastStartedContext={sim.lastStartedContext}
        isRealTradingUser={isRealTradingUser || authUser.isAdmin}
        stepwise={addingSession ? false : sim.stepwise}
        barPaused={addingSession ? false : sim.barPaused}
        barIndex={addingSession ? 0 : sim.barIndex}
        totalBars={addingSession ? 0 : sim.totalBars}
        onNextBar={wrappedNextBar}
        addMode={addingSession}
        lockedSpeed={sim.group?.speed ?? null}
        extraControls={<>
          <div style={{ width: 1, height: 16, background: '#30363d', margin: '0 4px' }} />

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            Layout:
            <select
              value={layoutPreset}
              onChange={e => handleLayoutChange(Number(e.target.value) as LayoutPreset)}
              style={{ background: '#161b22', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 6, padding: '3px 8px', fontSize: 12 }}
            >
              <option value={1}>1 Pane</option>
              <option value={2}>2 Panes</option>
              <option value={3}>3 Panes</option>
              <option value={4}>4 Panes</option>
              <option value={5}>5 Panes — Equal</option>
              <option value={6}>5 Panes — Wide R</option>
              <option value={7}>4 Panes — 1+3</option>
            </select>
          </label>

          <div style={{ width: 1, height: 16, background: '#30363d', margin: '0 4px' }} />

          <span style={{ fontSize: 12, color: '#484f58' }}>Add:</span>

          {(instrumentType === 'options' || sim.sessionInstrumentType === 'options') && (
            <>
              <select
                value={addPaneType}
                onChange={e => setAddPaneType(e.target.value as 'equity' | 'CE' | 'PE')}
                style={{ background: '#161b22', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 6, padding: '3px 8px', fontSize: 12 }}
              >
                <option value="equity">Underlying</option>
                <option value="CE">Call (CE)</option>
                <option value="PE">Put (PE)</option>
              </select>
              {addPaneType !== 'equity' && (
                <>
                  {(() => {
                    const isIndex = sim.symbol === 'NIFTY' || sim.symbol === 'BSESEN'
                    const strikeMode = localStorage.getItem('maxPriceMode') ?? 'otm'
                    if (isIndex && strikeMode === 'threshold') {
                      return (
                        <span style={{ fontSize: 11, color: '#484f58' }}>
                          max ₹{(localStorage.getItem('maxPriceThresholdCE') ?? '50')}
                        </span>
                      )
                    }
                    return (
                      <label style={{ fontSize: 12, color: '#8b949e', display: 'flex', alignItems: 'center', gap: 4 }}>
                        OTM:
                        <input
                          type="number" value={addOffset} min={-10} max={10}
                          onChange={e => setAddOffset(parseInt(e.target.value) || 0)}
                          style={{ background: '#161b22', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 6, padding: '3px 6px', fontSize: 12, width: 52 }}
                        />
                      </label>
                    )
                  })()}
                </>
              )}
              {addPaneType === 'equity' && (
                <select
                  value={addInterval}
                  onChange={e => setAddInterval(Number(e.target.value))}
                  style={{ background: '#161b22', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 6, padding: '3px 8px', fontSize: 12 }}
                >
                  {INTERVAL_OPTIONS.map(m => <option key={m} value={m}>{m}m</option>)}
                </select>
              )}
            </>
          )}

          {instrumentType === 'equity' && sim.sessionInstrumentType !== 'options' && (
            <select
              value={addInterval}
              onChange={e => setAddInterval(Number(e.target.value))}
              style={{ background: '#161b22', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 6, padding: '3px 8px', fontSize: 12 }}
            >
              {INTERVAL_OPTIONS.map(m => <option key={m} value={m}>{m}m</option>)}
            </select>
          )}

          <button
            onClick={addPane}
            disabled={(instrumentType === 'options' || sim.sessionInstrumentType === 'options') && addPaneType !== 'equity' && !optionsReady && !sim.sessionExpiry}
            style={{ background: '#21262d', border: '1px solid #30363d', color: '#8b949e', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer' }}
          >+ Add</button>

          {(instrumentType === 'options' || sim.sessionInstrumentType === 'options') && (
            <span style={{ fontSize: 11, color: '#484f58' }}>
              {activeRight ? `Active: ${activeRight}` : 'Click a CE/PE pane to trade'}
            </span>
          )}
        </>}
      />
      </div>

      {/* GuardRail popup */}
      {guardrailPopup && (
        <GuardRailPopup
          type={guardrailPopup.type}
          reason={guardrailPopup.reason}
        />
      )}

      {/* Broker error banner (paper trading) */}
      {/* Only when the feed needs attention (connecting, reconnecting, unavailable, or a fallback provider): a healthy feed takes no row from the chart. */}
      {sim.sessionType !== 'real' && feedNotice(liveFeed) && <div role="status" style={{ fontSize: 11, color: '#8b949e', padding: '3px 12px' }}>{feedNotice(liveFeed)}</div>}
      {/* Main content */}
      <div ref={mainContentRef} style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {/* Chart column */}
        <div
          style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '4px 12px' }}
        >
          {/* While Browse covers an idle trading screen its charts are not mounted, so they download nothing in the background. */}
          {(showBrowse || showGames) && idle ? null : renderLayout()}
        </div>

        {/* Right sidebar — collapsible */}
        {rightPanelCollapsed ? (
          <div style={{
            width: 32, display: 'flex', flexDirection: 'column', alignItems: 'center',
            padding: '12px 4px', borderLeft: '1px solid #30363d', gap: 8,
          }}>
            <button
              onClick={() => setRightPanelCollapsed(false)}
              title="Show trading panel"
              style={{
                background: '#161b22', border: '1px solid #30363d',
                color: '#8b949e', borderRadius: 6, padding: '6px 2px',
                fontSize: 10, cursor: 'pointer', writingMode: 'vertical-rl',
                letterSpacing: 1,
              }}
            >◀ Panel</button>
          </div>
        ) : (
        <div style={{
          width: 240, padding: 12, display: 'flex', flexDirection: 'column',
          gap: 12, overflowY: 'auto', borderLeft: '1px solid #30363d',
        }}>
          <button
            onClick={() => setRightPanelCollapsed(true)}
            title="Hide trading panel for more chart space"
            style={{
              background: '#161b22', border: '1px solid #30363d',
              color: '#8b949e', borderRadius: 6, padding: '3px 8px',
              fontSize: 11, cursor: 'pointer', alignSelf: 'flex-end',
            }}
          >▶ Collapse</button>
          <TradePanel
            sessionState={sim.sessionState}
            currentPrice={tradePanelPrice}
            position={tradePanelPosition}
            pnl={tradePanelPnl}
            pnlAvailable={tradePanelPnlAvailable}
            sessionPnl={sim.sessionState !== 'idle' && sim.sessionState !== 'ended' ? netDayPnl : undefined}
            activeRight={instrumentType === 'options' ? activeRight : undefined}
            activeLabel={activeLabel}
            pnlPctMode={pnlPctMode}
            pnlDisplay={pnlDisplay}
            dayPnl={totalDayPnl}
            sessionCapital={sim.sessionCapital}
            positionMarginRate={instrumentType === 'equity' ? 0.2 : 1}
            sizingMode={sizingMode}
            sessionId={sim.sessionId}
            pendingExitLabels={sim.pendingExitLabels}
            openLegs={openLegs}
            savedEntryRtKeys={sim.savedEntryRtKeys}
            activeEntryStrategies={sim.activeEntryStrategies}
            onSaveEntry={currentLabelMode(sim.sessionType) !== 'off' ? handleSaveEntry : undefined}
            onSaveExit={currentLabelMode(sim.sessionType) !== 'off' ? handleSaveExit : undefined}
          />

          {/* Combined P&L for options (both CE + PE) — collapsible */}
          {instrumentType === 'options' && sim.sessionState !== 'idle' && sim.sessionState !== 'ended' && (
            <div style={{
              background: '#161b22', border: '1px solid #30363d', borderRadius: 8,
              padding: '8px 14px', fontSize: 12,
            }}>
              <div
                onClick={() => setCombinedPnlOpen(o => !o)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}
              >
                <span style={{ color: '#8b949e', fontSize: 11 }}>{combinedPnlOpen ? '▾' : '▸'}</span>
                <span style={{ color: '#8b949e' }}>Combined P&L</span>
                <span style={{
                  marginLeft: 'auto', fontWeight: 700, fontSize: 14,
                  color: pnlDisplayColor(sim.pnl, pnlDisplay, sim.sessionCapital, totalDayPnl),
                  fontVariantNumeric: 'tabular-nums',
                }}>
                  {milestonesMode ? formatPnlDisplay(sim.pnl, pnlDisplay, sim.sessionCapital, totalDayPnl) : pnlPctMode && sim.sessionCapital > 0
                    ? `${sim.pnl >= 0 ? '+' : ''}${((sim.pnl / sim.sessionCapital) * 100).toFixed(2)}%`
                    : `${sim.pnl >= 0 ? '+' : ''}${sim.pnl.toFixed(2)}`
                  }
                </span>
              </div>
              {combinedPnlOpen && !idle && !milestonesMode && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {sim.sessionType === 'paper' && sim.sessionInstrumentType === 'options' ? (
                    openOptionContracts.length > 0
                      ? openOptionContracts.map(contract => (
                        <div key={`${contract.right}:${contract.strike}:${contract.expiry}`} style={{ color: '#8b949e', fontSize: 11 }}>
                          {contract.right} {contract.strike} · {contract.expiry}: <span style={{ color: '#e6edf3' }}>
                            {contract.position.side} {contract.position.quantity}
                          </span>
                        </div>
                      ))
                      : <div style={{ color: '#8b949e', fontSize: 11 }}>No open option positions</div>
                  ) : <>
                  <div style={{ color: '#8b949e', fontSize: 11 }}>
                    CE pos: <span style={{ color: '#e6edf3' }}>{sim.positionCE.side}</span>
                    {sim.positionCE.side !== 'FLAT' && ` ${sim.positionCE.quantity}`}
                  </div>
                  <div style={{ color: '#8b949e', fontSize: 11 }}>
                    PE pos: <span style={{ color: '#e6edf3' }}>{sim.positionPE.side}</span>
                    {sim.positionPE.side !== 'FLAT' && ` ${sim.positionPE.quantity}`}
                  </div>
                  </>}
                </div>
              )}
            </div>
          )}

          <div style={{ borderTop: '1px solid #21262d', paddingTop: 12 }}>
            <OrderPanel
              sessionState={sim.sessionState}
              currentPrice={tradePanelPrice}
              currentPriceCE={sim.currentPriceCE}
              currentPricePE={sim.currentPricePE}
              openOrders={sim.openOrders}
              position={tradePanelPosition}
              sizingMode={sizingMode}
              fundsRatios={fundsRatios}
              riskRatios={riskRatios}
              quantityTiers={quantityTiers}
              highTierDisabled={highTierDisabled}
              defaultSlPct={defaultSlPct}
              sessionCapital={sim.sessionCapital}
              sessionType={sim.sessionType}
              targetDeviationPct={targetDeviationPct}
              instrumentType={instrumentType}
              lotSize={sim.lotSize}
              activeRight={instrumentType === 'options' ? activeRight : undefined}
              positionCE={sim.positionCE}
              positionPE={sim.positionPE}
              runningStrategies={runningStrategies}
              autostopTriggerType={autostopTriggerType}
              autostopDeviationPct={autostopDeviationPct}
              breakevenMode={breakevenMode}
              targetProfitBufferTicks={targetProfitBufferTicks}
              aggrSlOnlyInProfit={aggrSlOnlyInProfit}
              onPlaceOrder={(side, orderType, price, quantity, opts) =>
                {
                  const right = opts.right ?? tradingActiveRight
                  if (sim.sessionType === 'paper' || sim.sessionType === 'real') {
                    if (instrumentType === 'options') {
                      const strike = right === 'CE' ? sim.sessionStrikeCE : right === 'PE' ? sim.sessionStrikePE : null
                      if (!right || strike == null || sim.sessionExpiry == null) {
                        return Promise.reject(new Error('Select a live option contract before placing an order'))
                      }
                      return sim.placeOrder(side, orderType, price, quantity, {
                        ...opts,
                        right,
                        ...(sim.sessionType === 'paper' ? { strike, expiry: sim.sessionExpiry } : {}),
                        target_deviation_pct: targetDeviationPct,
                      })
                    }
                  }
                  return sim.placeOrder(side, orderType, price, quantity, {
                    ...opts, ...(right ? { right } : {}), target_deviation_pct: targetDeviationPct,
                  })
                }
              }
              onCancelOrder={sim.cancelOrder}
              onForceCancelOrder={orderId => sim.cancelOrder(orderId, true)}
              onSplitOrder={sim.splitOrder}
              onConvertOrder={async (orderId, newOrderType, price) => {
                const updated = await api.convertOrder(sim.sessionId!, orderId, newOrderType, price)
                sim.bulkUpdateOrders([updated])
                if (updated.broker_conversion?.state === 'failed' || updated.broker_conversion?.state === 'unknown') {
                  throw new Error(updated.broker_conversion.message ?? 'Kotak has not confirmed conversion; original type retained')
                }
              }}
              onUpdateOrder={async (orderId, triggerPrice, limitPrice, quantity) => {
                await sim.updateOrder(orderId, triggerPrice, limitPrice, targetDeviationPct, quantity)
              }}
              onRequestPricePick={orderId => {
                const order = sim.openOrders.find(o => o.order_id === orderId)
                const pane = panes.find(p => p.id === activePaneId)
                setPricePickOrigin({sessionId:sim.sessionId!,...(order ? {type:order.right?'options':'equity',right:order.right,strike:order.strike,expiry:order.expiry} : pane ?? {type:'equity'})})
                setPricePickOrderId(orderId)
                setInjectedEditPrice(null)
              }}
              injectedEditPrice={injectedEditPrice}
              onRequestTpPick={right => { const pane=panes.find(p=>p.id===activePaneId); if(right)setPricePickOrigin({sessionId:sim.sessionId!,type:'options',right,strike:right==='CE'?sim.sessionStrikeCE:sim.sessionStrikePE,expiry:sim.sessionExpiry}); else if(pane)setPricePickOrigin({sessionId:sim.sessionId!,...pane}); setTpPickActive(true); setInjectedTpPrice(null) }}
              injectedTpPrice={injectedTpPrice}
              onRequestUtpPick={() => { setPricePickOrigin({sessionId:sim.sessionId!,type:'equity'}); setUtpPickActive(true); setInjectedUtpPrice(null) }}
              injectedUtpPrice={injectedUtpPrice}
              onRequestLpPick={right => { const pane=panes.find(p=>p.id===activePaneId); if(right)setPricePickOrigin({sessionId:sim.sessionId!,type:'options',right,strike:right==='CE'?sim.sessionStrikeCE:sim.sessionStrikePE,expiry:sim.sessionExpiry}); else if(pane)setPricePickOrigin({sessionId:sim.sessionId!,...pane}); setLpPickActive(true); setInjectedLpPrice(null) }}
              injectedLpPrice={injectedLpPrice}
              onStartStrategy={handleStartStrategy}
              onCancelAllStrategies={handleCancelAllStrategies}
              onCancelStrategy={handleCancelStrategy}
              onUpdateStrategySize={async (id, size) => { if (!sim.sessionId) return; await api.updateStrategySize(id, sim.sessionId, size); strategySyncVersionRef.current++; setRunningStrategies(prev => prev.map(s => s.strategy_id === id ? { ...s, target_profit_size: size } : s)) }}
              onUpdateStrategyPrice={handleUpdateStrategyPrice}
              onBulkUpdateSL={handleBulkUpdateSL}
              onBulkConvert={handleBulkConvert}
              onGuardRailBlocked={(type, reason) => setGuardrailPopup({ type, reason })}
              onSnapshotEvent={captureSnapshot}
            />
          </div>
          <TradeHistory
            trades={sim.trades}
            historicalTrades={sim.historicalTrades}
            sessionType={sim.sessionType}
            brokerOrders={brokerOrdersSnapshot?.sessionId === sim.sessionId ? brokerOrdersSnapshot.orders : undefined}
            onRefresh={sim.sessionId ? async () => {
              const sessionId = sim.sessionId!
              try {
                const result = await api.reconcileKotakOrders(sessionId)
                if (simRef.current.sessionId !== sessionId) return
                sim.applyBrokerSnapshot(sessionId, result)
                setBrokerOrdersSnapshot({ sessionId, orders: result.orders })
                setBrokerError(result.wallet_error ?? null)
              } catch (error) {
                if (simRef.current.sessionId === sessionId) setBrokerError(error instanceof Error ? error.message : String(error))
              }
              // Also re-fetch round-trips/labels so the GuardRails High-tier
              // gate re-evaluates immediately against fresh closed-trade P&L,
              // independent of whether a new trade ever re-triggers the
              // automatic fetch effect again.
              try {
                const [rts, lbs] = await Promise.all([api.getRoundTrips(sessionId), api.getLabels(sessionId)])
                if (simRef.current.sessionId === sessionId) { setRoundTrips(rts); setTradeLabels(lbs) }
              } catch { /* transient; the automatic fetch effect's own retry will catch up */ }
            } : undefined}
            roundTrips={roundTrips}
            labels={tradeLabels}
            pnlPctMode={pnlPctMode}
            hidePnl={milestonesMode}
            sessionCapital={sim.sessionCapital}
          />
        </div>
        )}
      </div>

      <AIChatPanel
        sessionId={sim.sessionId}
        userId={authUser.userId}
        symbol={sim.symbol || null}
        strikeCe={sim.sessionStrikeCE}
        strikePe={sim.sessionStrikePE}
      />

      {/* Right-click context menu */}
      {contextMenu && (
        <ChartContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          price={contextMenu.price}
          actions={contextMenuActions}
          onClose={() => setContextMenu(null)}
        />
      )}

      {reselectConfirm && (
        <ConfirmModal
          message={reselectConfirm.message}
          onYes={() => { reselectConfirm.resolve(true); setReselectConfirm(null) }}
          onNo={() => { reselectConfirm.resolve(false); setReselectConfirm(null) }}
        />
      )}

      {contextMenuEntryTicket && <ChartEntryTicket ref={contextMenuEntryTicketRef} ticket={contextMenuEntryTicket} fundsRatios={fundsRatios} riskRatios={riskRatios} quantityTiers={quantityTiers} highTierDisabled={highTierDisabled} instrumentType={instrumentType} sessionType={sim.sessionType} onChange={setContextMenuEntryTicket} onSubmit={submitContextMenuEntry} onClose={() => setContextMenuEntryTicket(null)} />}
    </div>
  )
}
