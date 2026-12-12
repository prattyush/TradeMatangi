import { createDesktopBehaviorApi } from './behaviorApi'
import { needsExitLabel } from './pendingLabels'
import type { TargetSize } from '../../shared/charts/targetSize'
import { DEFAULT_MAX_LOSS_PCT, DEFAULT_MAX_WIN_PCT, pnlMilestone } from '../../shared/pnlMilestone'
import { useRiskSwitch } from '../../shared/useRiskSwitch'
import BehaviorManagerModal from '../../shared/analysis/behavior/BehaviorManagerModal'
import BehaviorPicker from '../../shared/analysis/behavior/BehaviorPicker'
import { useBehaviorData } from '../../shared/analysis/behavior/useBehaviorData'
import StatsPanel from '../../shared/deepdive/ui/StatsPanel'
import { feedNotice } from '../../shared/liveFeedNotice'
import type { StatsAllEntry } from '../../shared/deepdive/types'
import { readableError, type BehaviorApi } from '../../shared/analysis/behavior/types'
import { allIndicators, drawingTools, indicatorLabel } from '../../shared/charts/catalogue'
import { useCandleAlert, type CandleAlertClock } from '../../shared/useCandleAlert'
import { headerAlertColor, maxSizeAlertActive, type SizedPosition } from '../../shared/maxSizeAlert'
import { browserSwingSubscribe } from "../../shared/swingStream";
import { nativeSwingSubscribe } from "./swingStream";
import { recordFeedReceipt, startPerformanceDiagnostics } from '../../frontend/src/services/performanceDiagnostics'
import NotificationCenter, { NotificationIcon, type HistoryRequest } from "../../shared/NotificationCenter"
import { flashError, flashGuardrail, flashMessage, setNotificationAccount } from "../../shared/notifications"
import KotakLoginDialog from './KotakLoginDialog'
import {updateDayScreens,pinnedSwingPortfolio} from './swingScreens'
import SwingWindow from './SwingWindow'
import SwingChart from './SwingChart'
import type { SwingChartProps } from '../../shared/SwingWorkspace'
import { type SwingRequest } from '../../shared/SwingPortfolioPanel'
import { SymbolSearch } from '../../shared/SymbolSearch'
import { mergeRealTradingDayStatus } from "../../frontend/src/services/realTradingDayState"
import type { RealTradingDayStatus } from "../../frontend/src/services/api"
import { useRecording } from "../../shared/useRecording"
import { desktopRecordingSessions } from "../../shared/recordingClocks"
import { requiredContracts, primaryLinkedScreen } from "./sessionContracts"
import { premiumPresetsFor } from '../../shared/optionPremiumPresets'
import { metadataQuery } from './optionMetadata'
import { tileHistoryAllowed } from '../../shared/charts/historyTools'
import { BoundedHistoryCache, browseCandles, browseHistoryPath, browseHorizonDays, mergeHistory, oldestDate, type BrowseHistoryPage, type UnderlyingHistoryPage } from './historyPaging'
import { strategySettingsPayload, settingsWalletContext } from './settingsFields'
import { accountSettingsRequest } from './desktopSettingsRequest'
import { parseGuardrailError } from './guardrailFeedback'
import GuardrailMenu from '../../shared/GuardrailMenu'
import ChartGuardrailMenu, { chartGuardrailKey, type AveragingMode, type BarLockWant, type ChartGuardrailKey } from '../../shared/ChartGuardrailMenu'
import { armBlockRect, blockRectBounds, blockRectTarget, disarmBlockRect, isBlockRectArmed, onBlockRectArmChange } from '../../shared/charts/blockRectArm'
import { DesktopSettingsModal, type ChartSettings } from './DesktopSettingsModal'
import { ToolbarIcon } from './ToolbarIcon'
import { ToolbarActionButton } from './ToolbarActionButton'
import { TradingRefresh, TRADING_RECONCILE_MS } from './tradingRefresh'
import { TradingSseDecoder, TradingStreamController, TradingStreamDrain, TradingStreamLifecycle } from './tradingStream'
import { bounded, createWindowCloser, controlledScreens, SAVE_TIMEOUT_MS, journalKey, recoverState, type RecoveryJournal } from './windowLifecycle'
import { StepInput } from './StepInput'
import { availableExitQuantity, isStopOrder, orderBusy, orderPosition } from './orderEditing'
import { retainedPanes, aboveCapNotices, compactLayout, type PreparedSession } from './sessionPreparation'
import { practiceTiles, type PracticeLaunch } from './tools/practice/launch'
import { patternName } from '../../shared/analysis/patternName'
import { tradeOutcome, type TradeOutcomeTone } from '../../shared/tradeOutcome'
import { snapStartTime } from '../../shared/practice/model'
import { FloatingOrderWindow, type FloatingOrderDraft } from './FloatingOrderWindow'
import { ticketSizingPayload, ticketSizingLabel, switchTicketSizing, ticketQuantityTiers, TICKET_SIZING_CHOICES } from './ticketSizing'
import { entryUnavailableReason, equityEntryEnabled, entryQuantity, instrumentLotSize, validateEntryStop } from './tradingInstrument'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, emit, emitTo } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ChartTile } from './ChartTile'
import { replayCandles } from './chartState'
import { shouldConsumeDrawingCommand } from './drawingState'
import type { Candle, DesktopOrder, DesktopPosition, DesktopTrade, DesktopTradingSnapshot } from './contracts'
import { TileErrorBoundary } from './TileErrorBoundary'
import { aggregateLiveTileCandles, appendLiveTick, reconcileLiveTicks, sanitizeCandles } from './liveCandles'
import { LiveEventJournal, applyLiveStreamPayloadToSnapshot, cleanLiveSnapshot, sameLiveTileConfiguration, type LiveSnapshot, type LiveTileState } from './liveStreamState'
import { isDesktopTradingSnapshot } from './paperTradingState'
import { shouldShowMessage, useDismissMessage } from './useDismissMessage'
import { mergeScreenDraft, screenContentKey, type ScreenDraft } from './screenConflict'
import { enqueueScreenSave, saveScreenRecord } from './screenSave'

const DesktopAnalysis = lazy(() => import('./DesktopAnalysis'))
const ToolsView = lazy(() => import('./tools/ToolsView'))
const TileHistoryView = lazy(() => import('./TileHistoryView'))

interface HistoricalPage { candles: Candle[]; available?: boolean; unavailable_reason?: string }
interface Instrument { symbol: string; display_name: string; exchange: string; chart_type?: string; option_eligible: boolean; supported_intervals: number[] }
interface Catalogue { instruments: Instrument[] }
interface OptionMetadata { expiries: string[]; strike_interval: number; rights: string[]; available: boolean; unavailable_reason?: string }
interface TileConfig { id: string; kind: 'spot' | 'option'; symbol: string; interval: string; tradingDate: string; expiry: string; strike: string; right: string; selection_mode?: 'manual' | 'max_price'; max_price?: number | null }
type Layout = '1' | '2-side' | '2-stacked' | '3-wide-top' | '4-grid' | '4-one-three' | '5-equal' | '5-wide-right'
interface Screen { id: string; persistedId?: string; revision?: number; name: string; tiles: TileConfig[]; layout: Layout; saved?: PersistedScreenState }
interface PersistedScreenState extends Record<string, unknown> { workspace_kind?: 'swing'; portfolio_id?:string; linked_primary_id?: string; linked_group_id?: string; id?: string; layout?: Layout; tiles?: TileConfig[]; indicators?: Record<string, string[]>; activeToolTileId?: string; mode?: DesktopMode; live_enabled?: boolean; session_id?: string; run_id?: string; live_stream_id?: string; owned?: boolean; run_date?: string; start_time?: string; speed?: string; tools_collapsed?: boolean }
interface DesktopScreenRecord { screen_id: string; name: string; state: PersistedScreenState; revision: number; order: number; active?: boolean }
interface ReplaySnapshot { run_id: string; event_id: number; cursor: number; state: string; mode: string; bar_index: number; interval_seconds: number; tile_states: Array<{ tile_id: string; availability: string; interval_minutes?: number; candle?: Candle }> }
const replaySnapshotFromStream = (value: unknown): ReplaySnapshot | null => {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  if (item.type === 'batch' && Array.isArray(item.events)) {
    for (const event of [...item.events].reverse()) {
      const snapshot = replaySnapshotFromStream(event)
      if (snapshot) return snapshot
    }
    return null
  }
  if (typeof item.run_id === 'string' && typeof item.cursor === 'number' && Array.isArray(item.tile_states)) return item as unknown as ReplaySnapshot
  return replaySnapshotFromStream(item.payload)
}

interface TileSwap { dir: string; label: string; onClick: () => void }
interface DesktopStreamSnapshot<T> { key: string; last_event_id: number; latest_payload: T | null; connection: 'connected' | 'reconnecting' | 'offline' | 'authentication_required'; events_dropped?: boolean }
interface DesktopRoundTrip { index: number; right: string | null; strike?: number | null; expiry?: string | null; entry_trades: Array<Record<string, unknown>>; exit_trades: Array<Record<string, unknown>>; pnl: number }
interface DesktopTradeLabel { round_trip_index: number; expected_category: string; expected_strategy: string; actual_category: string; actual_strategy: string; entry_tag: string; exit_tag: string }
interface DesktopTradeLabelState { completed: DesktopRoundTrip[]; open: DesktopRoundTrip[]; labels: DesktopTradeLabel[] }
interface DesktopLabelMetadata { categories: string[]; strategies: string[]; entry_tags: string[]; exit_tags: string[]; /** Phase 26: the user's Deep Dive percentages, shown beside the Expected Pattern; absent on an older server. */ deep_dive?: StatsAllEntry[] }
type DesktopLabelMetadataStatus = 'idle' | 'loading' | 'ready' | 'error'
const emptyLabelMetadata: DesktopLabelMetadata = { categories: [], strategies: [], entry_tags: [], exit_tags: [] }
interface DesktopTradingCandidate { status: 'none' | 'active' | 'checkpoint' | 'existing' | 'stopped' | 'remote'; active?: DesktopTradingSnapshot | null; stopped?: DesktopTradingSnapshot | null; checkpoint?: { current_time: number; current_bar_index: number; desktop_mode?: string } | null; existing_session_id?: string | null }
type DesktopTradingStreamPayload = DesktopTradingSnapshot | Record<string, unknown> | null
interface DrawingCommand { id: number; tool: string }
interface DrawingAction { id: number; action: 'delete' | 'hide' | 'lock' }
type DrawingMode = 'once' | 'repeat'
type ConversionTarget = 'LIMIT' | 'STOPLOSS' | 'TARGET'
type ChartOrderType = 'MARKET' | 'TARGET_PERCENT' | 'LIMIT' | 'TARGET' | 'AUTO_STOP' | 'AUTO_STOP_LIMIT'
type OrderAction = 'FILL_MISSING_SL' | 'USE_SL_BUY' | 'USE_SL_SELL' | 'BULK_LIMIT' | 'BULK_MOVE_SL' | 'START_TARGET_PROFIT' | 'START_RISK_FREE_TARGET' | 'START_TARGET_PROFIT_HALF' | 'START_TARGET_PROFIT_3Q' | 'START_UNDERLYING_TARGET_HALF' | 'START_UNDERLYING_TARGET_3Q' | 'START_LOCK_PROFIT' | 'START_AGGRESSIVE_SL' | 'START_BREAKEVEN' | 'START_UNDERLYING_TARGET' | 'START_UNDERLYING_SL' | 'START_UNDERLYING_SL_HALF' | 'START_UNDERLYING_SL_3Q'
interface TradeTicket { tile: TileConfig; side: 'BUY' | 'SELL'; slPrice: number; orderType: ChartOrderType | null; anchor: { x: number; y: number }; sizeKey?: string; sessionId: string; settings: DesktopTradingSnapshot['settings'] }
interface UnderlyingStrategyTicket { targetProfitSize?: TargetSize; strategyType: 'UnderlyingTargetProfit' | 'UnderlyingStoploss'; price: number; anchor: { x: number; y: number } }
type PricePickAction = { label?: string; orderId?: string; conversion?: ConversionTarget; ticket?: TradeTicket; missingSl?: { tile: TileConfig; requestId: string; quantity: number }; draft?: { tileId: string; contractKey: string; sessionId: string; apply: (price: number) => void } }
type DesktopMode = 'Browse' | 'Paper' | 'Real' | 'Replay' | 'Stepwise'
const isHistoricalTradingMode = (value: string) => value === 'Stepwise' || value === 'Replay'
const isLiveTradingMode = (value: string) => value === 'Paper' || value === 'Real'
const isTradingMode = (value: string) => isLiveTradingMode(value) || isHistoricalTradingMode(value)
const paperMarketDate = () => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const part = (type: string) => parts.find(value => value.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
const paperMarketTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date())
declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: Record<string, unknown>) => void
          prompt: (callback?: (notification: { isNotDisplayed: () => boolean }) => void) => void
          cancel: () => void
        }
      }
    }
  }
}

const historyCache = new BoundedHistoryCache()
type Api = <T,>(path: string, params?: URLSearchParams) => Promise<T>
const GOOGLE_CLIENT_ID = '249337992826-jm174i5bqdhr4bfqpmip44gnnp4eo2eh.apps.googleusercontent.com'
const fallbackCatalogue: Instrument[] = [{ symbol: 'NIFTY', display_name: 'NIFTY 50', exchange: 'NSE', chart_type: 'index', option_eligible: true, supported_intervals: [1, 3, 5, 15, 30, 60] }]
const defaultChartSettings: ChartSettings = { background: '#151a23', textColor: '#aeb8ca', gridColor: '#ffffff', gridOpacity: 0.12, gridStyle: 'solid', gridSize: 1, movingAverageType: 'MA', movingAveragePeriods: '5,10,20', showChartInfo: true, liveProvider: 'breeze', horizontalLineColor: '#facc15', horizontalLineWidth: 2, trendLineColor: '#60a5fa', trendLineWidth: 2, drawingLineColor: '#60a5fa', drawingLineWidth: 2, drawingFillColor: '#60a5fa', drawingFillOpacity: 0.16 }
const PAPER_STREAM_POLL_MS = 500
const isMissingSession = (error: unknown) => /\(404(?:\s|\))/.test(String(error)) && /Session not found|Trading request failed/i.test(String(error))
const isMissingReplayRun = (error: unknown) => /\(404(?:\s|\))/.test(String(error)) && /Replay run was not found|Replay display not found/i.test(String(error))
const isMissingLiveStream = (error: unknown) => /\(404(?:\s|\))/.test(String(error)) && /Live|desktop request/i.test(String(error))
const noIndicators: string[] = []
// Stable empty-array sentinels: nothing downstream mutates these in place, so
// sharing one reference across renders/instances avoids forcing a fresh
// allocation (and the effect re-runs that go with it) on every "absent" case.
const noLiveTicks: Candle[] = []
const noTrades: DesktopTrade[] = []
const reportOptionEntryDiagnostic = (payload: Record<string, unknown>) => {
  if ('__TAURI_INTERNALS__' in window) void invoke('record_desktop_renderer_diagnostic', { kind: 'option_entry_unavailable', payload }).catch(() => undefined)
}
const newTile = (): TileConfig => ({ id: crypto.randomUUID(), kind: 'spot', symbol: 'NIFTY', interval: '3', tradingDate: '2026-05-06', expiry: '', strike: '', right: 'CE' })
const newScreen = (number: number): Screen => ({ id: crypto.randomUUID(), name: `Screen ${number}`, layout: '1', tiles: [newTile()] })
const placeNearPoint = (x: number, y: number, width: number, height: number) => {
  const preferredLeft = x + 10 + width <= window.innerWidth - 8 ? x + 10 : x - width - 10
  const preferredTop = y + 10 + height <= window.innerHeight - 8 ? y + 10 : y - height - 10
  return {
    left: Math.max(8, Math.min(preferredLeft, window.innerWidth - width - 8)),
    top: Math.max(56, Math.min(preferredTop, window.innerHeight - height - 8)),
  }
}

const canonicalKey = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalKey).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalKey(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const instrumentKeyForTile = (tile: TileConfig, catalogue: Instrument[]): string => {
  const item = catalogue.find(entry => entry.symbol === tile.symbol) ?? fallbackCatalogue[0]
  const instrument = tile.kind === 'option' ? { kind: 'option', exchange: item.exchange, underlying: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right } : { kind: item.chart_type ?? 'equity', exchange: item.exchange, symbol: tile.symbol }
  return canonicalKey(instrument)
}

const contractKeyForTile = (tile: TileConfig): string | null => {
  if (tile.kind !== 'option' || !tile.expiry || !tile.strike || !tile.right) return null
  return `${tile.symbol}:${tile.expiry}:${Number(tile.strike)}:${tile.right.toUpperCase()}`
}

const swapTargetsForLayout = (layout: Layout, index: number): Array<{ target: number; dir: string; label: string }> => {
  const targets: Array<{ target: number; dir: string; label: string }> = []
  const add = (target: number, dir: string, label: string) => targets.push({ target, dir, label })
  if (layout === '4-grid') {
    if (index === 0) { add(1, '→', 'Swap with chart to the right'); add(2, '↓', 'Swap with chart below') }
    else if (index === 1) { add(0, '←', 'Swap with chart to the left'); add(3, '↓', 'Swap with chart below') }
    else if (index === 2) { add(3, '→', 'Swap with chart to the right'); add(0, '↑', 'Swap with chart above') }
    else if (index === 3) { add(2, '←', 'Swap with chart to the left'); add(1, '↑', 'Swap with chart above') }
  } else if (layout === '4-one-three') {
    if (index === 0) add(1, '↓', 'Swap with bottom-left chart')
    else if (index === 1) { add(2, '→', 'Swap with chart to the right'); add(0, '↑', 'Swap with top chart') }
    else if (index === 2) { add(1, '←', 'Swap with chart to the left'); add(3, '→', 'Swap with chart to the right'); add(0, '↑', 'Swap with top chart') }
    else if (index === 3) { add(2, '←', 'Swap with chart to the left'); add(0, '↑', 'Swap with top chart') }
  } else if (layout === '5-equal' || layout === '5-wide-right') {
    if (index === 0) { add(1, '→', 'Swap with chart to the right'); add(3, '↓', 'Swap with chart below') }
    else if (index === 1) { add(0, '←', 'Swap with chart to the left'); add(2, '→', 'Swap with chart to the right'); add(4, '↓', 'Swap with chart below') }
    else if (index === 2) { add(1, '←', 'Swap with chart to the left'); add(4, '↓', 'Swap with chart below') }
    else if (index === 3) { add(4, '→', 'Swap with chart to the right'); add(0, '↑', 'Swap with chart above') }
    else if (index === 4) { add(3, '←', 'Swap with chart to the left'); add(1, '↑', 'Swap with chart above') }
  }
  return targets
}

const positionForTile = (tile: TileConfig, snapshot?: DesktopTradingSnapshot | null): DesktopPosition | null => {
  if (!snapshot) return null
  const contractKey = contractKeyForTile(tile)
  if (contractKey) return snapshot.positions_by_contract?.[contractKey] ?? null
  if (tile.kind === 'option') return snapshot.positions[tile.right as 'CE' | 'PE'] ?? null
  return snapshot.positions.equity ?? null
}

const paperStreamEvents = (payload: DesktopTradingStreamPayload): Record<string, unknown>[] => {
  if (!payload || typeof payload !== 'object') return []
  const maybeBatch = payload as { type?: unknown; events?: unknown }
  if (maybeBatch.type === 'batch' && Array.isArray(maybeBatch.events)) {
    return maybeBatch.events.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
  }
  return [payload as Record<string, unknown>]
}


export function DesktopOpenOrders({ orders, onUpdate, onCancel, onSplit, lotSize, snapshot, readOnly = false, priceForOrder, onPickPrice, onCancelPick }: { orders: DesktopOrder[]; lotSize: number; snapshot?: DesktopTradingSnapshot | null; onSplit: (order: DesktopOrder, operationId: string) => Promise<void>; onUpdate: (order: DesktopOrder, price: number, quantity: number) => Promise<void>; onCancel: (order: DesktopOrder, force?: boolean) => Promise<void>; readOnly?: boolean; priceForOrder?: (order: DesktopOrder) => number; onPickPrice?: (order: DesktopOrder, apply: (price: number) => void) => void; onCancelPick?: () => void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [price, setPrice] = useState('')
  const [quantity, setQuantity] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const splitRequests = useRef<Record<string, string>>({})
  useDismissMessage(error, setError, 10_000)
  useEffect(() => { if (editing && !orders.some(order => order.order_id === editing && !orderBusy(order))) setEditing(null) }, [orders, editing])
  useEffect(() => { onCancelPick?.(); return () => onCancelPick?.() }, [editing, onCancelPick])
  const beginEdit = (order: DesktopOrder) => { setEditing(order.order_id); setPrice(String(order.order_type === 'LIMIT' ? order.limit_price : order.trigger_price)); setQuantity(String(order.quantity)); setError('') }
  const save = async (order: DesktopOrder) => {
    const nextPrice = Number(price), nextQuantity = Number(quantity)
    if (!Number.isFinite(nextPrice) || nextPrice <= 0 || !Number.isInteger(nextQuantity) || nextQuantity <= 0) { setError('Enter a positive price and whole quantity.'); return }
    if (orderBusy(order)) { setError('Order operation is pending; wait for reconciliation'); return }
    const step = order.right ? Math.max(1, lotSize) : 1
    const max = availableExitQuantity(order, orderPosition(order, snapshot), orders, order.order_id) + (order.broker_filled_quantity ?? 0)
    if (isStopOrder(order) && nextQuantity !== order.quantity && (nextQuantity % step !== 0 || nextQuantity <= (order.broker_filled_quantity ?? 0) || nextQuantity > max)) { setError(`Quantity must be complete lots of ${step}, above filled quantity and at most ${max}`); return }
    onCancelPick?.(); setBusy(true); setError('')
    try { await onUpdate(order, nextPrice, nextQuantity); setEditing(null) } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  const cancel = async (order: DesktopOrder, force = false) => {
    onCancelPick?.(); setBusy(true); setError('')
    try { await onCancel(order, force); if (editing === order.order_id) setEditing(null) } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  const forceCancel = (order: DesktopOrder) => {
    if (window.confirm("This order's broker confirmation couldn't be resolved. Force-cancel it locally anyway? This will be flagged for review against the broker's own order book.")) void cancel(order, true)
  }
  const split = async (order: DesktopOrder) => {
    onCancelPick?.(); setBusy(true); setError('')
    const operationId = splitRequests.current[order.order_id] ?? crypto.randomUUID()
    splitRequests.current[order.order_id] = operationId
    try { await onSplit(order, operationId); delete splitRequests.current[order.order_id]; setEditing(null) }
    catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  return <section className="desktop-open-orders"><strong>Open Orders ({orders.length})</strong>{orders.length === 0 && <span>No pending orders</span>}{orders.map(order => <div className="desktop-open-order" key={order.order_id}><span>{order.symbol}{order.strike ? ` ${order.strike}${order.right ?? ''}` : ''}</span>{order.split_operation && ['prepared', 'modifying', 'submitting', 'unknown', 'failed'].includes(order.split_operation.state) && <small role="status">{order.split_operation.message ?? 'Split pending broker confirmation; refresh broker orders'}</small>}<span>{order.side} · {order.is_stoploss ? 'SL' : order.order_type} · {order.quantity} @ {(order.order_type === 'LIMIT' ? order.limit_price : order.trigger_price).toFixed(2)}</span>{!readOnly && (editing === order.order_id ? <div className="desktop-order-edit"><label>Price<div className="desktop-order-price-controls"><StepInput aria-label="Order price" onClick={() => onPickPrice?.(order, value => setPrice(value.toFixed(2)))} min={0.01} step={0.25} value={price} onValue={value => { onCancelPick?.(); setPrice(value) }} disabled={busy} /><button type="button" aria-label="Pick order edit price on chart" title="Click a price on this order's chart" disabled={busy || !onPickPrice} onClick={() => onPickPrice?.(order, value => setPrice(value.toFixed(2)))}>⊕</button><button type="button" title="Use last traded price" aria-label="Use LTP for order edit" disabled={busy || !(Number(priceForOrder?.(order)) > 0)} onClick={() => { onCancelPick?.(); setPrice(Number(priceForOrder?.(order)).toFixed(2)) }}>LTP</button></div></label>{isStopOrder(order) && <label>Qty<StepInput aria-label="Order quantity" min={order.right ? lotSize : 1} step={order.right ? lotSize : 1} max={availableExitQuantity(order, orderPosition(order, snapshot), orders, order.order_id) + (order.broker_filled_quantity ?? 0)} value={quantity} onValue={setQuantity} disabled={busy} /><small>lot {order.right ? lotSize : 1} · max {availableExitQuantity(order, orderPosition(order, snapshot), orders, order.order_id) + (order.broker_filled_quantity ?? 0)}</small></label>}<button className="order-icon-button" aria-label="Save order edits" title="Save order edits" disabled={busy} onClick={() => void save(order)}>✓</button><button className="order-icon-button" aria-label="Cancel order edits" title="Cancel order edits" disabled={busy} onClick={() => setEditing(null)}>✕</button></div> : <div className="desktop-order-actions"><button disabled={busy || orderBusy(order)} onClick={() => beginEdit(order)}>Edit</button><button className="order-icon-button" aria-label="Split order" title="Split into two orders in whole lots" disabled={busy || (order.quantity - (order.broker_filled_quantity ?? 0)) < 2 * (order.right ? Math.max(1, lotSize) : 1) || ['prepared', 'modifying', 'submitting', 'unknown'].includes(order.split_operation?.state ?? '') || ['queued', 'modifying', 'cancelling', 'replacing', 'unknown'].includes(order.broker_conversion?.state ?? '')} onClick={() => void split(order)}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M8 14V9L3 4M8 9l5-5M1 4h4V0M11 0v4h4" /></svg></button><button disabled={busy} onClick={() => void cancel(order)}>Cancel</button><button disabled={busy} title="Force cancel (bypass broker confirmation)" onClick={() => forceCancel(order)}>Force Cancel</button></div>)}</div>)}{error && <small role="alert">{error}</small>}</section>
}

/** The class of a P&L text: green, red, or the default colour for a flat trade. */
const outcomeClass = (tone: TradeOutcomeTone) => tone === 'win' ? 'trade-buy' : tone === 'loss' ? 'trade-sell' : ''

function WorkspaceToolPanel({ toolsCollapsed, setToolsCollapsed, snapshot, tiles, activeTileId, setActiveTileId, activeTileLabel, activePosition, sessionCapital, positionMarginRate, indicators, toggleIndicator, clearIndicators, sendDrawing, sendDrawingAction, activeDrawingTool, drawingMode, setDrawingMode, tradeHistoryCount, onOpenTradeHistory, hideAmounts, labelState, labelMetadata, labelMetadataStatus, labelMetadataError, onReloadLabelMetadata, onSaveTradeLabel, behaviorApi, strategies, onCancelStrategy, onUpdateStrategyPrice, onUpdateStrategySize, tradingActive, ordersReadOnly, openOrders, orderLotSize, onSplitOrder, onUpdateOrder, onCancelOrder, priceForOrder, onPickPrice, onCancelPick }: { toolsCollapsed: boolean; setToolsCollapsed: (value: boolean) => void; snapshot: DesktopTradingSnapshot | null; tiles: TileConfig[]; activeTileId: string; setActiveTileId: (tileId: string) => void; activeTileLabel: string; activePosition: DesktopPosition | null; sessionCapital: number; positionMarginRate: number; indicators: string[]; toggleIndicator: (name: string) => void; clearIndicators: () => void; sendDrawing: (tool: string) => void; sendDrawingAction: (action: DrawingAction['action']) => void; activeDrawingTool: string | null; drawingMode: DrawingMode; setDrawingMode: (mode: DrawingMode) => void; tradeHistoryCount: number; hideAmounts?: boolean; onOpenTradeHistory: () => void; labelState: DesktopTradeLabelState | null; labelMetadata: DesktopLabelMetadata; labelMetadataStatus: DesktopLabelMetadataStatus; labelMetadataError: string; onReloadLabelMetadata: () => void; onSaveTradeLabel: (roundTrip: DesktopRoundTrip, fields: Partial<DesktopTradeLabel>, behaviors?: Record<string, boolean>) => Promise<void>; behaviorApi: BehaviorApi; strategies: DesktopTradingSnapshot['strategies']; onCancelStrategy: (strategyId: string) => void; onUpdateStrategySize: (strategyId: string, size: TargetSize) => void; onUpdateStrategyPrice: (strategyId: string, currentPrice: number) => void; tradingActive: boolean; ordersReadOnly: boolean; openOrders: DesktopOrder[]; orderLotSize: number; onSplitOrder: (order: DesktopOrder, operationId: string) => Promise<void>; onUpdateOrder: (order: DesktopOrder, price: number, quantity: number) => Promise<void>; onCancelOrder: (order: DesktopOrder, force?: boolean) => Promise<void>; priceForOrder: (order: DesktopOrder) => number; onPickPrice: (order: DesktopOrder, apply: (price: number) => void) => void; onCancelPick: () => void }) {
  const hasPosition = Boolean(activePosition && activePosition.side !== 'FLAT' && activePosition.quantity > 0)
  const walletPct = hasPosition && sessionCapital > 0 ? (activePosition!.quantity * activePosition!.avg_entry_price * positionMarginRate / sessionCapital) * 100 : null
  return <aside className="tool-panel" aria-label="Chart tools">
    <label>Chart<select value={activeTileId} onChange={event => setActiveTileId(event.target.value)}>{tiles.map((tile, index) => <option key={tile.id} value={tile.id}>{index + 1}. {tile.kind === 'option' ? `${tile.symbol} ${tile.strike}${tile.right}` : tile.symbol}</option>)}</select></label>
    <section className="desktop-position-panel"><strong>Position</strong><span className="desktop-position-instrument">{activeTileLabel}</span>{hasPosition ? <><span className={`desktop-position-side ${activePosition!.side === 'LONG' ? 'long' : 'short'}`}>{activePosition!.side} {activePosition!.quantity}</span><div className="desktop-position-metrics"><span>Avg entry <b>{activePosition!.avg_entry_price.toFixed(2)}</b></span><span>{walletPct === null ? '—' : `${walletPct.toFixed(1)}%`} <small>wallet</small></span></div></> : <span className="desktop-position-flat">FLAT</span>}</section>
    <button className="panel-clear tools-disclosure" aria-expanded={!toolsCollapsed} onClick={() => setToolsCollapsed(!toolsCollapsed)}>{toolsCollapsed ? '▸' : '▾'} Draw / Indicators</button>
    {!toolsCollapsed && <><section><strong>Draw</strong><div className="segmented"><button className={drawingMode === 'once' ? 'active' : ''} aria-pressed={drawingMode === 'once'} onClick={() => setDrawingMode('once')}>Once</button><button className={drawingMode === 'repeat' ? 'active' : ''} aria-pressed={drawingMode === 'repeat'} onClick={() => setDrawingMode('repeat')}>Repeat</button></div><div className="tool-grid icon-tool-grid">{drawingTools.map(item => <button key={item.tool} className={`tool-icon ${activeDrawingTool === item.tool ? 'active' : ''}`} aria-label={item.label} aria-pressed={activeDrawingTool === item.tool} data-tooltip={item.label} title={item.label} onClick={() => sendDrawing(item.tool)}>{item.icon}</button>)}</div><div className="tool-actions icon-actions"><button className="tool-icon" aria-label="Lock selected drawing" data-tooltip="Lock selected drawing" title="Lock selected drawing" onClick={() => sendDrawingAction('lock')}>🔒</button><button className="tool-icon" aria-label="Hide selected drawing" data-tooltip="Hide selected drawing" title="Hide selected drawing" onClick={() => sendDrawingAction('hide')}>◌</button><button className="tool-icon" aria-label="Delete selected drawing" data-tooltip="Delete selected drawing" title="Delete selected drawing" onClick={() => sendDrawingAction('delete')}>⌫</button></div></section>
    <section><strong>Indicators</strong><div className="tool-grid">{allIndicators.map(name => <button key={name} className={indicators.includes(name) ? 'active' : ''} aria-pressed={indicators.includes(name)} onClick={() => toggleIndicator(name)}>{indicatorLabel(name)}</button>)}</div></section></>}
    {tradingActive && <section><strong>Trading</strong><button className="panel-clear history-tool-button" title="Trade history" aria-label="Trade history" onClick={onOpenTradeHistory}>History {tradeHistoryCount ? `(${tradeHistoryCount})` : ''}</button><DesktopOpenOrders orders={openOrders} lotSize={orderLotSize} snapshot={snapshot} onSplit={onSplitOrder} readOnly={ordersReadOnly} onUpdate={onUpdateOrder} onCancel={onCancelOrder} priceForOrder={priceForOrder} onPickPrice={onPickPrice} onCancelPick={onCancelPick} />{labelState && <DesktopLabelPanel key={snapshot?.session.session_id} hideAmounts={hideAmounts} state={labelState} metadata={labelMetadata} metadataStatus={labelMetadataStatus} metadataError={labelMetadataError} onReloadMetadata={onReloadLabelMetadata} onSave={onSaveTradeLabel} behaviorApi={behaviorApi} sessionId={snapshot?.session.session_id ?? ''} />}{strategies.length > 0 && <div className="desktop-strategy-list"><strong>Running strategies</strong>{strategies.map(strategy => <div className="desktop-strategy-row" key={strategy.strategy_id}><span>{strategy.strategy_type} {strategy.right ?? ''}{strategy.strike ? ` ${strategy.strike}` : ''}{strategy.price ? ` @${strategy.price.toFixed(2)}` : ''}</span>{(strategy.strategy_type === 'TargetProfit' || strategy.strategy_type === 'UnderlyingTargetProfit' || strategy.strategy_type === 'UnderlyingStoploss') && <select aria-label="Edit take profit size" value={strategy.target_profit_size ?? 'full'} onChange={event => onUpdateStrategySize(strategy.strategy_id, event.target.value as TargetSize)}><option value="full">Full</option><option value="half">Half</option><option value="three_quarter">3/4</option></select>}{strategy.price !== undefined && strategy.price !== null && <button onClick={() => onUpdateStrategyPrice(strategy.strategy_id, strategy.price ?? 0)}>Move</button>}<button onClick={() => onCancelStrategy(strategy.strategy_id)}>Cancel</button></div>)}</div>}</section>}
    {!toolsCollapsed && <button className="panel-clear" disabled={!indicators.length} onClick={clearIndicators}>Clear indicators</button>}
  </aside>
}

function TradeHistoryModal({ trades, roundTrips, labels, sessionCapital, hidePnl = false, onClose, onRefresh }: { trades: DesktopTrade[]; roundTrips: DesktopRoundTrip[]; labels: DesktopTradeLabel[]; sessionCapital: number; hidePnl?: boolean; onClose: () => void; onRefresh?: () => Promise<void> }) {
  const [refreshing, setRefreshing] = useState(false)
  const rows = trades.filter(Boolean).sort((left, right) => Number(right.timestamp ?? right.created_at ?? 0) - Number(left.timestamp ?? left.created_at ?? 0))
  const exitSummary = new Map<string, { pnl: number; pnlPct: number; strategy: string }>()
  for (const roundTrip of roundTrips.filter(Boolean)) {
    const lastExit = (roundTrip.exit_trades ?? []).filter(Boolean).slice(-1)[0]
    if (!lastExit) continue
    const tradeId = String(lastExit.trade_id ?? lastExit.order_id ?? '')
    if (!tradeId) continue
    const label = labels.find(item => item.round_trip_index === roundTrip.index)
    exitSummary.set(tradeId, {
      pnl: roundTrip.pnl,
      pnlPct: sessionCapital > 0 ? (roundTrip.pnl / sessionCapital) * 100 : 0,
      strategy: patternName(label?.expected_category, label?.expected_strategy),
    })
  }
  const fmtTime = (value: unknown) => {
    const ts = Number(value)
    return Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString().slice(11, 19) : '-'
  }
  const fmtPrice = (value: unknown) => {
    const price = Number(value)
    return Number.isFinite(price) ? price.toFixed(2) : '-'
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="trade-history-modal" role="dialog" aria-modal="true" aria-label="Trade history">
      <header><strong>Trade History</strong>{onRefresh && <button disabled={refreshing} onClick={() => { setRefreshing(true); void onRefresh().finally(() => setRefreshing(false)) }}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>}<button onClick={onClose}>x</button></header>
      <div className="trade-history-table">
        <div className="trade-history-row trade-history-head"><span>Time</span><span>Side</span><span>Qty</span><span>Price</span><span>Instrument</span><span>P&L %</span><span>Strategy</span></div>
        {rows.length === 0 && <div className="trade-history-empty">No trades yet</div>}
        {rows.map((trade, index) => { const summary = exitSummary.get(String(trade.trade_id ?? trade.order_id ?? '')); return <div className="trade-history-row" key={String(trade.trade_id ?? trade.order_id ?? index)}>
          <span>{fmtTime(trade.timestamp ?? trade.filled_at ?? trade.created_at)}</span>
          <span className={String(trade.side) === 'BUY' ? 'trade-buy' : 'trade-sell'}>{String(trade.side ?? '-')}</span>
          <span>{String(trade.quantity ?? '-')}</span>
          <span>{fmtPrice(trade.price ?? trade.filled_price)}</span>
          <span>{[trade.symbol, trade.strike, trade.right].filter(Boolean).join(' ') || '-'}</span>
          <span className={summary ? hidePnl ? outcomeClass(tradeOutcome(summary.pnl).tone) : summary.pnl >= 0 ? 'trade-buy' : 'trade-sell' : ''}>{summary ? hidePnl ? tradeOutcome(summary.pnl).text : `${summary.pnlPct >= 0 ? '+' : ''}${summary.pnlPct.toFixed(2)}%` : '-'}</span>
          <span>{summary?.strategy || '-'}</span>
        </div> })}
      </div>
    </section>
  </div>
}

export function DesktopLabelPanel({ hideAmounts = false, state, metadata, metadataStatus, metadataError, onReloadMetadata, onSave, behaviorApi, sessionId }: { hideAmounts?: boolean; behaviorApi: BehaviorApi; sessionId: string; state: DesktopTradeLabelState | null; metadata: DesktopLabelMetadata; metadataStatus: DesktopLabelMetadataStatus; metadataError: string; onReloadMetadata: () => void; onSave: (roundTrip: DesktopRoundTrip, fields: Partial<DesktopTradeLabel>, behaviors?: Record<string, boolean>) => Promise<void> }) {
  const [popup, setPopup] = useState<{ mode: 'entry' | 'exit'; roundTrip: DesktopRoundTrip } | null>(null)
  const [exitsExpanded, setExitsExpanded] = useState(false)
  if (!state) return null
  const existing = (roundTrip: DesktopRoundTrip) => state.labels.find(label => label.round_trip_index === roundTrip.index)
  const title = (roundTrip: DesktopRoundTrip) => `${roundTrip.right ?? 'EQ'}${roundTrip.strike ? ` ${roundTrip.strike}` : ''}`
  const openRows = state.open.filter(roundTrip => { const label = existing(roundTrip); return !(label?.expected_category || label?.expected_strategy) })
  // A closed trade stays here until both its Actual and its Expected strategy are entered (an Actual alone, saved on a trade that was never labelled while it ran, does not clear it).
  const closedRows = state.completed.filter(roundTrip => needsExitLabel(existing(roundTrip)))
  if (!openRows.length && !closedRows.length && !popup) return null
  const openPopup = (mode: 'entry' | 'exit', roundTrip: DesktopRoundTrip) => { if (metadataStatus !== 'ready') onReloadMetadata(); setPopup({ mode, roundTrip }) }
  return <section className="desktop-label-panel"><div className="desktop-label-heading"><span>Strategy</span><span className="desktop-label-icon">🏷</span></div>
    {openRows.map(roundTrip => <button className="desktop-label-row" key={`open-${roundTrip.index}`} onClick={() => openPopup('entry', roundTrip)}><span>{title(roundTrip)} open</span><span>Expected</span></button>)}
    {closedRows.length > 0 && <div className="desktop-label-heading"><span>📝 Pending exit ({closedRows.length})</span></div>}
    {closedRows.length > 2 && <button type="button" className="desktop-label-row" aria-expanded={exitsExpanded} onClick={() => setExitsExpanded(value => !value)}>{exitsExpanded ? 'Show fewer pending exits' : `Show all ${closedRows.length} pending exits`}</button>}
    {(exitsExpanded ? closedRows : closedRows.slice(0, 2)).map(roundTrip => {
      // The Expected strategy entered for the trade says more than CE / PE: it shows which setup keeps failing (Phase 28 Sprint 19).
      const strategyName = patternName(existing(roundTrip)?.expected_category, existing(roundTrip)?.expected_strategy)
      const outcome = tradeOutcome(roundTrip.pnl)
      return <button className="desktop-label-row" key={`closed-${roundTrip.index}`} onClick={() => openPopup('exit', roundTrip)}>
        {strategyName
          ? <span className="desktop-label-name"><span className="desktop-label-strategy" title={strategyName}>{strategyName}</span><small>{title(roundTrip)} close</small></span>
          : <span>{title(roundTrip)} close</span>}
        {hideAmounts
          ? <span className={outcomeClass(outcome.tone)}>{outcome.text}</span>
          : <span className={roundTrip.pnl >= 0 ? 'trade-buy' : 'trade-sell'}>{roundTrip.pnl >= 0 ? '+' : ''}{roundTrip.pnl.toFixed(2)}</span>}
      </button>
    })}
    {popup && <DesktopLabelPopup hideAmounts={hideAmounts} mode={popup.mode} roundTrip={popup.roundTrip} existing={existing(popup.roundTrip)} metadata={metadata} metadataStatus={metadataStatus} metadataError={metadataError} onReloadMetadata={onReloadMetadata} onClose={() => setPopup(null)} behaviorApi={behaviorApi} sessionId={sessionId} onSave={async (roundTrip, fields, behaviors) => { await onSave(roundTrip, fields, behaviors); setPopup(null) }} />}
  </section>
}

function DesktopLabelPopup({ hideAmounts = false, mode, roundTrip, existing, metadata, metadataStatus, metadataError, onReloadMetadata, onClose, onSave, behaviorApi, sessionId }: { hideAmounts?: boolean; behaviorApi: BehaviorApi; sessionId: string; mode: 'entry' | 'exit'; roundTrip: DesktopRoundTrip; existing?: DesktopTradeLabel; metadata: DesktopLabelMetadata; metadataStatus: DesktopLabelMetadataStatus; metadataError: string; onReloadMetadata: () => void; onClose: () => void; onSave: (roundTrip: DesktopRoundTrip, fields: Partial<DesktopTradeLabel>, behaviors?: Record<string, boolean>) => Promise<void> }) {
  const isEntry = mode === 'entry'
  // Behavior questions of this popup's type (entry questions for an open trade, exit questions for a closed one).
  const behavior = useBehaviorData(behaviorApi, sessionId)
  const [behaviors, setBehaviors] = useState<Record<string, boolean>>({})
  const [managing, setManaging] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [category, setCategory] = useState(isEntry ? existing?.expected_category ?? '' : existing?.actual_category ?? '')
  const [strategy, setStrategy] = useState(isEntry ? existing?.expected_strategy ?? '' : existing?.actual_strategy ?? '')
  const [tag, setTag] = useState(isEntry ? existing?.entry_tag || 'AS_PER_PATTERN' : existing?.exit_tag || 'AS_PER_PATTERN')
  const label = `${roundTrip.right ?? 'EQ'}${roundTrip.strike ? ` ${roundTrip.strike}` : ''}`
  const summaryStrategy = patternName(existing?.expected_category, existing?.expected_strategy)
  // Phase 28 Sprint 17: a closed trade whose entry was never labelled also gets an Expected tab, so both can be entered here. Both tabs stay
  // mounted (the other hidden), so the behavior checklists keep their answers when the tab is switched.
  const showTabs = !isEntry && !(existing?.expected_category || existing?.expected_strategy)
  const [tab, setTab] = useState<'actual' | 'expected'>('actual')
  const [expCategory, setExpCategory] = useState('')
  const [expStrategy, setExpStrategy] = useState('')
  const [expTag, setExpTag] = useState('AS_PER_PATTERN')
  const [expBehaviors, setExpBehaviors] = useState<Record<string, boolean>>({})
  const expectedFilled = showTabs && Boolean(expCategory || expStrategy)
  // Expected alone would be stored as the Actual too (a blank Actual is filled from Expected) and count as a right guess: ask for both.
  const needsActual = expectedFilled && !(category && strategy)
  const actualHidden = showTabs && tab === 'expected'
  return <div className="modal-backdrop label-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="label-modal" role="dialog" aria-modal="true" aria-label={isEntry ? 'Label expected strategy' : 'Label actual strategy'}>
      <header><strong>{isEntry ? 'Expected Pattern' : 'Actual Pattern'}</strong><button onClick={onClose}>x</button></header>
      <div className="label-modal-body">
        <div className="label-summary"><span>{!isEntry && summaryStrategy ? <><b className="label-summary-strategy">{summaryStrategy}</b> · </> : null}{label} {isEntry ? 'open' : 'close'}</span>{!isEntry && (hideAmounts ? <b className={outcomeClass(tradeOutcome(roundTrip.pnl).tone)}>{tradeOutcome(roundTrip.pnl).text}</b> : <b className={roundTrip.pnl >= 0 ? 'trade-buy' : 'trade-sell'}>{roundTrip.pnl >= 0 ? '+' : ''}{roundTrip.pnl.toFixed(2)}</b>)}</div>
        {metadataStatus === 'loading' && <div className="label-metadata-status">Loading saved label values…</div>}
        {metadataStatus === 'error' && <div className="label-metadata-status error">Could not load saved label values. <button onClick={onReloadMetadata}>Retry</button><small>{metadataError}</small></div>}
        {metadataStatus === 'ready' && !metadata.categories.length && !metadata.strategies.length && <div className="label-metadata-status">No saved Pattern Library categories or strategies are available for this account yet.</div>}
        {showTabs && <div role="tablist" aria-label="Pattern" className="label-tabs" style={{ display: 'flex', gap: 6 }}>{(['actual', 'expected'] as const).map(name => <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? 'selected' : ''} style={{ flex: 1 }} onClick={() => setTab(name)}>{name === 'actual' ? 'Actual' : `Expected${expectedFilled ? ' ✓' : ''}`}</button>)}</div>}
        <div style={{ display: actualHidden ? 'none' : 'contents' }}>
        <label>Category<select value={category} onChange={event => setCategory(event.target.value)}><option value="">Category</option>{metadata.categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>Strategy<select value={strategy} onChange={event => setStrategy(event.target.value)}><option value="">Strategy</option>{metadata.strategies.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        {isEntry && category && strategy && <StatsPanel entries={metadata.deep_dive ?? []} category={category} strategy={strategy} trade={{ right: roundTrip.right, action: String(roundTrip.entry_trades[0]?.side ?? '') }} />}
        <label>{isEntry ? 'Entry tag' : 'Exit tag'}<input list={`desktop-label-tags-${mode}-${roundTrip.index}`} value={tag} onChange={event => setTag(event.target.value)} placeholder="AS_PER_PATTERN" /></label>
        <datalist id={`desktop-label-tags-${mode}-${roundTrip.index}`}>{(isEntry ? metadata.entry_tags : metadata.exit_tags).map(value => <option key={value} value={value} />)}</datalist>
        {behavior.status === 'ready' && <BehaviorPicker kind={mode} questions={behavior.questions} initial={behavior.markedFor(roundTrip.index)} onAnswersChange={setBehaviors} onManage={() => setManaging(true)} />}
        {behavior.status === 'error' && <div className="label-metadata-status">Behavior questions unavailable: {behavior.error}</div>}
        </div>
        {showTabs && <div role="tabpanel" aria-label="Expected pattern" style={{ display: tab === 'expected' ? 'contents' : 'none' }}>
          <label>Expected category<select value={expCategory} onChange={event => setExpCategory(event.target.value)}><option value="">Category</option>{metadata.categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <label>Expected strategy<select value={expStrategy} onChange={event => setExpStrategy(event.target.value)}><option value="">Strategy</option>{metadata.strategies.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          {expCategory && expStrategy && <StatsPanel entries={metadata.deep_dive ?? []} category={expCategory} strategy={expStrategy} trade={{ right: roundTrip.right, action: String(roundTrip.entry_trades[0]?.side ?? '') }} />}
          <label>Entry tag<input list={`desktop-label-tags-expected-${roundTrip.index}`} value={expTag} onChange={event => setExpTag(event.target.value)} placeholder="AS_PER_PATTERN" /></label>
          <datalist id={`desktop-label-tags-expected-${roundTrip.index}`}>{metadata.entry_tags.map(value => <option key={value} value={value} />)}</datalist>
          {behavior.status === 'ready' && <BehaviorPicker kind="entry" questions={behavior.questions} initial={behavior.markedFor(roundTrip.index)} onAnswersChange={setExpBehaviors} onManage={() => setManaging(true)} />}
        </div>}
        {needsActual && <div className="label-metadata-status" role="note">Pick the Actual pattern too (Actual tab), so the Expected one is not counted as a match.</div>}
        {saveError && <div className="label-metadata-status error" role="alert">{saveError}</div>}
      </div>
      {managing && <BehaviorManagerModal api={behaviorApi} zIndex={100} onClose={() => setManaging(false)} onChanged={() => void behavior.refresh()} />}
      <footer><button onClick={onClose}>Cancel</button><button className="selected" disabled={saving || needsActual} onClick={() => { setSaving(true); setSaveError(''); void onSave(roundTrip, isEntry ? { expected_category: category, expected_strategy: strategy, entry_tag: tag || 'AS_PER_PATTERN' } : { actual_category: category, actual_strategy: strategy, exit_tag: tag || 'AS_PER_PATTERN', ...(expectedFilled ? { expected_category: expCategory, expected_strategy: expStrategy, entry_tag: expTag || 'AS_PER_PATTERN' } : {}) }, expectedFilled ? { ...expBehaviors, ...behaviors } : behaviors).catch(error => setSaveError(readableError(error))).finally(() => setSaving(false)) }}>{saving ? 'Saving…' : 'Save'}</button></footer>
    </section>
  </div>
}

function InstrumentPicker({ initial, lockedTradingDate, referenceTime, sessionId, mode, catalogue, api, prepare, onSave, onClose }: { initial: TileConfig; lockedTradingDate?: string; referenceTime: string; sessionId?: string; mode: DesktopMode; catalogue: Instrument[]; api: Api; prepare: (body: Record<string, unknown>) => Promise<PreparedSession>; onSave: (tile: TileConfig) => void | Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState({ ...initial, tradingDate: lockedTradingDate ?? initial.tradingDate })
  const [metadata, setMetadata] = useState<OptionMetadata | null>(null)
  const [openingPrice, setOpeningPrice] = useState<number | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [result, setResult] = useState<PreparedSession | null>(null)
  const requestId = useRef(0)
  const instrument = catalogue.find(item => item.symbol === draft.symbol) ?? fallbackCatalogue[0]
  useEffect(() => { requestId.current++; setResult(null); setError(''); setBusy(false) }, [draft.kind, draft.symbol, draft.expiry, draft.right, draft.strike, draft.max_price, draft.selection_mode, draft.tradingDate, sessionId])
  useEffect(() => () => { requestId.current++ }, [])
  useEffect(() => { if (lockedTradingDate && lockedTradingDate !== draft.tradingDate) setDraft(current => ({ ...current, tradingDate: lockedTradingDate, expiry: '', strike: '' })) }, [lockedTradingDate, draft.tradingDate])
  useEffect(() => {
    if (draft.kind !== 'option') return
    let active = true
    setMetadata(null)
    const params = new URLSearchParams({ symbol: draft.symbol, trading_date: draft.tradingDate, interval_minutes: '1', context_days: '0' })
    if (mode === 'Browse') params.set('granularity', 'minute') // Browse only draws candles: minute data, not second-level
    void Promise.all([api<OptionMetadata>('metadata', new URLSearchParams(metadataQuery(draft.symbol, draft.tradingDate, mode !== 'Browse'))), api<HistoricalPage>('history', params)]).then(([value, page]) => {
      if (!active) return
      setMetadata(value)
      const at = Math.floor(new Date(draft.tradingDate + 'T' + referenceTime + 'Z').getTime() / 1000)
      const rows = sanitizeCandles(page.candles).filter(candle => candle.timestamp <= at)
      const opening = rows[rows.length - 1]?.close ?? null
      setOpeningPrice(opening)
      setDraft(current => ({ ...current, expiry: value.expiries.includes(current.expiry) ? current.expiry : value.expiries[0] ?? '', strike: current.strike || (opening ? String(Math.round(opening / value.strike_interval) * value.strike_interval) : '') }))
    }).catch(reason => active && setError(String(reason)))
    return () => { active = false }
  }, [draft.kind, draft.symbol, draft.tradingDate])
  const gap = metadata?.strike_interval ?? 0
  const base = openingPrice && gap ? Math.round(openingPrice / gap) * gap : Number(draft.strike)
  const strikes = base && gap ? [...new Set([Number(draft.strike), ...Array.from({ length: 43 }, (_, index) => base + (index - 21) * gap)].filter(value => value > 0))].sort((a, b) => a - b) : []
  const resolve = async () => {
    const id = ++requestId.current
    setBusy(true); setError(''); setResult(null)
    try {
      const next = await prepare({ mode: mode.toLowerCase(), date: draft.tradingDate, reference_time: referenceTime, session_id: sessionId, panes: [draft] })
      retainedPanes(next)
      if (id === requestId.current) setResult(next)
    } catch (cause) { if (id === requestId.current) setError(String(cause)) }
    finally { if (id === requestId.current) setBusy(false) }
  }
  const apply = async () => {
    setBusy(true)
    try { await onSave(result?.panes[0]?.pane ?? draft) } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  const maxMode = draft.kind === 'option' && draft.selection_mode === 'max_price'
  return <div className="modal-backdrop" role="presentation"><section className="instrument-modal" role="dialog" aria-modal="true" aria-label="Select chart instrument"><header><strong>Select instrument</strong><button onClick={onClose}>×</button></header><div className="picker-fields">
    <label>Type<select value={draft.kind} disabled={busy} onChange={event => setDraft({ ...draft, kind: event.target.value as TileConfig['kind'], expiry: '', strike: '' })}><option value="spot">Equity / index</option><option value="option" disabled={!instrument.option_eligible}>Option</option></select></label>
    <label>Symbol<SymbolSearch value={draft.symbol} options={catalogue} disabled={busy} onChange={symbol => setDraft({ ...draft, symbol, kind: draft.kind === 'option' && !catalogue.find(item => item.symbol === symbol)?.option_eligible ? 'spot' : draft.kind, expiry: '', strike: '' })} /></label>
    <label>{lockedTradingDate ? 'Session date' : 'Browse date'}<input type="date" value={draft.tradingDate} disabled={Boolean(lockedTradingDate) || busy} onChange={event => setDraft({ ...draft, tradingDate: event.target.value, expiry: '', strike: '' })} /></label>
    {draft.kind === 'option' && <>
      <label>Expiry<select value={draft.expiry} onChange={event => setDraft({ ...draft, expiry: event.target.value })} disabled={busy || !metadata?.available}>{metadata?.expiries.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>Underlying at reference<input value={openingPrice ?? 'Waiting'} readOnly /></label>
      <label>Right<select value={draft.right} disabled={busy} onChange={event => setDraft({ ...draft, right: event.target.value })}><option>CE</option><option>PE</option></select></label>
      <label>Selection<select aria-label="Strike selection" value={draft.selection_mode ?? 'manual'} disabled={busy} onChange={event => setDraft({ ...draft, selection_mode: event.target.value as 'manual' | 'max_price' })}><option value="manual">Manual strike</option><option value="max_price">Max Price</option></select></label>
      {maxMode ? <label>Premium cap<StepInput aria-label="Premium cap" min={0.01} step={0.25} value={draft.max_price == null ? '' : String(draft.max_price)} onValue={value => setDraft({ ...draft, max_price: value === '' ? null : Number(value) })} disabled={busy} /></label> : <label>Strike<select value={draft.strike} onChange={event => setDraft({ ...draft, strike: event.target.value })} disabled={busy || !strikes.length}><option value="">Select strike</option>{strikes.map(value => <option key={value} value={value}>{value}</option>)}</select></label>}
    </>}
  </div>{maxMode && <div className="premium-presets" role="group" aria-label="Premium cap presets">{premiumPresetsFor(draft.symbol).map(value => <button key={value} disabled={busy} aria-pressed={Number(draft.max_price) === value} onClick={() => setDraft({ ...draft, max_price: value })}>₹{value}</button>)}</div>}{metadata && !metadata.available && <p className="tile-notice">{metadata.unavailable_reason}</p>}{result && <p className="picker-result">Selected {result.panes[0].pane.right} {result.panes[0].pane.strike} · {result.panes[0].premium != null ? '₹' + result.panes[0].premium.toFixed(2) + ' · ' : ''}{result.date} {result.reference_time} IST{result.panes[0].reason ? ' · ' + result.panes[0].reason : ''}</p>}{error && <p className="tile-notice" role="alert">{error}</p>}<footer><button onClick={onClose}>Cancel</button>{maxMode && <button onClick={() => void resolve()} disabled={busy || !metadata?.available || !(Number(draft.max_price) > 0)}>{busy ? 'Searching…' : 'Find strike'}</button>}<button className="selected" disabled={busy || (draft.kind === 'option' && (!metadata?.available || (!maxMode && !draft.strike) || (maxMode && !result)))} onClick={() => void apply()}>Apply to chart</button></footer></section></div>
}


const noop = () => undefined
function DesktopTile({ historyTools, authToken, onUnauthorized, minuteHistory, refreshVersion, contextDays, config, catalogue, connection, api, settings, serverUrl, drawingRequest, onDrawingError, replayCursor, replayRunId, replayCandle, replayAttached, liveTile, liveTicks, onLiveTick, onConfigure, onMaximize, headerEnd, onIntervalChange, maximized, active, indicators, drawingCommand, drawingAction, drawingMode, onDrawingComplete, onActivate, tradingSnapshot, pricePickAction, onPricePick, onOrderDrag, onOrderCancel, onOrderConvertRequest, onOrderQuantityUpdate, onChartOrderAction, onStrategyDrag, onStrategyTargetProfitPct, onStrategyCancel, swapTargets }: { historyTools?: unknown; authToken?: string; onUnauthorized?: () => void; minuteHistory?: boolean; refreshVersion: number; contextDays: number; config: TileConfig; catalogue: Instrument[]; connection: string; api: Api; settings: ChartSettings; serverUrl: string; drawingRequest: (path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: Record<string, unknown>) => Promise<unknown>; onDrawingError?: (error: unknown) => void; replayCursor?: number; replayRunId?: string; replayCandle?: Candle; replayAttached?: boolean; liveTile?: LiveTileState; liveTicks: Candle[]; onLiveTick: (key: string, tick: Candle) => void; onConfigure: () => void; onMaximize: () => void; headerEnd?: ReactNode; onIntervalChange: (interval: string) => void; maximized: boolean; active: boolean; indicators: string[]; drawingCommand: DrawingCommand | null; drawingAction: DrawingAction | null; drawingMode: DrawingMode; onDrawingComplete: (commandId: number, tool: string) => void; onActivate: () => void; tradingSnapshot?: DesktopTradingSnapshot | null; pricePickAction?: PricePickAction | null; onPricePick?: (price: number) => void; onOrderDrag?: (order: DesktopOrder, price: number) => void; onOrderCancel?: (order: DesktopOrder, force?: boolean) => void; onOrderConvertRequest?: (order: DesktopOrder, target: ConversionTarget) => void; onOrderQuantityUpdate?: (order: DesktopOrder, quantity: number) => Promise<void>; onChartOrderAction?: (tile: TileConfig, action: OrderAction, price: number, anchor: { x: number; y: number }) => void; onStrategyDrag?: (strategyId: string, price: number) => void; onStrategyTargetProfitPct?: (strategyId: string, percentage: number) => Promise<void>; onStrategyCancel?: (strategyId:string)=>Promise<void>; swapTargets?: TileSwap[] }) {
  const [metadata, setMetadata] = useState<OptionMetadata | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  // History view (Phase 28 Sprint 12d): only on an underlying tile of a trading session the setting allows; closes itself when that stops being true.
  const historyOn = tileHistoryAllowed({ kind: config.kind, hasSession: Boolean(tradingSnapshot), signedIn: Boolean(authToken) }, historyTools, tradingSnapshot?.session.session_type)
  useEffect(() => { if (!historyOn) setHistoryOpen(false) }, [historyOn])
  const [candles, setCandles] = useState<Candle[]>([])
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [olderCandles, setOlderCandles] = useState<Candle[]>([])
  const historyAnchor = liveTile ? paperMarketDate() : config.tradingDate
  const historyGeneration = useRef(0)
  // Which tile data the first load has delivered. A chart that was just re-created for a new interval can still hold the previous
  // interval's oldest candle and scroll back from it; such a cursor is not answered (the page would be for the new interval and
  // leave a hole next to the new first load).
  const tileDataKey = `${config.kind}:${config.symbol}:${config.tradingDate}:${config.interval}:${config.expiry ?? ''}:${config.strike ?? ''}:${config.right ?? ''}`
  const loadedDataKey = useRef('')
  const pageCursor = useRef<string | null | undefined>(undefined)
  useEffect(() => { historyGeneration.current++; pageCursor.current = undefined; setOlderCandles([]) }, [config.symbol, historyAnchor, config.interval, config.kind, replayRunId, liveTile ? canonicalKey(liveTile.instrument) : ''])
  useEffect(() => { if (config.kind === 'option' && connection === 'connected') void api<OptionMetadata>('metadata', new URLSearchParams({ symbol: config.symbol, as_of_date: config.tradingDate })).then(setMetadata).catch(error => setStatus(String(error))) }, [config.kind, config.symbol, config.tradingDate, connection])
  useEffect(() => { if (connection !== 'connected' || (config.kind === 'option' && (!config.expiry || !config.strike || !metadata?.available))) return; let active = true; setCandles([]); setStatus(''); setLoading(true); const params = new URLSearchParams({ symbol: config.symbol, trading_date: config.tradingDate, interval_minutes: config.interval, context_days: String(contextDays) }); if (minuteHistory) params.set('granularity', 'minute'); if (config.kind === 'option') { params.set('expiry', config.expiry); params.set('strike', config.strike); params.set('right', config.right) }; const cacheKey = `${instrumentKeyForTile(config, catalogue)}:${config.tradingDate}:${config.interval}:${contextDays}${minuteHistory ? ':m' : ''}`; const promise = historyCache.get(cacheKey) ?? api<HistoricalPage>(config.kind === 'option' ? 'optionHistory' : 'history', params).then(page => { if (page.available === false) setStatus(page.unavailable_reason ?? 'Option unavailable'); return sanitizeCandles(page.candles) }); historyCache.set(cacheKey, promise); void promise.then(nextCandles => { if (active) { loadedDataKey.current = `${config.kind}:${config.symbol}:${config.tradingDate}:${config.interval}:${config.expiry ?? ''}:${config.strike ?? ''}:${config.right ?? ''}`; setCandles(nextCandles); setHistoryVersion(version => version + 1) } }).catch(error => active && setStatus(String(error))).finally(() => active && setLoading(false)); return () => { active = false } }, [contextDays, minuteHistory, config.expiry, config.interval, config.kind, config.right, config.strike, config.symbol, config.tradingDate, connection, metadata?.available, catalogue])
  const label = config.kind === 'option' ? `${config.symbol} ${config.expiry} ${config.strike} ${config.right}` : config.symbol
  const catalogueInstrument = catalogue.find(item => item.symbol === config.symbol) ?? fallbackCatalogue[0]
  const chartInstrument = useMemo(
    () => config.kind === 'option' ? { kind: 'option', exchange: catalogueInstrument.exchange, underlying: config.symbol, expiry: config.expiry, strike: Number(config.strike), right: config.right } : { kind: catalogueInstrument.chart_type ?? 'equity', exchange: catalogueInstrument.exchange, symbol: config.symbol },
    [config.kind, config.symbol, config.expiry, config.strike, config.right, catalogueInstrument],
  )
  const subscribedTile = liveTile
  const liveInstrumentKey = subscribedTile ? canonicalKey(subscribedTile.instrument) : null
  const latestTick = subscribedTile?.latest_tick
  useEffect(() => {
    if (latestTick && liveInstrumentKey) onLiveTick(liveInstrumentKey, latestTick)
  }, [latestTick?.close, latestTick?.high, latestTick?.low, latestTick?.open, latestTick?.timestamp, liveInstrumentKey])
  const visibleCandles = useMemo(
    () => subscribedTile
      ? aggregateLiveTileCandles(subscribedTile.candles ?? noLiveTicks, liveTicks, Number(config.interval), subscribedTile.interval_minutes)
      : replayCandles(candles, replayCursor, replayCandle, Number(config.interval) * 60),
    [subscribedTile, liveTicks, config.interval, candles, replayCursor, replayCandle],
  )
  const displayedCandles = useMemo(
    () => config.kind === 'spot' ? mergeHistory(olderCandles, visibleCandles, historyAnchor, minuteHistory && !liveTile ? browseHorizonDays(Number(config.interval)) : undefined) : visibleCandles,
    [config.kind, olderCandles, visibleCandles, historyAnchor, minuteHistory, liveTile, config.interval],
  )
  const loadOlder = config.kind !== 'spot' ? undefined : async (beforeTimestamp: number): Promise<{ candles: Candle[]; more: boolean }> => {
    const generation = historyGeneration.current
    if (loadedDataKey.current !== tileDataKey) return { candles: [], more: true }
    if (minuteHistory && !subscribedTile) {
      // Browse: pages of whole trading days from the paged history route, back to a year or more (interval dependent).
      const intervalMinutes = Number(config.interval)
      const page = await drawingRequest(browseHistoryPath(config.symbol, intervalMinutes, historyAnchor, beforeTimestamp), 'GET') as BrowseHistoryPage
      if (generation !== historyGeneration.current) return { candles: [], more: true }
      const rows = browseCandles(page)
      setOlderCandles(current => mergeHistory(current, rows, historyAnchor, browseHorizonDays(intervalMinutes)))
      return { candles: rows, more: page.more }
    }
    if (pageCursor.current === null) return { candles: [], more: false }
    const before = pageCursor.current ?? oldestDate([{ timestamp: beforeTimestamp } as Candle], historyAnchor)
    const params = new URLSearchParams({ symbol: config.symbol, trading_date: historyAnchor, interval_minutes: config.interval, before_date: before, history_mode: subscribedTile ? 'live' : 'replay' })
    if (minuteHistory && !subscribedTile) params.set('granularity', 'minute')
    const page = await drawingRequest(`historical/underlying-pages?${params}`, 'GET') as UnderlyingHistoryPage
    if (generation !== historyGeneration.current) return { candles: [], more: true }
    if (page.unavailable_dates.length) throw new Error(`History unavailable for ${page.unavailable_dates.join(', ')}. Scroll again to retry.`)
    pageCursor.current = page.next_before_date
    setOlderCandles(current => mergeHistory(current, page.candles, historyAnchor))
    return { candles: page.candles, more: page.next_before_date !== null }
  }
  const replayDatasetKey = replayCursor ? `${replayRunId ?? 'pending'}:${historyVersion}` : undefined
  const replaySyncing = Boolean(replayCursor && !replayAttached)
  const tileRight = config.kind === 'option' ? config.right as 'CE' | 'PE' : null
  const tileContractKey = contractKeyForTile(config)
  const tileOrders = useMemo(
    () => (tradingSnapshot?.open_orders ?? []).filter(order => {
      if (!tileContractKey) return (order.right ?? null) === tileRight
      return `${order.symbol}:${order.expiry ?? ''}:${Number(order.strike)}:${order.right ?? ''}` === tileContractKey
    }),
    [tradingSnapshot?.open_orders, tileContractKey, tileRight],
  )
  const tilePosition: DesktopPosition | null = tileContractKey ? tradingSnapshot?.positions_by_contract?.[tileContractKey] ?? null : tileRight ? tradingSnapshot?.positions[tileRight] ?? null : tradingSnapshot?.positions.equity ?? null
  const levelPosition = tileContractKey
    ? tilePosition
    : config.kind === 'spot' && tradingSnapshot?.session.instrument_type === 'equity' && tradingSnapshot.session.symbol === config.symbol
      ? tilePosition
      : null
  const positionMarkPrice = tileContractKey
    ? tradingSnapshot?.contract_quotes?.[tileContractKey]?.price
    : tileRight === 'CE' ? tradingSnapshot?.current_price_ce
      : tileRight === 'PE' ? tradingSnapshot?.current_price_pe
        : tradingSnapshot?.current_price
  const tileStrategies = useMemo(
    () => (tradingSnapshot?.strategies ?? []).filter(strategy => {
      if (tileContractKey) return strategy.contract_key === tileContractKey
      if (config.kind !== 'spot' || strategy.symbol !== config.symbol) return false
      if (tradingSnapshot?.session.instrument_type === 'equity') return strategy.right === null && !strategy.contract_key
      return strategy.strategy_type.startsWith('Underlying')
    }),
    [tradingSnapshot?.strategies, tileContractKey, config.kind, config.symbol, tradingSnapshot?.session.instrument_type],
  )
  const entryReason = entryUnavailableReason(config.kind, config.symbol, tradingSnapshot)
  useEffect(() => {
    if (config.kind === 'option' && tradingSnapshot && entryReason) reportOptionEntryDiagnostic({ tile_id: config.id, contract_key: tileContractKey, session_id: tradingSnapshot.session.session_id, session_state: tradingSnapshot.session.state, session_symbol: tradingSnapshot.session.symbol, reason: entryReason })
  }, [config.id, config.kind, tileContractKey, tradingSnapshot?.session.session_id, tradingSnapshot?.session.state, tradingSnapshot?.session.symbol, entryReason])
  return <div className={`workspace-tile ${maximized ? 'is-maximized' : ''}`} style={historyOn ? { position: 'relative' } : undefined}><ChartTile shareDayDrawings selectedDate={historyAnchor} drawingRefreshKey={refreshVersion} symbol={label} interval={`${config.interval}m`} supportedIntervals={catalogueInstrument.supported_intervals} onIntervalChange={onIntervalChange} headerEnd={headerEnd} candles={displayedCandles} loadOlder={loadOlder} viewportResetKey={`${historyVersion}:${refreshVersion}:${replayRunId ?? ''}`} loading={subscribedTile ? false : loading || replaySyncing} message={subscribedTile && subscribedTile.availability !== 'available' ? (subscribedTile.reason ?? subscribedTile.availability) : replaySyncing ? 'Attaching to replay...' : status} settings={settings} isReplaying={Boolean(replayCursor)} isLive={Boolean(subscribedTile)} replayDatasetKey={replayDatasetKey} instrument={chartInstrument} baseUrl={serverUrl} drawingRequest={drawingRequest} onDrawingError={onDrawingError} onConfigure={onConfigure} onMaximize={onMaximize} maximized={maximized} active={active} indicators={indicators} drawingCommand={drawingCommand} drawingAction={drawingAction} drawingMode={drawingMode} onDrawingComplete={onDrawingComplete} onActivate={onActivate} trades={tradingSnapshot?.trades ?? noTrades} openOrders={tileOrders} strategies={tileStrategies} position={tilePosition} levelsPosition={levelPosition} brokeragePerOrder={tradingSnapshot?.session.brokerage_per_order ?? 1} aggregatePnl={tradingSnapshot?.pnl.day} positionMarkPrice={positionMarkPrice} sessionCapital={tradingSnapshot?.session.session_capital ?? 0} lotSize={instrumentLotSize(config.kind, tradingSnapshot)} tradingSettings={tradingSnapshot?.settings ?? null} tradingEnabled={Boolean(tradingSnapshot)} orderEntryEnabled={equityEntryEnabled(config.kind, config.symbol, tradingSnapshot)} entryUnavailableReason={entryReason} shortEntryEnabled={config.kind === 'spot' && tradingSnapshot?.session.instrument_type === 'equity'} underlyingStrategyEnabled={Boolean(tradingSnapshot) && config.kind === 'spot' && tradingSnapshot?.session.instrument_type === 'options'} pricePickAction={pricePickAction} onPricePick={onPricePick} onOrderDrag={onOrderDrag} onStrategyDrag={onStrategyDrag} onStrategyTargetProfitPct={onStrategyTargetProfitPct} onStrategyCancel={onStrategyCancel} onOrderCancel={onOrderCancel} onOrderConvertRequest={onOrderConvertRequest} onOrderQuantityUpdate={onOrderQuantityUpdate} onChartOrderAction={(action, price, anchor) => onChartOrderAction?.(config, action, price, anchor)} swapTargets={swapTargets} />{historyOn && !historyOpen && <button type="button" className="tile-history-button" onClick={event => { event.stopPropagation(); setHistoryOpen(true) }} title="Day / Week history of this symbol (not live; the live chart keeps running)" style={{ position: 'absolute', left: 56, bottom: 30, zIndex: 12, background: 'rgba(22,27,34,0.9)', border: '1px solid #30363d', color: '#8b949e', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 600, padding: '1px 8px' }}>History</button>}{historyOn && historyOpen && <Suspense fallback={null}><TileHistoryView baseUrl={serverUrl} token={authToken ?? ''} onUnauthorized={onUnauthorized ?? noop} symbol={config.symbol} sessionDate={historyAnchor} historicalDays={contextDays} onBack={() => setHistoryOpen(false)} /></Suspense>}</div>
}

type Connection = 'connected' | 'reconnecting' | 'offline' | 'authentication_required'
interface ConnectionSnapshot { connection: Connection; revision: number }
interface ScreenControllerProps {
  viewSelector?: ReactNode
  workspaceVisible: boolean
  onAnalysisContextDays: (days: number) => void
  screenId: string; screens: Screen[]; setScreens: Dispatch<SetStateAction<Screen[]>>
  selectedId: string; selectScreen: (id: string) => void; loaded: boolean
  registerSave: (id: string, save: (() => Promise<unknown>) | null) => void
  external: string[]; assignedId: string | null
  connection: Connection; setConnection: Dispatch<SetStateAction<Connection>>
  browserToken: string; setBrowserToken: Dispatch<SetStateAction<string>>
  serverUrl: string; setServerUrl: Dispatch<SetStateAction<string>>
  /** Strategy Practice: a launch from Pattern Library > Practice for this (the visible) screen, and how to report the outcome. */
  practiceRequest: { launch: PracticeLaunch } | null
  onPracticeSettled: (launchId: number, failure?: string) => void
  /** Opens the review of a finished practice run in the Pattern Library. */
  onReviewPractice: (sessionId: string) => void
}

export default function App() {
  const [messageHistory, setMessageHistory] = useState<HistoryRequest | null>(null)
  useEffect(() => startPerformanceDiagnostics(), [])
  const assignedId = new URLSearchParams(window.location.search).get('screen_id')
  const [mainTab, setMainTab] = useState<'Workspace' | 'Analysis' | 'Playbook' | 'Swing' | 'Tools'>('Workspace')
  const [analysisPortfolio,setAnalysisPortfolio]=useState<string|undefined>()
  useEffect(()=>{if(assignedId||!('__TAURI_INTERNALS__' in window))return;let cancelled=false;const listener=listen<{portfolioId:string}>('desktop-swing-analysis',event=>{if(!cancelled&&[...navigationGuards.current.values()].every(guard=>guard())){setAnalysisPortfolio(event.payload.portfolioId);setAnalysisVisited(true);setMainTab('Analysis')}});return()=>{cancelled=true;void listener.then(stop=>stop())}},[])
  const [analysisVisited, setAnalysisVisited] = useState(false)
  const [toolsVisited, setToolsVisited] = useState(false)
  const [playbookVisited, setPlaybookVisited] = useState(false)
  // The Playbook's Drill this: opens Tools > Pattern Library > Practice with the strategy chosen.
  const [practiceDrill, setPracticeDrill] = useState<{ category: string; strategy: string } | null>(null)
  // Strategy Practice: a launch waits here until the visible screen has started (or refused) it; the Tools view's Start awaits it.
  const [practiceRequest, setPracticeRequest] = useState<{ launch: PracticeLaunch; screenId: string; resolve: () => void; reject: (error: Error) => void } | null>(null)
  const [practiceReviewId, setPracticeReviewId] = useState<string | null>(null)
  const [analysisContextDays,setAnalysisContextDays] = useState(2)
  const [screens, setScreens] = useState<Screen[]>([newScreen(1)])
  const setDayScreens=useCallback((update:Screen[]|((previous:Screen[])=>Screen[]))=>setScreens(previous=>updateDayScreens(previous,update)),[])
  const [selectedId, selectScreen] = useState(screens[0].id)
  const [loaded, setLoaded] = useState(false)
  const [external, setExternal] = useState<string[]>([])
  const navigationGuards = useRef(new Map<string, () => boolean>());
  const registerNavigationGuard = useCallback(
    (id: string, guard: (() => boolean) | null) => {
      if (guard) navigationGuards.current.set(id, guard);
      else navigationGuards.current.delete(id);
    },
    [],
  );
  const mayNavigate = () =>
    [...navigationGuards.current.values()].every((guard) => guard());
  const [windowClosing, setWindowClosing] = useState(false);
  const saveHandlers = useRef(new Map<string, () => Promise<unknown>>())
  const registerSave = useCallback((id: string, save: (() => Promise<unknown>) | null) => { if (save) saveHandlers.current.set(id, save); else saveHandlers.current.delete(id) }, [])
  useEffect(() => {
    if (assignedId || !('__TAURI_INTERNALS__' in window)) return
    let cancelled = false
    let stop: (() => void) | undefined
    void listen<{ screenId: string }>('desktop-focus-linked-primary', event => {
      if (!cancelled && [...navigationGuards.current.values()].every(guard=>guard())) { selectScreen(event.payload.screenId); setMainTab('Workspace') }
    }).then(unlisten => { if (cancelled) unlisten(); else stop = unlisten })
    return () => { cancelled = true; stop?.() }
  }, [assignedId])
  const [closeError, setCloseError] = useState('')
  useDismissMessage(closeError, setCloseError, 10_000)
  const closeWindow = useMemo(
    () =>
      createWindowCloser(
        () =>
          Promise.all(
            [...saveHandlers.current.values()].map((save) =>
              Promise.resolve().then(save),
            ),
          ),
        async () => {
          setWindowClosing(true);
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          try {
            await invoke("finish_window_close");
          } catch (error) {
            setWindowClosing(false);
            throw error;
          }
        },
        (error) => setCloseError(`Window close: ${String(error)}`),
        () => [...navigationGuards.current.values()].every((guard) => guard()),
      ),
    [],
  );
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    const listener = getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault();
      void closeWindow();
    });
    void listener.then((stop) => {
      if (disposed) stop();
    });
    return () => {
      disposed = true;
      void listener.then((stop) => stop());
    };
  }, [closeWindow]);
  const [connection, setConnection] = useState<Connection>('authentication_required')
  const analysisUnauthorized = useCallback(() => setConnection('authentication_required'),[])
  const connectionRevision = useRef(-1)
  const [browserToken, setBrowserToken] = useState('')
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem('desktop-server-url') ?? 'http://localhost:8700')
  const swingRequest = useCallback<SwingRequest>(async <T,>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: Record<string, unknown>) => {
    const route = `swing/portfolios${path ? '/' + path : ''}`
    if ('__TAURI_INTERNALS__' in window) return invoke<T>('desktop_drawing_request', { baseUrl: serverUrl, path: route, method, body: body ?? {} })
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/${route}`, {
      method, headers: { Authorization: `Bearer ${browserToken}`, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    })
    if (!response.ok) throw new Error((await response.json()).detail ?? `Swing request failed (${response.status})`)
    return response.json() as Promise<T>
  }, [serverUrl, browserToken])
  const swingSubscribe = useMemo(() => '__TAURI_INTERNALS__' in window
    ? nativeSwingSubscribe(serverUrl, assignedId ?? 'swing-primary')
    : browserSwingSubscribe(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/swing/portfolios`, () => ({ Authorization: `Bearer ${browserToken}` })), [serverUrl, browserToken, assignedId]);
  const swingBrokerRequest=useMemo(()=>accountSettingsRequest(serverUrl,browserToken,'__TAURI_INTERNALS__' in window?<T,>(path:string,method:'GET'|'POST'|'PUT'|'DELETE',body:Record<string,unknown>={})=>invoke<T>('desktop_settings_request',{baseUrl:serverUrl,path,method,body}):undefined),[serverUrl,browserToken]);
  const swingDrawingRequest = useCallback(async (path: string, method: 'GET'|'POST'|'PUT'|'DELETE', body: Record<string,unknown> = {}) => {
    if ('__TAURI_INTERNALS__' in window) return invoke('desktop_drawing_request',{baseUrl:serverUrl,path,method,body})
    const response=await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/${path}`,{method,headers:{Authorization:`Bearer ${browserToken}`,'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body)})
    if(!response.ok)throw new Error('Swing drawing request failed');return response.json()
  },[serverUrl,browserToken])
  const swingChart = useCallback((props:SwingChartProps)=><SwingChart {...props} drawingRequest={swingDrawingRequest}/>,[swingDrawingRequest])
  useEffect(() => {
    let disposed = false;
    setNotificationAccount(null);
    if (connection === 'connected') void swingRequest<{ user_id?: string }>('capabilities', 'GET').then(value => {
      if (!disposed && value.user_id) {setNotificationAccount(value.user_id, `desktop:${serverUrl}:${assignedId ?? 'main'}`);}
    }).catch(() => undefined);
    return () => { disposed = true; setNotificationAccount(null); };
  }, [connection, serverUrl, browserToken, assignedId, swingRequest]);
  // Games (Phase 25): shown only when the backend advertises the `games` feature, so an older server hides the button.
  const [gamesAvailable, setGamesAvailable] = useState(false)
  useEffect(() => {
    if (connection !== 'connected' || assignedId || !('__TAURI_INTERNALS__' in window)) { setGamesAvailable(false); return }
    let disposed = false
    void invoke<{ features?: string[] }>('desktop_drawing_request', { baseUrl: serverUrl, path: 'capabilities', method: 'GET', body: {} })
      .then(value => { if (!disposed) setGamesAvailable(Boolean(value.features?.includes('games'))) })
      .catch(() => { if (!disposed) setGamesAvailable(false) })
    return () => { disposed = true }
  }, [connection, serverUrl, browserToken, assignedId])
  const swingSymbols = useCallback(async () => {
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/data/symbols`)
    if (!response.ok) throw new Error('Cannot load symbols')
    return (await response.json()).symbols
  }, [serverUrl])
  useEffect(()=>setAnalysisContextDays(2),[serverUrl,browserToken])
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let cancelled = false
    const poll = () => void invoke<string[]>('list_screen_windows').then(ids => {
      if (!cancelled) setExternal(current => JSON.stringify(current) === JSON.stringify(ids) ? current : ids)
    }).catch(() => undefined)
    poll()
    const timer = window.setInterval(poll, 500)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])
  useEffect(() => {
    localStorage.setItem('desktop-server-url', serverUrl)
    if (!('__TAURI_INTERNALS__' in window)) return
    let cancelled = false
    let unlisten: (() => void) | undefined
    const apply = (snapshot: ConnectionSnapshot) => {
      if (cancelled || snapshot.revision < connectionRevision.current || !snapshot.connection) return
      connectionRevision.current = snapshot.revision
      setConnection(snapshot.connection)
    }
    void listen<ConnectionSnapshot>('desktop-connection-state', event => apply(event.payload))
      .then(async stop => {
        if (cancelled) { stop(); return }
        unlisten = stop
        const snapshot = assignedId
          ? await invoke<ConnectionSnapshot>('desktop_connection_monitor_snapshot')
          : await invoke<ConnectionSnapshot>('desktop_connection_monitor_start', { baseUrl: serverUrl })
        apply(snapshot)
      })
      .catch(() => { if (!cancelled) setConnection('offline') })
    return () => { cancelled = true; unlisten?.() }
  }, [serverUrl, assignedId])
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let cancelled = false
    let stop: (() => void) | undefined
    void listen<{ screenId: string; serverUrl: string }>('desktop-linked-screen-removed', event => {
      if (!cancelled && event.payload.serverUrl === serverUrl) setScreens(current => current.filter(screen => screen.id !== event.payload.screenId))
    }).then(unlisten => { if (cancelled) unlisten(); else stop = unlisten })
    return () => { cancelled = true; stop?.() }
  }, [serverUrl])
  const [loadError, setLoadError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  useDismissMessage(loadError, setLoadError, 10_000)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const discoveryInFlight = useRef(false)
  useEffect(() => {
    if (connection !== 'connected' || loaded || discoveryInFlight.current) return
    let cancelled = false
    discoveryInFlight.current = true
    const discover = async () => {
      const result = '__TAURI_INTERNALS__' in window
        ? await invoke<{ screens: DesktopScreenRecord[] }>('desktop_drawing_request', { baseUrl: serverUrl, path: 'screens', method: 'GET', body: {} })
        : await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/screens`, { headers: { Authorization: `Bearer ${browserToken}` } }).then(async response => { if (!response.ok) throw new Error(`Screen discovery failed (${response.status})`); return response.json() as Promise<{ screens: DesktopScreenRecord[] }> })
      if (cancelled) return
      const records = [...result.screens].sort((a, b) => a.order - b.order)
      const restored = records.map(record => {
        let journal: RecoveryJournal<PersistedScreenState> | null = null
        try { journal = JSON.parse(localStorage.getItem(journalKey(serverUrl, record.state.id ?? record.screen_id)) ?? 'null') } catch { /* ignore invalid journal */ }
        const state = recoverState(record.state, record.revision, journal)
        return { id: state.id ?? record.screen_id, persistedId: record.screen_id, revision: record.revision, name: record.name, saved: state, layout: state.layout ?? '1', tiles: state.tiles?.length ? state.tiles : [newTile()] } as Screen
      })
      if (records.length) {
        if(!restored.some(screen=>screen.saved?.workspace_kind!=='swing'))restored.push(newScreen(1))
        setScreens(restored)
        const active = assignedId ? restored.find(screen => screen.id === assignedId || screen.persistedId === assignedId) : restored.find(screen => records.find(record => record.screen_id === screen.persistedId)?.active) ?? restored[0]
        if (active) selectScreen(active.id)
      }
      setLoaded(true)
      setLoadFailed(false)
      setLoadError('')
    }
    void discover().catch(error => { if (!cancelled) { setLoadFailed(true); setLoadError(String(error)) } }).finally(() => { discoveryInFlight.current = false })
    return () => { cancelled = true; discoveryInFlight.current = false }
  }, [connection, loaded, serverUrl, browserToken, loadAttempt, assignedId])
  useEffect(() => {
    if (connection === 'authentication_required') { setMainTab('Workspace'); setAnalysisVisited(false) }
  }, [connection, serverUrl, browserToken])
  const visibleId = screens.some(screen => screen.id === selectedId && screen.saved?.workspace_kind!=='swing') ? selectedId : screens.find(screen=>screen.saved?.workspace_kind!=='swing')?.id ?? ''
  const visibleIdRef = useRef(visibleId)
  visibleIdRef.current = visibleId
  // Strategy Practice: the Tools view asks the visible workspace screen to start a Replay; this resolves when it has started (the
  // view then switches to the workspace) and rejects with the screen's own sentence when it could not.
  const practiceRequestRef = useRef<typeof practiceRequest>(null)
  const launchPractice = useCallback((launch: PracticeLaunch) => new Promise<void>((resolve, reject) => {
    const request = { launch, screenId: visibleIdRef.current, resolve, reject }
    practiceRequestRef.current = request
    setPracticeRequest(request)
  }), [])
  const settlePractice = useCallback((launchId: number, failure?: string) => {
    const current = practiceRequestRef.current
    if (!current || current.launch.id !== launchId) return
    practiceRequestRef.current = null
    setPracticeRequest(null)
    if (failure) current.reject(new Error(failure))
    else { current.resolve(); setMainTab('Workspace') }
  }, [])
  const reviewPractice = useCallback((sessionId: string) => { setPracticeReviewId(sessionId); setToolsVisited(true); setMainTab('Tools') }, [])
  const assigned = screens.find(screen => screen.id === assignedId || screen.persistedId === assignedId)
  const dayScreens=screens.filter(screen=>screen.saved?.workspace_kind!=='swing')
  const ownedScreens = controlledScreens(dayScreens, assignedId, loaded, external)
  const linkedSwing=screens.filter(screen=>screen.saved?.workspace_kind==='swing')
  const [swingWindowError,setSwingWindowError]=useState('')
  const openSwingWindow = async (portfolioId: string, existing?: Screen) => {
    try {
      if (existing && external.includes(existing.id)) {
        await invoke("focus_screen_window", { screenId: existing.id });
        return true;
      }
      await saveHandlers.current.get("swing-primary")?.();
      let id = existing?.id;
      if (!id) {
        id = crypto.randomUUID();
        const headers = {
          Authorization: `Bearer ${browserToken}`,
          "Content-Type": "application/json",
        };
        const state = {
          id,
          workspace_kind: "swing" as const,
          portfolio_id: portfolioId,
          layout: "1" as const,
          tiles: [newTile()],
        };
        const body = {
          name: `Swing linked ${linkedSwing.length + 1}`,
          order: screens.length,
          state,
          mutation_id: crypto.randomUUID(),
        };
        const record =
          "__TAURI_INTERNALS__" in window
            ? await invoke<DesktopScreenRecord>("desktop_drawing_request", {
                baseUrl: serverUrl,
                path: "screens",
                method: "POST",
                body,
              })
            : await fetch(`${serverUrl}/api/desktop/v1/screens`, {
                method: "POST",
                headers,
                body: JSON.stringify(body),
              }).then((response) => response.json());
        const pref = await swingRequest<{
          workspace: Record<string, unknown> | null;
        }>(`${portfolioId}/charts/workspace?surface=desktop`, "GET");
        if (pref.workspace)
          await swingRequest(`${portfolioId}/charts/workspace`, "PUT", {
            ...pref.workspace,
            surface: "desktop",
            workspace_id: id,
          });
        setScreens((previous) => [
          ...previous,
          {
            id: id!,
            persistedId: record.screen_id,
            revision: record.revision,
            name: record.name,
            saved: state,
            layout: "1",
            tiles: state.tiles,
          },
        ]);
      }
      const token = crypto.randomUUID();
      await invoke("open_screen_window", { screenId: id, handoffToken: token });
      setSwingWindowError("");
      return true;
    } catch (cause) {
      setSwingWindowError(String(cause));
      return false;
    }
  };
  const viewSelector = <>{!assignedId && connection !== 'authentication_required' ? <select
    className="desktop-view-select" aria-label="Desktop view" title="Switch between Workspace, Analysis, Playbook, Swing and Tools"
    value={mainTab} onChange={event => {
      if(!mayNavigate())return;
      const view=event.target.value as 'Workspace'|'Analysis'|'Playbook'|'Swing'|'Tools'
      const change=()=>{if(view==='Analysis'){setAnalysisPortfolio(undefined);setAnalysisVisited(true)}if(view==='Tools')setToolsVisited(true);if(view==='Playbook')setPlaybookVisited(true);setMainTab(view)}
      if(mainTab==='Swing'&&view!=='Swing')void bounded(Promise.resolve(saveHandlers.current.get('swing-primary')?.()),SAVE_TIMEOUT_MS).then(change).catch(cause=>setSwingWindowError(String(cause)))
      else change()
    }}
  ><option value="Workspace">Workspace</option><option value="Analysis">Analysis</option><option value="Playbook">Playbook</option><option value="Swing">Swing</option><option value="Tools">Tools</option></select> : null}{!assignedId && gamesAvailable ? <ToolbarActionButton icon="Games" onClick={() => void invoke('open_games_window').catch(error => setCloseError(`Games: ${String(error)}`))}>Games</ToolbarActionButton> : null}<NotificationIcon onOpenHistory={() => setMessageHistory({})} /></>
  if(windowClosing)return null;
  return <div>
    <div className="desktop-messages"><NotificationCenter source="Desktop" request={messageHistory} onRequestChange={setMessageHistory} showLauncher={connection === 'authentication_required' || loadFailed} /></div>
    {closeError && <p role="alert">{closeError}</p>}
    {loadFailed && <main role="alert">{loadError && <p>{loadError}</p>}<button onClick={() => setLoadAttempt(value => value + 1)}>Retry loading screens</button></main>}
    {assignedId && !loaded && <main><p>{connection === 'authentication_required' ? 'Sign in in the main window to reconnect this screen.' : 'Loading popped-out screen…'}</p><button onClick={() => void invoke('focus_main_window')}>Main window</button></main>}
    {!assignedId && mainTab === 'Workspace' && external.includes(visibleId) && <main><header>{viewSelector}<nav className="screen-tabs">{screens.map(screen => <button key={screen.id} onClick={() => selectScreen(screen.id)}>{screen.name}{external.includes(screen.id) ? ' ↗' : ''}</button>)}</nav><button onClick={() => void invoke('focus_screen_window', { screenId: visibleId })}>Focus window</button><button onClick={() => void invoke('close_screen_window', { screenId: visibleId })}>Bring back</button></header><p>This screen is open in another window.</p></main>}
    {assignedId && loaded && !assigned && <main><p>Saved screen not found. Return to the main window.</p></main>}
    {ownedScreens.map(screen => <div key={screen.id} style={{ display: mainTab === 'Workspace' && (assignedId || screen.id === visibleId) ? 'contents' : 'none' }}>
      <ScreenController viewSelector={viewSelector} workspaceVisible={Boolean(assignedId)||mainTab==='Workspace'} onAnalysisContextDays={setAnalysisContextDays} registerSave={registerSave} screenId={screen.id} screens={dayScreens} setScreens={setDayScreens} selectedId={visibleId} selectScreen={selectScreen} loaded={loaded} external={external} assignedId={assignedId} connection={connection} setConnection={setConnection} browserToken={browserToken} setBrowserToken={setBrowserToken} serverUrl={serverUrl} setServerUrl={setServerUrl} practiceRequest={practiceRequest && practiceRequest.screenId === screen.id ? { launch: practiceRequest.launch } : null} onPracticeSettled={settlePractice} onReviewPractice={reviewPractice} />
    </div>)}
    {!assignedId && mainTab === 'Swing' && connection === 'connected' && <>{swingWindowError&&<p role="alert">{swingWindowError}</p>}<SwingWindow brokerRequest={swingBrokerRequest} registerNavigationGuard={registerNavigationGuard} onCloseWindow={closeWindow} key={`${serverUrl}:${browserToken}`} navigationControls={<>{viewSelector}{linkedSwing.map(screen=><button key={screen.id} onClick={()=>void openSwingWindow(screen.saved!.portfolio_id!,screen)}>{screen.name}{external.includes(screen.id)?' ↗':''}</button>)}</>} request={swingRequest} subscribe={swingSubscribe} loadSymbols={swingSymbols} Renderer={swingChart} registerSave={registerSave} onCreateLinked={id=>void openSwingWindow(id)} onPopOut={id=>{if(!mayNavigate())return;void openSwingWindow(id).then(opened=>{if(opened)setMainTab('Workspace')})}} onAnalyse={id=>{setAnalysisPortfolio(id);setAnalysisVisited(true);setMainTab('Analysis')}} onDetach={() => setMainTab('Workspace')} /></>}
    {assignedId && assigned?.saved?.workspace_kind==='swing' && connection!=='connected' && <main><p>{connection==='authentication_required'?'Sign in in the main window to reconnect this portfolio.':'Waiting for the backend connection. The portfolio stays attached to its saved book.'}</p><button onClick={()=>void invoke('focus_main_window')}>Main window</button></main>}
    {assignedId && assigned?.saved?.workspace_kind==='swing' && connection==='connected' && (pinnedSwingPortfolio(assigned)?<><SwingWindow brokerRequest={swingBrokerRequest} registerNavigationGuard={registerNavigationGuard} onCloseWindow={closeWindow} key={`${serverUrl}:${assignedId}`} navigationControls={<><strong>{assigned.name}</strong><button onClick={()=>void invoke('focus_main_window')}>Main window</button><NotificationIcon onOpenHistory={() => setMessageHistory({})} /></>} request={swingRequest} subscribe={swingSubscribe} loadSymbols={swingSymbols} Renderer={swingChart} portfolioId={pinnedSwingPortfolio(assigned)!} workspaceId={assignedId} registerSave={registerSave} onAnalyse={id=>void emitTo('main','desktop-swing-analysis',{portfolioId:id})} onDetach={()=>{}}/></>:<p role="alert">This linked window has no portfolio identity. Reopen it from the main window.</p>)}
    {!assignedId && analysisVisited && connection !== 'authentication_required' && <Suspense fallback={<p role="status">Loading Analysis…</p>}><DesktopAnalysis onNavigationReady={guard=>registerNavigationGuard("analysis",guard)} initialPortfolioId={analysisPortfolio} viewSelector={viewSelector} key={`${serverUrl}:${browserToken}`} baseUrl={serverUrl} token={browserToken} onUnauthorized={analysisUnauthorized} historicalDays={analysisContextDays} active={mainTab === 'Analysis'} onClose={() => setMainTab('Workspace')} /></Suspense>}
    {!assignedId && playbookVisited && connection !== 'authentication_required' && <Suspense fallback={<p role="status">Loading Playbook…</p>}><DesktopAnalysis mode="playbook" onNavigationReady={guard=>registerNavigationGuard("playbook",guard)} viewSelector={viewSelector} key={`playbook:${serverUrl}:${browserToken}`} baseUrl={serverUrl} token={browserToken} onUnauthorized={analysisUnauthorized} historicalDays={analysisContextDays} active={mainTab === 'Playbook'} onClose={() => setMainTab('Workspace')} onDrill={(category, strategy) => { if (!mayNavigate()) return; setPracticeDrill({ category, strategy }); setToolsVisited(true); setMainTab('Tools') }} /></Suspense>}
    {!assignedId && toolsVisited && connection !== 'authentication_required' && <Suspense fallback={<p role="status">Loading Tools…</p>}><ToolsView key={`${serverUrl}:${browserToken}`} viewSelector={viewSelector} baseUrl={serverUrl} token={browserToken} onUnauthorized={analysisUnauthorized} active={mainTab === 'Tools'} onStartPractice={launchPractice} practiceReviewId={practiceReviewId} onPracticeReviewOpened={() => setPracticeReviewId(null)} practiceDrill={practiceDrill} onPracticeDrillUsed={() => setPracticeDrill(null)} /></Suspense>}
  </div>
}

function ScreenController(props: ScreenControllerProps) {
  const { screens, setScreens, screenId: activeScreenId, selectScreen: setActiveScreenId, serverUrl, setServerUrl, connection, setConnection, browserToken, setBrowserToken } = props
  const initial = screens.find(screen => screen.id === activeScreenId)?.saved

  const [toolsCollapsed, setToolsCollapsed] = useState(Boolean(initial?.tools_collapsed))
  const [orderWindowOpen, setOrderWindowOpen] = useState(false)
  const [sharedPreferences, setSharedPreferences] = useState<Record<string, unknown>>({})
  useEffect(()=>{
    const days=Number(sharedPreferences.historical_days)
    if(!props.assignedId&&props.selectedId===activeScreenId&&Number.isInteger(days)&&days>=0&&days<=5)props.onAnalysisContextDays(days)
  },[sharedPreferences,props.assignedId,props.selectedId,activeScreenId,props.onAnalysisContextDays])
  const [email, setEmail] = useState('admin@tradematangi.com'), [password, setPassword] = useState('admin123'), [loginError, setLoginError] = useState(''), [mode, setMode] = useState<DesktopMode>(initial?.mode ?? 'Browse'), [catalogue, setCatalogue] = useState<Instrument[]>(fallbackCatalogue), [chartSettings, setChartSettings] = useState<ChartSettings>(defaultChartSettings), [showSettings, setShowSettings] = useState(false), [replay, setReplay] = useState<ReplaySnapshot | null>(null), [replayError, setReplayError] = useState(''), [runDate, setRunDate] = useState(initial?.run_date ?? screens.find(screen => screen.id === activeScreenId)?.tiles[0]?.tradingDate ?? paperMarketDate()), [runStartTime, setRunStartTime] = useState(initial?.start_time ?? '09:15'), [replaySpeed, setReplaySpeed] = useState(initial?.speed ?? '1'), [live, setLive] = useState<LiveSnapshot | null>(null), [liveError, setLiveError] = useState('')
  // Clock for the `.rec.json` saved beside each recording. A plain closure: the hook reads it through a
  // ref when it samples, so it always sees the current screen state (declared further down).
  const { recordingState, recordingError, recordingNotice, startRecording, stopRecording, pauseRecording, resumeRecording } = useRecording(() => {
    const intervals = activeScreen.tiles.map(tile => Number(tile.interval) * 60).filter(value => Number.isFinite(value) && value > 0)
    return desktopRecordingSessions({
      session: trading?.session, mode, nowMs: Date.now(), candleSeconds: intervals.length ? Math.min(...intervals) : undefined,
      replayCursor: replay && replay.state !== 'stopped' ? replay.cursor : null, sessionTime: trading?.current_time,
    })
  }, 'desktop')
  const [snapshotsActive, setSnapshotsActive] = useState(false)
  const snapshotsActiveRef = useRef(false)
  snapshotsActiveRef.current = snapshotsActive
  const [realEnabled, setRealEnabled] = useState(false)
  const [realAllocationPct, setRealAllocationPct] = useState('100')
  const [showKotakLogin,setShowKotakLogin]=useState(false)
  useEffect(()=>setShowKotakLogin(false),[serverUrl,browserToken,connection])
  const [realBroker, setRealBroker] = useState<{ broker: string; authenticated: boolean; active_session_id?: string | null; restrictions_enabled?: boolean } | null>(null)
  const [realClosing, setRealClosing] = useState(false)
  const [realDay, setRealDay] = useState<RealTradingDayStatus | null>(null)
  const [realActionPending, setRealActionPending] = useState(false)
  const [tradingRaw, setTrading] = useState<DesktopTradingSnapshot | null>(null), [tradingError, setTradingError] = useState(''), [strategyError, setStrategyError] = useState(''), [tradingNotice, setTradingNotice] = useState(''), [drawingError, setDrawingError] = useState(''), [pricePickAction, setPricePickAction] = useState<PricePickAction | null>(null), [tradeTicket, setTradeTicket] = useState<TradeTicket | null>(null), [underlyingStrategyTicket, setUnderlyingStrategyTicket] = useState<UnderlyingStrategyTicket | null>(null), [tradeLabelState, setTradeLabelState] = useState<DesktopTradeLabelState | null>(null), [labelMetadata, setLabelMetadata] = useState<DesktopLabelMetadata>(emptyLabelMetadata), [labelMetadataStatus, setLabelMetadataStatus] = useState<DesktopLabelMetadataStatus>('idle'), [labelMetadataError, setLabelMetadataError] = useState(''), [sharedTradingSession, setSharedTradingSession] = useState(false), [preStartWallet, setPreStartWallet] = useState<number | null>(null), [historicalStarting, setHistoricalStarting] = useState(false)
  // Risk switch (Milestones only): once the day loss is half way to Max loss the header turns red and P&L shows in %, on every
  // surface that reads `trading.settings.desktop_pnl_display_mode`. `tradingRaw` is what the server sent; `trading` is what the screen draws.
  const riskSwitch = useRiskSwitch({
    enabled: tradingRaw?.settings.desktop_pnl_display_mode === 'milestones' && tradingRaw.session.state !== 'ended',
    dayPnl: tradingRaw?.pnl.day ?? 0, capital: tradingRaw?.session.session_capital ?? 0,
    maxLossPct: Number(tradingRaw?.settings.guardrail_ban_capital_pct ?? DEFAULT_MAX_LOSS_PCT),
  })
  const trading = useMemo<DesktopTradingSnapshot | null>(
    () => (riskSwitch && tradingRaw ? { ...tradingRaw, settings: { ...tradingRaw.settings, desktop_pnl_display_mode: 'percent' } } : tradingRaw),
    [tradingRaw, riskSwitch],
  )
  useDismissMessage(loginError, setLoginError, 10_000)
  useDismissMessage(replayError, setReplayError, 10_000)
  useDismissMessage(tradingError, setTradingError, 10_000)
  useDismissMessage(strategyError, setStrategyError, 10_000)
  useDismissMessage(liveError, setLiveError, 10_000)
  useDismissMessage(drawingError, setDrawingError, 10_000)
  useDismissMessage(labelMetadataError, setLabelMetadataError, 10_000)
  useDismissMessage(tradingNotice, setTradingNotice, 5_000)
  const startPending = useRef(false)
  const contextRef = useRef('')
  contextRef.current = `${serverUrl}:${browserToken}:${connection === 'authentication_required'}`
  const lastReplayPollError = useRef('')
  const [restoredReady, setRestoredReady] = useState(!initial)
  const screenSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const persistedScreenRef = useRef<DesktopScreenRecord | null>(null)
  const currentScreenDraftRef = useRef<ScreenDraft | null>(null)
  const [walletLocked, setWalletLocked] = useState(false)
  const [walletBusy, setWalletBusy] = useState(false)
  const [walletReason, setWalletReason] = useState<string | null>(null)
  const walletRequestRef = useRef(0)
  const walletSessionActive = Boolean(trading && (trading.session.state !== 'ended' || trading.paper_status === 'running'))
  const [liveEnabled, setLiveEnabled] = useState(Boolean(initial?.live_enabled))
  const [handingOff, setHandingOff] = useState(false)
  const handoffRef = useRef<string | null>(null)
  const [childReady, setChildReady] = useState(!props.assignedId)
  const [handoffError, setHandoffError] = useState('')
  const [handoffFailed, setHandoffFailed] = useState(false)
  useDismissMessage(handoffError, setHandoffError, 10_000)
  // Run errors are toasts (the message history keeps them); `flashError` drops the copy `reportTradingError` already flashed.
  const shownRunError = strategyError || replayError || liveError || tradingError || drawingError
  useEffect(() => { if (shownRunError) flashError(shownRunError, 'Desktop') }, [shownRunError])
  useEffect(() => { if (handoffError) setHandoffFailed(true) }, [handoffError])
  const authenticatedRef = useRef(connection !== 'authentication_required')
  const tradingStreamEventRef = useRef<Record<string, number>>({})
  const tradingRefreshRef = useRef(new TradingRefresh())
  const tradingStreamLifecycleRef = useRef(new TradingStreamLifecycle())
  const tradingStateRef = useRef(trading)
  tradingStateRef.current = trading
  const tradingSnapshotRequiredRef = useRef<Record<string, boolean>>({})
  const labelMetadataRequestIdRef = useRef(0)
  const lastTradingErrorRef = useRef('')
  const lastLiveErrorRef = useRef('')
  const screenSaveTimerRef = useRef<number | null>(null)
  const lastScreenPayloadRef = useRef('')
  const [googleLoading, setGoogleLoading] = useState(false), [googleReady, setGoogleReady] = useState(false), [googleAccountName, setGoogleAccountName] = useState(''), [pendingGoogleToken, setPendingGoogleToken] = useState<string | null>(null)
  const [walletOpen, setWalletOpen] = useState(false), [walletAmount, setWalletAmount] = useState('150000'), [tradeHistoryOpen, setTradeHistoryOpen] = useState(false)
  const [pickerTileId, setPickerTileId] = useState<string | null>(null), [maximizedTileId, setMaximizedTileId] = useState<string | null>(null)
  const [activeToolTileId, setActiveToolTileId] = useState(initial?.activeToolTileId ?? screens.find(screen => screen.id === activeScreenId)?.tiles[0]?.id ?? ''), [toolPanelOpen, setToolPanelOpen] = useState(true), [tileIndicators, setTileIndicators] = useState<Record<string, string[]>>(initial?.indicators ?? {}), [drawingCommand, setDrawingCommand] = useState<DrawingCommand | null>(null), [drawingAction, setDrawingAction] = useState<DrawingAction | null>(null), [drawingMode, setDrawingMode] = useState<DrawingMode>('once'), [activeDrawingTool, setActiveDrawingTool] = useState<string | null>(null), [liveTickCache, setLiveTickCache] = useState<Record<string, Candle[]>>({})
  const clearTradingError = useCallback(() => {
    lastTradingErrorRef.current = ''
    setTradingError('')
  }, [])
  const [guardrailPopup, setGuardrailPopupState] = useState<{ type: string; reason: string } | null>(null)
  // A BAN lasts the session and keeps its corner notice; a BLOCK or COOLDOWN is a toast that vanishes by itself.
  const setGuardrailPopup = useCallback((next: { type: string; reason: string } | null | ((previous: { type: string; reason: string } | null) => { type: string; reason: string } | null)) => {
    if (next && typeof next === 'object' && next.type !== 'BAN') { flashGuardrail(next.type, next.reason); return }
    setGuardrailPopupState(next)
  }, [])
  const [blockPending, setBlockPending] = useState(false)
  // The Block Rectangle box: read from each snapshot, cleared at once when the backend reports a bar closed outside it.
  type BlockRectInfo = NonNullable<NonNullable<DesktopTradingSnapshot['guardrails']>['block_rect']>
  const [blockRect, setBlockRect] = useState<BlockRectInfo | null>(null)
  const [blockRectArmed, setBlockRectArmed] = useState(isBlockRectArmed)
  useEffect(() => onBlockRectArmChange(() => setBlockRectArmed(isBlockRectArmed())), [])
  const snapshotBlockRect = JSON.stringify(trading?.guardrails?.block_rect ?? null)
  const blockRectSession = trading?.session.session_id
  useEffect(() => { setBlockRect(JSON.parse(snapshotBlockRect)); if (!blockRectSession) disarmBlockRect() }, [snapshotBlockRect, blockRectSession])
  const guardrailSeen = useRef('')
  useEffect(() => {
    const state = trading?.guardrails
    const key = state?.blocked ? `${trading?.session.session_id}:${state.reason}:${state.block_until_bar}` : ''
    if (key && key !== guardrailSeen.current) setGuardrailPopup({ type: state!.ban_active ? 'BAN' : state!.type ?? 'BLOCK', reason: state!.reason })
    guardrailSeen.current = key
    if (!trading) setGuardrailPopup(null)
    else if (state && !state.ban_active) setGuardrailPopup(previous => previous?.type === 'BAN' ? null : previous)
  }, [trading?.session.session_id, trading?.guardrails])
  useEffect(() => {
    if (!guardrailPopup) return
    const timer = window.setTimeout(() => setGuardrailPopup(null), 10_000)
    return () => window.clearTimeout(timer)
  }, [guardrailPopup])
  const reportTradingError = useCallback((error: unknown) => {
    flashError(error, "Desktop Day");
    const feedback = parseGuardrailError(error)
    if (feedback) { setGuardrailPopup(feedback); return }
    const message = String(error)
    if (!shouldShowMessage(lastTradingErrorRef.current, message)) return
    lastTradingErrorRef.current = message
    setTradingError(message)
  }, [])
  const clearLiveError = useCallback(() => {
    lastLiveErrorRef.current = ''
    setLiveError('')
  }, [])
  const reportLiveError = useCallback((error: unknown) => {
    const message = String(error)
    if (!shouldShowMessage(lastLiveErrorRef.current, message)) return
    lastLiveErrorRef.current = message
    setLiveError(message)
  }, [])
  const clearLiveTickCache = (streamId?: string) => {
    setLiveTickCache({})
    if (hasNativeHost && streamId) {
      void invoke('clear_desktop_live_ticks', { streamId }).catch(error => recordRendererDiagnostic('live_tick_clear_error', { live_stream_id: streamId, error: String(error) }))
    }
  }
  const liveJournalRef = useRef(new LiveEventJournal())
  const setLiveSnapshot = (rawSnapshot: LiveSnapshot | null, replaceStream = false) => { const snapshot = rawSnapshot ? cleanLiveSnapshot(rawSnapshot) : null; setLive(current => snapshot ? current && current.stream_id !== snapshot.stream_id && !replaceStream ? current : liveJournalRef.current.reconcile(current, snapshot) : null); if (snapshot) clearLiveError() }
  const updateLiveSnapshot = (updater: (snapshot: LiveSnapshot | null) => LiveSnapshot | null) => {
    setLive(current => {
      const next = updater(current)
      if (next) clearLiveError()
      return next
    })
  }
  const hasNativeHost = '__TAURI_INTERNALS__' in window
  const recordRendererDiagnostic = useCallback((kind: string, payload: Record<string, unknown>) => {
    if (!hasNativeHost) return
    void invoke('record_desktop_renderer_diagnostic', { kind, payload }).catch(() => undefined)
  }, [hasNativeHost])
  useEffect(() => {
    const onError = (event: ErrorEvent) => recordRendererDiagnostic('window_error', {
      message: event.message,
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
      stack: event.error instanceof Error ? event.error.stack : undefined,
      mode,
      live_stream_id: live?.stream_id,
      live_event_id: live?.event_id,
    })
    const onUnhandledRejection = (event: PromiseRejectionEvent) => recordRendererDiagnostic('unhandled_rejection', {
      reason: String(event.reason),
      stack: event.reason instanceof Error ? event.reason.stack : undefined,
      mode,
      live_stream_id: live?.stream_id,
      live_event_id: live?.event_id,
    })
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
    }
  }, [live?.event_id, live?.stream_id, mode, recordRendererDiagnostic])
  const api: Api = async (path, params) => { if (hasNativeHost) { const commands: Record<string, string> = { catalogue: 'desktop_catalogue', metadata: 'desktop_option_metadata', history: 'desktop_historical_page', optionHistory: 'desktop_option_historical_page' }; const values = Object.fromEntries((params ?? new URLSearchParams()).entries()); return invoke(commands[path], { baseUrl: serverUrl, ...values, asOfDate: values.as_of_date, tradingDate: values.trading_date, intervalMinutes: Number(values.interval_minutes), contextDays: Number(values.context_days ?? 5), strike: Number(values.strike), granularity: values.granularity }) }; const route = path === 'catalogue' ? 'catalogue' : path === 'metadata' ? 'option-metadata' : path === 'history' ? 'historical/pages' : 'options/historical/pages'; const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/${route}${params ? `?${params}` : ''}`, { headers: { Authorization: `Bearer ${browserToken}` } }); if (!response.ok) throw new Error(`Request failed (${response.status})`); return response.json() }
  const login = async () => { try { setLoginError(''); if (hasNativeHost) await invoke('desktop_login', { baseUrl: serverUrl, email, password }); else { const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/desktop/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, device_name: 'Browser development preview' }) }); if (!response.ok) throw new Error('Login failed: check your email and password'); setBrowserToken((await response.json() as { access_token: string }).access_token) }; setConnection('connected') } catch (error) { setConnection('authentication_required'); setLoginError(String(error)) } }
  const googleLogin = async (idToken: string, accountName?: string) => { try { setLoginError(''); setGoogleLoading(true); if (hasNativeHost) await invoke('desktop_google_login', { baseUrl: serverUrl, accountName: accountName ?? null }); else { const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/desktop/google-token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_token: idToken, account_name: accountName ?? null, device_name: 'Browser development preview' }) }); if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.detail || `Google login failed (${response.status})`) } setBrowserToken((await response.json() as { access_token: string }).access_token) }; setPendingGoogleToken(null); setGoogleAccountName(''); setConnection('connected') } catch (error) { const message = String(error); if (!accountName && message.includes('account_name')) setPendingGoogleToken(hasNativeHost ? 'native-google-token' : idToken); else setLoginError(message) } finally { setGoogleLoading(false) } }
  const beginGoogleLogin = () => { setLoginError(''); if (hasNativeHost) { void googleLogin('native-google-login') } else { window.google?.accounts.id.prompt(notification => { if (notification.isNotDisplayed()) setLoginError('Google Sign-In popup was blocked or this browser origin is not allowed.') }) } }
  useEffect(() => {
    if (props.selectedId !== activeScreenId && !props.assignedId) return
    let cancelled = false
    const initialize = () => {
      if (!window.google) return false
      window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (response: { credential: string }) => { void googleLogin(response.credential) }, auto_select: false })
      if (!cancelled) setGoogleReady(true)
      return true
    }
    if (initialize()) return () => { cancelled = true; window.google?.accounts.id.cancel() }
    const timer = window.setInterval(() => { if (initialize()) window.clearInterval(timer) }, 250)
    return () => { cancelled = true; window.clearInterval(timer); window.google?.accounts.id.cancel() }
  }, [serverUrl, hasNativeHost, props.selectedId])

  useEffect(() => { if (connection === 'connected') void api<Catalogue>('catalogue').then(value => setCatalogue(value.instruments)).catch(() => undefined) }, [browserToken, connection, serverUrl])
  const chartSettingsLoadedFor = useRef('')
  useEffect(() => {
    if (connection !== 'connected') {
      if (connection === 'offline' || connection === 'authentication_required') chartSettingsLoadedFor.current = ''
      return
    }
    const identity = `${serverUrl}:${browserToken}`
    if (chartSettingsLoadedFor.current === identity) return
    chartSettingsLoadedFor.current = identity
    if (hasNativeHost) void invoke<{ settings: Partial<ChartSettings> }>('desktop_chart_settings', { baseUrl: serverUrl }).then(value => setChartSettings({ ...defaultChartSettings, ...value.settings })).catch(() => { chartSettingsLoadedFor.current = '' })
    else void fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/chart-settings`, { headers: { Authorization: `Bearer ${browserToken}` } }).then(response => response.ok ? response.json() as Promise<{ settings: Partial<ChartSettings> }> : Promise.reject()).then(value => setChartSettings({ ...defaultChartSettings, ...value.settings })).catch(() => { chartSettingsLoadedFor.current = '' })
  }, [browserToken, connection, serverUrl, hasNativeHost])
  const activeScreen = screens.find(screen => screen.id === activeScreenId) ?? screens[0], pickerTile = activeScreen.tiles.find(tile => tile.id === pickerTileId)
  const currentTilesRef = useRef(activeScreen.tiles)
  currentTilesRef.current = activeScreen.tiles
  const activeToolTile = activeScreen.tiles.some(tile => tile.id === activeToolTileId) ? activeToolTileId : activeScreen.tiles[0]?.id
  useEffect(() => { setOrderWindowOpen(false) }, [trading?.session.session_id, serverUrl, browserToken])
  useEffect(() => { setPickerTileId(null) }, [serverUrl, browserToken, mode, connection === 'authentication_required'])
  const activeTileIdentity = JSON.stringify(activeScreen.tiles.find(tile => tile.id === activeToolTile))
  useEffect(() => { setPricePickAction(current => current?.draft ? current : null) }, [trading?.session.session_id, activeToolTile, activeTileIdentity, mode])
  useEffect(() => { setPricePickAction(current => current?.draft && (current.draft.sessionId !== trading?.session.session_id || trading?.session.state === 'ended' || !activeScreen.tiles.some(tile => tile.id === current.draft!.tileId && instrumentKeyForTile(tile, catalogue) === current.draft!.contractKey)) ? null : current) }, [trading?.session.session_id, trading?.session.state, activeScreen.tiles, catalogue, mode])

  useEffect(() => {
    if (connection !== 'connected' || !props.loaded || !restoredReady || !activeScreen || !childReady || handingOff) return
    const payloadKey = screenContentKey({ id: activeScreen.id, name: activeScreen.name, state: screenState(activeScreen), order: screens.findIndex(screen => screen.id === activeScreen.id) })
    if (payloadKey === lastScreenPayloadRef.current) return
    if (screenSaveTimerRef.current) window.clearTimeout(screenSaveTimerRef.current)
    screenSaveTimerRef.current = window.setTimeout(() => {
      lastScreenPayloadRef.current = payloadKey
      void persistCurrentScreen().catch(error => { lastScreenPayloadRef.current = ''; setReplayError(`Screen save failed: ${String(error)}`) })
    }, 700)
    return () => { if (screenSaveTimerRef.current) window.clearTimeout(screenSaveTimerRef.current) }
  }, [screens, activeScreenId, tileIndicators, toolsCollapsed, activeToolTile, connection, browserToken, serverUrl, mode, live?.stream_id, trading?.session.session_id, replay?.run_id, runDate, runStartTime, replaySpeed, sharedTradingSession, props.loaded, restoredReady, liveEnabled, childReady, handingOff])
  useEffect(() => { if (activeToolTile && activeToolTile !== activeToolTileId) setActiveToolTileId(activeToolTile) }, [activeToolTile, activeToolTileId])
  const selectedIndicators = tileIndicators[activeToolTile] ?? []
  const toggleIndicator = (name: string) => setTileIndicators(current => ({ ...current, [activeToolTile]: (current[activeToolTile] ?? []).includes(name) ? (current[activeToolTile] ?? []).filter(item => item !== name) : [...(current[activeToolTile] ?? []), name] }))
  const clearIndicators = () => setTileIndicators(current => ({ ...current, [activeToolTile]: [] }))
  const sendDrawing = (tool: string) => { setActiveDrawingTool(tool); setDrawingCommand(command => ({ id: (command?.id ?? 0) + 1, tool })) }
  const sendDrawingAction = (action: DrawingAction['action']) => setDrawingAction(command => ({ id: (command?.id ?? 0) + 1, action }))
  const onDrawingComplete = (commandId: number, tool: string) => {
    if (!shouldConsumeDrawingCommand(drawingMode, drawingCommand, commandId, tool)) return
    setActiveDrawingTool(null)
    setDrawingCommand(null)
  }
  const onLiveTick = (key: string, tick: Candle) => {
    if (hasNativeHost && live?.stream_id) {
      void invoke('record_desktop_live_tick', {
        streamId: live.stream_id,
        instrumentKey: key,
        tick,
      }).catch(error => recordRendererDiagnostic('live_tick_persist_error', {
        instrument_key: key,
        live_stream_id: live.stream_id,
        live_event_id: live.event_id,
        error: String(error),
      }))
    }
    recordRendererDiagnostic('live_tick_received', {
      instrument_key: key,
      tick,
      live_stream_id: live?.stream_id,
      live_event_id: live?.event_id,
    })
    setLiveTickCache(current => ({ ...current, [key]: appendLiveTick(current[key] ?? [], tick) }))
  }
  const layoutTileCount: Record<Layout, number> = { '1': 1, '2-side': 2, '2-stacked': 2, '3-wide-top': 3, '4-grid': 4, '4-one-three': 4, '5-equal': 5, '5-wide-right': 5 }
  const setLayout = (layout: Layout) => setScreens(current => current.map(screen => screen.id === activeScreenId ? { ...screen, layout, tiles: layoutTileCount[layout] > screen.tiles.length ? [...screen.tiles, ...Array.from({ length: layoutTileCount[layout] - screen.tiles.length }, newTile)] : screen.tiles.slice(0, layoutTileCount[layout]) } : screen))
  const swapTiles = useCallback((indexA: number, indexB: number) => {
    setScreens(current => current.map(screen => {
      if (screen.id !== activeScreenId || indexA < 0 || indexB < 0 || indexA >= screen.tiles.length || indexB >= screen.tiles.length || indexA === indexB) return screen
      const tiles = [...screen.tiles]
      ;[tiles[indexA], tiles[indexB]] = [tiles[indexB], tiles[indexA]]
      return { ...screen, tiles }
    }))
  }, [activeScreenId])
  const saveTile = async (tile: TileConfig) => {
    const editingContext = contextRef.current
    const editingSessionId = trading?.session.session_id
    if (isTradingMode(mode) && trading && trading.session.state !== 'ended') {
      if (tile.symbol !== trading.session.symbol) {
        reportTradingError(`This ${mode} session is locked to ${trading.session.symbol}. Open another screen to view or trade ${tile.symbol}.`)
        return
      }
      if (tile.kind === 'option') {
        try {
          const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/contracts`, 'POST', { symbol: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right })
          if (editingContext !== contextRef.current || editingSessionId !== tradingStateRef.current?.session.session_id) return
          setTrading(snapshot)
          clearTradingError()
        } catch (error) {
          reportTradingError(error)
          return
        }
      }
    }
    if (editingContext !== contextRef.current) return
    setScreens(current => current.map(screen => screen.id === activeScreenId ? { ...screen, tiles: screen.tiles.map(item => item.id === tile.id ? tile : item) } : screen))
    setPickerTileId(null)
  }
  const addScreen = () => { const next = newScreen(screens.length + 1); setScreens(current => [...current, next]); setActiveScreenId(next.id) }
  const renameScreen = () => { const name = window.prompt('Screen name', activeScreen.name)?.trim(); if (name) setScreens(current => current.map(screen => screen.id === activeScreenId ? { ...screen, name } : screen)) }
  const duplicateScreen = () => { const mapped = activeScreen.tiles.map(tile => ({ from: tile.id, tile: { ...tile, id: crypto.randomUUID() } })); const next: Screen = { ...activeScreen, id: crypto.randomUUID(), persistedId: undefined, revision: undefined, saved: { mode: 'Browse' }, name: `${activeScreen.name} Copy`, tiles: mapped.map(item => item.tile) }; setTileIndicators(current => ({ ...current, ...Object.fromEntries(mapped.map(item => [item.tile.id, current[item.from] ?? []])) })); setScreens(current => [...current, next]); setActiveScreenId(next.id); setActiveToolTileId(next.tiles[0]?.id ?? '') }
  const moveScreen = (direction: -1 | 1) => setScreens(current => { const index = current.findIndex(screen => screen.id === activeScreenId); const target = index + direction; if (index < 0 || target < 0 || target >= current.length) return current; const next = [...current]; [next[index], next[target]] = [next[target], next[index]]; return next })
  const closeScreen = async () => {
    if (screens.length <= 1) return
    if (trading && (activeScreen.saved?.linked_group_id || mode === 'Real')) {
      stopNativeStream(`paper:${activeScreenId}:${trading.session.session_id}`)
      if (replay) await replayRequest(`${replay.run_id}/detach`, 'POST')
    } else if (trading) { if (mode === 'Paper') { if (!await stopPaper()) return } else await replayAction('stop', true) }
    if (live) await stopLive()
    const closing = activeScreen
    setScreens(current => current.filter(screen => screen.id !== closing.id))
    const next = screens.find(screen => screen.id !== closing.id)
    if (next) setActiveScreenId(next.id)
    if (closing.persistedId) await desktopRecordRequest(`screens/${closing.persistedId}`, 'DELETE')
    if (hasNativeHost) await emit('desktop-linked-screen-removed', { screenId: closing.id, serverUrl })
  }
  const saveChartSettings = async (settings: ChartSettings) => {
    await desktopRecordRequest('chart-settings', 'PUT', { settings })
    setChartSettings(settings)
  }

  const replayRequest = async <T = ReplaySnapshot,>(path: string, method: 'GET' | 'POST' | 'PUT', body: Record<string, unknown> = {}): Promise<T> => {
    if (hasNativeHost) return invoke<T>('desktop_replay_request', { baseUrl: serverUrl, path, method, body, screenId: activeScreenId })
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/replay/${path}`, { method, headers: { Authorization: `Bearer ${browserToken}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Replay request failed (${response.status})${detail ? `: ${detail.slice(0, 240)}` : ''}`)
    }
    return response.json() as Promise<T>
  }
  const liveRequest = async (path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body: Record<string, unknown> = {}): Promise<LiveSnapshot> => { if (hasNativeHost) return invoke<LiveSnapshot>('desktop_live_request', { baseUrl: serverUrl, path, method, body, screenId: activeScreenId }); const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/live/${path}`, { method, headers: { Authorization: `Bearer ${browserToken}`, 'Content-Type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body) }); if (!response.ok) throw new Error(`Live request failed (${response.status})`); return response.json() as Promise<LiveSnapshot> }
  const desktopRecordRequest = async <T,>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body: Record<string, unknown> = {}): Promise<T> => {
    if (hasNativeHost) return invoke<T>('desktop_drawing_request', { baseUrl: serverUrl, path, method, body, screenId: activeScreenId })
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/${path}`, { method, headers: { Authorization: `Bearer ${browserToken}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Desktop record request failed (${response.status})${detail ? `: ${detail.slice(0, 500)}` : ''}`)
    }
    return (response.status === 204 ? null : await response.json()) as T
  }
  const settingsAccountRequest = useMemo(() => accountSettingsRequest(serverUrl, browserToken, hasNativeHost ? <T,>(path: string, method: string, body: Record<string, unknown> = {}) => invoke<T>('desktop_settings_request', { baseUrl: serverUrl, path, method, body }) : undefined), [serverUrl,browserToken,hasNativeHost])
  const prepareDesktopSession = async (body: Record<string, unknown>): Promise<PreparedSession> => {
    try { return await desktopTradingRequest<PreparedSession>('prepare-session', 'POST', body) }
    catch (error) { if (String(error).includes('(404)')) throw new Error('Update the backend to support desktop session preparation'); throw error }
  }
  const drawingRequest = useCallback((path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body: Record<string, unknown> = {}) => desktopRecordRequest(path, method, body), [activeScreenId, browserToken, hasNativeHost, serverUrl])
  const reportDrawingError = useCallback((error: unknown) => setDrawingError(`Drawing sync failed: ${String(error)}`), [])
  const rawDesktopTradingRequest = async <T,>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', body: Record<string, unknown> = {}): Promise<T> => {
    if (hasNativeHost) return invoke<T>('desktop_drawing_request', { baseUrl: serverUrl, path: `trading/${path}`, method, body, screenId: activeScreenId })
    const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/trading/${path}`, { signal: AbortSignal.timeout(30_000), method, headers: { Authorization: `Bearer ${browserToken}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`Trading request failed (${response.status})${detail ? `: ${detail.slice(0, 220)}` : ''}`)
    }
    return (response.status === 204 ? null : await response.json()) as T
  }
  useEffect(() => {
    const id = trading?.session.session_id
    if (!id || trading?.session.session_type !== 'real' || trading.session.state === 'ended' || connection !== 'connected') return
    let active = true
    let pending = false
    const acknowledge = async () => {
      if (pending) return
      pending = true
      try { await rawDesktopTradingRequest(`broker/${encodeURIComponent(id)}/heartbeat`, 'POST') }
      catch (error) { if (active) reportTradingError(error) }
      finally { pending = false }
    }
    const visible = () => { if (document.visibilityState === 'visible') void acknowledge() }
    void acknowledge()
    const timer = window.setInterval(() => { void acknowledge() }, 180_000)
    window.addEventListener('online', acknowledge)
    document.addEventListener('visibilitychange', visible)
    return () => { active = false; clearInterval(timer); window.removeEventListener('online', acknowledge); document.removeEventListener('visibilitychange', visible) }
  }, [trading?.session.session_id, trading?.session.session_type, trading?.session.state, connection, serverUrl, browserToken])
  const tradingRefreshKey = (sessionId: string) => `${serverUrl}:${browserToken}:${sessionId}`
  const desktopTradingRequest = async <T,>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', body: Record<string, unknown> = {}): Promise<T> => {
    if (method === 'GET' && /^[^/]+\/snapshot$/.test(path)) {
      return tradingRefreshRef.current.request(tradingRefreshKey(path.split('/')[0]), () => rawDesktopTradingRequest<T>(path, method, body))
    }
    const result = await rawDesktopTradingRequest<T>(path, method, body)
    if (isDesktopTradingSnapshot(result)) tradingRefreshRef.current.mark(tradingRefreshKey(result.session.session_id))
    return result
  }
  useEffect(() => {
    if (connection !== 'connected') return
    let active = true
    void desktopTradingRequest<Record<string, unknown>>('settings/current', 'GET').then(value => { if (active) setSharedPreferences(value) }).catch(error => { if (active) reportDrawingError(error) })
    return () => { active = false }
  }, [connection, browserToken, serverUrl])
  // Behavior questions/marks over the desktop trading routes (Settings and, later, the in-session labels).
  const tradingRequestRef = useRef(desktopTradingRequest)
  tradingRequestRef.current = desktopTradingRequest
  const behaviorApi = useMemo(() => createDesktopBehaviorApi((path, method, body) => tradingRequestRef.current(path, method, body ?? {})), [])
  const loadPreStartWallet = async (date: string) => {
    const requestId = ++walletRequestRef.current
    setWalletBusy(true)
    try {
      const wallet = await desktopTradingRequest<{ balance: number; locked?: boolean; reset_reason?: string | null }>(`wallet?date=${encodeURIComponent(date)}&desktop_mode=${encodeURIComponent(mode.toLowerCase())}`, 'GET')
      if (requestId !== walletRequestRef.current) return
      setPreStartWallet(wallet.balance)
      setTrading(current => current?.session.state === 'ended' && current.session.date === date && current.wallet_balance !== wallet.balance ? { ...current, wallet_balance: wallet.balance } : current)
      setWalletLocked(Boolean(wallet.locked))
      setWalletReason(wallet.reset_reason ?? null)
    } catch (error) {
      if (requestId === walletRequestRef.current) { setWalletLocked(true); setWalletReason('Could not read wallet status; reopen Wallet to retry.') }
      throw error
    } finally {
      if (requestId === walletRequestRef.current) setWalletBusy(false)
    }
  }
  const loadLabelMetadata = async () => {
    const requestId = ++labelMetadataRequestIdRef.current
    setLabelMetadataStatus('loading')
    setLabelMetadataError('')
    try {
      const value = await desktopTradingRequest<DesktopLabelMetadata>('trade-labels/metadata', 'GET')
      if (requestId !== labelMetadataRequestIdRef.current) return
      setLabelMetadata({
        categories: Array.isArray(value.categories) ? value.categories : [],
        strategies: Array.isArray(value.strategies) ? value.strategies : [],
        entry_tags: Array.isArray(value.entry_tags) ? value.entry_tags : [],
        exit_tags: Array.isArray(value.exit_tags) ? value.exit_tags : [],
      })
      setLabelMetadataStatus('ready')
    } catch (error) {
      if (requestId !== labelMetadataRequestIdRef.current) return
      setLabelMetadataStatus('error')
      setLabelMetadataError(String(error))
    }
  }
  // Real/swing round-trips are cycle-based and can transiently 500 if a write
  // races the read right as a position goes flat -- retry a couple of times
  // instead of silently leaving tradeLabelState (and the GuardRails High-tier
  // gate) stuck on stale, pre-flattening data for the rest of the session.
  useEffect(() => {
    if (!isTradingMode(mode) || !trading?.session.session_id) {
      setTradeLabelState(null)
      return
    }
    let cancelled = false
    const sessionId = trading.session.session_id
    void (async () => {
      for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
        try {
          const state = await desktopTradingRequest<DesktopTradeLabelState>(`${sessionId}/trade-labels`, 'GET')
          if (!cancelled) setTradeLabelState(state)
          return
        } catch (error) {
          if (attempt === 2) { if (!cancelled) console.warn('desktop label state unavailable', error) }
          else await new Promise(resolve => setTimeout(resolve, 400))
        }
      }
    })()
    return () => { cancelled = true }
  }, [mode, trading?.session.session_id, trading?.trades.length])
  useEffect(() => {
    if (!isTradingMode(mode) || !trading?.session.session_id) {
      labelMetadataRequestIdRef.current += 1
      setLabelMetadata(emptyLabelMetadata)
      setLabelMetadataStatus('idle')
      setLabelMetadataError('')
      return
    }
    void loadLabelMetadata()
  }, [mode, trading?.session.session_id])
  const screenState = (screen: Screen): PersistedScreenState => ({ linked_group_id: screen.saved?.linked_group_id, linked_primary_id: screen.saved?.linked_primary_id, id: screen.id, layout: screen.layout, tiles: screen.tiles, indicators: tileIndicators, tools_collapsed: toolsCollapsed, activeToolTileId: activeToolTile, mode, live_enabled: liveEnabled, live_stream_id: live?.stream_id, session_id: trading?.session.session_id, run_id: replay?.state !== 'stopped' ? replay?.run_id : undefined, owned: Boolean(trading && (!sharedTradingSession || (screen.saved?.linked_group_id && primaryLinkedScreen(screen, screens) === screen.id))), run_date: runDate, start_time: runStartTime, speed: replaySpeed })
  const normalizeScreen = (record: DesktopScreenRecord): Screen => ({ id: record.state?.id ?? record.screen_id, persistedId: record.screen_id, revision: record.revision, name: record.name, saved: record.state, layout: record.state?.layout ?? '1', tiles: record.state?.tiles?.length ? record.state.tiles : [newTile()] })
  const recordDraft = (record: DesktopScreenRecord): ScreenDraft => ({ state: record.state as Record<string, unknown>, name: record.name, order: record.order })
  currentScreenDraftRef.current = { state: screenState(activeScreen) as Record<string, unknown>, name: activeScreen.name, order: screens.findIndex(screen => screen.id === activeScreenId) }
  const applySavedScreen = (draft: ScreenDraft, record: DesktopScreenRecord) => {
    const state = draft.state as PersistedScreenState
    setScreens(items => {
      const index = items.findIndex(screen => screen.id === activeScreenId)
      if (index < 0) return items
      const updated = { ...items[index], name: draft.name, layout: state.layout ?? items[index].layout, tiles: state.tiles?.length ? state.tiles : items[index].tiles, persistedId: record.screen_id, revision: record.revision, saved: record.state }
      const result = [...items]
      result.splice(index, 1)
      result.splice(Math.max(0, Math.min(draft.order, result.length)), 0, updated)
      return result
    })
    setTileIndicators(state.indicators ?? {})
    if (state.activeToolTileId) setActiveToolTileId(state.activeToolTileId)
    if (state.mode) setMode(state.mode)
    if (state.run_date) setRunDate(state.run_date)
    if (state.start_time) setRunStartTime(state.start_time)
    if (state.speed) setReplaySpeed(state.speed)
    if (state.live_enabled !== undefined) setLiveEnabled(state.live_enabled)
  }
  const isRevisionConflict = (error: unknown) => {
    const message = String(error)
    return message.includes('(409') || message.includes('revision_conflict') || message.includes('Record was changed by another screen')
  }
  const persistCurrentScreen = () => {
    const recoveryKey = journalKey(serverUrl, activeScreenId)
    const mutationId = crypto.randomUUID()
    const queued = currentScreenDraftRef.current
    if (queued) localStorage.setItem(recoveryKey, JSON.stringify({ state: queued.state, revision: persistedScreenRef.current?.revision, mutationId }))
    const save = enqueueScreenSave(screenSaveQueueRef.current, async () => {
      const base = persistedScreenRef.current
      const submitted = currentScreenDraftRef.current
      if (!submitted) throw new Error('Screen is not ready to save')
      try {
        if (JSON.parse(localStorage.getItem(recoveryKey) ?? 'null')?.mutationId === mutationId) {
          localStorage.setItem(recoveryKey, JSON.stringify({ state: submitted.state, revision: base?.revision, mutationId }))
        }
      } catch { /* retain an existing recovery record */ }
      const record = await saveScreenRecord(base ? { ...base, ...recordDraft(base) } : null, submitted, mutationId, {
        write: (id, revision, draft, idempotencyKey) => desktopRecordRequest<DesktopScreenRecord>(id ? `screens/${id}` : 'screens', id ? 'PUT' : 'POST', { ...draft, mutation_id: idempotencyKey, revision }),
        read: id => desktopRecordRequest<DesktopScreenRecord>(`screens/${id}`, 'GET'),
        isConflict: isRevisionConflict,
      })
      const latest = currentScreenDraftRef.current ?? submitted
      const reconciled = mergeScreenDraft(submitted, latest, recordDraft(record), true)
      persistedScreenRef.current = record
      currentScreenDraftRef.current = reconciled.draft
      if (screenContentKey(reconciled.draft) === screenContentKey(recordDraft(record))) {
        lastScreenPayloadRef.current = screenContentKey({ id: activeScreenId, name: record.name, state: record.state, order: record.order })
      }
      applySavedScreen(reconciled.draft, record)
      try {
        const pending = JSON.parse(localStorage.getItem(recoveryKey) ?? 'null') as RecoveryJournal<PersistedScreenState> | null
        if (pending?.mutationId) {
          const unsavedState = screenContentKey(reconciled.draft.state) !== screenContentKey(record.state)
          if (unsavedState || pending.mutationId !== mutationId) {
            localStorage.setItem(recoveryKey, JSON.stringify({ state: reconciled.draft.state, revision: record.revision, mutationId: pending.mutationId }))
          } else localStorage.removeItem(recoveryKey)
        }
      } catch { /* keep recovery record */ }
      return record
    })
    screenSaveQueueRef.current = save
    return save
  }
  useEffect(() => {
    props.registerSave(activeScreenId, props.loaded && restoredReady ? persistCurrentScreen : null)
    return () => props.registerSave(activeScreenId, null)
  })
  useEffect(() => {
    if (!props.loaded || connection !== 'connected' || restoredReady || !initial) return
    let cancelled = false
    const restore = async () => {
      const records = await desktopRecordRequest<{ screens: DesktopScreenRecord[] }>('screens', 'GET')
      const record = records.screens.find(item => item.screen_id === activeScreen.persistedId || item.state.id === activeScreenId)
      if (cancelled) return
      if (!record) { setReplayError('Saved screen is unavailable'); setRestoredReady(true); return }
      let recovery: RecoveryJournal<PersistedScreenState> | null = null
      try { recovery = JSON.parse(localStorage.getItem(journalKey(serverUrl, activeScreenId)) ?? 'null') } catch { /* ignore invalid journal */ }
      const saved = recoverState(record.state, record.revision, recovery)
      if (recovery && recovery.revision !== record.revision) setReplayError('Newer saved screen found; unsaved recovery copy retained locally.')
      persistedScreenRef.current = record
      setScreens(items => items.map(screen => screen.id === activeScreenId ? normalizeScreen({ ...record, state: saved }) : screen))
      setMode(saved.mode ?? 'Browse')
      setRunDate(saved.run_date ?? record.state.tiles?.[0]?.tradingDate ?? paperMarketDate())
      setRunStartTime(saved.start_time ?? '09:15')
      setReplaySpeed(saved.speed ?? '1')
      setTileIndicators(saved.indicators ?? {})
      setToolsCollapsed(Boolean(saved.tools_collapsed))
      setActiveToolTileId(saved.activeToolTileId ?? record.state.tiles?.[0]?.id ?? '')
      if (saved.session_id) {
        try {
          const snapshot = saved.mode === 'Real'
            ? await desktopTradingRequest<DesktopTradingSnapshot>(`broker/${encodeURIComponent(saved.session_id)}/recover`, 'POST')
            : await desktopTradingRequest<DesktopTradingSnapshot>(`${saved.session_id}/snapshot`, 'GET')
          if (!cancelled) { setTrading(snapshot); setSharedTradingSession(snapshot.source === 'desktop_paper' ? !snapshot.owned : !saved.owned || !snapshot.owned) }
        } catch (error) { if (!cancelled) { reportTradingError(`Session needs reattachment: ${String(error)}`); if (props.assignedId) setHandoffError(String(error)) } }
      }
      if (!saved.run_id && saved.linked_group_id && saved.session_id && isHistoricalTradingMode(saved.mode ?? 'Browse')) {
        const trade = await desktopTradingRequest<DesktopTradingSnapshot>(`${saved.session_id}/snapshot`, 'GET')
        const follower = await replayRequest('start', 'POST', { mode: saved.mode?.toLowerCase(), date: trade.session.date, start_time: new Date(trade.current_time * 1000).toISOString().slice(11, 19), speed: Number(saved.speed ?? 1), interval_seconds: Math.min(...(saved.tiles ?? []).map(t => Number(t.interval))) * 60, tiles: (saved.tiles ?? []).map(replayTile), trading_session_id: saved.session_id, owns_trading_session: false })
        if (!cancelled) setReplay(follower)
      }
      if (saved.run_id) {
        try {
          const snapshot = await replayRequest(`${saved.run_id}/snapshot`, 'GET')
          if (!cancelled) setReplay(snapshot)
          if (!cancelled) await startNativeStream(`replay:${activeScreenId}:${saved.run_id}`, `replay/${saved.run_id}/events`, `replay/${saved.run_id}/snapshot`)
        } catch (error) { if (!cancelled) { setReplayError(`Replay needs restart: ${String(error)}`); if (props.assignedId) setHandoffError(String(error)) } }
      }
      if (saved.live_enabled && (saved.mode === 'Browse' || isLiveTradingMode(saved.mode ?? 'Browse')) && saved.tiles?.every(tile => tile.tradingDate === paperMarketDate())) {
        try {
          let snapshot: LiveSnapshot
          try { snapshot = saved.live_stream_id ? await liveRequest(`${saved.live_stream_id}/snapshot`, 'GET') : await liveRequest('start', 'POST', { tiles: saved.tiles.map(liveTile) }) }
          catch (error) { if (props.assignedId || !String(error).includes('(404)')) throw error; snapshot = await liveRequest('start', 'POST', { tiles: saved.tiles.map(liveTile) }) }
          if (!cancelled) {
            const ticks: Record<string, Candle[]> = {}
            for (const tile of snapshot.tiles) {
              const instrumentKey = canonicalKey(tile.instrument)
              const persisted = hasNativeHost ? await invoke<Candle[]>('desktop_live_ticks', { streamId: snapshot.stream_id, instrumentKey, sinceTimestamp: null }) : []
              ticks[instrumentKey] = reconcileLiveTicks(persisted, tile.current_date_seconds ?? [])
            }
            if (!cancelled) { setLiveTickCache(ticks); setLiveSnapshot(snapshot, true) }
          }
          if (!cancelled) await startNativeStream(`browse-live:${activeScreenId}:${snapshot.stream_id}`, `live/${snapshot.stream_id}/events`, `live/${snapshot.stream_id}/snapshot`)
        } catch (error) { if (!cancelled) { reportLiveError(`Live stream needs restart: ${String(error)}`); if (props.assignedId) setHandoffError(String(error)) } }
      }
      if (!cancelled) setRestoredReady(true)
    }
    void restore().catch(error => { if (!cancelled) { reportTradingError(error); setRestoredReady(true); setHandoffError(String(error)) } })
    return () => { cancelled = true }
  }, [props.loaded, connection, restoredReady])
  const startNativeStream = async (key: string, eventsPath: string, snapshotPath: string) => {
    if (!hasNativeHost || (props.assignedId && !childReady)) return
    await invoke('start_desktop_stream', { baseUrl: serverUrl, key, eventsPath, snapshotPath })
  }
  useEffect(() => {
    if (!props.assignedId || !props.loaded || !restoredReady || connection !== 'connected' || childReady || handoffFailed) return
    const token = new URLSearchParams(window.location.search).get('handoff_token')
    if (!token) { setHandoffError('Missing handoff identity; return to the main window.'); return }
    let cancelled = false
    void invoke('ready_screen_window', { screenId: props.assignedId, handoffToken: token }).then(() => { if (!cancelled) setChildReady(true) }).catch(error => setHandoffError(String(error)))
    return () => { cancelled = true }
  }, [props.assignedId, props.loaded, restoredReady, connection, childReady, handoffError])
  useEffect(() => {
    if (!props.assignedId || !childReady) return
    if (live) void startNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`, `live/${live.stream_id}/events`, `live/${live.stream_id}/snapshot`).catch(reportLiveError)
    if (replay) void startNativeStream(`replay:${activeScreenId}:${replay.run_id}`, `replay/${replay.run_id}/events`, `replay/${replay.run_id}/snapshot`).catch(reportTradingError)
  }, [childReady])
  const stopNativeStream = (key: string) => {
    if (hasNativeHost) void invoke('stop_desktop_stream', { key })
  }
  useEffect(() => {
    if (connection === 'authentication_required') {
      authenticatedRef.current = false
      if (live) stopNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`)
      if (replay) stopNativeStream(`replay:${activeScreenId}:${replay.run_id}`)
      if (trading?.session.session_id) stopNativeStream(`paper:${activeScreenId}:${trading.session.session_id}`)
    } else if (connection === 'connected' && !authenticatedRef.current) {
      authenticatedRef.current = true
      if (live) void startNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`, `live/${live.stream_id}/events`, `live/${live.stream_id}/snapshot`).catch(reportLiveError)
      if (replay) void startNativeStream(`replay:${activeScreenId}:${replay.run_id}`, `replay/${replay.run_id}/events`, `replay/${replay.run_id}/snapshot`).catch(reportTradingError)
      if (trading?.session.session_id) {
        const key = `paper:${activeScreenId}:${trading.session.session_id}`
        delete tradingStreamEventRef.current[key]
        tradingSnapshotRequiredRef.current[key] = true
      }
    }
  }, [connection])
  const readNativeStream = async <T,>(key: string): Promise<T | null> => {
    if (!hasNativeHost) return null
    const snapshot = await readNativeStreamState<T>(key)
    return snapshot?.latest_payload ?? null
  }
  const readNativeStreamState = async <T,>(key: string): Promise<DesktopStreamSnapshot<T> | null> => {
    if (!hasNativeHost || (props.assignedId && !childReady)) return null
    const snapshot = await invoke<DesktopStreamSnapshot<T>>('desktop_stream_snapshot', { key })
    if (snapshot.connection === 'authentication_required') {
      setConnection('authentication_required')
      setLoginError('Desktop session expired; please sign in again.')
      return null
    }
    // A single chart or trading feed can reconnect while the API remains healthy.
    // Only the API capability probe owns the app-wide connection state.
    return snapshot
  }
  const applyLiveStreamPayload = (payload: unknown) => {
    const streamId = payload && typeof payload === "object" && "stream_id" in payload ? String(payload.stream_id) : "unknown"
    recordFeedReceipt(payload, `desktop-browse:${streamId}`)
    liveJournalRef.current.record(payload)
    updateLiveSnapshot(current => {
      const next = applyLiveStreamPayloadToSnapshot(current, payload)
      if (current && next && current.stream_id !== next.stream_id) return current
      return next && next !== current ? liveJournalRef.current.reconcile(current, next) : next
    })
  }
  const liveTile = (tile: TileConfig) => { const item = catalogue.find(entry => entry.symbol === tile.symbol) ?? fallbackCatalogue[0]; const instrument = tile.kind === 'option' ? { kind: 'option', exchange: item.exchange, underlying: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right } : { kind: item.chart_type ?? 'equity', exchange: item.exchange, symbol: tile.symbol }; return { tile_id: tile.id, instrument, interval_minutes: Number(tile.interval) } }
    const startLive = async (tilesOverride?: TileConfig[], keepTickCache = false) => { try { const tiles = tilesOverride ?? activeScreen.tiles; if (tiles.some(tile => tile.tradingDate !== paperMarketDate())) throw new Error('Live data requires today’s market date for every tile'); clearLiveError(); if (!keepTickCache) clearLiveTickCache(); const next = await liveRequest('start', 'POST', { tiles: tiles.map(liveTile) }); setLiveEnabled(true); setLiveSnapshot(next, true); if (keepTickCache && hasNativeHost) await Promise.all(Object.entries(liveTickCache).map(([instrumentKey, ticks]) => invoke('record_desktop_live_ticks', { streamId: next.stream_id, instrumentKey, ticks }).catch(error => recordRendererDiagnostic('live_tick_reconcile_persist_error', { instrument_key: instrumentKey, live_stream_id: next.stream_id, error: String(error) })))); await startNativeStream(`browse-live:${activeScreenId}:${next.stream_id}`, `live/${next.stream_id}/events`, `live/${next.stream_id}/snapshot`) } catch (error) { reportLiveError(error) } }
  const stopLive = async () => { if (!live) return; const streamId = live.stream_id; try { await liveRequest(`${streamId}/stop`, 'POST') } catch (error) { if (!isMissingLiveStream(error)) { reportLiveError(error); return } } stopNativeStream(`browse-live:${activeScreenId}:${streamId}`); setLiveEnabled(false); setLiveSnapshot(null); clearLiveTickCache(streamId) }
  const [chartRefreshVersion, setChartRefreshVersion] = useState(0)
  const refreshLive = async () => {
    if (!live) return
    try {
      clearLiveError()
      const refreshed = await liveRequest(`${live.stream_id}/refresh`, 'POST')
      setChartRefreshVersion(v => v + 1)
      const reconciledByInstrument: Record<string, Candle[]> = {}
      for (const tile of refreshed.tiles) {
        if (!tile.instrument) continue
        const instrumentKey = canonicalKey(tile.instrument)
        let localTicks = liveTickCache[instrumentKey] ?? []
        if (hasNativeHost) {
          try {
            const persisted = await invoke<Candle[]>('desktop_live_ticks', {
              streamId: refreshed.stream_id,
              instrumentKey,
              sinceTimestamp: null,
            })
            localTicks = reconcileLiveTicks(persisted, localTicks)
          } catch (error) {
            recordRendererDiagnostic('live_tick_restore_error', { instrument_key: instrumentKey, live_stream_id: refreshed.stream_id, error: String(error) })
          }
        }
        const reconciled = reconcileLiveTicks(localTicks, tile.current_date_seconds ?? [])
        reconciledByInstrument[instrumentKey] = reconciled
        if (hasNativeHost && reconciled.length) {
          try {
            await invoke('record_desktop_live_ticks', { streamId: refreshed.stream_id, instrumentKey, ticks: reconciled })
          } catch (error) {
            recordRendererDiagnostic('live_tick_reconcile_persist_error', { instrument_key: instrumentKey, live_stream_id: refreshed.stream_id, error: String(error) })
          }
        }
      }
      setLiveTickCache(current => ({ ...current, ...reconciledByInstrument }))
      setLiveSnapshot(refreshed)
    } catch (error) {
      reportLiveError(error)
    }
  }
  useEffect(() => {
    if (!props.workspaceVisible || (mode !== 'Browse' && !isLiveTradingMode(mode)) || !live || !childReady || handingOff) return
    let cancelled = false
    const sync = async () => {
      try {
        let snapshot = live
        const desired = activeScreen.tiles.map(liveTile)
        const desiredIds = new Set(desired.map(tile => tile.tile_id))
        for (const existing of snapshot.tiles) {
          if (!desiredIds.has(existing.tile_id)) {
            snapshot = await liveRequest(`${snapshot.stream_id}/tiles/${encodeURIComponent(existing.tile_id)}`, 'DELETE')
          }
        }
        for (const tile of desired) {
          const existing = snapshot.tiles.find(item => item.tile_id === tile.tile_id)
          const same = existing && sameLiveTileConfiguration(existing, tile)
          if (!same) {
            snapshot = await liveRequest(`${snapshot.stream_id}/tiles/${encodeURIComponent(tile.tile_id)}`, 'PUT', { tile })
          }
        }
        if (!cancelled) setLiveSnapshot(snapshot)
      } catch (error) {
        if (!cancelled) reportLiveError(error)
      }
    }
    void sync()
    return () => { cancelled = true }
  }, [mode, live?.stream_id, activeScreen.id, activeScreen.tiles, childReady, handingOff])
  useEffect(() => {
    if (hasNativeHost || !live || connection === 'authentication_required' || !childReady) return
    let cancelled = false
    const abort = new AbortController()
    const streamId = live.stream_id
    let cursor = live.event_id
    const recover = async () => { const snapshot = await liveRequest(`${streamId}/snapshot`, 'GET'); if (!cancelled) { cursor = Math.max(cursor, snapshot.event_id); setLiveSnapshot(snapshot) } }
    const connect = async () => {
      let backoff = 1_000
      while (!cancelled) {
        try {
          const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/live/${streamId}/events?last_event_id=${cursor}`, { headers: { Authorization: `Bearer ${browserToken}`, Accept: 'text/event-stream' }, signal: abort.signal })
          if (!response.ok || !response.body) throw new Error(`Live stream failed (${response.status})`)
          const reader = response.body.getReader()
          const decoder = new TradingSseDecoder((event, id) => {
            const nextId = id ?? Number(event.event_id)
            if (Number.isFinite(nextId) && nextId > cursor + 1 && !Array.isArray(event.tiles)) void recover().catch(reportLiveError)
            if (Number.isFinite(nextId)) cursor = Math.max(cursor, nextId)
            if (!cancelled) applyLiveStreamPayload(event)
          }, () => { void recover().catch(reportLiveError) })
          backoff = 1_000
          try { while (!cancelled) { const { done, value } = await reader.read(); if (done) break; decoder.push(value) } }
          finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
        } catch (error) { if (!cancelled) reportLiveError(error) }
        if (!cancelled) await new Promise(resolve => window.setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
    void connect()
    return () => { cancelled = true; abort.abort() }
  }, [live?.stream_id, hasNativeHost, serverUrl, browserToken, connection, childReady])
  useEffect(() => {
    if (!live || connection === 'authentication_required') return
    let cancelled = false
    let drainInFlight = false
    let healthInFlight = false
    let lastHealthCheck = 0
    let lastProviderRetry = 0
    let lastDrain = Date.now()
    // The health snapshot used to run inside the one-second tick drain and held
    // it until the request finished, so a slow snapshot froze the live ticks
    // for as long as it took (issue #925). They are now two independent loops.
    const checkHealth = () => {
      if (healthInFlight || Date.now() - lastHealthCheck < 15_000) return
      if (hasNativeHost && connection !== 'connected') return
      healthInFlight = true
      lastHealthCheck = Date.now()
      const startedAt = Date.now()
      void (async () => {
        try {
          let snapshot = await liveRequest(`${live.stream_id}/snapshot`, 'GET')
          if (snapshot.tiles.some(tile => tile.availability === 'provider_error') && Date.now() - lastProviderRetry >= 30_000) {
            lastProviderRetry = Date.now()
            snapshot = await liveRequest(`${live.stream_id}/refresh`, 'POST')
          }
          if (!cancelled) {
            setLiveSnapshot(snapshot)
            if (hasNativeHost) clearLiveError()
          }
        } catch (error) {
          if (cancelled) return
          if (isMissingLiveStream(error)) {
            if (hasNativeHost) stopNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`)
            await startLive(undefined, true)
          } else reportLiveError(error)
        } finally {
          const took = Date.now() - startedAt
          if (took > 2_000) recordRendererDiagnostic('live_health_snapshot_slow', { live_stream_id: live.stream_id, duration_ms: took })
          healthInFlight = false
        }
      })()
    }
    const drainNative = () => {
      if (drainInFlight) return
      drainInFlight = true
      void readNativeStreamState<unknown>(`browse-live:${activeScreenId}:${live.stream_id}`)
        .then(stream => {
          if (cancelled) return
          const gap = Date.now() - lastDrain
          lastDrain = Date.now()
          if (gap > 3_000) recordRendererDiagnostic('live_tick_drain_gap', { live_stream_id: live.stream_id, gap_ms: gap })
          if (stream?.connection === 'connected') applyLiveStreamPayload(stream.latest_payload)
        })
        .catch(error => { if (!cancelled) reportLiveError(error) })
        .finally(() => { drainInFlight = false })
    }
    const timer = window.setInterval(() => {
      if (hasNativeHost) drainNative()
      checkHealth()
    }, 1000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [live?.stream_id, hasNativeHost, serverUrl, reportLiveError, connection])
  useEffect(() => { if (connection === 'authentication_required') clearLiveTickCache() }, [connection])
  useEffect(() => { const onKeyDown = (event: KeyboardEvent) => { if (!props.workspaceVisible || (mode !== 'Browse' && !isLiveTradingMode(mode)) || !live || (!props.assignedId && props.selectedId !== activeScreenId)) return; if (event.key === 'F5') { event.preventDefault(); void refreshLive() } }; window.addEventListener('keydown', onKeyDown); return () => window.removeEventListener('keydown', onKeyDown) }, [live?.stream_id, mode, props.selectedId, props.workspaceVisible])
  const tradingStartBody = (date: string) => {
    const tile = activeScreen.tiles.find(item => item.id === activeToolTile) ?? activeScreen.tiles[0]
    const item = catalogue.find(entry => entry.symbol === tile.symbol) ?? fallbackCatalogue[0]
    const startTime = `${runStartTime}:00`
    const backendInterval = Math.min(...activeScreen.tiles.map(item => Number(item.interval))) * 60
    return {
      symbol: tile.symbol,
      date,
      start_time: startTime,
      speed: mode === 'Replay' ? Number(replaySpeed) : 1,
      instrument_type: (item.chart_type === 'index' || tile.kind === 'option') ? 'options' : 'equity',
      strategy_interval_secs: backendInterval,
      session_type: mode === 'Real' ? 'real' : mode === 'Paper' ? 'paper' : mode === 'Replay' ? 'sim' : 'stepwise',
      stepwise: mode === 'Stepwise',
      desktop_mode: mode.toLowerCase(),
      override: false,
      resume_bar_index: null as number | null,
      // Strategy Practice: the marker makes this replay a practice run (the server resolves the recorded day from it).
      ...(practiceRef.current && isHistoricalTradingMode(mode) ? { practice: practiceRef.current.practice } : {}),
    }
  }
  // Strategy Practice (Pattern Library > Practice): a launch for this screen sets up the day (charts, date, start, speed) in the
  // ordinary Replay controls, then starts the ordinary Replay once that state is in place. No candidate prompts, never an override.
  const practiceRef = useRef<PracticeLaunch | null>(null)
  const practiceHandled = useRef(0)
  const [practiceStage, setPracticeStage] = useState<PracticeLaunch | null>(null)
  const [lastPractice, setLastPractice] = useState<{ sessionId: string; strategy: string; category?: string } | null>(null)
  const startRun = async () => {
    if (startPending.current || historicalStarting || (trading && trading.session.state !== 'ended' && (isLiveTradingMode(mode) ? Boolean(live) : Boolean(replay && replay.state !== 'stopped')))) return
    startPending.current = true
    // "Start screen recording when a session starts": before any await, because the screen picker only opens for a recent click.
    // This window's own screen only (not a companion screen); stopped again below if the session does not start.
    const autoRecording = Boolean(sharedPreferences.auto_start_recording) && !companion && recordingState === 'idle'
    if (autoRecording) void startRecording(`TradeMatangi_${mode}_${isLiveTradingMode(mode) ? paperMarketDate() : runDate}.webm`, { automatic: true })
    const context = contextRef.current
    const assertContext = () => { if (contextRef.current !== context) throw new Error('Session initialization cancelled: account or server changed') }
    setHistoricalStarting(true)
    let createdSessionId: string | null = null
    let candidateQuery: string | null = null
    let createdRunId: string | null = null
    let createdLiveId: string | null = null
    let committed = false
    let startDispatched = false
    let attachedExisting = false
    let realSessionId: string | null = null
    let failure: string | null = null
    try {
      setReplayError('')
      clearTradingError()
      const date = isLiveTradingMode(mode) ? paperMarketDate() : runDate
      const preferences = isTradingMode(mode) ? await desktopTradingRequest<Record<string, unknown>>('settings/current', 'GET') : null
      if (preferences) setSharedPreferences(preferences)
      if(mode==='Real'){
        const broker=await settingsAccountRequest<{broker:string;authenticated:boolean;active_session_id?:string|null;restrictions_enabled?:boolean}>('broker/status','GET');
        assertContext();setRealBroker(broker);
        realSessionId = broker.restrictions_enabled === false ? null : broker.active_session_id ?? null;
        if(!broker.authenticated){
          if(broker.broker==='kotak'){setShowKotakLogin(true);return;}
          throw new Error('Kite authentication required; update the Kite token in Admin.');
        }
      }
      if (mode === 'Real' && (!Number.isFinite(Number(realAllocationPct)) || Number(realAllocationPct) <= 0 || Number(realAllocationPct) > 100)) throw new Error('Real capital allocation must be between 0 and 100%.')
      const startBody = isTradingMode(mode) ? { ...tradingStartBody(date), ...(mode === 'Real' ? { allocation_pct: Number(realAllocationPct) / 100, execution_broker: preferences?.real_execution_broker ?? sharedPreferences.real_execution_broker } : {}), brokerage_per_order: Number(preferences?.brokerage_per_order ?? 1), strategy_interval_secs: Number(preferences?.strategy_interval_secs ?? 180), override: Boolean(preferences?.override_session_enabled) } : null
      let attached: DesktopTradingSnapshot | null = null
      if (mode === 'Real' && realSessionId) {
        try {
          attached = await desktopTradingRequest<DesktopTradingSnapshot>(`broker/${encodeURIComponent(realSessionId)}/recover`, 'POST')
          assertContext()
          attachedExisting = true
        } catch (error) {
          if (!String(error).includes('(410')) throw error
          const status = await settingsAccountRequest<{ active_session_id?: string | null; restrictions_enabled?: boolean }>('broker/status', 'GET')
          assertContext()
          if (status.active_session_id) throw error
        }
      }
      let resumeSessionId: string | null = null
      let replayStartTime = `${runStartTime}:00`
      let initialBarIndex: number | undefined
      if (startBody && practiceRef.current && mode === 'Stepwise') {
        // A Stepwise practice run advances by whole bars (the user's own Stepwise bar), so it starts on a bar boundary and the first bar is a
        // full one. The server snaps the same way and records the start it used; the run controls show it.
        const snapped = snapStartTime(replayStartTime, Number(startBody.strategy_interval_secs))
        startBody.start_time = snapped
        replayStartTime = snapped
        setRunStartTime(snapped.slice(0, 5))
      }
      if (startBody && !attached && !practiceRef.current) {
        const candidateParams = new URLSearchParams({ symbol: String(startBody.symbol), date, instrument_type: String(startBody.instrument_type), desktop_mode: mode.toLowerCase() })
        candidateQuery = `candidate?${candidateParams}`
        const candidate = await desktopTradingRequest<DesktopTradingCandidate>(candidateQuery, 'GET')
        if (candidate.status === 'active' && candidate.active) {
          if (window.confirm(`Attach this screen to the active ${candidate.active.session.symbol} ${mode} session? Its orders, positions, wallet, and clock will remain shared.`)) {
            attached = candidate.active
            attachedExisting = true
          } else {
            return
          }
        } else if (mode === 'Paper' && candidate.status === 'remote' && candidate.stopped) {
          setTrading(candidate.stopped)
          setTradingNotice('Paper engine is running on another backend worker. You can view its saved history or press Stop here.')
          return
        } else if (mode === 'Paper' && candidate.status === 'stopped' && candidate.stopped && candidate.existing_session_id) {
          setTrading(candidate.stopped)
          if (candidate.stopped.cleanup_pending) {
            setTradingNotice('Paper engine stopped. Cleanup is pending and will retry.')
            return
          }
          if (candidate.stopped.paper_status === 'settled' || date !== paperMarketDate() || paperMarketTime() >= '15:09:00') {
            setTradingNotice('Paper session is closed for trading. Its saved positions and history remain available.')
            return
          }
          const saved = candidate.stopped
          const hasActivity = saved.trades.length > 0 || saved.open_orders.length > 0 || saved.strategies.length > 0 || Object.values(saved.positions_by_contract).some(position => position.quantity > 0) || Object.values(saved.positions).some(position => position.quantity > 0)
          // An empty stopped run needs no erase/resume decision: restarting its
          // existing identity preserves the dated wallet and avoids a dead end.
          if (hasActivity && !window.confirm(`Resume Paper session ${candidate.existing_session_id} with its saved positions and history?`)) return
          resumeSessionId = candidate.existing_session_id
        } else if (mode !== 'Real' && candidate.status === 'checkpoint' && candidate.checkpoint?.current_time) {
          const checkpointTime = new Date(candidate.checkpoint.current_time * 1000).toISOString().slice(11, 19)
          const selectedCursor = Math.floor(new Date(`${date}T${runStartTime}:00Z`).getTime() / 1000)
          const useSelectedTime = selectedCursor > candidate.checkpoint.current_time
          const keepTime = useSelectedTime ? `${runStartTime}:00` : checkpointTime
          if (window.confirm(`A previous ${mode} run exists. Keep its history visible and start again from ${keepTime}?`)) {
            startBody.start_time = keepTime
            replayStartTime = keepTime
            if (!useSelectedTime) {
              initialBarIndex = candidate.checkpoint.current_bar_index
              startBody.resume_bar_index = candidate.checkpoint.current_bar_index
            }
          } else if (window.confirm('Delete the previous matching run data and start clean from the selected time?')) {
            startBody.override = true
          } else {
            return
          }
        } else if (candidate.status === 'existing' && mode !== 'Real') {
          if (window.confirm(`A previous ${mode} run exists. Keep its history visible and start another clean run from the selected time?`)) {
            // Keep startBody unchanged; backend preserves previous records.
          } else if (window.confirm('Delete the previous matching run data and start clean?')) {
            startBody.override = true
          } else {
            return
          }
        }
      }
      assertContext()
      const preparation = await prepareDesktopSession( {
        mode: mode.toLowerCase(), date, reference_time: isLiveTradingMode(mode) ? paperMarketTime() : replayStartTime,
        session_id: attached?.session.session_id ?? resumeSessionId, panes: activeScreen.tiles,
      })
      assertContext()
      let preparedTiles = retainedPanes(preparation)
      const aboveCap = aboveCapNotices(preparation)
      if (aboveCap.length) setTradingNotice(aboveCap.join(' '))
      const tiles = preparedTiles.map(tile => liveTile(tile))
      const backendInterval = Math.min(...preparedTiles.map(tile => Number(tile.interval)))
      const seedOptions = preparedTiles.filter(tile => tile.kind === 'option' && tile.symbol === startBody?.symbol)
      if (startBody && !attached && !resumeSessionId && seedOptions.length) {
        Object.assign(startBody, { instrument_type: 'options', expiry: seedOptions[0].expiry, strike: Number(seedOptions[0].strike),
          right: seedOptions.length === 1 ? seedOptions[0].right : null,
          strike_ce: seedOptions.find(tile => tile.right === 'CE') ? Number(seedOptions.find(tile => tile.right === 'CE')!.strike) : null,
          strike_pe: seedOptions.find(tile => tile.right === 'PE') ? Number(seedOptions.find(tile => tile.right === 'PE')!.strike) : null })
      }
      let tradeSnapshot: DesktopTradingSnapshot | null = attached
      if (startBody && !tradeSnapshot) {
        startDispatched = true
        tradeSnapshot = resumeSessionId
          ? await desktopTradingRequest<DesktopTradingSnapshot>(`${resumeSessionId}/resume`, 'POST')
          : await desktopTradingRequest<DesktopTradingSnapshot>('start', 'POST', startBody)
        if (!resumeSessionId && tradeSnapshot.created_for_request !== false) createdSessionId = tradeSnapshot.session.session_id
        if (tradeSnapshot.created_for_request === false) { attached = tradeSnapshot; attachedExisting = true }
      }
      assertContext()
      if (tradeSnapshot && isLiveTradingMode(mode)) {
        const needed = requiredContracts(tradeSnapshot)
        const matches = (tile: TileConfig, item: { symbol: string; expiry: string; strike: number; right: string }) => tile.kind === 'option' && tile.symbol === item.symbol && tile.expiry === item.expiry && Number(tile.strike) === item.strike && tile.right === item.right
        const requiredTiles = needed.map(item => preparedTiles.find(tile => matches(tile, item)) ?? { ...newTile(), kind: 'option' as const, symbol: item.symbol, expiry: item.expiry, strike: String(item.strike), right: item.right, tradingDate: tradeSnapshot!.session.date, selection_mode: 'manual' as const })
        const extraTiles = preparedTiles.filter(tile => !needed.some(item => matches(tile, item)))
        const allTiles = requiredTiles.every(tile => preparedTiles.some(existing => existing.id === tile.id)) ? preparedTiles : [...requiredTiles, ...extraTiles]
        preparedTiles = allTiles.slice(0, 5)
        for (let offset = 5; offset < allTiles.length; offset += 5) {
          const id = crypto.randomUUID()
          const state: PersistedScreenState = { id, mode, session_id: tradeSnapshot.session.session_id, owned: false,
            linked_group_id: tradeSnapshot.session.session_id, linked_primary_id: activeScreenId,
            tiles: allTiles.slice(offset, offset + 5), layout: compactLayout(allTiles.slice(offset, offset + 5).length),
            live_enabled: true, run_date: tradeSnapshot.session.date }
          const record = await desktopRecordRequest<DesktopScreenRecord>('screens', 'POST', { name: `${activeScreen.name} restored ${offset / 5}`, order: screens.length + offset / 5, state, mutation_id: crypto.randomUUID() })
          setScreens(current => [...current.map(screen => screen.id === activeScreenId ? { ...screen, saved: { ...screen.saved, linked_group_id: tradeSnapshot!.session.session_id, linked_primary_id: activeScreenId } } : screen), normalizeScreen(record)])
        }
      }
      if (tradeSnapshot) {
        for (const tile of preparedTiles) {
          if (tile.kind !== 'option' || tile.symbol !== tradeSnapshot.session.symbol) continue
          tradeSnapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${tradeSnapshot.session.session_id}/contracts`, 'POST', { symbol: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right })
        }
      }
      if (isLiveTradingMode(mode)) {
        const nextLive = await liveRequest('start', 'POST', { tiles: preparedTiles.map(liveTile) })
        createdLiveId = nextLive.stream_id
        assertContext()
        await startNativeStream(`browse-live:${activeScreenId}:${nextLive.stream_id}`, `live/${nextLive.stream_id}/events`, `live/${nextLive.stream_id}/snapshot`)
        setLiveEnabled(true); clearLiveTickCache(); setLiveSnapshot(nextLive, true)
        if (tradeSnapshot?.session.session_id) {
          delete tradingSnapshotRequiredRef.current[`paper:${activeScreenId}:${tradeSnapshot.session.session_id}`]
        }
      } else {
        const attachedStartTime = attached?.current_time ? new Date(attached.current_time * 1000).toISOString().slice(11, 19) : replayStartTime
        const initialCursor = tradeSnapshot && tradeSnapshot.current_time > 0 ? tradeSnapshot.current_time : undefined
        const next = await replayRequest('start', 'POST', { mode: mode.toLowerCase(), date, start_time: attachedStartTime, ...(initialCursor !== undefined ? { initial_cursor: initialCursor } : {}), initial_bar_index: tradeSnapshot?.current_bar_index ?? initialBarIndex, interval_seconds: backendInterval * 60, speed: Number(replaySpeed), trading_session_id: tradeSnapshot?.session.session_id, owns_trading_session: Boolean(startBody && tradeSnapshot && !attached), tiles })
        createdRunId = next.run_id
        setReplay(next)
        await startNativeStream(`replay:${activeScreenId}:${next.run_id}`, `replay/${next.run_id}/events`, `replay/${next.run_id}/snapshot`)
      }
      assertContext()
      if (startBody && tradeSnapshot) {
        if (attached) {
          setSharedTradingSession(true)
          setTradingNotice(`Attached to shared ${mode} session ${attached.session.session_id.slice(0, 8)}.`)
        } else {
          setSharedTradingSession(false)
        }
        setTrading(tradeSnapshot)
        setLastPractice(practiceRef.current ? { sessionId: tradeSnapshot.session.session_id, strategy: practiceRef.current.practice.strategy, category: practiceRef.current.practice.category } : null)
        setPreStartWallet(tradeSnapshot.wallet_balance)
        setRunDate(preparation.date)
        const retainedIds = new Set(preparedTiles.map(tile => tile.id))
        setScreens(current => current.map(screen => screen.id === activeScreenId ? { ...screen, tiles: preparedTiles, layout: screen.tiles.length === preparedTiles.length ? screen.layout : compactLayout(preparedTiles.length) } : screen))
        if (!retainedIds.has(activeToolTileId)) setActiveToolTileId(preparedTiles[0].id)
        if (maximizedTileId && !retainedIds.has(maximizedTileId)) setMaximizedTileId(null)
        setTradeTicket(null); setPricePickAction(null)
        const removed = preparation.panes.filter(item => item.availability === 'unavailable')
        if (removed.length) setTradingNotice('Removed: ' + removed.map(item => `${item.pane.symbol} ${item.pane.strike}${item.pane.right}: ${item.reason}`).join('; '))
        committed = true
        if (createdLiveId && live && live.stream_id !== createdLiveId) {
          stopNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`)
          try { await liveRequest(`${live.stream_id}/stop`, 'POST') } catch (cleanup) { reportLiveError(`Previous live stream cleanup needs retry: ${String(cleanup)}`) }
        }
      }
    } catch (error) {
      failure = String(error)
      if (!committed && createdLiveId) {
        stopNativeStream(`browse-live:${activeScreenId}:${createdLiveId}`)
        try { await liveRequest(`${createdLiveId}/stop`, 'POST'); if (contextRef.current === context) { setLiveSnapshot(live); setLiveEnabled(Boolean(live)) } } catch (cleanup) { reportLiveError(`Live cleanup needs retry: ${String(cleanup)}`) }
      }
      if (!committed && createdRunId) {
        try { await replayRequest(`${createdRunId}/stop`, 'POST'); if (contextRef.current === context) setReplay(null) } catch (cleanup) { reportTradingError(`Replay cleanup needs retry: ${String(cleanup)}`) }
      }
      if (!committed && createdSessionId) {
        try { await desktopTradingRequest(`${createdSessionId}/stop`, 'POST'); if (contextRef.current === context) setTrading(null) } catch (cleanup) { reportTradingError(`Session cleanup needs retry: ${String(cleanup)}`); try { const remaining = await desktopTradingRequest<DesktopTradingSnapshot>(`${createdSessionId}/snapshot`, 'GET'); if (contextRef.current === context) setTrading(remaining) } catch { /* retain explicit cleanup notice */ } }
      } else if (!committed && startDispatched && candidateQuery && !/\((400|401|403|404|409|422)\)/.test(String(error))) {
        try {
          const found = await desktopTradingRequest<DesktopTradingCandidate>(candidateQuery, 'GET')
          if (found.active && contextRef.current === context) { setTrading(found.active); setSharedTradingSession(attachedExisting || !found.active.owned); setTradingNotice('Session found after interrupted start. Stop or reattach before retrying.') }
        } catch { /* original error remains visible; Start always checks candidate again */ }
      }
      if (contextRef.current === context) { setReplayError(String(error)); if (isTradingMode(mode)) reportTradingError(error) }
    } finally {
      startPending.current = false
      setHistoricalStarting(false)
      if (autoRecording && !committed) stopRecording()
    }
    return { committed, failure }
  }
  const replayAction = async (action: string, throwOnError = false) => {
    if (!replay) return
    try {
      const tradingSessionId = trading?.session.session_id
      // Stop ends the replay run and its linked trading session in one server
      // call, whether this screen created the session or attached to it.
      if (action === 'next-bar' && mode === 'Stepwise' && tradingSessionId) {
        const combined = await replayRequest<{ replay: ReplaySnapshot; trading: DesktopTradingSnapshot }>(`${replay.run_id}/next-bar`, 'POST', { trading_session_id: tradingSessionId })
        setReplay(combined.replay)
        tradingRefreshRef.current.mark(tradingRefreshKey(combined.trading.session.session_id))
        setTrading(combined.trading)
        return
      }
      let next: ReplaySnapshot
      try { next = await replayRequest(`${replay.run_id}/${action}`, 'POST') } catch (error) {
        if (action !== 'stop' || !isMissingReplayRun(error)) throw error
        // The run is already gone on the server; finish the local stop.
        next = { ...replay, state: 'stopped' }
      }
      if (action === 'stop') { stopNativeStream(`replay:${activeScreenId}:${replay.run_id}`); setTrading(null); setSharedTradingSession(false); setTradeTicket(null); setPricePickAction(null); clearTradingError() }
      setReplay(next)
    } catch (error) { setReplayError(String(error)); if (isHistoricalTradingMode(mode)) reportTradingError(error); if (throwOnError) throw error }
  }
  const clearPaperSession = (sessionId: string) => {
    const key = `paper:${activeScreenId}:${sessionId}`
    stopNativeStream(key)
    delete tradingStreamEventRef.current[key]
    delete tradingSnapshotRequiredRef.current[key]
    setTrading(current => current?.session.session_id === sessionId ? null : current)
    setSharedTradingSession(false)
    setTradeTicket(null)
    setPricePickAction(null)
    setTradeHistoryOpen(false)
  }
  const stopPaper = async (): Promise<boolean> => {
    if (!trading?.session.session_id) return true
    const sessionId = trading.session.session_id
    let missingSession = false
    try {
      if (!sharedTradingSession || Boolean(activeScreen.saved?.linked_group_id && primaryLinkedScreen(activeScreen, screens) === activeScreenId)) await desktopTradingRequest(`${sessionId}/stop`, 'POST',
        trading.engine_generation == null ? {} : { engine_generation: trading.engine_generation })
    } catch (error) {
      if (!isMissingSession(error)) { reportTradingError(error); return false }
      missingSession = true
    }
    stopNativeStream(`paper:${activeScreenId}:${sessionId}`)
    let cleanupPending = false
    try {
      if (sharedTradingSession || missingSession) clearPaperSession(sessionId)
      else {
        const stopped = await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET')
        cleanupPending = Boolean(stopped.cleanup_pending)
        setTrading(stopped)
      }
    } catch (error) {
      reportTradingError(error)
      return false
    }
    await stopLive()
    clearTradingError()
    setTradingNotice(sharedTradingSession ? 'Detached from Paper session.' : cleanupPending ? 'Paper engine stopped. Cleanup is pending and will retry.' : 'Paper session stopped.')
    return true
  }
  const updateReplaySpeed = (value: string) => { setReplaySpeed(value); if (replay && replay.mode === 'replay' && replay.state !== 'stopped') void replayRequest(`${replay.run_id}/speed`, 'POST', { speed: Number(value) }).then(setReplay).catch(error => setReplayError(String(error))) }
  const replayTile = (tile: TileConfig) => { const item = catalogue.find(entry => entry.symbol === tile.symbol) ?? fallbackCatalogue[0]; const instrument = tile.kind === 'option' ? { kind: 'option', exchange: item.exchange, underlying: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right } : { kind: item.chart_type ?? 'equity', exchange: item.exchange, symbol: tile.symbol }; return { tile_id: tile.id, instrument, interval_minutes: Number(tile.interval) } }
  const switchMode = (value: DesktopMode) => {
    if (value === mode) return
    if ((trading && trading.session.state !== 'ended') || (replay && replay.state !== 'stopped') || historicalStarting) {
      setTradingNotice('Stop or detach the current run before changing mode.')
      return
    }
    if (trading?.session.session_id) {
      stopNativeStream(`paper:${activeScreenId}:${trading.session.session_id}`)
      delete tradingStreamEventRef.current[`paper:${activeScreenId}:${trading.session.session_id}`]
      delete tradingSnapshotRequiredRef.current[`paper:${activeScreenId}:${trading.session.session_id}`]
    }
    setTrading(null)
    setSharedTradingSession(false)
    setTradeTicket(null)
    setPricePickAction(null)
    if (!isHistoricalTradingMode(value) && replay) {
      stopNativeStream(`replay:${activeScreenId}:${replay.run_id}`)
      setReplay(null)
    }
    setMode(value)
    setRunDate(isLiveTradingMode(value) ? paperMarketDate() : activeScreen.tiles[0].tradingDate)
    setWalletOpen(false)
  }
  // Strategy Practice, step 1: take the launch addressed to this screen. A screen that is running something refuses it with the reason.
  useEffect(() => {
    const request = props.practiceRequest
    if (!request || practiceHandled.current === request.launch.id) return
    practiceHandled.current = request.launch.id
    const launch = request.launch
    if ((trading && trading.session.state !== 'ended') || (replay && replay.state !== 'stopped') || historicalStarting || startPending.current) {
      props.onPracticeSettled(launch.id, 'A session is running on this screen. Stop it before you start a practice run.')
      return
    }
    const tiles = practiceTiles(launch) as TileConfig[]
    setScreens(current => current.map(screen => screen.id === activeScreenId ? { ...screen, tiles, layout: compactLayout(tiles.length) } : screen))
    setActiveToolTileId(tiles[0].id)
    setMaximizedTileId(null)
    switchMode(launch.mode === 'stepwise' ? 'Stepwise' : 'Replay')
    setRunDate(launch.date)
    setRunStartTime(launch.start_time.slice(0, 5))
    setReplaySpeed(String(launch.speed))
    setPracticeStage(launch)
  }, [props.practiceRequest])
  // Step 2: once the screen shows Replay or Stepwise on that day with the practice charts, start it and report how it went.
  useEffect(() => {
    const launch = practiceStage
    if (!launch || mode !== (launch.mode === 'stepwise' ? 'Stepwise' : 'Replay') || runDate !== launch.date || activeScreen.tiles[0]?.symbol !== launch.symbol || activeScreen.tiles[0]?.tradingDate !== launch.date) return
    setPracticeStage(null)
    practiceRef.current = launch
    void startRun().then(outcome => {
      practiceRef.current = null
      props.onPracticeSettled(launch.id, outcome?.committed ? undefined : outcome?.failure ?? 'The practice run did not start')
    })
  }, [practiceStage, mode, runDate, activeScreen.tiles])
  useEffect(() => {
    if (!isTradingMode(mode) || walletSessionActive || historicalStarting || connection !== 'connected') return
    void loadPreStartWallet(isLiveTradingMode(mode) ? paperMarketDate() : runDate).catch(reportTradingError)
  }, [mode, runDate, trading?.session.session_id, trading?.session.state, trading?.cleanup_pending, walletSessionActive, historicalStarting, connection, serverUrl, browserToken])
  useEffect(() => {
    if (!replay || replay.state === 'stopped') return
    let cancelled = false
    void replayRequest(`${replay.run_id}/tiles`, 'PUT', { tiles: activeScreen.tiles.map(replayTile) }).then(next => { if (!cancelled) setReplay(next) }).catch(error => { if (cancelled) return; if (isMissingReplayRun(error)) { setReplay(current => current?.run_id === replay.run_id ? { ...current, state: 'stopped' } : current); return } setReplayError(String(error)) })
    return () => { cancelled = true }
  }, [replay?.run_id, replay?.state, activeScreen.id, activeScreen.tiles, catalogue])
  useEffect(() => {
    if (!replay || replay.state === 'stopped' || connection === 'authentication_required') return
    const runId = replay.run_id
    const acceptSnapshot = (value: unknown) => {
      const next = replaySnapshotFromStream(value)
      if (!next || next.run_id !== runId) return
      setReplay(current => current?.run_id === runId && current.event_id > next.event_id ? current : next)
      lastReplayPollError.current = ''
      setReplayError('')
    }
    if (!hasNativeHost) {
      const abort = new AbortController()
      let cancelled = false
      let eventId = replay.event_id
      const connect = async () => {
        let backoff = 1_000
        while (!cancelled) {
          try {
            const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/replay/${runId}/events?last_event_id=${eventId}`, { headers: { Authorization: `Bearer ${browserToken}`, Accept: 'text/event-stream' }, signal: abort.signal })
            if (!response.ok) throw new Error(`Replay stream failed (${response.status})`)
            if (!response.body) throw new Error('Replay stream has no body')
            backoff = 1_000
            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ''
            while (!cancelled) {
              const { done, value } = await reader.read()
              if (done) break
              buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
              let end = buffer.indexOf('\n\n')
              while (end >= 0) {
                const frame = buffer.slice(0, end)
                buffer = buffer.slice(end + 2)
                const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
                const id = frame.split('\n').find(line => line.startsWith('id:'))?.slice(3).trim()
                if (id && Number.isFinite(Number(id))) eventId = Math.max(eventId, Number(id))
                if (data) {
                  try {
                    const payload: unknown = JSON.parse(data)
                    const snapshot = replaySnapshotFromStream(payload)
                    if (snapshot) eventId = Math.max(eventId, snapshot.event_id)
                    if (!cancelled) acceptSnapshot(payload)
                  } catch (error) {
                    if (!(error instanceof SyntaxError)) throw error
                    const snapshot = await replayRequest(`${runId}/snapshot`, 'GET')
                    if (!cancelled) acceptSnapshot(snapshot)
                    eventId = Math.max(eventId, snapshot.event_id)
                  }
                }
                end = buffer.indexOf('\n\n')
              }
            }
          } catch (error) {
            if (cancelled) return
            const message = String(error)
            if (message.includes('(401)')) { setReplay(null); setConnection('authentication_required'); setLoginError('Replay authentication expired; please sign in again.'); return }
            if (message.includes('(404)')) { setReplay(null); setReplayError('Replay expired or the backend restarted; please start Replay again.'); return }
            setReplayError('Replay stream unavailable; reconnecting…')
          }
          if (!cancelled) await new Promise(resolve => window.setTimeout(resolve, backoff))
          backoff = Math.min(backoff * 2, 30_000)
        }
      }
      void connect()
      return () => { cancelled = true; abort.abort() }
    }
    if (props.assignedId && !childReady) return
    let cancelled = false
    const key = `replay:${activeScreenId}:${runId}`
    const onError = (error: unknown) => {
      if (cancelled) return
      const message = String(error)
      if (message.includes('(401)')) {
        setReplay(null)
        setConnection('authentication_required')
        setLoginError('Replay authentication expired; please sign in again.')
      } else if (message.includes('(404)')) {
        setReplay(null)
        setReplayError('Replay expired or the backend restarted; please start Replay again.')
      } else {
        const notice = 'Replay update unavailable; retrying…'
        if (lastReplayPollError.current !== notice) {
          lastReplayPollError.current = notice
          setReplayError(notice)
        }
      }
    }
    const drain = new TradingStreamDrain(async () => {
      const next = await readNativeStream<unknown>(key)
      if (!cancelled) acceptSnapshot(next)
    }, onError)
    let unlisten: (() => void) | undefined
    const start = async () => {
      unlisten = await listen<{ key: string; event_id: number }>('desktop-replay-events-available', event => {
        if (event.payload.key === key) void drain.wake()
      })
      if (cancelled) { unlisten(); return }
      // Includes restored linked followers; listen before starting their stream.
      await startNativeStream(key, `replay/${runId}/events`, `replay/${runId}/snapshot`)
      if (!cancelled) await drain.wake()
    }
    void start().catch(onError)
    // Recovery fallback; normal Replay delivery is driven by native SSE wakeups.
    const timer = window.setInterval(() => { void drain.wake() }, PAPER_STREAM_POLL_MS)
    return () => { cancelled = true; drain.stop(); unlisten?.(); window.clearInterval(timer) }
  }, [replay?.run_id, replay?.state, hasNativeHost, serverUrl, browserToken, connection, props.assignedId, childReady])
  useEffect(() => {
    if (mode !== 'Paper' || !trading?.session.session_id || trading.session.state === 'ended' || !live?.stream_id) return
    void desktopTradingRequest(`${trading.session.session_id}/live-stream`, 'POST', { live_stream_id: live.stream_id }).catch(reportTradingError)
  }, [mode, trading?.session.session_id, trading?.session.state, live?.stream_id])
  useEffect(() => {
    if (!isTradingMode(mode) || !trading?.session.session_id || connection === 'authentication_required' || (props.assignedId && !childReady)) return
    const sessionId = trading.session.session_id
    const key = `paper:${activeScreenId}:${sessionId}`
    let cancelled = false
    const controller = new TradingStreamController({
      current: () => tradingStateRef.current?.session.session_id === sessionId ? tradingStateRef.current : null,
      publish: snapshot => {
        if (cancelled || tradingStateRef.current?.session.session_id !== sessionId) return
        tradingStateRef.current = snapshot
        setTrading(current => current?.session.session_id === sessionId ? snapshot : current)
      },
      fetchSnapshot: () => desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET'),
      onError: error => { if (!cancelled) reportTradingError(error) },
      onRecovery: elapsedMs => {
        tradingRefreshRef.current.mark(tradingRefreshKey(sessionId))
        recordRendererDiagnostic('trading_snapshot_reconciled', { session_id: sessionId, elapsed_ms: elapsedMs })
      },
    })
    const receive = (events: Record<string, unknown>[], gap = false) => {
      if (cancelled) return
      const started = performance.now()
      const previousCursor = tradingStateRef.current?.event_cursor ?? -1
      for (const event of events) {
        if (Number(event.event_id) <= previousCursor) continue
        if (event.type === 'guardrail_activated') setGuardrailPopup({ type: String(event.guardrail_type), reason: String(event.reason) })
        if (event.type === 'bar_lock_lifted') {
          const chart = String(event.chart)
          setTrading(current => {
            if (!current?.guardrails) return current
            const { [chart as ChartGuardrailKey]: _lifted, ...rest } = current.guardrails.chart_guardrails?.bar_locks ?? {}
            return { ...current, guardrails: { ...current.guardrails, chart_guardrails: { ...current.guardrails.chart_guardrails, bar_locks: rest } } }
          })
          flashMessage(`Bar lock lifted: a ${String(event.want)} ${Math.round(Number(event.interval_secs) / 60)}-min bar closed${chart === 'UL' ? ' on the underlying' : ` on ${chart}`}. Entries are open again.`, 'success', 'Guardrails')
        }
        if (event.type === 'block_rect_lifted') { setBlockRect(null); flashMessage('Block rectangle lifted: a bar closed outside the box. Trading is open again.', 'success', 'Guardrails') }
        if (event.type === 'strategy_rejected') setStrategyError(`AutoStop rejected: ${String(event.reason)}`)
        if (event.type === 'broker_error') reportTradingError(String(event.message ?? 'Broker request failed'))
        if (event.type === 'real_session_status') { setRealClosing(Boolean(event.closing)); if (event.message) setTradingNotice(String(event.message)) }
        if (event.type === 'real_trading_day_status') setRealDay(previous => mergeRealTradingDayStatus(previous, event as unknown as RealTradingDayStatus))
        if (event.type === 'protection_recovery' && event.message) setTradingNotice(String(event.message))
        if (event.type === 'order_filled') recordRendererDiagnostic('trading_fill_received', { session_id: sessionId, order_id: event.order_id, event_id: event.event_id, committed_at_ms: event.committed_at_ms, received_at_ms: Date.now(), renderer_time_ms: started })
        if (isDesktopTradingSnapshot(event)) tradingRefreshRef.current.mark(tradingRefreshKey(sessionId))
        if (snapshotsActiveRef.current && event.type && ['order_placed', 'order_updated', 'order_filled', 'order_cancelled', 'order_converted', 'strategy_completed', 'new_trade'].includes(String(event.type))) {
          const eventId = `${sessionId}:${event.event_id ?? crypto.randomUUID()}`
          void desktopTradingRequest(`${sessionId}/event-snapshots`, 'POST', { event_id: eventId, event: { type: String(event.type), description: String(event.type).replace(/_/g, ' '), details: event } }).catch(reportTradingError)
        }
        if (isLiveTradingMode(mode) && event.type === 'session_ended') setTradingNotice(`${mode} engine stopped. Saved positions and history remain available.`)
      }
      controller.receive(events, gap)
      for (const event of events) {
        if (event.type === 'order_filled' && Number(event.event_id) > previousCursor) recordRendererDiagnostic('trading_fill_applied', { session_id: sessionId, order_id: event.order_id, event_id: event.event_id, elapsed_ms: performance.now() - started })
      }
    }
    if (trading.session.state === 'ended') {
      // A frozen session has no SSE stream to reconcile against and its
      // state cannot change on its own -- no periodic timer is needed.
      controller.stop()
      return () => { cancelled = true }
    }
    const reconcileTimer = window.setInterval(() => {
      // Skip the periodic reconcile if a recent gap-triggered recover()
      // (receive(), the native stream-error path, etc.) already refreshed
      // within the window -- no need to blindly refetch on top of that.
      if (tradingRefreshRef.current.due(tradingRefreshKey(sessionId))) controller.recover()
    }, TRADING_RECONCILE_MS)
    if (hasNativeHost) {
      const drain = new TradingStreamDrain(async () => {
        const stream = await readNativeStreamState<DesktopTradingStreamPayload>(key)
        if (cancelled || !stream) return
        const previousCursor = tradingStreamEventRef.current[key] ?? -1
        if (stream.last_event_id > previousCursor || stream.events_dropped || tradingSnapshotRequiredRef.current[key]) {
          const recover = Boolean(stream.events_dropped || tradingSnapshotRequiredRef.current[key])
          delete tradingSnapshotRequiredRef.current[key]
          receive(paperStreamEvents(stream.latest_payload), recover)
          tradingStreamEventRef.current[key] = stream.last_event_id
        }
      }, reportTradingError)
      let unlisten: (() => void) | undefined
      // Listen before SSE starts; drain again afterward to cover startup races.
      const start = async () => {
        try {
          unlisten = await listen<{ key: string; event_id: number }>('desktop-trading-events-available', event => {
            if (event.payload.key === key) void drain.wake()
          })
        } catch (error) { if (!cancelled) reportTradingError(error) }
        if (cancelled) { unlisten?.(); return }
        await tradingStreamLifecycleRef.current.run(key, async () => {
          if (cancelled) return
          await startNativeStream(key, `trading/${sessionId}/events`, `trading/${sessionId}/snapshot`)
          if (!cancelled) await drain.wake()
        })
      }
      void start().catch(error => { if (!cancelled) reportTradingError(error) })
      const pollTimer = window.setInterval(() => { void drain.wake() }, PAPER_STREAM_POLL_MS)
      return () => {
        cancelled = true
        controller.stop()
        drain.stop()
        unlisten?.()
        void tradingStreamLifecycleRef.current.run(key, async () => {
          await invoke('stop_desktop_stream', { key })
        }).catch(reportTradingError)
        delete tradingStreamEventRef.current[key]
        window.clearInterval(pollTimer)
        window.clearInterval(reconcileTimer)
      }
    }
    const abort = new AbortController()
    let cursor = tradingStateRef.current?.event_cursor ?? 0
    const connect = async () => {
      let backoff = 1_000
      while (!cancelled) {
        try {
          const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/desktop/v1/trading/${sessionId}/events?last_event_id=${cursor}`, {
            headers: { Authorization: `Bearer ${browserToken}`, Accept: 'text/event-stream' }, signal: abort.signal,
          })
          if (!response.ok || !response.body) throw new Error(`Trading stream failed (${response.status})`)
          backoff = 1_000
          const reader = response.body.getReader()
          const decoder = new TradingSseDecoder((event, id) => {
            const nextId = id ?? Number(event.event_id)
            const gap = Number.isFinite(nextId) && nextId > cursor + 1 && !isDesktopTradingSnapshot(event)
            if (Number.isFinite(nextId)) cursor = Math.max(cursor, nextId)
            if (isDesktopTradingSnapshot(event)) cursor = Math.max(cursor, event.event_cursor ?? 0)
            receive([!isDesktopTradingSnapshot(event) && Number.isFinite(nextId) ? { ...event, event_id: nextId } : event], gap)
          }, () => controller.recover())
          try {
            while (!cancelled) {
              const { done, value } = await reader.read()
              if (done) break
              decoder.push(value)
            }
          } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
        } catch (error) {
          if (cancelled) return
          reportTradingError(error)
        }
        if (!cancelled) await new Promise(resolve => window.setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
    void connect()
    return () => { cancelled = true; abort.abort(); controller.stop(); window.clearInterval(reconcileTimer) }
  }, [mode, trading?.session.session_id, trading?.session.state, serverUrl, browserToken, hasNativeHost, connection, childReady, activeScreenId])
  useEffect(() => {
    if (mode !== 'Paper' || !trading?.session.session_id || trading.session.state === 'ended' || connection !== 'connected') return
    const sessionId = trading.session.session_id
    let cancelled = false
    const timer = window.setInterval(() => {
      void desktopTradingRequest<{ balance: number }>(`${sessionId}/wallet`, 'GET').then(wallet => {
        if (!cancelled) setTrading(current => current?.session.session_id === sessionId ? { ...current, wallet_balance: wallet.balance } : current)
      }).catch(reportTradingError)
    }, 2000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [mode, trading?.session.session_id, trading?.session.state, connection])
  const contractPayloadForTile = (tile: TileConfig): Record<string, unknown> => tile.kind === 'option' ? { right: tile.right, strike: Number(tile.strike), expiry: tile.expiry } : { right: null }
  const ensureOptionContractAttached = async (tile: TileConfig) => {
    if (!trading || tile.kind !== 'option') return
    const key = contractKeyForTile(tile)
    if (key && trading.contracts.some(contract => contract.contract_key === key)) return
    const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/contracts`, 'POST', { symbol: tile.symbol, expiry: tile.expiry, strike: Number(tile.strike), right: tile.right })
    setTrading(snapshot)
    clearTradingError()
  }
  const paneCurrentPrice = (tile: TileConfig) => {
    if (!trading) return 0
    if (tile.kind === 'option') {
      if (mode === 'Paper') {
        const chartTile = live?.tiles.find(item => item.tile_id === tile.id)
        const instrument = chartTile?.instrument
        if (instrument?.kind === 'option' && instrument.underlying === tile.symbol && instrument.expiry === tile.expiry && Number(instrument.strike) === Number(tile.strike) && instrument.right === tile.right) {
          return Number(chartTile?.latest_tick?.close ?? 0)
        }
        return 0
      }
      const key = contractKeyForTile(tile)
      const quote = key ? trading.contract_quotes?.[key]?.price : 0
      if (quote && quote > 0) return quote
      if (trading.contracts.some(contract => contract.contract_key === key)) return 0
      const activeStrike = tile.right === 'PE' ? trading.session.strike_pe : trading.session.strike_ce
      return Number(tile.strike) === activeStrike && tile.expiry === trading.session.expiry
        ? tile.right === 'PE' ? trading.current_price_pe : trading.current_price_ce
        : 0
    }
    return trading.current_price
  }
  const sizePayload = (ticket: TradeTicket): Record<string, unknown> => {
    if (!trading || !ticket.settings || !ticket.sizeKey) throw new Error('Load sizing settings and select a size first')
    if (ticket.orderType === 'TARGET_PERCENT') return {target_profit_pct: Number(ticketSizingPayload({...ticket.settings,desktop_order_size_mode:'risk_ratio'},ticket.sizeKey,()=>0).risk_pct)}
    return ticketSizingPayload(ticket.settings, ticket.sizeKey, () => entryQuantity(ticket.tile.kind, ticket.sizeKey!, trading))
  }

  const submitFloatingOrder = async (tile: TileConfig, draft: FloatingOrderDraft) => {
    const session = tradingStateRef.current
    if (!session || session.session.state === 'ended') throw new Error('Trading request failed (409): Session ended')
    if (!currentTilesRef.current.some(item => item.id === tile.id && instrumentKeyForTile(item, catalogue) === instrumentKeyForTile(tile, catalogue))) throw new Error('Trading request failed (409): Selected chart changed')
    const sessionId = session.session.session_id
    await ensureOptionContractAttached(tile)
    if (tradingStateRef.current?.session.session_id !== sessionId) throw new Error('Trading request failed (409): Session changed')
    if (!currentTilesRef.current.some(item => item.id === tile.id && instrumentKeyForTile(item, catalogue) === instrumentKeyForTile(tile, catalogue))) throw new Error('Trading request failed (409): Selected contract changed')
    const body: Record<string, unknown> = { side: draft.side, group_id: draft.group_id, ...contractPayloadForTile(tile), quantity: draft.quantity, funds_ratio_pct: draft.funds_ratio_pct, risk_pct: draft.risk_pct, entry_sl_price: draft.entry_sl_price, target_deviation_pct: session.settings.target_deviation_pct }
    if (draft.type === 'STOPLOSS') {
      Object.assign(body, { session_id: sessionId, order_type: 'STOPLOSS', is_stoploss: true, trigger_price: draft.price })
      await desktopTradingRequest(`${sessionId}/orders`, 'POST', body)
    } else {
      Object.assign(body, { symbol: tile.symbol, intent: draft.type.toLowerCase(), price: draft.type === 'MARKET' ? undefined : draft.price })
      if (mode === 'Paper' && tile.kind === 'option') { body.live_stream_id = live?.stream_id; body.live_tile_id = tile.id }
      await desktopTradingRequest(`${sessionId}/chart-orders`, 'POST', body)
    }
    try {
      const next = await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET')
      if (tradingStateRef.current?.session.session_id === sessionId) setTrading(next)
    } catch (error) { reportTradingError(`Order accepted; trading state refresh failed: ${String(error)}`) }
  }

  const startDesktopStrategy = async (strategyType: 'AutoStop' | 'BreakEven' | 'TargetProfit' | 'LockProfit' | 'RiskFreeTarget' | 'AggressiveStoploss' | 'UnderlyingTargetProfit' | 'UnderlyingStoploss', right: 'CE' | 'PE' | null, price?: number, ticket?: TradeTicket, chartTile?: TileConfig, targetProfitSize: TargetSize = 'full') => {
    if (!trading) return
    // The desktop route scopes the URL by session, but it delegates to the
    // shared strategy request model which also requires session_id in its
    // validated request body.
    const preferences = sharedPreferences.autostop_trigger_type === undefined ? await desktopTradingRequest<Record<string, unknown>>('settings/current', 'GET') : sharedPreferences
    const body: Record<string, unknown> = { session_id: trading.session.session_id, strategy_type: strategyType, ...(right ? { right } : {}), ...strategySettingsPayload(preferences) }
    const optionTile = ticket?.tile.kind === 'option' ? ticket.tile : chartTile?.kind === 'option' ? chartTile : null
    if (optionTile) { body.strike = Number(optionTile.strike); body.expiry = optionTile.expiry }
    if ((strategyType === 'TargetProfit' || strategyType === 'UnderlyingTargetProfit') && price !== undefined) body.target_profit_value = price
    body.target_profit_size = targetProfitSize
    body.underlying_stoploss_size = targetProfitSize
    if (strategyType === 'LockProfit' && price !== undefined) body.lock_profit_value = price
    if (strategyType === 'RiskFreeTarget' && price !== undefined) body.risk_free_target_price = price
    if (strategyType === 'UnderlyingStoploss' && price !== undefined) body.underlying_sl_price = price
    if (strategyType === 'AutoStop' && ticket) {
      const sizing = sizePayload(ticket)
      body.autostop_order_type = ticket.orderType === 'AUTO_STOP_LIMIT' ? 'LIMIT' : 'TARGET'
      body.direction = ticket.side
      body.entry_sl_price = ticket.slPrice
      if ('risk_pct' in sizing) body.risk_ratio_pct = Number(sizing.risk_pct) / 100
      else Object.assign(body, sizing)
    }
    const started = await desktopTradingRequest<{ replaced_strategy_ids?: string[] }>(`${trading.session.session_id}/strategies/start`, 'POST', body)
    setTrading(await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'))
    clearTradingError()
    const replacedNote = started?.replaced_strategy_ids?.length ? ' It replaced the earlier one of the same kind on this contract.' : ''
    setTradingNotice(`${strategyType === 'AutoStop' ? (ticket?.orderType === 'AUTO_STOP_LIMIT' ? 'Auto stop limit' : 'Auto stop') : strategyType.replace(/([A-Z])/g, ' $1').trim()} started.${replacedNote}`)
  }
  const placeTicketOrder = async (ticket: TradeTicket, entryPrice?: number) => {
    if (!trading || !ticket.sizeKey || !ticket.orderType || !ticket.settings) return
    if (ticket.sessionId !== trading.session.session_id) throw new Error('Entry ticket belongs to a different session')
    if (!equityEntryEnabled(ticket.tile.kind, ticket.tile.symbol, trading)) throw new Error('Entry requires the active session underlying')
    if (mode === 'Paper' && ticket.tile.kind === 'option' && (ticket.orderType === 'MARKET' || ticket.orderType === 'TARGET_PERCENT') && paneCurrentPrice(ticket.tile) <= 0) throw new Error('No live premium is available for this option chart yet')
    if (entryPrice !== undefined || ticket.orderType === 'MARKET') validateEntryStop(ticket.side, ticket.orderType === 'TARGET_PERCENT' ? paneCurrentPrice(ticket.tile) : entryPrice ?? paneCurrentPrice(ticket.tile), ticket.slPrice)
    if (ticket.orderType === 'AUTO_STOP' || ticket.orderType === 'AUTO_STOP_LIMIT') {
      await startDesktopStrategy('AutoStop', ticket.tile.kind === 'option' ? ticket.tile.right as 'CE' | 'PE' : null, ticket.slPrice, ticket)
      setTradeTicket(null)
      return
    }
    await ensureOptionContractAttached(ticket.tile)
    if (tradingStateRef.current?.session.session_id !== ticket.sessionId || !currentTilesRef.current.some(item => item.id === ticket.tile.id && instrumentKeyForTile(item,catalogue) === instrumentKeyForTile(ticket.tile,catalogue))) throw new Error('Entry session or chart changed; select it again')
    const intent = ticket.orderType === 'TARGET_PERCENT' ? 'market' : ticket.orderType.toLowerCase()
    const body: Record<string, unknown> = {
      symbol: ticket.tile.symbol,
      side: ticket.side,
      intent,
      entry_sl_price: ticket.slPrice,
      group_id: crypto.randomUUID(),
      target_deviation_pct: trading.settings.target_deviation_pct,
      ...contractPayloadForTile(ticket.tile),
      ...sizePayload(ticket),
    }
    if (mode === 'Paper' && ticket.tile.kind === 'option') {
      if (!live) throw new Error('Live option chart is unavailable; refresh it before trading')
      body.live_stream_id = live.stream_id
      body.live_tile_id = ticket.tile.id
    }
    if (ticket.orderType === 'TARGET_PERCENT') body.sizing_target_price = entryPrice
    if (intent !== 'market') body.price = entryPrice
    await desktopTradingRequest<DesktopOrder>(`${trading.session.session_id}/chart-orders`, 'POST', body)
    if (!isLiveTradingMode(mode)) {
      const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET')
      setTrading(snapshot)
    }
    clearTradingError()
    setTradeTicket(null)
    setPricePickAction(null)
  }
  const updateOrderLine = async (order: DesktopOrder, price: number) => {
    if (!trading) return
    const sessionId=trading.session.session_id
    const brokerOwned=mode==='Real' && Boolean(order.broker_order_id ?? order.kotak_order_id)
    try {
      const body = order.order_type === 'LIMIT' ? { limit_price: price } : { trigger_price: price }
      const updated = await desktopTradingRequest<DesktopOrder>(`${sessionId}/orders/${order.order_id}`, 'PATCH', body)
      setTrading(snapshot => snapshot?.session.session_id===sessionId ? { ...snapshot, open_orders: snapshot.open_orders.map(item => item.order_id === updated.order_id ? updated : item) } : snapshot)
      if(brokerOwned){
        try {
          const refreshed=await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/broker-refresh`,'POST')
          setTrading(current=>current?.session.session_id===sessionId?refreshed:current)
        }catch(error){reportTradingError(error)}
      }
    } catch(error) {
      reportTradingError(error)
    }
  }
  const updateOrderQuantity = async (order: DesktopOrder, quantity: number) => {
    if (!trading) return
    const updated = await desktopTradingRequest<DesktopOrder>(`${trading.session.session_id}/orders/${order.order_id}`, 'PATCH', { quantity })
    setTrading(snapshot => snapshot ? { ...snapshot, open_orders: snapshot.open_orders.map(item => item.order_id === updated.order_id ? updated : item) } : snapshot)
    clearTradingError()
  }
  const updateListedOrder = async (order: DesktopOrder, price: number, quantity: number) => {
    if (!trading) return
    const updated = await desktopTradingRequest<DesktopOrder>(`${trading.session.session_id}/orders/${order.order_id}`, 'PATCH', {
      [order.order_type === 'LIMIT' ? 'limit_price' : 'trigger_price']: price,
      ...(isStopOrder(order) && quantity !== order.quantity ? { quantity } : {}),
    })
    setTrading(snapshot => snapshot?.session.session_id === order.session_id ? { ...snapshot, open_orders: snapshot.open_orders.map(item => item.order_id === updated.order_id ? updated : item) } : snapshot)
    clearTradingError()
  }
  const splitListedOrder = async (order: DesktopOrder, operationId: string) => {
    if (!trading) return
    const sessionId = trading.session.session_id
    try {
      await desktopTradingRequest<DesktopOrder[]>(`${sessionId}/orders/${order.order_id}/split`, 'POST', { operation_id: operationId })
    } finally {
      const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET')
      setTrading(current => current?.session.session_id === sessionId ? snapshot : current)
    }
    clearTradingError()
  }
  const cancelOrderLine = async (order: DesktopOrder, force = false) => {
    if (!trading) return
    await desktopTradingRequest<DesktopOrder | null>(`${trading.session.session_id}/orders/${order.order_id}${force ? '?force=true' : ''}`, 'DELETE')
    setTrading(snapshot => snapshot ? { ...snapshot, open_orders: snapshot.open_orders.filter(item => item.order_id !== order.order_id) } : snapshot)
  }
  const cancelDraftPick = useCallback(() => setPricePickAction(current => current?.draft ? null : current), [])
  const tileForOrder = (order: DesktopOrder) => activeScreen.tiles.find(tile => tile.symbol === order.symbol && (order.right ? tile.kind === 'option' && tile.right === order.right && Number(tile.strike) === order.strike && tile.expiry === order.expiry : tile.kind === 'spot'))
  const requestDraftPrice = (tile: TileConfig, apply: (price: number) => void) => {
    if (!trading || !currentTilesRef.current.some(item => item.id === tile.id)) return
    setActiveToolTileId(tile.id)
    setPricePickAction({ draft: { tileId: tile.id, contractKey: instrumentKeyForTile(tile, catalogue), sessionId: trading.session.session_id, apply } })
  }
  const pickOrderEditPrice = (order: DesktopOrder, apply: (price: number) => void) => {
    const tile = tileForOrder(order)
    if (!tile) { reportTradingError('Display this order’s exact contract chart before picking its price'); return }
    requestDraftPrice(tile, apply)
  }
  const requestOrderConvert = (order: DesktopOrder, target: ConversionTarget) => setPricePickAction({ orderId: order.order_id, conversion: target })
  useEffect(() => {if (!trading || trading.session.state === 'ended') {setTradeTicket(null);setPricePickAction(null)}}, [trading?.session.session_id,trading?.session.state])
  const entryPickSubmitting = useRef(false)
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => { if(event.key==='Escape') {setTradeTicket(null);setPricePickAction(null)} }
    window.addEventListener('keydown',cancel)
    return () => window.removeEventListener('keydown',cancel)
  }, [])
  const completePricePick = async (price: number) => {
    if (!trading || !pricePickAction) return
    if (!Number.isFinite(price)) { setPricePickAction(null); return }
    if (pricePickAction.draft) {
      if (price > 0 && pricePickAction.draft.sessionId === trading.session.session_id) pricePickAction.draft.apply(price)
      setPricePickAction(null)
      return
    }
    if (pricePickAction.missingSl) {
      const pick = pricePickAction.missingSl
      const sessionId = trading.session.session_id
      try {
        await desktopTradingRequest(`${sessionId}/fill-missing-stoploss`, 'POST', { session_id: sessionId, trigger_price: price, request_id: pick.requestId, ...contractPayloadForTile(pick.tile) })
        const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET')
        setTrading(current => current?.session.session_id === sessionId ? snapshot : current)
        setPricePickAction(null)
        clearTradingError()
      } catch (error) {
        const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET').catch(() => null)
        if (snapshot) setTrading(current => current?.session.session_id === sessionId ? snapshot : current)
        if (/409|502|404/.test(String(error))) setPricePickAction(null)
        throw error
      }
      return
    }
    if (pricePickAction.ticket) {
      if (entryPickSubmitting.current) return
      entryPickSubmitting.current=true
      try { await placeTicketOrder(pricePickAction.ticket, price);setPricePickAction(null) }
      finally {entryPickSubmitting.current=false}
      return
    }
    if (pricePickAction.orderId && pricePickAction.conversion) {
      const updated = await desktopTradingRequest<DesktopOrder>(`${trading.session.session_id}/orders/${pricePickAction.orderId}/convert`, 'POST', { session_id: trading.session.session_id, new_order_type: pricePickAction.conversion, price })
      setTrading(snapshot => snapshot ? { ...snapshot, open_orders: snapshot.open_orders.map(item => item.order_id === updated.order_id ? updated : item) } : snapshot)
      setPricePickAction(null)
      return
    }
  }
  const placeChartOrder = async (tile: TileConfig, action: OrderAction, price: number, anchor: { x: number; y: number }) => {
    if (!trading) return
    setTradingNotice('')
    if (action === 'FILL_MISSING_SL') {
      const position = positionForTile(tile, trading)
      const payload = contractPayloadForTile(tile)
      const covered = trading.open_orders.filter(o => o.status === 'PENDING' && o.side === (position?.side === 'LONG' ? 'SELL' : 'BUY') && (o.right ?? null) === (payload.right ?? null) && (!payload.right || (o.strike === payload.strike && o.expiry === payload.expiry))).reduce((sum, o) => sum + o.quantity, 0)
      const quantity = Math.max(0, (position?.quantity ?? 0) - covered)
      if (!quantity) throw new Error('Position is already fully covered')
      setPricePickAction({ missingSl: { tile, quantity, requestId: crypto.randomUUID() } })
      return
    }
    if (action === 'START_UNDERLYING_TARGET' || action === 'START_UNDERLYING_TARGET_HALF' || action === 'START_UNDERLYING_TARGET_3Q' || action === 'START_UNDERLYING_SL' || action === 'START_UNDERLYING_SL_HALF' || action === 'START_UNDERLYING_SL_3Q') {
      const underlyingSize: TargetSize = action.endsWith('_3Q') ? 'three_quarter' : action.endsWith('_HALF') ? 'half' : 'full'
      setUnderlyingStrategyTicket({ strategyType: action.startsWith('START_UNDERLYING_SL') ? 'UnderlyingStoploss' : 'UnderlyingTargetProfit', targetProfitSize: underlyingSize, price, anchor })
      return
    }
    if (action === 'START_TARGET_PROFIT' || action === 'START_TARGET_PROFIT_HALF' || action === 'START_TARGET_PROFIT_3Q' || action === 'START_LOCK_PROFIT') {
      await startDesktopStrategy(action === 'START_LOCK_PROFIT' ? 'LockProfit' : 'TargetProfit', tile.kind === 'option' ? tile.right as 'CE' | 'PE' : null, price, undefined, tile, action === 'START_TARGET_PROFIT_3Q' ? 'three_quarter' : action === 'START_TARGET_PROFIT_HALF' ? 'half' : 'full')
      return
    }
    if (action === 'START_RISK_FREE_TARGET') {
      await startDesktopStrategy('RiskFreeTarget', tile.kind === 'option' ? tile.right as 'CE' | 'PE' : null, price, undefined, tile)
      return
    }
    if (action === 'START_AGGRESSIVE_SL') {
      const right = tile.kind === 'option' ? tile.right as 'CE' | 'PE' : null
      await startDesktopStrategy('AggressiveStoploss', right, undefined, undefined, tile)
      return
    }
    if (action === 'START_BREAKEVEN') {
      const right = tile.kind === 'option' ? tile.right as 'CE' | 'PE' : null
      await startDesktopStrategy('BreakEven', right, undefined, undefined, tile)
      return
    }
    const contractPayload = contractPayloadForTile(tile)
    const mergeExits = Boolean(trading.settings.merge_exit_orders_on_consolidate)
    if (action === 'BULK_LIMIT') {
      const result = await desktopTradingRequest<{ converted: number; orders: DesktopOrder[]; merged_from?: number; merged_to?: number }>(`${trading.session.session_id}/orders/bulk-convert`, 'PATCH', { new_order_type: 'LIMIT', ...contractPayload, price, merge: mergeExits })
      if (!result.converted) { reportTradingError('No pending closing orders were eligible to move to a limit.'); return }
      setTrading(await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'))
      clearTradingError()
      const mergeSuffix = mergeExits && result.merged_from !== undefined && result.merged_to !== undefined && result.merged_from !== result.merged_to
        ? ` (merged ${result.merged_from} into ${result.merged_to})` : ''
      setTradingNotice(`Moved ${result.converted} exit order${result.converted === 1 ? '' : 's'} to limit.${mergeSuffix}`)
      return
    }
    if (action === 'BULK_MOVE_SL') {
      const result = await desktopTradingRequest<{ updated: number; orders: DesktopOrder[]; merged_from?: number; merged_to?: number }>(`${trading.session.session_id}/orders/bulk-update-sl`, 'PATCH', { trigger_price: price, ...contractPayload, merge: mergeExits })
      if (!result.updated) { reportTradingError('No pending stop-loss orders were eligible to move.'); return }
      setTrading(await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'))
      clearTradingError()
      const mergeSuffix = mergeExits && result.merged_from !== undefined && result.merged_to !== undefined && result.merged_from !== result.merged_to
        ? ` (merged ${result.merged_from} into ${result.merged_to})` : ''
      setTradingNotice(`Moved ${result.updated} stop-loss order${result.updated === 1 ? '' : 's'}.${mergeSuffix}`)
      return
    }
    const ticket: TradeTicket = { tile, side: action === 'USE_SL_SELL' ? 'SELL' : 'BUY', slPrice: price, orderType: null, anchor, sessionId: trading.session.session_id, settings: { ...trading.settings } }
    setPricePickAction(null)
    setTradeTicket(ticket)
  }
  const blockTrading = async () => {
    if (!trading || blockPending) return
    setBlockPending(true)
    try {
      const result = await desktopTradingRequest<{ reason: string; snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/guardrails/block`, 'POST')
      setTrading(result.snapshot)
      setGuardrailPopup({ type: 'BLOCK', reason: result.reason })
    } catch (error) { reportTradingError(error) } finally { setBlockPending(false) }
  }
  const toggleGuardrail = async (name: string, active: boolean) => {
    if (!trading) return
    try {
      const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/guardrails/active`, 'PUT', { guardrails: { [name]: active } })
      setTrading(result.snapshot)
    } catch (error) { reportTradingError(error) }
  }
  const drawBlockRect = () => {
    if (!trading) return
    const sessionId = trading.session.session_id
    armBlockRect(async drawn => {
      try {
        const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${sessionId}/guardrails/block-rect`, 'PUT', { ...blockRectTarget(drawn.instrument), ...blockRectBounds(drawn.points), interval_secs: drawn.intervalSecs })
        setTrading(result.snapshot)
        flashMessage('Block rectangle on: orders are blocked until a bar closes outside the box.', 'warning', 'Guardrails')
      } catch (error) { reportTradingError(error) }
    })
    flashMessage('Block rectangle: pick the Rectangle tool and draw the box on a chart, around the current price.', 'info', 'Guardrails')
  }
  const setChartAveraging = async (chart: ChartGuardrailKey, enabled: boolean, mode: AveragingMode) => {
    if (!trading) return
    try {
      const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/guardrails/averaging`, 'PUT', { right: chart, enabled, mode })
      setTrading(result.snapshot)
    } catch (error) { reportTradingError(error) }
  }
  const armChartBarLock = async (chart: ChartGuardrailKey, want: BarLockWant, intervalMin: number) => {
    if (!trading) return
    try {
      const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/guardrails/bar-lock`, 'PUT', { right: chart, want, interval_secs: intervalMin * 60 })
      setTrading(result.snapshot)
      flashMessage(`Bar lock on: new ${chart === 'UL' ? '' : `${chart} `}entries are refused until a ${want} ${intervalMin}-min bar closes${chart === 'UL' ? ' on the underlying' : ''}.`, 'warning', 'Guardrails')
    } catch (error) { reportTradingError(error) }
  }
  const clearBlockRect = async () => {
    if (!trading) return
    try {
      const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/guardrails/block-rect`, 'DELETE')
      setTrading(result.snapshot)
    } catch (error) { reportTradingError(error) }
  }
  const flattenTrading = async () => {
    if (!trading) return
    if (trading.settings.desktop_confirm_flatten && !window.confirm('Flatten all open positions now?')) return
    const result = await desktopTradingRequest<{ snapshot: DesktopTradingSnapshot }>(`${trading.session.session_id}/flatten`, 'POST', {})
    setTrading(result.snapshot)
  }
  // Saves the label, then any behavior answers; rejects so the popup can stay open with the error and retry.
  const saveTradeLabel = async (roundTrip: DesktopRoundTrip, fields: Partial<DesktopTradeLabel>, behaviors: Record<string, boolean> = {}) => {
    if (!trading) return
    const sessionId = trading.session.session_id
    const existing = tradeLabelState?.labels.find(label => label.round_trip_index === roundTrip.index)
    const result = await desktopTradingRequest<DesktopTradeLabelState>(`${sessionId}/trade-labels`, 'POST', {
      round_trip_index: roundTrip.index,
      expected_category: fields.expected_category ?? existing?.expected_category ?? '',
      expected_strategy: fields.expected_strategy ?? existing?.expected_strategy ?? '',
      actual_category: fields.actual_category ?? existing?.actual_category ?? '',
      actual_strategy: fields.actual_strategy ?? existing?.actual_strategy ?? '',
      entry_tag: fields.entry_tag ?? existing?.entry_tag ?? 'AS_PER_PATTERN',
      exit_tag: fields.exit_tag ?? existing?.exit_tag ?? 'AS_PER_PATTERN',
    })
    setTradeLabelState(result)
    clearTradingError()
    if (Object.keys(behaviors).length) await behaviorApi.saveBehaviorMarks(sessionId, roundTrip.index, behaviors)
    setTradingNotice(`Saved ${roundTrip.exit_trades.length ? 'actual' : 'expected'} strategy for round trip ${roundTrip.index + 1}.`)
  }
  const cancelDesktopStrategy = async (strategyId: string) => {
    const sessionId=tradingStateRef.current?.session.session_id
    if (!sessionId) throw new Error('No active trading session')
    await desktopTradingRequest(`${sessionId}/strategies/${strategyId}/cancel`, 'POST')
    // Cancellation is confirmed; don't leave a stale line if the refresh fails.
    setTrading(snapshot=>snapshot?.session.session_id===sessionId ? {...snapshot,strategies:snapshot.strategies.filter(strategy=>strategy.strategy_id!==strategyId)} : snapshot)
    try {
      const snapshot=await desktopTradingRequest<DesktopTradingSnapshot>(`${sessionId}/snapshot`, 'GET')
      if(tradingStateRef.current?.session.session_id===sessionId)setTrading(snapshot)
    } catch(error) { reportTradingError(`Strategy cancelled; trading state refresh failed: ${String(error)}`) }
  }
  const updateDesktopStrategyPrice = (strategyId: string, value: number) => {
    if (!trading) return
    if (!Number.isFinite(value) || value <= 0) return
    void desktopTradingRequest(`${trading.session.session_id}/strategies/${strategyId}/price`, 'PATCH', { session_id: trading.session.session_id, price: value })
      .then(() => desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'))
      .then(setTrading)
      .catch(reportTradingError)
  }
  const updateDesktopTargetProfitPct = async (strategyId: string, percentage: number) => {
    if (!trading) throw new Error('No active trading session')
    if (!Number.isFinite(percentage) || percentage <= 0) throw new Error('Enter a percentage greater than zero')
    await desktopTradingRequest(`${trading.session.session_id}/strategies/${strategyId}/target-profit`, 'PATCH', {
      session_id: trading.session.session_id,
      target_profit_value: percentage,
      target_profit_is_pct: true,
    })
    setTrading(await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'))
  }
  const requestDesktopStrategyPrice = (strategyId: string, currentPrice: number) => {
    const value = Number(window.prompt('New strategy price', String(currentPrice)))
    if (Number.isFinite(value) && value > 0) updateDesktopStrategyPrice(strategyId, value)
  }
  const saveDesktopTradingSettings = async (settings: Record<string, unknown>) => {
    const result = await desktopTradingRequest<Record<string, unknown>>('settings/current', 'PUT', { settings })
    setSharedPreferences(result)
    if (trading) {
      try { setTrading(await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET')) }
      catch (error) { reportTradingError(`Settings saved; session refresh failed: ${String(error)}`) }
    }
    return result
  }
  const resetWallet = async () => {
    if (walletSessionActive || historicalStarting || walletBusy || walletLocked) return
    const amount = Number(walletAmount)
    if (!Number.isFinite(amount) || amount <= 0) { reportTradingError('Wallet reset amount must be a positive number'); return }
    const requestId = ++walletRequestRef.current
    setWalletBusy(true)
    try {
      const date = isLiveTradingMode(mode) ? paperMarketDate() : runDate
      const result = await desktopTradingRequest<{ balance: number }>(`wallet/reset?date=${encodeURIComponent(date)}&desktop_mode=${encodeURIComponent(mode.toLowerCase())}`, 'POST', { amount })
      if (requestId !== walletRequestRef.current) return
      setPreStartWallet(result.balance)
      setTrading(current => current?.session.state === 'ended' && current.session.date === date ? { ...current, wallet_balance: result.balance } : current)
      clearTradingError()
      setWalletOpen(false)
    } finally {
      if (requestId === walletRequestRef.current) setWalletBusy(false)
    }
  }
  const primaryId = primaryLinkedScreen(activeScreen, screens)
  const companion = primaryId !== activeScreenId
  // Candle-close sound alert (Replay on the replay clock; Paper/Real on the wall clock). Not Stepwise/Browse,
  // and only from the primary linked screen so linked screens do not beep twice.
  const candleAlertConfig = useMemo(() => ({
    enabled: Boolean(sharedPreferences.candle_alert_enabled),
    intervalMin: Number(sharedPreferences.candle_alert_interval_min ?? 3),
    secondsBefore: Number(sharedPreferences.candle_alert_seconds_before ?? 15),
  }), [sharedPreferences.candle_alert_enabled, sharedPreferences.candle_alert_interval_min, sharedPreferences.candle_alert_seconds_before])
  const candleAlertClock = useMemo<CandleAlertClock>(() => {
    if (companion) return { kind: 'off' }
    if (mode === 'Replay') return replay && replay.mode === 'replay' && replay.state !== 'stopped' ? { kind: 'market', time: replay.cursor } : { kind: 'off' }
    if (isLiveTradingMode(mode)) return trading && trading.session.state !== 'ended' && live ? { kind: 'wall' } : { kind: 'off' }
    return { kind: 'off' }
  }, [companion, mode, replay?.mode, replay?.state, replay?.cursor, trading?.session.state, Boolean(live)])
  useCandleAlert(candleAlertClock, candleAlertConfig, trading?.session.session_id ?? replay?.run_id ?? null)
  const createLinkedScreen = async () => {
    if (!trading || trading.session.state === 'ended') return
    await persistCurrentScreen()
    const id = crypto.randomUUID()
    const state: PersistedScreenState = { ...screenState(activeScreen), id,
      linked_group_id: trading.session.session_id, linked_primary_id: primaryId,
      session_id: trading.session.session_id, owned: false, run_id: undefined,
      live_stream_id: undefined, live_enabled: isLiveTradingMode(mode),
      tiles: activeScreen.tiles.map(tile => ({ ...tile, id: crypto.randomUUID() })) }
    const record = await desktopRecordRequest<DesktopScreenRecord>('screens', 'POST', {
      name: `${activeScreen.name} linked`, order: screens.length, state, mutation_id: crypto.randomUUID() })
    setScreens(current => [...current.map(screen => screen.id === activeScreenId ? {
      ...screen, saved: { ...screen.saved, linked_group_id: trading.session.session_id, linked_primary_id: primaryId }
    } : screen), normalizeScreen(record)])
    setActiveScreenId(id)
  }
  const closeReal = async (done: boolean) => {
    if (!trading || realActionPending) return
    const sid = trading.session.session_id
    setRealActionPending(true)
    try {
      const summary = await desktopTradingRequest<{ position_count: number; pending_order_count: number; restrictions_enabled?: boolean }>(`${sid}/close-summary`, 'GET')
      const message = `${done ? 'Finish Real trading for today' : 'Stop this Real session'}? ${summary.position_count} open position(s) will be closed and ${summary.pending_order_count} pending order(s) reconciled. Cancel to close them yourself.${done ? ' After confirmation, new Real entries are blocked for today across both brokers.' : ''}`
      if ((done || summary.restrictions_enabled !== false) && !window.confirm(summary.restrictions_enabled === false ? "Stop Real trading for today? New entries will be locked for today; broker positions and orders stay unchanged." : message)) return
      const response = await desktopTradingRequest<RealTradingDayStatus>(`${sid}/${done ? 'done-for-day' : 'stop'}`, 'POST')
      if (done) setRealDay(previous => mergeRealTradingDayStatus(previous, response))
      if (summary.restrictions_enabled === false) {
        setRealClosing(false)
        setTrading(current => current?.session.session_id === sid ? { ...current, session: { ...current.session, state: 'ended' } } : current)
        setTradingNotice('Real session stopped. Broker positions, orders and history are preserved.')
        return
      }
      setRealClosing(true)
      setTradingNotice('Closing Real positions; waiting for broker confirmation. Refresh to inspect progress.')
    } catch (error) { reportTradingError(error) }
    finally { setRealActionPending(false) }
  }
  const refreshBroker = async () => {
    if (!trading || realActionPending) return
    setRealActionPending(true)
    try {
      const snapshot=await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/broker-refresh`, 'POST')
      setTrading(current=>current?.session.session_id===snapshot.session.session_id?snapshot:current)
    }
    catch (error) { reportTradingError(error) }
    finally { setRealActionPending(false) }
  }
  useEffect(() => {
    if (connection !== 'connected') { setRealEnabled(false); setRealBroker(null); setRealDay(null); return }
    let cancelled = false
    void settingsAccountRequest<{ real_trading_enabled: boolean }>('profile', 'GET').then(async profile => {
      if (cancelled) return
      setRealEnabled(profile.real_trading_enabled)
      if (profile.real_trading_enabled) {
        const status = await settingsAccountRequest<{ broker: string; authenticated: boolean; active_session_id?: string | null; restrictions_enabled?: boolean }>('broker/status', 'GET')
        if (!cancelled) setRealBroker(status)
        const day = await desktopTradingRequest<RealTradingDayStatus>('real-day-status', 'GET')
        if (!cancelled) setRealDay(previous => mergeRealTradingDayStatus(previous, day))
      }
    }).catch(() => { if (!cancelled) { setRealEnabled(false); setRealBroker(null) } })
    return () => { cancelled = true }
  }, [connection, serverUrl, browserToken, sharedPreferences.real_execution_broker])
  useEffect(() => {
    if(connection!=='connected' || realDay?.state!=='closing')return;
    let cancelled=false;
    const refresh=()=>void desktopTradingRequest<RealTradingDayStatus>('real-day-status','GET').then(value=>{
      if(!cancelled)setRealDay(previous=>mergeRealTradingDayStatus(previous,value));
    }).catch(()=>{});
    refresh();const timer=setInterval(refresh,5000);
    return()=>{cancelled=true;clearInterval(timer);};
  },[connection,realDay?.state,realDay?.date,serverUrl,browserToken]);
  useEffect(() => { if (trading?.session.state === 'ended') setRealClosing(false); else if (typeof trading?.session.real_closing === 'boolean') setRealClosing(trading.session.real_closing) }, [trading?.session.state, trading?.session.real_closing])
  useEffect(() => { setSnapshotsActive(Boolean(sharedPreferences.auto_start_event_snapshots) && !companion) }, [trading?.session.session_id, companion, sharedPreferences.auto_start_event_snapshots])
  const ticketSizeOptions = () => tradeTicket?.orderType !== 'TARGET_PERCENT' && tradeTicket?.settings?.desktop_order_size_mode === 'quantity' ? ticketQuantityTiers(tradeTicket.settings).map(String) : ['l', 'm', 'h']
  const ticketSizeLabel = (key: string) => tradeTicket?.settings ? tradeTicket.orderType === 'TARGET_PERCENT' ? ticketSizingLabel({...tradeTicket.settings,desktop_order_size_mode:'risk_ratio'},key).replace('Risk','Target') : ticketSizingLabel(tradeTicket.settings,key) : ''
  const orderTypeLabel = (orderType: ChartOrderType) => orderType === 'TARGET_PERCENT' ? 'Target %' : orderType === 'MARKET' ? 'M' : orderType === 'LIMIT' ? 'L' : orderType === 'TARGET' ? 'T' : orderType === 'AUTO_STOP_LIMIT' ? 'ASL' : 'AS'
  const submitTicketWhenReady = (ticket: TradeTicket) => {
    if (!ticket.orderType || !ticket.sizeKey) {
      setTradeTicket(ticket)
      return
    }
    if (ticket.orderType === 'MARKET' || ticket.orderType === 'AUTO_STOP' || ticket.orderType === 'AUTO_STOP_LIMIT') {
      void placeTicketOrder(ticket).catch(reportTradingError)
    } else {
      setTradeTicket(null)
      setPricePickAction({ ticket, ...(ticket.orderType === 'TARGET_PERCENT' ? {label:'Click sizing target price (market entry)'} : {}) })
    }
  }
  const chooseTicketOrderType = (orderType: ChartOrderType) => {
    if (!tradeTicket) return
    if ((orderType === 'TARGET_PERCENT') !== (tradeTicket.orderType === 'TARGET_PERCENT')) {setTradeTicket({...tradeTicket,orderType,sizeKey:undefined});return}
    submitTicketWhenReady({ ...tradeTicket, orderType })
  }
  const chooseTicketSize = (key: TradeTicket['sizeKey']) => {
    if (!tradeTicket || !key) return
    submitTicketWhenReady({ ...tradeTicket, sizeKey: key })
  }
  const logoutDesktop = () => {
    if (live) stopNativeStream(`browse-live:${activeScreenId}:${live.stream_id}`)
    if (replay) stopNativeStream(`replay:${activeScreenId}:${replay.run_id}`)
    if (trading?.session.session_id) {
      stopNativeStream(`paper:${activeScreenId}:${trading.session.session_id}`)
      delete tradingStreamEventRef.current[`paper:${activeScreenId}:${trading.session.session_id}`]
      delete tradingSnapshotRequiredRef.current[`paper:${activeScreenId}:${trading.session.session_id}`]
    }
    if (hasNativeHost) void invoke('desktop_logout', { baseUrl: serverUrl })
    setBrowserToken('')
    setConnection('authentication_required')
  }
  const popOutScreen = async () => {
    if (!hasNativeHost) {
      setReplayError('Pop-out windows are available in the native desktop app.')
      return
    }
    let transferred = false
    try {
      const token = crypto.randomUUID()
      handoffRef.current = token
      setHandingOff(true)
      if (screenSaveTimerRef.current) window.clearTimeout(screenSaveTimerRef.current)
      await bounded(persistCurrentScreen(), SAVE_TIMEOUT_MS)
      if (handoffRef.current !== token) return
      await bounded(invoke('open_screen_window', { screenId: activeScreen.id, handoffToken: token }), 16000)
      transferred = true
    } catch (error) {
      const token = handoffRef.current
      if (token) void invoke('cancel_screen_handoff', { screenId: activeScreenId, handoffToken: token }).catch(() => {})
      setHandingOff(false)
      setReplayError(String(error))
    } finally { if (!transferred) { handoffRef.current = null; setHandingOff(false) } }
  }
  const cancelHandoff = async () => {
    const token = handoffRef.current
    handoffRef.current = null
    setHandingOff(false)
    if (token) await invoke('cancel_screen_handoff', { screenId: activeScreenId, handoffToken: token }).catch(reportTradingError)
  }
  if (handoffFailed && props.assignedId) return <main role="alert">{handoffError && <p>Unable to restore this screen: {handoffError}</p>}<button onClick={() => void invoke('focus_main_window')}>Main window</button></main>
  if (handingOff) return <main><nav>{screens.map(screen => <button key={screen.id} onClick={() => setActiveScreenId(screen.id)}>{screen.name}</button>)}</nav><p>Opening this screen in its own window…</p><button onClick={() => void cancelHandoff()}>Cancel pop-out</button></main>
  if (!props.loaded && connection !== 'authentication_required') return <main><p>Loading saved screens… {replayError}</p></main>
  if (props.loaded && !restoredReady && connection !== 'authentication_required') return <main><p>Restoring screen… {tradingError || replayError}</p></main>
  if (props.assignedId && connection === 'authentication_required') return <main><p>Sign in in the main window to reconnect this screen.</p><button onClick={() => void invoke('focus_main_window')}>Main window</button></main>
  if (connection === 'authentication_required') return <main className="login-page"><section className="login-card"><h1>Trade Matangi Charts</h1><p>Sign in to the chart-only desktop companion.</p><label>Server URL<input value={serverUrl} onChange={event => setServerUrl(event.target.value)} /></label>{pendingGoogleToken ? <><p className="login-help">Google sign-in succeeded. Choose an account name to finish creating your Trade Matangi account.</p><label>Account name<input value={googleAccountName} onChange={event => setGoogleAccountName(event.target.value)} placeholder="Your display name" /></label><button className="login-button" disabled={googleLoading || !googleAccountName.trim()} onClick={() => void googleLogin(pendingGoogleToken, googleAccountName.trim())}>{googleLoading ? 'Creating account…' : 'Continue'}</button><button onClick={() => { setPendingGoogleToken(null); setGoogleAccountName('') }}>Use email instead</button></> : <><button className="google-login-button" disabled={googleLoading || (!hasNativeHost && !googleReady)} onClick={beginGoogleLogin}><span className="google-mark">G</span>{googleLoading ? 'Signing in…' : hasNativeHost || googleReady ? 'Continue with Google' : 'Loading Google…'}</button><div className="login-divider"><span />or<span /></div><label>Email<input value={email} onChange={event => setEmail(event.target.value)} /></label><label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} /></label><button className="login-button" onClick={login}>Sign in</button></>}{loginError && <p className="login-error">{loginError}</p>}</section></main>
  // Closed trades only (never running/unrealized P&L): sum of completed round-trip P&Ls.
  const screenClosedTradePnl = (tradeLabelState?.completed ?? []).reduce((sum, rt) => sum + rt.pnl, 0)
  const guardRailSettingsRecord = (trading?.guardrails?.settings ?? {}) as Record<string, unknown>
  const screenSessionCapital = trading?.session.session_capital ?? 0
  const screenClosedPnlPct = screenSessionCapital > 0 ? (screenClosedTradePnl / screenSessionCapital) * 100 : 0
  const screenGuardRailAlertActive = Boolean(guardRailSettingsRecord.guardrail_ban_halfway_alert_enabled)
    && screenClosedPnlPct < 0
    && Math.abs(screenClosedPnlPct) >= 0.5 * Number(guardRailSettingsRecord.guardrail_ban_capital_pct ?? Infinity)
  const maxSizePositions: SizedPosition[] = !trading ? [] : trading.session.instrument_type !== 'options'
    ? [{ ...trading.positions.equity, isOption: false }]
    : (Object.keys(trading.positions_by_contract ?? {}).length ? Object.values(trading.positions_by_contract) : [trading.positions.CE, trading.positions.PE]).map(position => ({ ...position, isOption: true }))
  const screenMaxSizeAlert = Boolean(trading) && trading!.session.state !== 'ended' && maxSizeAlertActive({
    enabled: Boolean(guardRailSettingsRecord.guardrail_maxsize_enabled),
    alertEnabled: Boolean(guardRailSettingsRecord.guardrail_maxsize_alert_enabled),
    mode: String(guardRailSettingsRecord.guardrail_maxsize_mode ?? 'percentage'),
    pct: Number(guardRailSettingsRecord.guardrail_maxsize_pct ?? 20),
    value: Number(guardRailSettingsRecord.guardrail_maxsize_value ?? 0),
  }, maxSizePositions, screenSessionCapital, trading?.session.instrument_type)
  const screenHeaderAlert = headerAlertColor({ redAlert: screenGuardRailAlertActive || riskSwitch, banActive: Boolean(trading?.guardrails?.ban_active), maxSizeAlert: screenMaxSizeAlert })
  const screenHighTierDisabled = Boolean(guardRailSettingsRecord.guardrail_ban_enabled)
    && screenClosedPnlPct <= Number(guardRailSettingsRecord.high_tier_pnl_threshold_pct ?? -Infinity)
  return <main>
    <header className={screenHeaderAlert === 'red' ? 'guardrail-alert' : screenHeaderAlert === 'orange' ? 'guardrail-size-alert' : undefined}>{props.viewSelector}
      <button className="icon-button panel-toggle" title={toolPanelOpen ? 'Hide chart tools' : 'Show chart tools'} aria-label={toolPanelOpen ? 'Hide chart tools' : 'Show chart tools'} aria-pressed={toolPanelOpen} onClick={() => setToolPanelOpen(value => !value)}>{toolPanelOpen ? '◧' : '◨'}</button>
      <nav className="screen-tabs">{(props.assignedId ? [activeScreen] : screens).map(screen => <button key={screen.id} className={screen.id === activeScreenId ? 'active' : ''} onClick={() => { setActiveScreenId(screen.id); setMaximizedTileId(null) }}>{screen.name}{props.external.includes(screen.id) ? ' ↗' : ''}</button>)}{!props.assignedId && <button className="new-screen" onClick={addScreen}>＋</button>}</nav>
      {!props.assignedId && <span className="screen-actions"><button className="icon-button" title="Rename screen" aria-label="Rename screen" onClick={renameScreen}>✎</button><button className="icon-button" title="Duplicate screen" aria-label="Duplicate screen" onClick={duplicateScreen}>⧉</button><button className="icon-button" title="Pop out screen" aria-label="Pop out screen" onClick={() => void popOutScreen()}>⇱</button><button className="icon-button" title="Move screen left" aria-label="Move screen left" onClick={() => moveScreen(-1)}>‹</button><button className="icon-button" title="Move screen right" aria-label="Move screen right" onClick={() => moveScreen(1)}>›</button><button className="icon-button" title="Close screen" aria-label="Close screen" disabled={screens.length <= 1} onClick={() => void closeScreen().catch(reportTradingError)}>×</button></span>}
      {(['Browse', 'Paper', 'Replay', 'Stepwise'] as const).map(value => <button className={mode === value ? 'selected mode-button' : 'mode-button'} onClick={() => switchMode(value)} key={value} title={value === 'Paper' ? 'Live' : value} aria-label={value === 'Paper' ? 'Live' : value}><ToolbarIcon name={value} /></button>)}
      {feedNotice(live?.feed) && <small role="status" title={live?.feed?.reason ?? undefined}>{feedNotice(live?.feed)}</small>}
      {mode === 'Browse' && <span className="run-controls live-controls"><ToolbarActionButton icon={live ? 'Stop' : 'Play'} onClick={() => void (live ? stopLive() : startLive())}>{live ? 'Stop Live' : 'Start Live'}</ToolbarActionButton><button className="icon-button" title="Refresh live charts" aria-label="Refresh live charts" onClick={refreshLive} disabled={!live}><ToolbarIcon name="Refresh" /></button></span>}
      {mode === 'Paper' && !companion && <span className="run-controls"><label>Date <input type="date" value={paperMarketDate()} readOnly disabled /></label><label>Clock <input type="time" value={paperMarketTime().slice(0, 5)} readOnly disabled step="60" /></label>{!trading || (trading.session.state === 'ended' && trading.paper_status !== 'running') ? <ToolbarActionButton icon="Play" className="run-start" onClick={startRun} disabled={Boolean(historicalStarting || (trading && (trading.session.date !== paperMarketDate() || paperMarketTime() >= '15:09:00' || trading.paper_status === 'settled' || trading.cleanup_pending)))}>{historicalStarting ? 'Starting…' : trading?.paper_status === 'settled' || (trading && (trading.session.date !== paperMarketDate() || paperMarketTime() >= '15:09:00')) ? 'Closed' : trading?.paper_status === 'stopped' ? 'Resume' : 'Start'}</ToolbarActionButton> : <ToolbarActionButton icon={sharedTradingSession && !activeScreen.saved?.linked_group_id ? 'Detach' : 'Stop'} className="run-stop" onClick={() => void stopPaper()}>{sharedTradingSession && !activeScreen.saved?.linked_group_id ? 'Detach' : 'Stop'}</ToolbarActionButton>}{trading?.cleanup_pending && <small role="status">Paper cleanup pending; retrying automatically</small>}{trading?.settlement_pending && <small role="status">Close settlement pending an exact contract quote</small>}<button className="icon-button" title="Refresh live charts" aria-label="Refresh live charts" onClick={refreshLive} disabled={!live}><ToolbarIcon name="Refresh" /></button></span>}
      {(mode === 'Replay' || mode === 'Stepwise') && <span className="run-controls"><label>Date <input type="date" value={runDate} onChange={event => setRunDate(event.target.value)} disabled={Boolean(historicalStarting || (replay && replay.state !== 'stopped'))} /></label><label>Start <input type="time" value={runStartTime} onChange={event => setRunStartTime(event.target.value)} disabled={Boolean(historicalStarting || (replay && replay.state !== 'stopped'))} step="60" /></label>{mode === 'Replay' && <label>Speed <select value={replaySpeed} onChange={event => updateReplaySpeed(event.target.value)} disabled={historicalStarting}><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1">1×</option><option value="1.1">1.1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option></select></label>}{!replay || replay.state === 'stopped' ? <ToolbarActionButton icon="Play" className="run-start" onClick={startRun} disabled={historicalStarting}>{historicalStarting ? 'Starting…' : 'Start'}</ToolbarActionButton> : <>{mode === 'Replay' && <ToolbarActionButton icon={replay.state === 'paused' ? 'Play' : 'Pause'} className="run-pause" onClick={() => replayAction(replay.state === 'paused' ? 'resume' : 'pause')}>{replay.state === 'paused' ? 'Resume' : 'Pause'}</ToolbarActionButton>}{mode === 'Stepwise' && <ToolbarActionButton icon="Next" className="run-next" onClick={() => replayAction('next-bar')}>Next bar</ToolbarActionButton>}<ToolbarActionButton icon="Stop" className="run-stop" onClick={() => replayAction('stop')}>Stop</ToolbarActionButton><small>{replay.bar_index} · {new Date(replay.cursor * 1000).toISOString().slice(11, 19)}</small></>}</span>}
      {isTradingMode(mode) && !companion && <><span className={`trading-pill session-indicator ${sharedTradingSession ? 'good' : ''}`} title={sharedTradingSession ? 'Shared session' : 'This screen session'} aria-label={sharedTradingSession ? 'Shared session' : 'This screen session'}>{trading ? (sharedTradingSession ? '⇄' : '▣') : '◌'}</span><button className="trading-pill good wallet-button" title={mode === "Real" ? `Broker funds${trading?.broker_funds_updated_at ? " as of " + new Date(trading.broker_funds_updated_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }) : " — refresh for latest"}` : "Practice wallet"} onClick={() => { setWalletAmount(String(Math.round(trading?.wallet_balance ?? preStartWallet ?? 0))); if (!walletOpen) void loadPreStartWallet(isLiveTradingMode(mode) ? paperMarketDate() : runDate).catch(reportTradingError); setWalletOpen(value => !value) }} aria-label={`Wallet ${preStartWallet === null && !trading ? "—" : `₹${Math.round(trading?.wallet_balance ?? preStartWallet ?? 0).toLocaleString("en-IN")}`}`}><ToolbarIcon name="Wallet" /> {preStartWallet === null && !trading ? '—' : `₹${Math.round(trading?.wallet_balance ?? preStartWallet ?? 0).toLocaleString('en-IN')}`}</button>{trading && <>{(() => {
        const milestone = trading.settings.desktop_pnl_display_mode === 'milestones' ? pnlMilestone(trading.pnl.day, trading.session.session_capital, trading.settings.guardrail_ban_capital_pct ?? DEFAULT_MAX_LOSS_PCT, trading.settings.pnl_max_win_pct ?? DEFAULT_MAX_WIN_PCT) : null
        return <span className={`trading-pill ${milestone ? milestone.tone === 'win' ? 'good' : milestone.tone === 'loss' ? 'bad' : '' : trading.pnl.day >= 0 ? 'good' : 'bad'}`}>P&L {milestone ? milestone.text : trading.settings.desktop_pnl_display_mode === 'percent' ? `${trading.pnl.day_pct.toFixed(2)}%` : `₹${Math.round(trading.pnl.day).toLocaleString('en-IN')}`}</span>
      })()}<button className="flatten-button icon-button" title="Flatten" aria-label="Flatten" onClick={() => void flattenTrading().catch(reportTradingError)}><ToolbarIcon name="Flatten" /></button><button className="block-button icon-button" title="Block trading" aria-label="Block trading" disabled={blockPending || trading.guardrails?.ban_active} onClick={() => void blockTrading()}><ToolbarIcon name="Block" /></button><GuardrailMenu flags={trading.guardrails?.active ?? {}} onToggle={toggleGuardrail} blockRect={blockRect} blockRectArmed={blockRectArmed} onDrawBlockRect={drawBlockRect} onCancelBlockRect={disarmBlockRect} onClearBlockRect={clearBlockRect} /></>}</>}
      {isTradingMode(mode) && <button disabled={!trading || trading.session.state === 'ended'} onClick={() => setOrderWindowOpen(true)}>Order</button>}
      {isHistoricalTradingMode(mode) && trading && trading.session.state !== 'ended' && (!replay || replay.state === 'stopped') && <span className="run-controls"><ToolbarActionButton icon="Refresh" disabled={historicalStarting} onClick={() => void startRun()}>Recover charts</ToolbarActionButton><ToolbarActionButton icon={sharedTradingSession ? 'Detach' : 'Stop'} disabled={historicalStarting} onClick={() => { void (async () => { if (!sharedTradingSession) await desktopTradingRequest(`${trading.session.session_id}/stop`, 'POST'); setTrading(null); setSharedTradingSession(false); setOrderWindowOpen(false) })().catch(reportTradingError) }}>{sharedTradingSession ? 'Detach session' : 'Stop session'}</ToolbarActionButton></span>}
      {isHistoricalTradingMode(mode) && !companion && (() => {
        // Strategy Practice: the strategy in the toolbar while it runs (never the recorded side or marks), then a way to the review.
        const practice = trading?.session.practice ? { sessionId: trading.session.session_id, strategy: trading.session.practice.strategy, category: trading.session.practice.category } : lastPractice
        if (!practice) return null
        const finished = (!trading || trading.session.state === 'ended') && (!replay || replay.state === 'stopped')
        return <span className="run-controls" data-testid="practice-badge" title="A practice run: its trades are kept apart from your normal replays and Performance totals">
          <small>Practice: {patternName(practice.category, practice.strategy)}{mode === 'Stepwise' ? ' · Stepwise' : ''}</small>
          {finished && <ToolbarActionButton icon="Inspect" onClick={() => props.onReviewPractice(practice.sessionId)}>Review practice</ToolbarActionButton>}
        </span>
      })()}
      {realEnabled && <ToolbarActionButton icon="Real" className={mode === 'Real' ? 'selected mode-button' : 'mode-button'} onClick={() => switchMode('Real')}>Real</ToolbarActionButton>}
      {mode === 'Real' && !companion && <span className="run-controls">{(!trading || trading.session.state === 'ended') && <label>Capital % <input aria-label="Real Day capital allocation percent" type="number" min="0.01" max="100" step="0.01" style={{ width: 65 }} value={realAllocationPct} onChange={event => setRealAllocationPct(event.target.value)} /></label>}{realDay?.date === paperMarketDate() && realDay.state !== 'active' && <small>{realDay.state === 'done' ? 'Done for day 🔒' : 'Closing for day…'}</small>}<small>{realBroker?.broker ?? trading?.session.execution_broker ?? 'Broker'} · {realBroker?.authenticated ? 'Connected' : 'Authentication required'}</small>{!realBroker?.authenticated && <ToolbarActionButton icon="Refresh" onClick={() => { if(realBroker?.broker==='kotak'){setShowKotakLogin(true);return;} const context = contextRef.current; void settingsAccountRequest<{ broker: string; authenticated: boolean; active_session_id?: string | null; restrictions_enabled?: boolean }>('broker/status', 'GET').then(value => { if (context === contextRef.current) {setRealBroker(value);if(value.broker==='kotak'&&!value.authenticated)setShowKotakLogin(true)} }).catch(reportTradingError) }}>{realBroker?.broker==='kotak'?'Connect Kotak Neo':'Check broker'}</ToolbarActionButton>}
        {(!trading || trading.session.state === 'ended') && realBroker?.active_session_id && <ToolbarActionButton icon={trading?.session.session_id === realBroker.active_session_id ? 'Stop' : 'Inspect'} disabled={realActionPending} onClick={() => { if (trading?.session.session_id === realBroker.active_session_id) void closeReal(false); else void desktopTradingRequest<DesktopTradingSnapshot>(`${realBroker.active_session_id}/snapshot`, 'GET').then(setTrading).catch(reportTradingError) }}>{trading?.session.session_id === realBroker.active_session_id ? 'Close outstanding session' : 'Inspect outstanding session'}</ToolbarActionButton>}
        {!trading || trading.session.state === 'ended' ? <ToolbarActionButton icon="Play" disabled={historicalStarting || !realBroker?.authenticated || (!realBroker?.active_session_id && realDay?.date === paperMarketDate() && realDay.state !== 'active')} onClick={() => void startRun()}>{realBroker?.active_session_id && realBroker.restrictions_enabled !== false ? 'Recover Real' : 'Start Real'}</ToolbarActionButton> : <><ToolbarActionButton icon="Stop" disabled={realActionPending || realClosing} onClick={() => void closeReal(false)}>{realClosing ? 'Closing…' : 'Stop'}</ToolbarActionButton><ToolbarActionButton icon="Done" disabled={realActionPending || realClosing} onClick={() => void closeReal(true)}>Done for day</ToolbarActionButton><ToolbarActionButton icon="Refresh" disabled={realActionPending} onClick={() => void refreshBroker()}>Trade History Refresh</ToolbarActionButton></>}
      </span>}
      {companion && <span className="run-controls"><small>Linked · {mode} {trading?.session.execution_broker ?? ''}</small><ToolbarActionButton icon="Focus" onClick={() => {
        if (hasNativeHost) { void emit('desktop-focus-linked-primary', { screenId: primaryId }); void invoke(props.external.includes(primaryId) ? 'focus_screen_window' : 'focus_main_window', { screenId: primaryId }).catch(reportTradingError) }
        else setActiveScreenId(primaryId)
      }}>Focus primary</ToolbarActionButton></span>}
      {trading && trading.session.state !== 'ended' && <ToolbarActionButton icon="Link" onClick={() => void createLinkedScreen().catch(reportTradingError)}>Create linked screen</ToolbarActionButton>}
      {!companion && <ToolbarActionButton icon={recordingState === 'idle' ? 'Record' : 'Stop'} onClick={() => recordingState === 'idle' ? void startRecording(`TradeMatangi_${mode}_${paperMarketDate()}.webm`) : stopRecording()}>{recordingState === 'idle' ? 'Record screen' : 'Stop recording'}</ToolbarActionButton>}
      {!companion && (recordingState === 'recording' || recordingState === 'paused') && <ToolbarActionButton icon={recordingState === 'paused' ? 'Play' : 'Pause'} onClick={() => recordingState === 'paused' ? resumeRecording() : pauseRecording()}>{recordingState === 'paused' ? 'Resume recording' : 'Pause recording'}</ToolbarActionButton>}
      {!companion && trading && <ToolbarActionButton icon="Snapshot" aria-pressed={snapshotsActive} onClick={() => setSnapshotsActive(value => !value)}>Event snapshots {snapshotsActive ? 'on' : 'off'}</ToolbarActionButton>}
      {recordingError && <small role="alert">{recordingError}</small>}
      {recordingNotice && <small role="status">{recordingNotice}</small>}
      <label className="layout-control">Layout <select value={activeScreen.layout} onChange={event => setLayout(event.target.value as Layout)}><option value="1">1 chart</option><option value="2-side">2 side-by-side</option><option value="2-stacked">2 stacked</option><option value="3-wide-top">3 wide-top</option><option value="4-grid">4 grid</option><option value="4-one-three">4 panes — 1+3</option><option value="5-equal">5 panes — Equal</option><option value="5-wide-right">5 panes — Wide R</option></select></label>
      <button className="icon-button" title="Chart settings" aria-label="Chart settings" onClick={() => setShowSettings(true)}>⚙</button><span tabIndex={0} className={`connection connection-dot ${connection}`} aria-label={`Connection: ${connection}`} data-tooltip={`Backend: ${connection}${live?.feed ? ` · Feed: ${live.feed.connection} (${live.feed.actual_provider ?? live.feed.selected_provider})` : ''}`} title={`Backend: ${connection}`}>●</span><ToolbarActionButton icon="Logout" onClick={logoutDesktop}>Log out</ToolbarActionButton>
    </header>
    {!tradingError && tradingNotice && <p className="run-notice">{tradingNotice}</p>}
    {walletOpen && isTradingMode(mode) && <div className="wallet-popover">
      <strong>Wallet</strong>
      <span>Current {trading || preStartWallet !== null ? `₹${Math.round(trading?.wallet_balance ?? preStartWallet ?? 0).toLocaleString('en-IN')}` : '—'}</span>
      {mode === 'Real' || walletSessionActive || walletLocked ? <><small>{walletLocked ? walletReason ?? 'Wallet cannot be changed while a session is on.' : 'Wallet cannot be changed during an active run.'}</small><div><button onClick={() => setWalletOpen(false)}>Close</button></div></> : <><label>Reset to<input type="number" min="0" value={walletAmount} onChange={event => setWalletAmount(event.target.value)} disabled={historicalStarting || walletBusy} /></label><div><button onClick={() => void resetWallet().catch(reportTradingError)} disabled={historicalStarting || walletBusy}>Reset</button><button onClick={() => setWalletOpen(false)}>Close</button></div></>}
    </div>}
    {tradeTicket && <div className="trade-ticket trade-ticket-sizing" style={placeNearPoint(tradeTicket.anchor.x, tradeTicket.anchor.y, 280, 280)}>
      <header><strong>{tradeTicket.side} SL</strong><button onClick={() => { setTradeTicket(null); setPricePickAction(null) }}>x</button></header>
      <div className="ticket-row"><span>Stoploss</span><b>{tradeTicket.slPrice.toFixed(2)}</b></div>
      {tradeTicket.orderType !== 'TARGET_PERCENT' && <div className="ticket-sizing-modes" role="group" aria-label="Entry sizing mode">
        {TICKET_SIZING_CHOICES.map(([choice, label, title]) => <button key={choice} type="button" title={title} aria-label={title} aria-pressed={tradeTicket.settings.desktop_order_size_mode === choice} onClick={() => setTradeTicket(switchTicketSizing(tradeTicket, choice))}>{label}</button>)}
      </div>}
      {tradeTicket.settings && <div className="ticket-picker">
        <div className="ticket-buttons">{(['MARKET', 'LIMIT', 'TARGET', 'TARGET_PERCENT', 'AUTO_STOP', 'AUTO_STOP_LIMIT'] as const).map(orderType => <button key={orderType} title={orderType === 'AUTO_STOP_LIMIT' ? 'Auto Stop Order Limit' : orderType === 'AUTO_STOP' ? 'Auto Stop Order' : orderType} aria-label={orderType === 'AUTO_STOP_LIMIT' ? 'Auto Stop Order Limit' : orderTypeLabel(orderType)} className={tradeTicket.orderType === orderType ? 'active' : ''} onClick={() => chooseTicketOrderType(orderType)}>{orderTypeLabel(orderType)}</button>)}</div>
        {tradeTicket.orderType !== 'TARGET_PERCENT' && tradeTicket?.settings?.desktop_order_size_mode === 'quantity' && <label>{tradeTicket.tile.kind === 'option' ? 'Lots' : 'Shares'}<input aria-label="Entry quantity" type="number" min="1" step="1" defaultValue="1" onChange={event => setTradeTicket({ ...tradeTicket, sizeKey: event.target.value })} /><button onClick={() => chooseTicketSize(tradeTicket.sizeKey ?? '1')}>Use quantity</button></label>}
        <div className="ticket-buttons">{ticketSizeOptions().map(key => <button key={key} className={tradeTicket.sizeKey === key ? 'active' : ''} onClick={() => chooseTicketSize(key)}>{tradeTicket.settings.desktop_order_size_mode === 'quantity' ? ticketSizeLabel(key) : <span className="ticket-size-label">{ticketSizeLabel(key).split(' ').map((part, index) => <span key={index}>{part}</span>)}</span>}</button>)}</div>
      </div>}
      {tradeTicket.settings && <div className="ticket-hint">{tradeTicket.orderType === 'TARGET_PERCENT' ? 'Target % uses session starting capital and saved Risk percentage presets. Capital sizing lot and funding rules apply.' : tradeTicket?.settings?.desktop_order_size_mode === 'risk_ratio' ? `Risk % models stop-loss loss against session capital. At least one ${tradeTicket.tile.kind === 'option' ? 'lot' : 'share'} is placed if funded, even above that risk %. ` : tradeTicket?.settings?.desktop_order_size_mode === 'funds_ratio' ? tradeTicket.tile.kind === 'spot' ? 'Capital % sizes equity at 5× exposure: 12% supports 60% of session capital.' : 'Capital % sizes option premium against session capital.' : tradeTicket.tile.kind === 'option' ? 'Quantity is in complete option lots.' : 'Quantity is in whole shares.'}</div>}
      <div className="ticket-hint">{tradeTicket.orderType === 'TARGET_PERCENT' ? 'Click sizing target price. Market entry with this SL; no target exit is created.' : tradeTicket.orderType === 'MARKET' ? `Uses chart quote ${paneCurrentPrice(tradeTicket.tile).toFixed(2)}; proxy set by server` : (tradeTicket.orderType === 'AUTO_STOP' || tradeTicket.orderType === 'AUTO_STOP_LIMIT') ? 'At bar close, uses selected SL and saved sizing' : tradeTicket.orderType ? 'Pick price' : 'Type + size'}</div>
    </div>}
    {underlyingStrategyTicket && <div className="trade-ticket" style={placeNearPoint(underlyingStrategyTicket.anchor.x, underlyingStrategyTicket.anchor.y, 260, 150)}>
      <header><strong>{underlyingStrategyTicket.strategyType === 'UnderlyingTargetProfit' ? 'Underlying target' : 'Underlying SL'}</strong><button onClick={() => setUnderlyingStrategyTicket(null)}>x</button></header>
      <div className="ticket-row"><span>Underlying price</span><b>{underlyingStrategyTicket.price.toFixed(2)}</b></div>
      <div className="ticket-hint">Apply to the open option position:</div>
      <div className="ticket-buttons"><button onClick={() => { const picker = underlyingStrategyTicket; void startDesktopStrategy(picker.strategyType, 'CE', picker.price, undefined, undefined, picker.targetProfitSize).then(() => setUnderlyingStrategyTicket(null)).catch(reportTradingError) }}>CE</button><button onClick={() => { const picker = underlyingStrategyTicket; void startDesktopStrategy(picker.strategyType, 'PE', picker.price, undefined, undefined, picker.targetProfitSize).then(() => setUnderlyingStrategyTicket(null)).catch(reportTradingError) }}>PE</button></div>
    </div>}
    <section className={`workspace-shell ${toolPanelOpen ? '' : 'tools-collapsed'}`}>
      {toolPanelOpen && <WorkspaceToolPanel toolsCollapsed={toolsCollapsed} setToolsCollapsed={setToolsCollapsed} snapshot={trading} tiles={activeScreen.tiles} activeTileId={activeToolTile} setActiveTileId={setActiveToolTileId} activeTileLabel={(() => { const tile = activeScreen.tiles.find(item => item.id === activeToolTile) ?? activeScreen.tiles[0]; return tile?.kind === 'option' ? `${tile.symbol} ${tile.strike}${tile.right}` : tile?.symbol ?? 'Chart' })()} activePosition={isTradingMode(mode) ? positionForTile(activeScreen.tiles.find(item => item.id === activeToolTile) ?? activeScreen.tiles[0], trading) : null} sessionCapital={trading?.session.session_capital ?? 0} positionMarginRate={trading?.session.instrument_type === 'equity' && (activeScreen.tiles.find(item => item.id === activeToolTile) ?? activeScreen.tiles[0])?.kind !== 'option' ? 0.2 : 1} indicators={selectedIndicators} toggleIndicator={toggleIndicator} clearIndicators={clearIndicators} sendDrawing={sendDrawing} sendDrawingAction={sendDrawingAction} activeDrawingTool={activeDrawingTool} drawingMode={drawingMode} setDrawingMode={setDrawingMode} hideAmounts={trading?.settings.desktop_pnl_display_mode === 'milestones'} tradeHistoryCount={trading?.trades.length ?? 0} onOpenTradeHistory={() => setTradeHistoryOpen(true)} tradingActive={Boolean(trading) && !companion} ordersReadOnly={trading?.session.state === 'ended'} openOrders={trading?.open_orders ?? []} orderLotSize={trading?.option_lot_size ?? trading?.session.lot_size ?? 1} onSplitOrder={splitListedOrder} onUpdateOrder={updateListedOrder} onCancelOrder={cancelOrderLine} priceForOrder={order => { const tile = tileForOrder(order); return tile ? paneCurrentPrice(tile) : 0 }} onPickPrice={pickOrderEditPrice} onCancelPick={cancelDraftPick} labelState={isTradingMode(mode) ? tradeLabelState : null} labelMetadata={labelMetadata} labelMetadataStatus={labelMetadataStatus} labelMetadataError={labelMetadataError} onReloadLabelMetadata={() => void loadLabelMetadata()} onSaveTradeLabel={saveTradeLabel} behaviorApi={behaviorApi} strategies={isTradingMode(mode) ? trading?.strategies ?? [] : []} onCancelStrategy={id => { void cancelDesktopStrategy(id).catch(reportTradingError) }} onUpdateStrategySize={(id, size) => { if (!trading) return; void desktopTradingRequest(`${trading.session.session_id}/strategies/${id}/size`, 'PATCH', { session_id: trading.session.session_id, target_profit_size: size }).then(() => desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET')).then(setTrading).catch(reportTradingError) }} onUpdateStrategyPrice={requestDesktopStrategyPrice} />}
      <section className={`tile-grid tiles-${activeScreen.layout} ${maximizedTileId ? 'has-maximized' : ''}`}>{activeScreen.tiles.map((tile, tileIndex) => { const state = replay?.tile_states.find(item => item.tile_id === tile.id); const liveState = (mode === 'Browse' || isLiveTradingMode(mode)) ? live?.tiles.find(item => item.tile_id === tile.id) : undefined; const cacheKey = liveState?.instrument ? canonicalKey(liveState.instrument) : instrumentKeyForTile(tile, catalogue); return <TileErrorBoundary key={tile.id} label={tile.kind === 'option' ? `${tile.symbol} ${tile.expiry ?? ''} ${tile.strike ?? ''} ${tile.right ?? ''}`.trim() : tile.symbol} onError={(error, componentStack) => recordRendererDiagnostic('tile_render_failed', { tile_id: tile.id, symbol: tile.symbol, error: String(error), stack: error instanceof Error ? error.stack?.slice(0, 4000) : undefined, component_stack: componentStack?.slice(0, 4000) })}><DesktopTile historyTools={sharedPreferences.history_tools_on_trading_charts} authToken={browserToken} onUnauthorized={() => setConnection('authentication_required')} minuteHistory={mode === 'Browse'} refreshVersion={chartRefreshVersion} contextDays={Number(sharedPreferences.historical_days ?? 2)} config={tile} catalogue={catalogue} connection={connection} api={api} settings={chartSettings} serverUrl={serverUrl} drawingRequest={drawingRequest} onDrawingError={reportDrawingError} replayCursor={replay?.cursor} replayRunId={replay?.run_id} replayCandle={state?.interval_minutes === Number(tile.interval) ? state.candle : undefined} replayAttached={Boolean(state && state.interval_minutes === Number(tile.interval))} liveTile={liveState} liveTicks={liveTickCache[cacheKey] ?? noLiveTicks} onLiveTick={onLiveTick} maximized={maximizedTileId === tile.id} active={props.workspaceVisible && activeToolTile === tile.id} indicators={tileIndicators[tile.id] ?? noIndicators} drawingCommand={drawingCommand} drawingAction={drawingAction} drawingMode={drawingMode} onDrawingComplete={onDrawingComplete} onActivate={() => setActiveToolTileId(tile.id)} onConfigure={() => setPickerTileId(tile.id)} onMaximize={() => setMaximizedTileId(current => current === tile.id ? null : tile.id)} headerEnd={isTradingMode(mode) && trading && (trading.session.state === 'running' || trading.session.state === 'paused') ? <ChartGuardrailMenu chart={chartGuardrailKey(tile.kind === 'option' ? tile.right : null)} optionsSession={trading.session.instrument_type === 'options'} state={trading.guardrails?.chart_guardrails ?? {}} onSetAveraging={(enabled, averagingMode) => setChartAveraging(chartGuardrailKey(tile.kind === 'option' ? tile.right : null), enabled, averagingMode)} onArmBarLock={(want, intervalMin) => armChartBarLock(chartGuardrailKey(tile.kind === 'option' ? tile.right : null), want, intervalMin)} /> : undefined} onIntervalChange={interval => saveTile({ ...tile, interval })} tradingSnapshot={isTradingMode(mode) ? trading : null} pricePickAction={pricePickAction?.draft ? pricePickAction.draft.tileId === tile.id ? pricePickAction : null : activeToolTile === tile.id ? pricePickAction : null} onPricePick={price => void completePricePick(price).catch(error => { setTradingNotice(''); reportTradingError(error) })} onOrderDrag={updateOrderLine} onStrategyDrag={updateDesktopStrategyPrice} onOrderCancel={cancelOrderLine} onOrderConvertRequest={requestOrderConvert} onOrderQuantityUpdate={updateOrderQuantity} onChartOrderAction={(tileForAction, action, price, anchor) => void placeChartOrder(tileForAction, action, price, anchor).catch(error => { setTradingNotice(''); reportTradingError(error) })} onStrategyTargetProfitPct={updateDesktopTargetProfitPct} onStrategyCancel={!companion ? cancelDesktopStrategy : undefined} swapTargets={swapTargetsForLayout(activeScreen.layout, tileIndex).map(target => ({ dir: target.dir, label: target.label, onClick: () => swapTiles(tileIndex, target.target) }))} /></TileErrorBoundary>})}</section>
    </section>
    {tradeHistoryOpen && <TradeHistoryModal trades={trading?.trades ?? []} roundTrips={[...(tradeLabelState?.open ?? []), ...(tradeLabelState?.completed ?? [])]} labels={tradeLabelState?.labels ?? []} sessionCapital={trading?.session.session_capital ?? 0} hidePnl={trading?.settings.desktop_pnl_display_mode === 'milestones'} onClose={() => setTradeHistoryOpen(false)} onRefresh={trading?.session.session_id ? async () => {
      const sessionId = trading.session.session_id
      try {
        const state = await desktopTradingRequest<DesktopTradeLabelState>(`${sessionId}/trade-labels`, 'GET')
        setTradeLabelState(state)
      } catch (error) { reportTradingError(error) }
    } : undefined} />}
    {guardrailPopup?.type === 'BAN' && <div className="guardrail-ban-notice"><section className="instrument-modal" role="alertdialog" aria-modal={false} aria-label="Guardrail active"><header><strong>Trading Suspended</strong></header><p>{guardrailPopup.reason}</p><p>Trading is suspended for this session. Start a new session to resume trading.</p></section></div>}
    {trading && trading.session.state !== 'ended' && <FloatingOrderWindow key={`${serverUrl}:${trading.session.session_id}`} visible={orderWindowOpen && props.workspaceVisible && (Boolean(props.assignedId) || props.selectedId === activeScreenId)} tiles={activeScreen.tiles} activeTileId={activeToolTile} snapshot={trading} priceForTile={paneCurrentPrice} onSubmit={submitFloatingOrder} onReconcile={async () => { const snapshot = await desktopTradingRequest<DesktopTradingSnapshot>(`${trading.session.session_id}/snapshot`, 'GET'); setTrading(snapshot); return snapshot }} onClose={() => { cancelDraftPick(); setOrderWindowOpen(false) }} onPickPrice={requestDraftPrice} onCancelPick={cancelDraftPick} highTierDisabled={screenHighTierDisabled} />}
    {showKotakLogin && <KotakLoginDialog request={settingsAccountRequest} onCancel={()=>setShowKotakLogin(false)} onConnected={()=>{setShowKotakLogin(false);const context=contextRef.current;void settingsAccountRequest<{broker:string;authenticated:boolean;active_session_id?:string|null;restrictions_enabled?:boolean}>('broker/status','GET').then(value=>{if(context===contextRef.current)setRealBroker(value)}).catch(reportTradingError)}}/>}
    {pickerTile && <InstrumentPicker initial={pickerTile} lockedTradingDate={isTradingMode(mode) ? (trading && trading.session.state !== 'ended' ? trading.session.date : isLiveTradingMode(mode) ? paperMarketDate() : runDate) : undefined} referenceTime={isLiveTradingMode(mode) ? paperMarketTime() : trading?.session.state !== 'ended' && trading?.current_time ? new Date(trading.current_time * 1000).toISOString().slice(11, 19) : `${runStartTime}:00`} sessionId={trading?.session.state !== 'ended' ? trading?.session.session_id : undefined} mode={mode} prepare={prepareDesktopSession} catalogue={catalogue} api={api} onSave={saveTile} onClose={() => setPickerTileId(null)} />}{showSettings && <DesktopSettingsModal behaviorApi={behaviorApi} settings={chartSettings} accountRequest={settingsAccountRequest} walletResetContext={settingsWalletContext(mode, runDate, paperMarketDate()).label} walletResetDisabled={mode === 'Real' || Boolean(trading && trading.session.state !== 'ended') || historicalStarting || walletLocked} resetWallet={async amount => { const context = settingsWalletContext(mode, runDate, paperMarketDate()); const result = await desktopTradingRequest<{ balance: number }>(`wallet/reset?date=${encodeURIComponent(context.date)}&desktop_mode=${encodeURIComponent(context.desktopMode)}`, 'POST', { amount }); setPreStartWallet(result.balance) }} loadSettings={async () => { const value = await desktopTradingRequest<Record<string, unknown>>('settings/current', 'GET'); setSharedPreferences(value); return value }} loadChartSettings={async () => { const result = await desktopRecordRequest('chart-settings', 'GET') as { settings: Partial<ChartSettings> }; return { ...defaultChartSettings, ...result.settings } }} saveGuardrails={values => desktopTradingRequest<Record<string, unknown>>('guardrails/settings', 'PUT', values)} onSave={saveChartSettings} onSaveTradingSettings={saveDesktopTradingSettings} onClose={() => { setShowSettings(false); if (realEnabled) { const context = contextRef.current; void settingsAccountRequest<{ broker: string; authenticated: boolean; active_session_id?: string | null; restrictions_enabled?: boolean }>('broker/status', 'GET').then(value => { if (context === contextRef.current) setRealBroker(value) }).catch(reportTradingError) } }} />}
  </main>
}
