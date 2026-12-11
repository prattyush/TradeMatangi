import { rendererAccountKey, rendererPreferenceVersion, publishRenderer } from './websiteChartPreferences'
import type { TargetSize } from '../../../shared/charts/targetSize'
import { publishAnalysisRenderer } from './analysisRendererPreference'
import { publishAnalysisLabelView } from './analysisLabelViewPreference'
import { publishAnalysisPnlMode } from './analysisPnlModePreference'
import { isBrokerSnapshot } from '../brokerSnapshot'
import { requestFetch as fetch } from './requestFetch'
import { flashError, flashMessage, getNotificationContext, getNotificationScope } from './notifications'
import type { PositionSnapshot } from './positionAccounting'
import { measureRequest } from './performanceDiagnostics'
import { legacyBrowserSettings, cacheSharedSettings } from './sharedSettings'
import { BACKEND_URL, AI_HELPER_URL } from '../config'
import { createDeepDiveClient } from '../../../shared/deepdive/client'
import type { Catalogue } from '../../../shared/admin/ScriptsCatalogue'
import type { HolidayList } from '../../../shared/admin/holidayModel'
import { createTradedClient } from '../../../shared/traded/client'
import { createPracticeClient } from '../../../shared/practice/client'
import type { StatsAllEntry } from '../../../shared/deepdive/types'

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) { super(message); this.name = 'ApiError' }
}

/** Behavior endpoints report validation problems in `detail`; surface that text, not just the status. */
async function behaviorRequest<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
  const res = await fetch(`${BACKEND_URL}/api/behavior/${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ..._authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' ? detail : `Behavior request failed: ${res.status}`)
  }
  return res.json()
}

/** Deep Dive (Phase 26): same `deep-dive/...` paths as the desktop transport; validation text is in `detail`. */
async function deepDiveRequest<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<T> {
  const res = await fetch(`${BACKEND_URL}/api/${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ..._authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' ? detail : `Deep dive request failed: ${res.status}`)
  }
  return res.json()
}

/** The Deep Dive client for the website and webapp. */
export const deepDiveApi = createDeepDiveClient(deepDiveRequest)
/** The user's labelled trades as pattern material (Phase 26, S10): the same `pattern/traded...` paths as the desktop. */
export const tradedApi = createTradedClient(deepDiveRequest)
/** Strategy Practice (Phase 26, S15): the same `deep-dive/practice/...` paths as the desktop. */
export const practiceApi = createPracticeClient(deepDiveRequest)

/** Saved YouTube links of one of the user's own sessions. A 404 (not the owner, or no links yet) is thrown with "404" in the message. */
export async function getVideoLinks(sessionId: string): Promise<import('../../../shared/analysis/videoLinks').SavedLink[]> {
  const res = await fetch(`${BACKEND_URL}/api/video-links?session_id=${encodeURIComponent(sessionId)}`, { headers: _authHeaders() })
  if (!res.ok) throw new Error(`Saved videos request failed: ${res.status}`)
  return (await res.json()).links
}

/** Saves (or updates) one video under a session of the user. Only the video id is sent; the server builds the address. */
export async function saveVideoLink(link: { sessionId: string; videoId: string; title: string; privacy: 'private' | 'unlisted' | 'public'; chapters: string }): Promise<import('../../../shared/analysis/videoLinks').SavedLink> {
  const res = await fetch(`${BACKEND_URL}/api/video-links`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
    body: JSON.stringify({ session_id: link.sessionId, video_id: link.videoId, title: link.title, privacy: link.privacy, chapters: link.chapters }),
  })
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' ? detail : `Saving the video link failed: ${res.status}`)
  }
  return res.json()
}

/** Removes the saved link only; the video on YouTube is untouched. */
export async function removeVideoLink(sessionId: string, videoId: string): Promise<void> {
  const res = await fetch(`${BACKEND_URL}/api/video-links?session_id=${encodeURIComponent(sessionId)}&video_id=${encodeURIComponent(videoId)}`, { method: 'DELETE', headers: _authHeaders() })
  if (!res.ok) throw new Error(`Removing the video link failed: ${res.status}`)
}

const whatIfFailure = async (res: Response, fallback: string): Promise<Error> => {
  const detail = (await res.json().catch(() => null))?.detail
  return new Error(typeof detail === 'string' ? detail : `${fallback}: ${res.status}`)
}

/** Saved what-ifs of one of the user's own days. */
export async function getWhatIfScenarios(sessionId: string): Promise<import('../../../shared/analysis/whatif/scenarios').WhatIfScenario[]> {
  const res = await fetch(`${BACKEND_URL}/api/whatif?session_id=${encodeURIComponent(sessionId)}`, { headers: _authHeaders() })
  if (!res.ok) throw await whatIfFailure(res, 'Saved what-ifs request failed')
  return (await res.json()).scenarios
}

/** The user's saved what-ifs over a date range (summaries only), for Compare days. */
export async function getWhatIfRange(start?: string, end?: string): Promise<import('../../../shared/analysis/whatif/scenarios').WhatIfScenario[]> {
  const query = [start ? `start=${encodeURIComponent(start)}` : '', end ? `end=${encodeURIComponent(end)}` : ''].filter(Boolean).join('&')
  const res = await fetch(`${BACKEND_URL}/api/whatif/range${query ? `?${query}` : ''}`, { headers: _authHeaders() })
  if (!res.ok) throw await whatIfFailure(res, 'Saved what-ifs request failed')
  return (await res.json()).scenarios
}

/** Saves a what-if for a day (replacing the one with the same name). It changes nothing about the trades. */
export async function saveWhatIfScenario(scenario: { sessionId: string; name: string; edits: import('../../../shared/analysis/whatif/scenarios').WhatIfEdit[]; summary: import('../../../shared/analysis/whatif/scenarios').WhatIfSummary }): Promise<import('../../../shared/analysis/whatif/scenarios').WhatIfScenario> {
  const res = await fetch(`${BACKEND_URL}/api/whatif`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
    body: JSON.stringify({ session_id: scenario.sessionId, name: scenario.name, edits: scenario.edits, summary: scenario.summary }),
  })
  if (!res.ok) throw await whatIfFailure(res, 'Saving the what-if failed')
  return res.json()
}

export async function removeWhatIfScenario(sessionId: string, scenarioId: string): Promise<void> {
  const res = await fetch(`${BACKEND_URL}/api/whatif?session_id=${encodeURIComponent(sessionId)}&scenario_id=${encodeURIComponent(scenarioId)}`, { method: 'DELETE', headers: _authHeaders() })
  if (!res.ok) throw await whatIfFailure(res, 'Removing the what-if failed')
}

export function _authHeaders(): Record<string, string> {
  try {
    const stored = localStorage.getItem('auth_user')
    if (stored) {
      const { userId } = JSON.parse(stored)
      if (userId) return { 'X-User-Id': userId }
    }
  } catch {}
  return {}
}

export interface OHLCCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
  /** Traded quantity in the bar; absent when the instrument has none (indices) or the file predates volume. */
  volume?: number
}

export interface ChartStructureItem {
  chart_structure_id: string
  symbol: string
  date: string
  opening_type: string
  midday_type: string
  closing_type: string
  is_predefined: boolean
  user_id: string
  created_at: string
  updated_at: string
  can_delete: boolean
}

export interface FineDefinition {
  definition_id: string
  name: string
  sub_types: string[]
  is_predefined: boolean
  user_id: string
  can_delete: boolean
  created_at: string
  updated_at: string
}

export interface FlowStep {
  definition_id: string
  name: string
  type?: string
  direction?: string
  transition_bar_time?: number
}

export interface FineFlow {
  flow_id: string
  symbol: string
  date: string
  steps: FlowStep[]
  instrument_type: string
  right?: string | null
  interval_minutes: number
  user_id: string
  can_delete: boolean
  created_at: string
  updated_at: string
}

export interface FineSearchResult {
  flow: FineFlow
  match_start_index: number
}

export interface TickEvent {
  interval_seconds?: number
  type: 'tick'
  session_id?: string
  time: number
  open: number
  high: number
  low: number
  close: number
  /** Quantity traded in this one-second tick (replay/stepwise history); absent for live ticks. */
  volume?: number
  right?: string   // "CE" or "PE" for options dual-stream; undefined for equity
}

export interface BarCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface SymbolInfo {
  symbol: string
  display_name: string
  nse_symbol?: string
  chart_type?: string
  option_eligible?: boolean
  strike_interval?: number
}

export interface ConversionResult { order_id: string; state: string; message?: string | null }
export interface Order {
  broker_order_id?: string | null
  kotak_order_id?: string | null
  split_operation?: { operation_id: string; state: string; message?: string } | null
  broker_conversion?: { operation_id?: string; updated_at?: number; state: string; requested_type?: string; message?: string | null } | null
  order_id: string
  session_id: string
  user_id: string
  symbol: string
  side: 'BUY' | 'SELL'
  order_type: 'TARGET' | 'LIMIT' | 'STOPLOSS'
  quantity: number
  trigger_price: number
  limit_price: number
  status: 'PENDING' | 'FILLED' | 'CANCELLED'
  created_at: number
  filled_at: number | null
  filled_price: number | null
  is_stoploss: boolean
  right?: string         // "CE" or "PE" for options orders
  strike?: number | null // options strike; null for equity or old orders (backward-compat)
  entry_sl_price?: number | null  // auto-stoploss price set at entry time
  group_id?: string | null        // links entry order with auto-SL order
  expiry?: string | null
  broker_filled_quantity?: number
}

export interface HistoricalDataResponse {
  as_of_time?: string
  symbol: string
  dates: string[]
  candles: OHLCCandle[]
}

export interface SimulationStartRequest {
  symbol?: string
  date?: string
  start_time?: string
  speed?: number
  instrument_type?: 'equity' | 'options'
  strike?: number
  expiry?: string   // YYYY-MM-DD
  // right is omitted for dual-stream options (backend streams both CE and PE)
  strike_ce?: number  // CE streaming strike (OTM direction: ATM + offset)
  strike_pe?: number  // PE streaming strike (OTM direction: ATM - offset)
  brokerage_per_order?: number  // flat brokerage per order (default 1)
  strategy_interval_secs?: number  // candle interval for all strategies (180=3min, 300=5min)
  session_type?: 'sim' | 'paper' | 'real' | 'stepwise'
  execution_broker?: 'kotak' | 'kite'
  allocation_pct?: number
  stepwise?: boolean
  override?: boolean
  group_id?: string
  session_alias?: string
  /** Strategy Practice (replay only): practise this Deep Dive strategy on the request's symbol and date. */
  practice?: { category: string; strategy: string; start_offset_min: number }
}

export interface UserSettingsResponse {
  website_chart_renderer?: "lightweight" | "kline"
  website_analysis_chart_renderer?: "lightweight" | "kline"
  analysis_label_view?: "one_by_one" | "all"
  real_execution_broker?: "kotak" | "kite"
  brokerage_per_order?: number
  strategy_interval_secs?: 120 | 180 | 300
  autostop_trigger_type?: 'bar' | 'deviation'
  autostop_deviation_pct?: number
  breakeven_mode?: 'shift_sl' | 'limit_order'
  target_profit_buffer_ticks?: number
  aggr_sl_only_in_profit?: boolean
  auto_start_event_snapshots?: boolean
  auto_start_recording?: boolean
  trade_labeling_mode_by_type?: Record<'stepwise' | 'sim' | 'paper' | 'real', 'off' | 'popup' | 'button'>
  trading_roc_ratio_mode?: 'normalized' | 'raw'
  history_tools_on_trading_charts?: 'off' | 'sim' | 'all'
  historical_days: number
  target_deviation_pct?: number
  target_deviation_configured?: boolean
  stoploss_limit_gap_pct?: number
  desktop_order_size_mode?: 'quantity' | 'funds_ratio' | 'risk_ratio'
  desktop_pnl_display_mode?: 'currency' | 'percent' | 'milestones'
  pnl_max_win_pct?: number
  show_bar_pnl_label?: boolean
  pnl_target_levels?: string
  candle_alert_enabled?: boolean
  next_expiry_on_expiry_day?: boolean
  candle_alert_interval_min?: number
  candle_alert_seconds_before?: number
  funds_ratio_l_pct?: number
  funds_ratio_m_pct?: number
  funds_ratio_h_pct?: number
  analysis_price_source?: string
  experimental_patterns_enabled?: boolean
  pattern_share_emails?: string
  fine_structure_share_emails?: string
  entry_auto_sl_enabled?: boolean
  entry_auto_sl_delay_sec?: number
  kotak_automated_protection_enabled?: boolean
  max_price_mode?: string
  max_price_threshold_ce?: number
  max_price_threshold_pe?: number
  override_session_enabled?: boolean
  risk_ratio_l_pct?: number
  risk_ratio_m_pct?: number
  risk_ratio_h_pct?: number
  quantity_l?: number
  quantity_m?: number
  quantity_h?: number
  merge_exit_orders_on_consolidate?: boolean
  default_sl_pct?: number
  context_menu_sl_mode?: string
}

// ── Strategy types ──────────────────────────────────────────────────────────

export interface StrategyResponse {
  price?: number | null
  strike?: number | null
  expiry?: string | null
  contract_key?: string | null
  strategy_id: string
  strategy_type: string
  symbol: string
  right: string | null
  status: string
  triggered: boolean
  target_profit_value?: number | null
  target_profit_size?: TargetSize
  target_profit_is_pct?: boolean
  /** AutoStop only: older waiting AutoStops on the same contract that this start replaced. */
  replaced_strategy_ids?: string[]
}

export interface StartStrategyRequest {
  strike?: number
  expiry?: string
  session_id: string
  strategy_type: 'AutoStop' | 'BreakEven' | 'AggressiveStoploss' | 'TargetProfit' | 'LockProfit' | 'RiskFreeTarget' | 'UnderlyingTargetProfit' | 'UnderlyingStoploss'
  right?: 'CE' | 'PE' | null
  quantity?: number
  funds_ratio_pct?: number
  risk_ratio_pct?: number
  direction?: 'BUY' | 'SELL'
  autostop_trigger_type?: 'bar' | 'deviation'
  autostop_order_type?: 'TARGET' | 'LIMIT'
  autostop_deviation_pct?: number
  only_in_profit?: boolean
  target_profit_value?: number
  target_profit_size?: TargetSize
  target_profit_is_pct?: boolean
  target_profit_buffer_ticks?: number
  breakeven_mode?: 'shift_sl' | 'limit_order'
  lock_profit_value?: number
  lock_profit_is_pct?: boolean
  risk_free_target_price?: number   // RiskFreeTarget: at this price a stoploss goes to breakeven + charges + buffer
  risk_free_buffer_ticks?: number
  entry_sl_price?: number          // auto-stoploss price for AutoStop entry
  underlying_stoploss_size?: TargetSize
  underlying_sl_price?: number     // underlying price for UnderlyingStoploss
}

export interface SimulationStartResponse {
  real_closing?: boolean
  execution_broker?: string | null
  broker_account_id?: string | null
  session_id: string
  symbol: string
  date: string
  start_time: string
  speed: number
  session_capital: number
  instrument_type: string
  strike: number | null
  expiry: string | null
  right: string | null
  strike_ce: number | null
  strike_pe: number | null
  brokerage_per_order?: number
  session_type: string
  state?: 'idle' | 'running' | 'paused' | 'ended' | null
  stepwise: boolean
  total_bars: number | null
  group_id: string | null
  clock_family: 'sim' | 'stepwise' | 'live' | null
  group_state: 'running' | 'paused' | 'ended' | null
  group_current_time: string | null
  session_alias: string | null
  /** Set for a Strategy Practice run. Never carries the recorded side or marks. */
  practice?: { category: string; strategy: string } | null
  wallet_ledger_id: string
  lot_size: number
}

export interface SessionGroupMember {
  session_id: string
  symbol: string
  session_type: 'sim' | 'stepwise' | 'paper' | 'real'
  instrument_type: 'equity' | 'options'
  session_alias: string | null
  state: 'idle' | 'running' | 'paused' | 'ended' | null
}

export interface SessionGroupResponse {
  group_id: string
  date: string
  clock_family: 'sim' | 'stepwise' | 'live'
  state: 'running' | 'paused' | 'ended'
  speed: number
  current_time: string | null
  strategy_interval_secs: number | null
  members: SessionGroupMember[]
}

export interface BrokerSnapshot {
  state_version?: number
  state_generation?: string
  reconciled: number
  updated: number
  imported: number
  orders: BrokerOrder[]
  open_orders: BrokerOrder[]
  trades: Trade[]
  positions: (Position & { right: string | null; strike: number | null; expiry: string | null })[]
  application_orders: Order[]
  snapshot_revision: string
  wallet_balance: number | null
  wallet_display_balance?: number | null
  session_capital?: number | null
  wallet_error?: string | null
}

export interface BrokerOrder {
  kotak_order_id: string
  status: string
  side: string
  symbol: string
  exchange: string
  quantity: number
  filled_quantity: number
  limit_price: number
  trigger_price: number
  filled_price: number
  order_type: string
  order_time: string
  product: string
  reject_reason: string
}

export interface WalletResponse {
  ledger_kind?: string | null
  reset_allowed?: boolean | null
  reset_reason?: string | null
  display_balance?: number | null
  broker_funds_updated_at?: number | null
  user_id: string
  date: string
  balance: number
  capital_balance?: number | null
  session_capital?: number | null
  margin_used?: number | null
  available_margin?: number | null
  buying_power?: number | null
  exposure?: number | null
  margin_rate?: number | null
}

// Pattern Library types
export interface PatternAnnotation {
  id: string
  time: number
  price: number
  type: 'entry' | 'exit'
  instrument: 'underlying' | 'CE' | 'PE'
  strategy_name: string
  category?: string
  text: string
  /** Phase 26: set only on marks drawn from the user's actual orders (never saved): the Pattern view shows them as "traded". */
  source?: 'traded'
  /** With `source: 'traded'`: the order that was placed at this mark. */
  action?: 'BUY' | 'SELL'
}

export interface TopPatternItem {
  strategy_name: string
  category: string
}

export interface TopPatterns {
  top_1?: TopPatternItem | null
  top_2?: TopPatternItem | null
  bottom_1?: TopPatternItem | null
}

export interface PatternChartMeta {
  chart_id: string
  user_id: string
  symbol: string
  date: string
  instrument_type: string
  right?: string
  strike?: number
  /** The PE strike when it differs from `strike` (Max Price). Absent on older charts: use `strike`. */
  strike_pe?: number | null
  notes: string
  created_at: string
  updated_at: string
  entry_count: number
  exit_count: number
  strategy_names: string[]
  categories: string[]
  can_delete?: boolean
  top_patterns?: TopPatterns
  has_top_patterns?: boolean
  risk_reward_ratios?: Record<string, string> | null
  interval_minutes?: number
}

export interface PatternChart extends PatternChartMeta {
  annotations: PatternAnnotation[]
}

export interface PatternOHLCResponse {
  symbol: string
  date: string
  interval_minutes: number
  candles: OHLCCandle[]
  // options extras
  strike?: number
  expiry?: string
  right?: string
}

export interface AuthResponse {
  user_id: string
  email: string
  is_admin: boolean
  account_name?: string | null
}

export interface AdminTokensResponse {
  icici_session: string | null
  kite_access: string | null
  fyers_access: string | null
  fyers_refresh: string | null
}

// ── Analysis types ──────────────────────────────────────────────────────────

export interface SessionSummary {
  created_date?: string | null // IST day the session was run (replay and stepwise can replay an older market date)
  practice?: { category: string; strategy: string } | null // a Strategy Practice run
  trading_style?: 'intraday'|'swing'; portfolio_id?:string; entry_date?:string|null;exit_date?:string|null;
  snapshot_session_ids?: string[]
  shared?: boolean
  owner_email?: string | null
  session_id: string
  user_id: string
  symbol: string
  date: string
  start_time: string | null
  instrument_type: string
  session_type: string
  strike: number | null
  /** The session's own CE / PE strikes (options sessions; absent on an older backend). */
  strike_ce?: number | null
  strike_pe?: number | null
  expiry: string | null
  session_capital: number
  net_pnl: number
  pnl_pct: number
  total_commission: number
  trade_count: number
  round_trip_count: number
  /** Closed round trips with a positive net P&L; absent from an older backend. */
  winning_round_trip_count?: number
  buy_count: number
  sell_count: number
}

export interface AnalysisTrade {
  execution_broker?: string | null
  broker_order_id?: string | null
  captured_only?: boolean
  stored_trade_id?: string
  analysis_cycle_id?: string
  analytics?: import('../../../shared/analysis/performance').AnalyticsMetadata
  execution_sort_time?: number
  execution_id?: string
  order_id?: string
  kotak_order_id?: string
  exchange?: string
  product?: string
  trade_id: string
  session_id: string
  user_id: string
  symbol: string
  side: 'BUY' | 'SELL'
  quantity: number
  price: number
  timestamp: number
  instrument_type: string
  right: string | null
  strike: number | null
  expiry: string | null
  commission: number
  underlying_price?: number
  source?: string | null
}

export interface SessionDetail extends SessionSummary {
  orders?: Record<string, unknown>[]
  cycles?: import('../../../shared/analysis/performance').PerformanceCycle[]
  trades: AnalysisTrade[]
}

// ── Trade Labels & Round Trips types ─────────────────────────────────────────

export interface RoundTripTrade {
  execution_id?: string | null
  trade_id: string
  side: 'BUY' | 'SELL'
  quantity: number
  price: number
  timestamp: number
  right?: string | null
  strike?: number | null
}

export interface RoundTrip {
  index: number
  /** The performance cycle this round trip is (join to SessionDetail.cycles); absent on older servers. */
  cycle_id?: string | null
  state?: string
  strike?: number | null
  expiry?: string | null
  right: string | null
  entry_trades: RoundTripTrade[]
  exit_trades: RoundTripTrade[]
  pnl: number
  /** Net P&L as % of the session capital; null when capital is unknown. */
  pnl_pct?: number | null
  /** Most capital in use at any one moment of the round trip, % of the session capital. */
  max_capital_pct?: number | null
  /** Phase 28: first stop, Plan R:R, Realized R, widening, flags (absent on an older server). */
  risk?: import('../../../shared/analysis/performance').RiskBlock | null
}

export type BehaviorKind = 'entry' | 'exit'
export interface BehaviorQuestion {
  question_id: string
  kind: BehaviorKind
  text: string
  status: 'active' | 'archived'
  sort_order: number
  created_at: string
  archived_at: string | null
}
/** One "yes": this round trip showed the behavior. */
export interface BehaviorMark { round_trip_index: number; question_id: string; kind: string }

export interface TradeLabel {
  analytics_cycle_id?:string;
  session_id: string
  round_trip_index: number
  expected_category: string
  expected_strategy: string
  actual_category: string
  actual_strategy: string
  entry_tag: string
  exit_tag: string
  round_trip_pnl?: number
  round_trip_pnl_pct?: number
  created_at?: string
  updated_at?: string
}

// ── Stats types ──────────────────────────────────────────────────────────────

export interface StatsByPattern {
  category: string
  strategy: string
  count: number
  win_pct: number
  avg_pnl_pct: number
}

export interface StatsByTag {
  tag: string
  count: number
  avg_pnl_pct: number
}

export interface MismatchSummary {
  mismatch_pct: number
  profit_pct_matched: number
  profit_pct_mismatched: number
  most_mismatched_expected: StatsByPattern | null
  most_mismatched_actual: StatsByPattern | null
}

export interface AnalysisStats {
  total_trades: number
  win_pct: number
  avg_pnl_pct: number
  pnl_95th_percentile: number
  per_pattern: StatsByPattern[]
  mismatch: MismatchSummary
  by_entry_tag: StatsByTag[]
  by_exit_tag: StatsByTag[]
}

// ── Event Snapshot types ────────────────────────────────────────────────────

export interface SnapshotFilledTrade {
  expiry?: string | null
  execution_id?: string
  kotak_order_id?: string | null
  commission?: number
  trade_id: string
  side: 'BUY' | 'SELL'
  price: number
  timestamp: number
  right?: string
  strike?: number
  underlying_price?: number
  quantity: number
}

export interface SnapshotPosition {
  side: string
  quantity: number
  avg_entry_price: number
  pnl: number
  pnl_pct: number
}

export interface SnapshotEventDetail {
  type: string
  description: string
  details: Record<string, unknown>
}

export interface SnapshotData {
  bar_observation_resolution_seconds?: number | null
  option_observation_ce?: {time:number;ohlc:Omit<OHLCCandle,'time'>;resolution_seconds:number | null; source_time?:number} | null
  option_observation_pe?: {time:number;ohlc:Omit<OHLCCandle,'time'>;resolution_seconds:number | null; source_time?:number} | null
  current_price: number
  current_price_ce: number
  current_price_pe: number
  bar_time: number
  bar_ohlc: { open: number; high: number; low: number; close: number } | null
  position: SnapshotPosition
  position_ce: SnapshotPosition
  position_pe: SnapshotPosition
  // Combined P&L across all positions
  combined_pnl: number
  combined_pnl_pct: number
  // Session-level P&L (realized + unrealized, net of all commissions)
  session_pnl: number
  session_pnl_pct: number
  wallet_balance: number
  session_capital: number
  wallet_used_pct: number
  // How many distinct positions are open (equity + CE + PE)
  active_positions: number
  open_orders: Order[]
  strike_ce: number | null
  strike_pe: number | null
  expiry: string | null
  // Snapshot metadata: exact event timestamp (not just bar start)
  event_timestamp: number
  // Quantity mode: "quantity" or "funds_ratio"
  quantity_mode: string
  // Filled trades up to this event time (for chart markers)
  filled_trades: SnapshotFilledTrade[]
  // Capture metadata: seq orders events sharing a tick; capture_v 2 = state taken after the event applied
  seq?: number
  capture_v?: number
  // Set by the backend when an old (pre capture_v 2) fill snapshot was re-derived on read
  legacy_corrected?: boolean
}

export interface EventSnapshot {
  event_id: string
  session_id: string
  user_id: string
  symbol: string
  date: string
  instrument_type: string
  session_type: string
  timestamp: number
  event: SnapshotEventDetail
  snapshot: SnapshotData
}

export interface SnapshotPayload {
  event_id: string
  session_id: string
  user_id: string
  symbol: string
  date: string
  instrument_type: string
  session_type: string
  timestamp: number
  event: SnapshotEventDetail
  snapshot: SnapshotData
}

export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InsufficientFundsError'
  }
}

export interface Trade {
  instrument_type?: "equity" | "options" | "futures"
  execution_broker?: string | null
  broker_order_id?: string | null
  broker_account_id?: string | null
  trade_id: string
  user_id: string
  symbol: string
  side: 'BUY' | 'SELL'
  quantity: number
  price: number
  timestamp: number
  session_id: string
  right?: string       // "CE" or "PE" for options trades
  strike?: number      // options strike
  commission: number   // exchange charges + brokerage, computed at record time
  // Frontend-only: NIFTY price snapshotted when a CE/PE trade lands in local state
  underlying_price?: number
  expiry?: string | null
  kotak_order_id?: string | null
}

export interface Position {
  symbol: string
  quantity: number
  avg_entry_price: number
  side: 'LONG' | 'SHORT' | 'FLAT'
  entry_commission: number  // sum of commissions for the currently-open lots (FIFO-apportioned)
}

export interface OpenOptionContract {
  right: 'CE' | 'PE'
  strike: number
  expiry: string
  position: Position
  last_opened_at: number
}

export interface PriceAtResponse {
  symbol: string
  date: string
  time: string
  price: number
}

export interface ExpiryResponse {
  symbol: string
  date: string
  expiry: string
}

// ── GuardRails ─────────────────────────────────────────────────────────────

export interface GuardRailSettings {
  guardrail_block_bars: number
  guardrail_cooldown_block_bars: number
  guardrail_cooldown_losses: number
  guardrail_ban_capital_pct: number
  guardrail_ban_loss_trade_pct: number
  guardrail_ban_min_trades: number
  guardrail_ban_enabled: boolean
  guardrail_ban_halfway_alert_enabled?: boolean
  guardrail_maxsize_alert_enabled?: boolean
  high_tier_pnl_threshold_pct?: number
  guardrail_cooldown_enabled: boolean
  guardrail_maxsize_enabled: boolean
  guardrail_maxsize_mode: "percentage" | "value"
  guardrail_maxsize_pct: number
  guardrail_maxsize_value: number
  guardrail_maxentry_enabled?: boolean
  guardrail_maxentry_mode?: "percentage" | "value"
  guardrail_maxentry_pct?: number
  guardrail_maxentry_value?: number
  guardrail_mingap_enabled?: boolean
  guardrail_mingap_minutes?: number
  guardrail_timing_enabled?: boolean
  guardrail_timing_interval_min?: 3 | 5
  guardrail_timing_window_secs?: 10 | 15 | 20 | 25 | 30
  guardrail_timing_exit_edits_enabled?: boolean
  guardrail_averaging_enabled?: boolean // BAN Averaging starts on for every CE / PE chart of a new session
  guardrail_averaging_mode?: "block" | "cap"
  guardrail_labels_sim?: boolean
  guardrail_labels_stepwise?: boolean
  guardrail_labels_paper?: boolean
  guardrail_labels_sim_since?: number // set by the server when the box is ticked
  guardrail_labels_stepwise_since?: number
  guardrail_labels_paper_since?: number
}

export interface GuardRailStatusResponse {
  block_active: boolean
  block_until_bar: number
  ban_active: boolean
  cooldown_enabled: boolean
  consecutive_losses: number
  settings: GuardRailSettings
  /** Live on / off of every guardrail that can be switched during the session (Phase 28). */
  active?: Record<string, boolean>
  block_rect?: BlockRect | null
  /** Per-chart guardrails switched on this session (BAN Averaging, Phase 28 Sprint 24). */
  chart_guardrails?: import('../../../shared/ChartGuardrailMenu').ChartGuardrailsState
}

/** The Block Rectangle box of a session (Phase 28): `active` turns false once a bar has closed outside it. */
export interface BlockRect {
  right: 'CE' | 'PE' | null
  strike: number | null
  expiry: string | null
  price_min: number
  price_max: number
  interval_secs: number
  active: boolean
}

// ── AI Helper types ─────────────────────────────────────────────────────────

export interface DecisionAction {
  side?: string
  quantity_type?: string
  quantity_value?: number | null
  price_type?: string
  price_value?: number | null
}

export interface DecisionItem {
  command_id: string
  command_text: string
  bar_time: string
  reason: string
  action: DecisionAction
  action_result: string
  timestamp: string
}

export interface AIChatRequest {
  message: string
  session_id: string | null
  user_id: string
  symbol?: string | null
  strike_ce?: number | null
  strike_pe?: number | null
}

export interface AnalysisPattern {
  type: 'positive' | 'negative'
  title: string
  detail: string
  frequency: string
}

export interface AnalysisNotableStats {
  win_rate?: string
  avg_profit_pct?: string
  avg_loss_pct?: string
  best_time_of_day?: string
  worst_time_of_day?: string
}

export interface PatternInstance {
  group_id: string
  direction: 'LONG' | 'SHORT'
  pnl: number
  entry_time: number
  exit_time?: number | null
  symbol: string
  detected: boolean
  detail: string
  pct?: number
}

export interface PatternInstances {
  scared_exits?: PatternInstance[]
  early_exits?: PatternInstance[]
  entry_deviation?: PatternInstance[]
  buying_on_top?: PatternInstance[]
  panic_entries?: PatternInstance[]
}

export interface AnalysisResult {
  summary: string
  patterns: AnalysisPattern[]
  suggestions: string[]
  notable_stats: AnalysisNotableStats
  pattern_instances?: PatternInstances
}

export interface AIChatResponse {
  status: string
  message: string
  command_id?: string | null
  hotword?: string | null
  commands?: unknown[] | null
  analysis?: AnalysisResult | null
}

export interface StrategyItem {
  hotword: string
  strategy_text: string
  description?: string
  created_at: string
  last_used_at?: string
  use_count?: number
  is_template?: boolean
  template_text?: string
  template_type?: string
}

export interface CommandItem {
  command_id: string
  user_id: string
  session_id: string
  command_text: string
  status: 'active' | 'executed' | 'cancelled'
  order_type: string
  quantity_type: string
  quantity_value?: number | null
  parsed_trigger: string
  parsed_price_expr: string
  symbol?: string | null
  right?: string | null
  strike?: number | null
  hotword?: string | null
  one_shot: boolean
  created_at: string
  fired_at?: string | null
  cancel_reason?: string | null
}

export interface EmergencyExitResult {
  session_id: string
  offset_pct: number
  status: 'orders_requested' | 'needs_attention' | 'already_flat'
  results: Array<{ right: string | null; strike: number | null; expiry: string | null; created: string[]; converted: string[]; pending: string[]; errors: string[] }>
}
export interface RealTradingDayStatus { date: string; state: 'active' | 'closing' | 'done'; message?: string }

const CONTROL_DEADLINE_MS = 30_000
const controlSignal = () => AbortSignal.timeout(CONTROL_DEADLINE_MS)

const api = {
  async executionBrokerStatus(): Promise<{ broker: 'kotak' | 'kite'; authenticated: boolean; active_session_id?: string | null; restrictions_enabled?: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/brokers/status`, { signal: controlSignal(),
      headers: _authHeaders() })
    if (!res.ok) throw new ApiError((await res.json().catch(() => ({}))).detail || 'Could not load execution broker status', res.status)
    return res.json()
  },
  async realHeartbeat(sessionId: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/brokers/${encodeURIComponent(sessionId)}/heartbeat`, {
      method: 'POST', headers: _authHeaders(), signal: controlSignal(),
    })
    if (!res.ok) throw new ApiError('Real session presence could not be confirmed; reconnect to check its status', res.status)
  },
  async recoverRealSession(sessionId: string): Promise<SimulationStartResponse> {
    const res = await fetch(`${BACKEND_URL}/api/brokers/${encodeURIComponent(sessionId)}/recover`, {
      method: 'POST', headers: _authHeaders(), signal: controlSignal(),
    })
    if (!res.ok) {
      const detail = (await res.json().catch(() => ({}))).detail
      const message = typeof detail === 'string' && detail.trim() ? detail : 'Real recovery failed'
      throw new ApiError(`${message} (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''})`, res.status)
    }
    return res.json()
  },
  async realCloseSummary(sessionId: string): Promise<{ position_count: number; pending_order_count: number; restrictions_enabled?: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/brokers/${encodeURIComponent(sessionId)}/close-summary`, { signal: controlSignal(), headers: _authHeaders() })
    if (!res.ok) throw new ApiError('Could not inspect Real positions before confirmation', res.status)
    return res.json()
  },
  async exitAllPositions(sessionId: string): Promise<EmergencyExitResult> {
    const response = await fetch(`${BACKEND_URL}/api/trades/sessions/${encodeURIComponent(sessionId)}/exit-all`, { method: 'POST', headers: _authHeaders() })
    if (!response.ok) throw new ApiError((await response.json().catch(() => ({}))).detail || 'Could not request all exits', response.status)
    return response.json()
  },
  async getRealTradingDayStatus(): Promise<RealTradingDayStatus> {
    const response = await fetch(`${BACKEND_URL}/api/trades/real-day-status`, { headers: _authHeaders() })
    if (!response.ok) throw new ApiError('Could not load real-trading day status', response.status)
    return response.json()
  },
  async doneForRealTradingDay(sessionId: string): Promise<RealTradingDayStatus & { results: Array<EmergencyExitResult | { session_id: string; error: string }> }> {
    const response = await fetch(`${BACKEND_URL}/api/trades/sessions/${encodeURIComponent(sessionId)}/done-for-day`, { method: 'POST', headers: _authHeaders() })
    if (!response.ok) throw new ApiError((await response.json().catch(() => ({}))).detail || 'Could not start day closure', response.status)
    return response.json()
  },
  async getSymbols(): Promise<SymbolInfo[]> {
    const res = await fetch(`${BACKEND_URL}/api/data/symbols`)
    if (!res.ok) throw new Error(`Symbols fetch failed: ${res.status}`)
    const data = await res.json()
    return data.symbols as SymbolInfo[]
  },

  async getAvailableDates(symbol: string): Promise<string[]> {
    const res = await fetch(`${BACKEND_URL}/api/data/available-dates?symbol=${encodeURIComponent(symbol)}`)
    if (!res.ok) return []
    const data = await res.json()
    return data.dates as string[]
  },

  async getHistorical(symbol = 'NIFTY', tradingDate?: string, intervalMinutes?: number, historicalDays?: number, historyMode: 'live' | 'replay' = 'replay'): Promise<HistoricalDataResponse> {
    let url = `${BACKEND_URL}/api/data/historical?symbol=${encodeURIComponent(symbol)}`
    if (tradingDate) url += `&trading_date=${tradingDate}`
    if (intervalMinutes) url += `&interval_minutes=${intervalMinutes}`
    if (historicalDays) url += `&historical_days=${historicalDays}`
    url += `&history_mode=${historyMode}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Historical data fetch failed: ${res.status}`)
    return res.json()
  },

  async getOptionsHistorical(
    symbol: string,
    date: string,
    strike: number,
    expiry: string,
    right: string,
    intervalMinutes?: number,
    historicalDays?: number,
    forceRefresh = false,
    historyMode: 'live' | 'replay' = 'replay',
    asOfTime?: string,
  ): Promise<HistoricalDataResponse> {
    let url = `${BACKEND_URL}/api/data/options-historical`
      + `?symbol=${encodeURIComponent(symbol)}`
      + `&date=${date}`
      + `&strike=${strike}`
      + `&expiry=${expiry}`
      + `&right=${right}`
    if (intervalMinutes) url += `&interval_minutes=${intervalMinutes}`
    if (historicalDays) url += `&historical_days=${historicalDays}`
    if (forceRefresh) url += '&force_refresh=true'
    const normalizedCutoff=asOfTime?.length===5?`${asOfTime}:00`:asOfTime
    if(normalizedCutoff)url+=`&as_of_time=${encodeURIComponent(normalizedCutoff)}`
    url += `&history_mode=${historyMode}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Options historical data fetch failed: ${res.status}`)
    const data:HistoricalDataResponse=await res.json()
    if(normalizedCutoff&&data.as_of_time!==normalizedCutoff)throw new Error('Backend cannot confirm replay-safe option history; update the backend or use Lightweight.')
    return data
  },

  async getPreSession(symbol: string, tradingDate: string, startTime: string, intervalMinutes?: number, forceRefresh = false, historyMode: 'live' | 'replay' = 'replay'): Promise<OHLCCandle[]> {
    let url = `${BACKEND_URL}/api/data/pre-session?symbol=${encodeURIComponent(symbol)}&trading_date=${tradingDate}&start_time=${encodeURIComponent(startTime)}`
    if (intervalMinutes) url += `&interval_minutes=${intervalMinutes}`
    if (forceRefresh) url += '&force_refresh=true'
    url += `&history_mode=${historyMode}`
    const res = await fetch(url)
    if (!res.ok) return []
    const data = await res.json()
    return data.candles ?? []
  },

  /** `granularity: 'minute'` answers from minute data (read-only screens such as Patterns): no second-level download. */
  async getPriceAt(symbol: string, date: string, time: string, historyMode: 'live' | 'replay' = 'replay', granularity?: 'minute'): Promise<PriceAtResponse> {
    const url = `${BACKEND_URL}/api/data/price-at?symbol=${encodeURIComponent(symbol)}&date=${date}&time=${encodeURIComponent(time)}&history_mode=${historyMode}${granularity ? `&granularity=${granularity}` : ''}`
    const res = await fetch(url)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body?.detail || `Price-at fetch failed: ${res.status}`)
    }
    return res.json()
  },

  /** The nearest expiry; `purpose: 'trading'` is for a session about to start and follows the user's "Next expiry on expiry days" setting. */
  async getExpiry(symbol: string, date: string, purpose?: 'trading'): Promise<ExpiryResponse> {
    const url = `${BACKEND_URL}/api/data/expiry?symbol=${encodeURIComponent(symbol)}&date=${date}${purpose ? `&purpose=${purpose}` : ''}`
    const res = await fetch(url, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`Expiry fetch failed: ${res.status}`)
    return res.json()
  },

  async findStrikeByPrice(
    symbol: string, date: string, expiry: string, right: 'CE' | 'PE',
    maxPrice: number, referenceTime: string, historyMode: 'live' | 'replay' = 'replay', granularity?: 'minute',
  ): Promise<{ strike: number; price: number; above_cap?: boolean; symbol: string; date: string; right: string }> {
    const params = new URLSearchParams({ symbol, date, expiry, right, max_price: String(maxPrice), reference_time: referenceTime, history_mode: historyMode })
    if (granularity) params.set('granularity', granularity)
    const url = `${BACKEND_URL}/api/data/options/find-strike-by-price?${params}`
    const res = await fetch(url)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body?.detail || `Find strike failed: ${res.status}`)
    }
    const found = await res.json()
    // No strike within the search window is at or below the cap: the closest one was chosen (never ATM). Say so.
    if (found?.above_cap) flashMessage(`Max Price ${right}: no strike at or below ${maxPrice}; using the closest, ${found.strike} at ${found.price}.`, 'info', 'Max Price')
    return found
  },

  async startSimulation(req: SimulationStartRequest = {}): Promise<SimulationStartResponse> {
    const body = { symbol: 'NIFTY', date: '2026-05-06', start_time: '09:15:00', speed: 1.0, ...req }
    const signal = controlSignal()
    let res: Response
    try { res = await fetch(`${BACKEND_URL}/api/simulation/start`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(body),
    }) } catch (error) {
      if (req.session_type === 'real' && signal.aborted) {
        const status = await api.executionBrokerStatus().catch(() => null)
        if (status?.active_session_id) {
          const existing = await api.getActiveSimulation(status.active_session_id).catch(() => null)
          if (existing && existing.symbol === body.symbol && existing.date === body.date && existing.instrument_type === (body.instrument_type ?? 'equity')) return existing
        }
        throw new Error('Real Start timed out; its outcome is still being checked. Use recovery or retry Start to reconnect to the same book.')
      }
      throw error
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.detail || `Start simulation failed: ${res.status}`)
    }
    return res.json()
  },

  async getActiveSimulation(session_id: string): Promise<SimulationStartResponse> {
    const qs = new URLSearchParams({ session_id })
    const res = await fetch(`${BACKEND_URL}/api/simulation/active?${qs}`, {
      signal: controlSignal(),
      headers: _authHeaders(),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new ApiError(body.detail || `Active simulation fetch failed: ${res.status}`, res.status)
    }
    return res.json()
  },

  async getActiveSessionGroup(): Promise<SessionGroupResponse | null> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/groups/active`, { signal: controlSignal(),
      headers: _authHeaders() })
    if (res.status === 404 || res.status === 204) return null
    if (!res.ok) throw new Error(`Active group fetch failed: ${res.status}`)
    return res.json()
  },

  async renameSessionGroupMember(groupId: string, sessionId: string, session_alias: string | null): Promise<SessionGroupMember> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/groups/${groupId}/members/${sessionId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_alias }),
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Rename failed')
    return res.json()
  },

  async pauseSessionGroup(groupId: string): Promise<SessionGroupResponse> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/groups/${groupId}/pause`, { method: 'POST', headers: _authHeaders() })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Pause failed')
    return res.json()
  },

  async resumeSessionGroup(groupId: string): Promise<SessionGroupResponse> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/groups/${groupId}/resume`, { method: 'POST', headers: _authHeaders() })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Resume failed')
    return res.json()
  },

  async nextSessionGroupBar(groupId: string): Promise<SessionGroupResponse> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/groups/${groupId}/next-bar`, { method: 'POST', headers: _authHeaders() })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Next Bar failed')
    return res.json()
  },

  async checkExistingSession(params: { symbol: string; date: string; session_type: string; instrument_type?: string }): Promise<{ exists: boolean; session: Record<string, unknown> | null }> {
    const qs = new URLSearchParams({
      symbol: params.symbol,
      date: params.date,
      session_type: params.session_type,
      instrument_type: params.instrument_type ?? 'equity',
    })
    const res = await fetch(`${BACKEND_URL}/api/simulation/check-existing?${qs}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) return { exists: false, session: null }
    return res.json()
  },

  async stopSimulation(session_id: string): Promise<{ status?: string }> {
    const signal = controlSignal()
    let response: Response
    try { response = await fetch(`${BACKEND_URL}/api/simulation/stop`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    }) } catch (error) {
      if (signal.aborted) {
        await api.executionBrokerStatus().catch(() => null)
        throw new Error('Stop timed out. The server may still be closing the session; reconnect to check its status.')
      }
      throw error
    }
    if (!response.ok) throw new ApiError((await response.json().catch(() => ({}))).detail || 'Could not stop session', response.status)
    return response.json()
  },

  async pauseSimulation(session_id: string): Promise<void> {
    await fetch(`${BACKEND_URL}/api/simulation/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    })
  },

  async resumeSimulation(session_id: string): Promise<void> {
    await fetch(`${BACKEND_URL}/api/simulation/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    })
  },

  async nextBar(session_id: string): Promise<{ bar_index: number; total_bars: number }> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/${session_id}/next-bar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
    })
    if (!res.ok) throw new Error(`Next bar failed: ${res.status}`)
    return res.json()
  },

  async buy(session_id: string, right?: string): Promise<Trade | { status: string; kotak_order_id?: string }> {
    const res = await fetch(`${BACKEND_URL}/api/trades/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, ...(right ? { right } : {}) }),
    })
    if (res.status === 403) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Buy failed: ${res.status}`)
    }
    if (!res.ok) throw new Error(`Buy failed: ${res.status}`)
    return res.json()
  },

  async sell(session_id: string, right?: string): Promise<Trade | { status: string; kotak_order_id?: string }> {
    const res = await fetch(`${BACKEND_URL}/api/trades/sell`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, ...(right ? { right } : {}) }),
    })
    if (res.status === 403) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Sell failed: ${res.status}`)
    }
    if (!res.ok) throw new Error(`Sell failed: ${res.status}`)
    return res.json()
  },

  async getTrades(session_id: string): Promise<Trade[]> {
    const res = await fetch(`${BACKEND_URL}/api/trades?session_id=${session_id}`, { signal: controlSignal() })
    if (!res.ok) throw new Error(`Get trades failed: ${res.status}`)
    return res.json()
  },

  async getTradesByContext(
    symbol: string,
    date: string,
    instrumentType: string,
    sessionType: string,
  ): Promise<{ trades: Trade[]; sessionIds: string[] }> {
    const url = `${BACKEND_URL}/api/trades/by-context`
      + `?symbol=${encodeURIComponent(symbol)}`
      + `&date=${date}`
      + `&instrument_type=${encodeURIComponent(instrumentType)}`
      + `&session_type=${encodeURIComponent(sessionType)}`
    const res = await fetch(url, { headers: _authHeaders() })
    if (!res.ok) return { trades: [], sessionIds: [] }
    return res.json()
  },

  async getPositionSnapshot(sessionId: string): Promise<PositionSnapshot> {
    const response = await fetch(`${BACKEND_URL}/api/trades/position-snapshot?session_id=${encodeURIComponent(sessionId)}`, { signal: controlSignal(), headers: _authHeaders() })
    if (!response.ok) throw new Error(`Position snapshot failed: ${response.status}`)
    return response.json()
  },

  async getPosition(session_id: string, right?: string, strike?: number, expiry?: string): Promise<Position> {
    let url = `${BACKEND_URL}/api/trades/position?session_id=${session_id}`
    if (right) url += `&right=${right}`
    if (strike != null) url += `&strike=${strike}`
    if (expiry) url += `&expiry=${encodeURIComponent(expiry)}`
    const res = await fetch(url, { signal: controlSignal() })
    if (!res.ok) throw new Error(`Get position failed: ${res.status}`)
    return res.json()
  },

  async getOpenOptionContracts(session_id: string): Promise<OpenOptionContract[]> {
    const res = await fetch(`${BACKEND_URL}/api/trades/open-option-contracts?session_id=${encodeURIComponent(session_id)}`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`Get open option contracts failed: ${res.status}`)
    return res.json()
  },

  async fillMissingStoploss(body: { session_id: string; trigger_price: number; request_id: string; right?: string; strike?: number; expiry?: string }): Promise<{ orders: Order[]; quantity: number }> {
    const res = await fetch(`${BACKEND_URL}/api/orders/fill-missing-stoploss`, { method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() }, body: JSON.stringify(body) })
    if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
    return res.json()
  },

  async placeOrder(
    session_id: string,
    side: 'BUY' | 'SELL',
    order_type: 'TARGET' | 'LIMIT' | 'STOPLOSS',
    price: number,
    quantityOrRatio: number | null,
    opts: { target_profit_pct?: number; sizing_target_price?: number; market_order?: boolean; execute_immediately?: boolean; is_stoploss?: boolean; funds_ratio_pct?: number; risk_pct?: number; risk_ratio_pct?: number; right?: string; strike?: number; expiry?: string; target_deviation_pct?: number; entry_sl_price?: number; group_id?: string } = {},
  ): Promise<Order> {
    const settings = await api.getUserSettings()
    opts = { ...opts, target_deviation_pct: settings.target_deviation_pct ?? 0.01 }
    const { target_deviation_pct, entry_sl_price, group_id, ...restOpts } = opts
    const body: Record<string, unknown> = { session_id, side, order_type, ...restOpts }
    if (order_type === 'LIMIT') {
      body.limit_price = price
    } else {
      body.trigger_price = price  // TARGET and STOPLOSS both use trigger_price
    }
    if (opts.target_profit_pct != null) {
      body.target_profit_pct = opts.target_profit_pct
      body.sizing_target_price = opts.sizing_target_price
    } else if (opts.risk_pct != null) {
      body.risk_pct = opts.risk_pct
    } else if (opts.risk_ratio_pct != null) {
      body.risk_ratio_pct = opts.risk_ratio_pct
    } else if (opts.funds_ratio_pct != null) {
      body.funds_ratio_pct = opts.funds_ratio_pct
    } else {
      body.quantity = quantityOrRatio
    }
    if (target_deviation_pct != null) {
      body.target_deviation_pct = target_deviation_pct
    }
    if (entry_sl_price != null) {
      body.entry_sl_price = entry_sl_price
    }
    if (group_id != null) {
      (body as Record<string, unknown>).group_id = group_id
    }
    const res = await fetch(`${BACKEND_URL}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(body),
    })
    if (res.status === 402) {
      const data = await res.json().catch(() => ({}))
      throw new InsufficientFundsError(data.detail || 'Insufficient funds')
    }
    if (res.status === 403) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Place order failed: ${res.status}`)
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : `Place order failed: ${res.status}`)
    }
    return res.json()
  },

  async updateOrder(
    session_id: string,
    order_id: string,
    triggerPrice?: number,
    limitPrice?: number,
    targetDeviationPct?: number,
    quantity?: number,
  ): Promise<Order> {
    const body: Record<string, unknown> = {}
    if (triggerPrice !== undefined) body.trigger_price = triggerPrice
    if (limitPrice !== undefined) body.limit_price = limitPrice
    if (targetDeviationPct !== undefined) body.target_deviation_pct = targetDeviationPct
    if (quantity !== undefined) body.quantity = quantity
    return measureRequest('order-edit', async () => {
      const res = await fetch(`${BACKEND_URL}/api/orders/${order_id}?session_id=${session_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ..._authHeaders() },
        body: JSON.stringify(body),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new ApiError(typeof error.detail === 'string' ? error.detail : `Update order failed: ${res.status}`, res.status)
    }
    return res.json()
    })
  },

  async splitOrder(sessionId: string, orderId: string, operationId: string): Promise<Order[]> {
    const res = await fetch(`${BACKEND_URL}/api/orders/${orderId}/split?session_id=${sessionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ operation_id: operationId }),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Split failed: ${res.status}`)
    }
    return res.json()
  },

  async convertOrder(sessionId: string, orderId: string, newOrderType: 'TARGET' | 'LIMIT' | 'STOPLOSS', price?: number): Promise<Order> {
    const body: Record<string, unknown> = { session_id: sessionId, new_order_type: newOrderType }
    if (price !== undefined) body.price = price
    const res = await fetch(`${BACKEND_URL}/api/orders/${orderId}/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Convert order failed: ${res.status}`)
    }
    return res.json()
  },

  async getWallet(date: string, sessionId?: string | null, mode?: 'paper' | 'sim' | 'stepwise', includeResetStatus = false): Promise<WalletResponse> {
    const qs = new URLSearchParams({ date })
    if (sessionId) qs.set('session_id', sessionId)
    if (mode) qs.set('mode', mode)
    if (includeResetStatus) qs.set('include_reset_status', 'true')
    const res = await fetch(`${BACKEND_URL}/api/wallet?${qs}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Wallet fetch failed: ${res.status}`)
    return res.json()
  },

  async refreshRealWallet(sessionId: string): Promise<WalletResponse> {
    const res = await fetch(`${BACKEND_URL}/api/wallet/refresh?session_id=${encodeURIComponent(sessionId)}`, {
      method: 'POST', headers: _authHeaders(),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Broker wallet refresh failed: ${res.status}`)
    }
    return res.json()
  },

  async resetWallet(date: string, amount?: number, mode?: 'paper' | 'sim' | 'stepwise'): Promise<WalletResponse> {
    const res = await fetch(`${BACKEND_URL}/api/wallet/reset?${new URLSearchParams({ date, ...(mode ? { mode } : {}) })}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ amount: amount ?? 150000 }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new ApiError(data.detail || `Wallet reset failed: ${res.status}`, res.status)
    }
    return res.json()
  },

  async getOrders(session_id: string, open_only = true): Promise<Order[]> {
    const res = await fetch(`${BACKEND_URL}/api/orders?session_id=${session_id}&open_only=${open_only}`, {
      signal: controlSignal(), headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get orders failed: ${res.status}`)
    return res.json()
  },

  async cancelOrder(session_id: string, order_id: string, force = false): Promise<Order | null> {
    const res = await fetch(`${BACKEND_URL}/api/orders/${order_id}?session_id=${session_id}${force ? '&force=true' : ''}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    // 404 means the order was already filled or cancelled (SSE race) — treat as success
    if (res.status === 404) return null
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      const detail = error.detail
      const message = typeof detail === 'string' ? detail : detail?.message ?? `Cancel order failed: ${res.status}`
      const code = typeof detail === 'object' ? detail?.code : undefined
      throw new ApiError(message, res.status, code)
    }
    return res.json()
  },

  async updatePaneStrike(sessionId: string, right: 'CE' | 'PE', strike: number): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/${sessionId}/update-pane-strike`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ right, strike }),
    })
    if (!res.ok) {
      // Carry the server's reason (e.g. "Close the open PE 24100 position before streaming PE 24000") to the user.
      const detail = await res.json().then(j => j?.detail).catch(() => null)
      throw new Error(typeof detail === 'string' ? detail : `Update pane strike failed: ${res.status}`)
    }
  },

  async reselectStrike(
    sessionId: string,
    body: { right: 'CE' | 'PE'; mode: 'otm' | 'max_price'; otm_offset?: number; max_price?: number },
  ): Promise<{ right: 'CE' | 'PE'; strike: number; expiry: string; changed: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/simulation/${sessionId}/reselect-strike`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const detail = await res.json().then(j => j?.detail).catch(() => null)
      throw new Error(typeof detail === 'string' ? detail : `Re-select strike failed: ${res.status}`)
    }
    return res.json()
  },

  getSSEUrl(session_id: string, lastEventId?: string | null): string {
    const base = `${BACKEND_URL}/api/stream/${session_id}`
    const params = new URLSearchParams()
    const userId = _authHeaders()['X-User-Id']
    if (userId) params.set('user_id', userId)
    if (lastEventId) params.set('last_event_id', lastEventId)
    return `${base}${params.size ? `?${params}` : ''}`
  },

  // ── Auth ───────────────────────────────────────────────────────────────────

  async login(email: string, password: string): Promise<AuthResponse> {
    const res = await fetch(`${BACKEND_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Login failed: ${res.status}`)
    }
    return res.json()
  },

  async register(email: string, password: string, accountName?: string): Promise<AuthResponse> {
    const res = await fetch(`${BACKEND_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, account_name: accountName || null }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Registration failed: ${res.status}`)
    }
    return res.json()
  },

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail ?? `Failed to change password: ${res.status}`)
    }
  },

  async getMe(): Promise<AuthResponse> {
    const res = await fetch(`${BACKEND_URL}/api/auth/me`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get me failed: ${res.status}`)
    return res.json()
  },

  async googleAuth(idToken: string, accountName?: string): Promise<AuthResponse> {
    const res = await fetch(`${BACKEND_URL}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: idToken, account_name: accountName || null }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Google auth failed: ${res.status}`)
    }
    return res.json()
  },

  async setAccountName(accountName: string): Promise<AuthResponse> {
    const res = await fetch(`${BACKEND_URL}/api/auth/account-name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ account_name: accountName }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Set account name failed: ${res.status}`)
    }
    return res.json()
  },

  async realBrokerRestrictions(method: 'GET' | 'PUT', body?: { enabled: boolean }): Promise<{ enabled: boolean }> {
    const response = await fetch(`${BACKEND_URL}/api/admin/real-broker-restrictions`, {
      method, signal: controlSignal(), headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: method === 'PUT' ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) throw new ApiError('Could not load/save Real broker restrictions', response.status)
    return response.json()
  },

  /** Admin Holidays screen: the market holidays (built-in NSE list plus the admin's own) and the add / remove actions. */
  holidayAdmin: {
    async call(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<HolidayList> {
      const res = await fetch(`${BACKEND_URL}/api/admin/holidays${path}`, {
        method, signal: controlSignal(),
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ..._authHeaders() },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!res.ok) {
        const detail = await res.json().then(value => (typeof value?.detail === 'string' ? value.detail : '')).catch(() => '')
        throw new ApiError(detail || 'Could not reach the holidays list', res.status)
      }
      return res.json()
    },
    list(): Promise<HolidayList> { return api.holidayAdmin.call('', 'GET') },
    add(date: string, note: string): Promise<HolidayList> { return api.holidayAdmin.call('', 'POST', { date, note }) },
    remove(date: string): Promise<HolidayList> { return api.holidayAdmin.call(`/${encodeURIComponent(date)}`, 'DELETE') },
  },

  async getAdminScripts(): Promise<Catalogue> {
    const res = await fetch(`${BACKEND_URL}/api/admin/scripts`, { headers: _authHeaders() })
    if (!res.ok) throw new ApiError('Could not load the scripts catalogue', res.status)
    return res.json()
  },

  async getAdminTokens(): Promise<AdminTokensResponse> {
    const res = await fetch(`${BACKEND_URL}/api/admin/tokens`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get admin tokens failed: ${res.status}`)
    return res.json()
  },

  async setAdminTokens(tokens: { icici_session?: string; kite_access?: string; fyers_access?: string; fyers_refresh?: string }): Promise<AdminTokensResponse> {
    const res = await fetch(`${BACKEND_URL}/api/admin/tokens`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(tokens),
    })
    if (!res.ok) throw new Error(`Set admin tokens failed: ${res.status}`)
    return res.json()
  },

  // ── Analysis ───────────────────────────────────────────────────────────────

  async getAnalysisSessions(opts: {
    tradingStyle?: string
    portfolioId?:string
    symbol?: string
    startDate?: string
    endDate?: string
    instrumentType?: string
    sessionType?: string
    createdFrom?: string // run-on day (IST), inclusive
    createdTo?: string
  } = {}): Promise<SessionSummary[]> {
    const params = new URLSearchParams({include_shared:'true'})
    if(opts.tradingStyle)params.set('trading_style',opts.tradingStyle)
    if(opts.portfolioId)params.set('portfolio_id',opts.portfolioId)
    if (opts.symbol) params.set('symbol', opts.symbol)
    if (opts.startDate) params.set('start_date', opts.startDate)
    if (opts.endDate) params.set('end_date', opts.endDate)
    if (opts.instrumentType) params.set('instrument_type', opts.instrumentType)
    if (opts.sessionType) params.set('session_type', opts.sessionType)
    if (opts.createdFrom) params.set('created_from', opts.createdFrom)
    if (opts.createdTo) params.set('created_to', opts.createdTo)
    const res = await fetch(`${BACKEND_URL}/api/analysis/sessions?${params}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Analysis sessions fetch failed: ${res.status}`)
    return res.json()
  },

  async getSessionDetail(sessionId: string): Promise<SessionDetail> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/sessions/${sessionId}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Session detail fetch failed: ${res.status}`)
    return res.json()
  },

  // ── Trade Labels & Round Trips ─────────────────────────────────────────────

  async getRoundTrips(sessionId: string): Promise<RoundTrip[]> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/round-trips?session_id=${encodeURIComponent(sessionId)}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Round trips fetch failed: ${res.status}`)
    return res.json()
  },

  async getLabels(sessionId: string): Promise<TradeLabel[]> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/labels?session_id=${encodeURIComponent(sessionId)}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Labels fetch failed: ${res.status}`)
    return res.json()
  },

  async saveLabels(labels: TradeLabel[]): Promise<TradeLabel[]> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/labels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ labels }),
    })
    if (!res.ok) throw new Error(`Save labels failed: ${res.status}`)
    return res.json()
  },

  /** Phase 26: Deep Dive percentages of every strategy with marked days, for the label forms. */
  getDeepDiveStats(): Promise<StatsAllEntry[]> { return deepDiveApi.getStatsAll() },

  // ── Behavior questions & marks (Phase 23) ──────────────────────────────────

  async getBehaviorQuestions(includeArchived = false): Promise<BehaviorQuestion[]> {
    return (await behaviorRequest<{ questions: BehaviorQuestion[] }>(`questions?include_archived=${includeArchived}`, 'GET')).questions
  },
  addBehaviorQuestion(text: string, kind: BehaviorKind): Promise<BehaviorQuestion> {
    return behaviorRequest('questions', 'POST', { text, kind })
  },
  updateBehaviorQuestion(questionId: string, text: string): Promise<BehaviorQuestion> {
    return behaviorRequest(`questions/${encodeURIComponent(questionId)}/update`, 'POST', { text })
  },
  archiveBehaviorQuestion(questionId: string): Promise<BehaviorQuestion> {
    return behaviorRequest(`questions/${encodeURIComponent(questionId)}/archive`, 'POST', {})
  },
  restoreBehaviorQuestion(questionId: string): Promise<BehaviorQuestion> {
    return behaviorRequest(`questions/${encodeURIComponent(questionId)}/restore`, 'POST', {})
  },
  async getBehaviorMarks(sessionId: string): Promise<BehaviorMark[]> {
    return (await behaviorRequest<{ marks: BehaviorMark[] }>(`marks?session_id=${encodeURIComponent(sessionId)}`, 'GET')).marks
  },
  async saveBehaviorMarks(sessionId: string, roundTripIndex: number, answers: Record<string, boolean>): Promise<BehaviorMark[]> {
    return (await behaviorRequest<{ marks: BehaviorMark[] }>('marks', 'POST', { session_id: sessionId, round_trip_index: roundTripIndex, answers })).marks
  },

  async getEntryTags(): Promise<string[]> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/entry-tags`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Entry tags fetch failed: ${res.status}`)
    const data = await res.json()
    return data.tags
  },

  async getExitTags(): Promise<string[]> {
    const res = await fetch(`${BACKEND_URL}/api/analysis/exit-tags`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Exit tags fetch failed: ${res.status}`)
    const data = await res.json()
    return data.tags
  },

  async getAnalysisStats(opts: {
    symbol?: string; start_date?: string; end_date?: string;
    instrument_type?: string; session_type?: string;
  }): Promise<AnalysisStats> {
    const params = new URLSearchParams()
    if (opts.symbol) params.set('symbol', opts.symbol)
    if (opts.start_date) params.set('start_date', opts.start_date)
    if (opts.end_date) params.set('end_date', opts.end_date)
    if (opts.instrument_type) params.set('instrument_type', opts.instrument_type)
    if (opts.session_type) params.set('session_type', opts.session_type)
    const res = await fetch(`${BACKEND_URL}/api/analysis/stats?${params}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Stats fetch failed: ${res.status}`)
    return res.json()
  },

  // ── Strategies ─────────────────────────────────────────────────────────────

  async startStrategy(req: StartStrategyRequest): Promise<StrategyResponse> {
    if (req.strategy_type === 'AutoStop') await api.getUserSettings()
    const res = await fetch(`${BACKEND_URL}/api/strategies/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(req),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Start strategy failed: ${res.status}`)
    }
    return res.json()
  },

  async cancelAllStrategies(session_id: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/strategies/cancel-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    })
    if (!res.ok) throw new Error(`Cancel strategies failed: ${res.status}`)
  },

  async listStrategies(session_id: string): Promise<StrategyResponse[]> {
    const res = await fetch(`${BACKEND_URL}/api/strategies?session_id=${session_id}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`List strategies failed: ${res.status}`)
    return res.json()
  },

  async cancelStrategy(strategy_id: string, session_id: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/strategies/${strategy_id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    })
    if (!res.ok) throw new Error(`Cancel strategy failed: ${res.status}`)
  },

  async updateStrategySize(strategy_id: string, session_id: string, target_profit_size: TargetSize): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/strategies/${strategy_id}/size`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, target_profit_size }),
    })
    if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.detail || `Update strategy size failed: ${res.status}`) }
  },

  async updateStrategyPrice(strategy_id: string, session_id: string, price: number): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/strategies/${strategy_id}/price`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, price }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Update strategy price failed: ${res.status}`)
    }
  },

  async bulkUpdateSL(session_id: string, trigger_price: number, right: string | null, merge = false): Promise<{ updated: number; orders: Order[]; merged_from?: number; merged_to?: number; cancelled_order_ids?: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/orders/bulk-update-sl`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, trigger_price, right, merge }),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Bulk SL update failed: ${res.status}`)
    }
    return res.json()
  },

  async bulkConvertOrders(session_id: string, new_order_type: 'TARGET' | 'LIMIT' | 'STOPLOSS', right: string | null, price?: number, merge = false): Promise<{ converted: number; orders: Order[]; results?: ConversionResult[]; merged_from?: number; merged_to?: number; cancelled_order_ids?: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/orders/bulk-convert`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, new_order_type, right, price: price ?? null, merge }),
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Bulk convert failed: ${res.status}`)
    }
    return res.json()
  },

  // ── User Settings ──────────────────────────────────────────────────────────

  async getUserSettings(importBrowserPreferences = false): Promise<UserSettingsResponse> {
    const rendererOwner=rendererAccountKey()
    const rendererVersion=rendererPreferenceVersion(rendererOwner)
    const res = await fetch(`${BACKEND_URL}/api/users/settings`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Load user settings failed: ${res.status}`)
    let settings: UserSettingsResponse = await res.json()
    const legacy = localStorage.getItem('targetDeviationPct')
    const legacyPct = legacy === null ? NaN : Number(legacy)
    if (settings.target_deviation_configured === false && Number.isFinite(legacyPct) && legacyPct >= 0 && legacyPct <= 10) {
      const migrated = await fetch(`${BACKEND_URL}/api/users/settings/target-gap-migration`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
        body: JSON.stringify({ target_deviation_pct: legacyPct / 100 }),
      })
      if (!migrated.ok) throw new Error('Could not migrate saved target gap')
      settings = await migrated.json()
    }
    if (importBrowserPreferences) {
      const legacy = legacyBrowserSettings(localStorage)
      if (Object.keys(legacy).length) {
        const migrated = await fetch(`${BACKEND_URL}/api/users/settings/browser-migration`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', ..._authHeaders() }, body: JSON.stringify(legacy),
        })
        if (!migrated.ok) throw new Error('Could not import saved browser preferences')
        settings = await migrated.json()
      }
    }
    if (importBrowserPreferences) cacheSharedSettings(settings, localStorage)
    // Cache only explicitly configured values; a default must not become a legacy override.
    if (settings.target_deviation_configured) localStorage.setItem('targetDeviationPct', String((settings.target_deviation_pct ?? 0.01) * 100))
    window.dispatchEvent(new CustomEvent("execution-gap-settings", { detail: settings }))
    const renderer=publishRenderer(settings.website_chart_renderer,rendererOwner,rendererVersion)
    if(renderer!==undefined&&renderer!==(settings.website_chart_renderer??'lightweight'))settings={...settings,website_chart_renderer:renderer}
    publishAnalysisRenderer(settings.website_analysis_chart_renderer,rendererOwner)
    publishAnalysisLabelView(settings.analysis_label_view)
    publishAnalysisPnlMode(settings.desktop_pnl_display_mode)
    return settings
  },

  async updateUserSettings(settings: Partial<UserSettingsResponse>): Promise<UserSettingsResponse> {
    const rendererOwner=rendererAccountKey()
    const res = await fetch(`${BACKEND_URL}/api/users/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(settings),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.detail || `Update user settings failed: ${res.status}`)
    if(settings.website_chart_renderer!==undefined&&data?.website_chart_renderer!==settings.website_chart_renderer)throw new Error('Backend did not confirm the chart renderer setting; update the backend before selecting KLine.')
    if(settings.website_analysis_chart_renderer!==undefined&&data?.website_analysis_chart_renderer!==settings.website_analysis_chart_renderer)throw new Error('Backend did not confirm the Analysis chart renderer setting; update the backend before selecting KLine.')
    cacheSharedSettings(data, localStorage)
    publishRenderer(data.website_chart_renderer,rendererOwner)
    publishAnalysisRenderer(data.website_analysis_chart_renderer,rendererOwner)
    publishAnalysisLabelView(data.analysis_label_view)
    publishAnalysisPnlMode(data.desktop_pnl_display_mode)
    window.dispatchEvent(new CustomEvent("execution-gap-settings", { detail: data }))
    return data
  },

  // ── Kotak Neo ──────────────────────────────────────────────────────────────

  async kotakLogin(totp: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/kotak/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ totp }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Kotak login failed: ${res.status}`)
    }
  },

  async kotakStatus(): Promise<{ authenticated: boolean; broker: string }> {
    const res = await fetch(`${BACKEND_URL}/api/kotak/status`, {
      headers: _authHeaders(),
    })
    if (!res.ok) return { authenticated: false, broker: 'KotakNeo' }
    return res.json()
  },

  async kotakFunds(): Promise<{ balance: number }> {
    const res = await fetch(`${BACKEND_URL}/api/kotak/funds`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Kotak funds fetch failed: ${res.status}`)
    return res.json()
  },

  async kotakOrderHistory(): Promise<{ orders: Record<string, unknown>[] }> {
    const res = await fetch(`${BACKEND_URL}/api/kotak/order-history`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Kotak order history failed: ${res.status}`)
    return res.json()
  },

  async reconcileKotakOrders(sessionId: string): Promise<BrokerSnapshot> {
    const res = await fetch(
      `${BACKEND_URL}/api/brokers/${encodeURIComponent(sessionId)}/refresh`,
      { method: 'POST', signal: controlSignal(), headers: _authHeaders() }
    )
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Kotak reconcile failed: ${res.status}`)
    }
    const snapshot = await res.json()
    if (!isBrokerSnapshot(snapshot)) throw new Error('Incomplete broker history response; existing trading state retained')
    return snapshot
  },

  async checkRealTradingAccess(): Promise<{ has_access: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/kotak/check-access`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new ApiError(`Real trading access check failed: ${res.status}`, res.status)
    return res.json()
  },

  // ── Real Trading Whitelist (admin) ─────────────────────────────────────────

  async getRealTradingWhitelist(): Promise<{ email: string; added_at?: string }[]> {
    const res = await fetch(`${BACKEND_URL}/api/admin/real-trading/whitelist`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Whitelist fetch failed: ${res.status}`)
    return res.json()
  },

  async addToRealTradingWhitelist(email: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/admin/real-trading/whitelist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ email }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Add to whitelist failed: ${res.status}`)
    }
  },

  async removeFromRealTradingWhitelist(email: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/admin/real-trading/whitelist/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok && res.status !== 204) throw new Error(`Remove from whitelist failed: ${res.status}`)
  },

  // ── Live streaming source (admin) ──────────────────────────────────────────

  async getHistoricalSource(): Promise<{ source: 'breeze' | 'kite' | 'kotak'; allow_fallback: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/admin/historical-source`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`Historical settings fetch failed: ${res.status}`)
    return res.json()
  },

  async setHistoricalSource(source: 'breeze' | 'kite' | 'kotak', allow_fallback: boolean): Promise<{ source: 'breeze' | 'kite' | 'kotak'; allow_fallback: boolean }> {
    const res = await fetch(`${BACKEND_URL}/api/admin/historical-source`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ source, allow_fallback }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Historical settings save failed: ${res.status}`)
    }
    return res.json()
  },

  async getFuturesRisk(): Promise<Record<string, any>> {
    const res = await fetch(`${BACKEND_URL}/api/admin/futures-risk`, {headers:_authHeaders()})
    if (!res.ok) throw new Error(`Futures settings fetch failed (${res.status})`)
    return res.json()
  },
  async setFuturesRisk(settings: Record<string, any>): Promise<Record<string, any>> {
    const res = await fetch(`${BACKEND_URL}/api/admin/futures-risk`, {method:'PUT',headers:{'Content-Type':'application/json',..._authHeaders()},body:JSON.stringify(settings)})
    if (!res.ok) {const error=await res.json().catch(()=>({}));throw new Error(error.detail??`Futures settings save failed (${res.status})`)}
    return res.json()
  },
  async getStreamSource(): Promise<{ source: 'fyers' | 'kite' | 'kotak' | 'breeze' }> {
    const res = await fetch(`${BACKEND_URL}/api/admin/stream-source`, {
      headers: _authHeaders(),
    })
    if (!res.ok) return { source: 'kite' }
    return res.json()
  },

  async setStreamSource(source: 'fyers' | 'kite' | 'kotak' | 'breeze'): Promise<{ source: string }> {
    const res = await fetch(`${BACKEND_URL}/api/admin/stream-source`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ source }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Set stream source failed: ${res.status}`)
    }
    return res.json()
  },

  // ── Breeze (ICICI Direct) ─────────────────────────────────────────────────

  async breezeStatus(): Promise<{ authenticated: boolean; broker: string }> {
    const res = await fetch(`${BACKEND_URL}/api/breeze/status`, {
      headers: _authHeaders(),
    })
    if (!res.ok) return { authenticated: false, broker: 'ICICIDirect' }
    return res.json()
  },

  // ── GuardRails ─────────────────────────────────────────────────────────────

  async triggerBlock(session_id: string): Promise<{ status: string; reason: string; until_bar: number }> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/block`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Block failed: ${res.status}`)
    }
    return res.json()
  },

  /** Switch guardrails on or off for this session only; the saved settings are not changed. Returns the live flags. */
  async setSessionGuardrails(session_id: string, guardrails: Record<string, boolean>): Promise<Record<string, boolean>> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/session`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, guardrails }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : `Guardrail change failed: ${res.status}`)
    }
    return (await res.json()).active
  },

  /** BAN Averaging for one chart of the session (CE, PE or the underlying "UL"). Returns the session's per-chart guardrail state; a refusal (a position is open) throws its reason. */
  async setChartAveraging(session_id: string, right: 'CE' | 'PE' | 'UL', enabled: boolean, mode: 'block' | 'cap'): Promise<import('../../../shared/ChartGuardrailMenu').ChartGuardrailsState> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/averaging`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, right, enabled, mode }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : `BAN Averaging change failed: ${res.status}`)
    }
    return (await res.json()).chart_guardrails
  },

  /** Lock one chart until a bar of `want` closes on a `intervalMin`-minute candle (there is no way to remove it). Returns the per-chart guardrail state. */
  async armBarLock(session_id: string, right: 'CE' | 'PE' | 'UL', want: 'bull' | 'bear', intervalMin: number): Promise<import('../../../shared/ChartGuardrailMenu').ChartGuardrailsState> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/bar-lock`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, right, want, interval_secs: intervalMin * 60 }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : `Bar lock failed: ${res.status}`)
    }
    return (await res.json()).chart_guardrails
  },

  /** Draw the Block Rectangle: refuse orders until a bar on the drawn chart closes outside the box. Replaces the previous box. */
  async setBlockRect(session_id: string, body: { right: 'CE' | 'PE' | null; strike: number | null; expiry: string | null; price_min: number; price_max: number; interval_secs: number }): Promise<BlockRect> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/block-rect`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ session_id, ...body }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(typeof data.detail === 'string' ? data.detail : `Block rectangle failed: ${res.status}`)
    }
    return (await res.json()).block_rect
  },

  async clearBlockRect(session_id: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/block-rect?session_id=${encodeURIComponent(session_id)}`, { method: 'DELETE', headers: _authHeaders() })
    if (!res.ok) throw new Error(`Could not remove the block: ${res.status}`)
  },

  async getGuardRailStatus(session_id: string): Promise<GuardRailStatusResponse> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/status?session_id=${session_id}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`GuardRail status failed: ${res.status}`)
    return res.json()
  },

  async getGuardRailSettings(): Promise<GuardRailSettings> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/settings`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`GuardRail settings failed: ${res.status}`)
    return res.json()
  },

  async updateGuardRailSettings(settings: Partial<GuardRailSettings>): Promise<GuardRailSettings> {
    const res = await fetch(`${BACKEND_URL}/api/guardrails/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(settings),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `GuardRail settings update failed: ${res.status}`)
    }
    return res.json()
  },

  // ── AI Helper ──────────────────────────────────────────────────────────────

  async aiChat(req: AIChatRequest): Promise<AIChatResponse> {
    const res = await fetch(`${AI_HELPER_URL}/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
    if (!res.ok) throw new Error(`AI chat failed: ${res.status}`)
    return res.json()
  },

  async aiGetDecisions(sessionId: string, since?: string | null): Promise<DecisionItem[]> {
    let url = `${AI_HELPER_URL}/ai/session/${encodeURIComponent(sessionId)}/decisions`
    if (since) url += `?since=${encodeURIComponent(since)}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`AI decisions fetch failed: ${res.status}`)
    return res.json()
  },

  async aiGetStrategies(userId: string): Promise<StrategyItem[]> {
    const res = await fetch(`${AI_HELPER_URL}/ai/strategies?user_id=${encodeURIComponent(userId)}`)
    if (!res.ok) throw new Error(`AI strategies fetch failed: ${res.status}`)
    const data = await res.json()
    return (data.strategies ?? []) as StrategyItem[]
  },

  async aiDeleteStrategy(userId: string, hotword: string): Promise<void> {
    const res = await fetch(
      `${AI_HELPER_URL}/ai/strategies/${encodeURIComponent(hotword)}?user_id=${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    )
    if (!res.ok) throw new Error(`AI strategy delete failed: ${res.status}`)
  },

  async aiGetCommands(sessionId: string): Promise<CommandItem[]> {
    const res = await fetch(`${AI_HELPER_URL}/ai/session/${encodeURIComponent(sessionId)}/commands`)
    if (!res.ok) throw new Error(`AI commands fetch failed: ${res.status}`)
    return res.json()
  },

  async aiCancelCommand(commandId: string, userId: string): Promise<void> {
    const res = await fetch(
      `${AI_HELPER_URL}/ai/commands/${encodeURIComponent(commandId)}?user_id=${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    )
    if (!res.ok) throw new Error(`AI command cancel failed: ${res.status}`)
  },

  // ── Pattern Library ────────────────────────────────────────────────────────

  async patternListStrategies(): Promise<{ strategies: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/strategies`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`List strategies failed: ${res.status}`)
    return res.json()
  },

  async patternListCategories(): Promise<{ categories: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/categories`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`List categories failed: ${res.status}`)
    return res.json()
  },

  async patternAddStrategy(name: string): Promise<{ strategies: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/strategies`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() }, body: JSON.stringify({ name }),
    })
    if (!res.ok) throw new Error(`Add strategy failed: ${res.status}`)
    return res.json()
  },

  async patternAddCategory(name: string): Promise<{ categories: string[] }> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/categories`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ..._authHeaders() }, body: JSON.stringify({ name }),
    })
    if (!res.ok) throw new Error(`Add category failed: ${res.status}`)
    return res.json()
  },

  async patternListCharts(strategy?: string, category?: string, topOnly?: boolean): Promise<{ charts: PatternChartMeta[] }> {
    const params = new URLSearchParams()
    if (strategy) params.set('strategy', strategy)
    if (category) params.set('category', category)
    if (topOnly) params.set('top_only', 'true')
    const q = params.toString() ? `?${params.toString()}` : ''
    const res = await fetch(`${BACKEND_URL}/api/pattern/charts${q}`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`List charts failed: ${res.status}`)
    return res.json()
  },

  async patternGetChartByDate(symbol: string, date: string, instrumentType: string, right?: string): Promise<PatternChart | null> {
    const params = new URLSearchParams({ symbol, date, instrument_type: instrumentType })
    if (right) params.set('right', right)
    const res = await fetch(`${BACKEND_URL}/api/pattern/chart/by-date?${params}`, { headers: _authHeaders() })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`Get chart by date failed: ${res.status}`)
    return res.json()
  },

  async patternGetChart(chartId: string): Promise<PatternChart> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/chart/${chartId}`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`Get chart failed: ${res.status}`)
    return res.json()
  },

  async patternCreateChart(body: {
    symbol: string; date: string; instrument_type: string;
    annotations: PatternAnnotation[]; notes: string;
    right?: string; strike?: number; strike_pe?: number;
    top_patterns?: TopPatterns;
    risk_reward_ratios?: Record<string, string>;
    interval_minutes?: number;
  }): Promise<PatternChart> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/chart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`Create chart failed: ${res.status}`)
    return res.json()
  },

  async patternUpdateChart(chartId: string, annotations: PatternAnnotation[], notes: string, topPatterns?: TopPatterns, riskRewardRatios?: Record<string, string>, intervalMinutes?: number, strikes?: { strike?: number; strike_pe?: number }): Promise<PatternChart> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/chart/${chartId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ annotations, notes, top_patterns: topPatterns, risk_reward_ratios: riskRewardRatios, interval_minutes: intervalMinutes, ...strikes }),
    })
    if (!res.ok) throw new Error(`Update chart failed: ${res.status}`)
    return res.json()
  },

  async patternDeleteChart(chartId: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/chart/${chartId}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Delete chart failed: ${res.status}`)
  },

  async patternBulkDeleteCharts(chartIds: string[]): Promise<{ deleted: string[]; failed: { chart_id: string; reason: string }[] }> {
    const res = await fetch(`${BACKEND_URL}/api/pattern/charts/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ chart_ids: chartIds }),
    })
    if (!res.ok) throw new Error(`Bulk delete failed: ${res.status}`)
    return res.json()
  },

  async patternOhlcEquity(symbol: string, date: string, intervalMinutes = 3, daysBack?: number): Promise<PatternOHLCResponse> {
    let url = `${BACKEND_URL}/api/pattern/ohlc/equity?symbol=${encodeURIComponent(symbol)}&date=${date}&interval_minutes=${intervalMinutes}`
    if (daysBack) url += `&days_back=${daysBack}`
    const res = await fetch(url, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`OHLC equity failed: ${res.status}`)
    return res.json()
  },

  async patternOhlcOptions(
    symbol: string, date: string, strike: number, expiry: string, right: string, intervalMinutes = 3, daysBack?: number,
  ): Promise<PatternOHLCResponse> {
    const params = new URLSearchParams({
      symbol, date, strike: String(strike), expiry, right, interval_minutes: String(intervalMinutes),
    })
    if (daysBack) params.set('days_back', String(daysBack))
    const res = await fetch(`${BACKEND_URL}/api/pattern/ohlc/options?${params}`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`OHLC options failed: ${res.status}`)
    return res.json()
  },

  // ── Chart Structures (Phase XIII) ──────────────────────────────────────────

  async chartStructureGetTypes(): Promise<{
    opening_types: { value: string; label: string }[]
    midday_types: { value: string; label: string }[]
    closing_types: { value: string; label: string }[]
  }> {
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/types`, { headers: _authHeaders() })
    if (!res.ok) throw new Error(`Get structure types failed: ${res.status}`)
    return res.json()
  },

  async chartStructureList(opts: {
    opening_types?: string
    midday_types?: string
    closing_types?: string
    symbol?: string
    start_date?: string
    end_date?: string
  } = {}): Promise<{ structures: ChartStructureItem[] }> {
    const params = new URLSearchParams()
    if (opts.opening_types) params.set('opening_types', opts.opening_types)
    if (opts.midday_types) params.set('midday_types', opts.midday_types)
    if (opts.closing_types) params.set('closing_types', opts.closing_types)
    if (opts.symbol) params.set('symbol', opts.symbol)
    if (opts.start_date) params.set('start_date', opts.start_date)
    if (opts.end_date) params.set('end_date', opts.end_date)
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/structures?${params}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`List structures failed: ${res.status}`)
    return res.json()
  },

  async chartStructureGet(structureId: string): Promise<ChartStructureItem> {
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/structure/${structureId}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get structure failed: ${res.status}`)
    return res.json()
  },

  async chartStructureGetOHLC(symbol: string, date: string, intervalMinutes = 3, daysBack?: number): Promise<{
    symbol: string; date: string; interval_minutes: number
    candles: OHLCCandle[]; structure: ChartStructureItem | null
  }> {
    let url = `${BACKEND_URL}/api/chart-structures/ohlc/${encodeURIComponent(symbol)}/${date}?interval_minutes=${intervalMinutes}`
    if (daysBack) url += `&days_back=${daysBack}`
    const res = await fetch(url, { headers: _authHeaders() },
    )
    if (!res.ok) throw new Error(`Structure OHLC failed: ${res.status}`)
    return res.json()
  },

  async chartStructureCreate(data: {
    symbol: string; date: string; opening_type: string; midday_type: string; closing_type: string
  }): Promise<ChartStructureItem> {
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Create structure failed: ${res.status}`)
    return res.json()
  },

  async chartStructureUpdate(structureId: string, data: {
    opening_type: string; midday_type: string; closing_type: string
  }): Promise<ChartStructureItem> {
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/structure/${structureId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Update structure failed: ${res.status}`)
    return res.json()
  },

  async chartStructureDelete(structureId: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/chart-structures/structure/${structureId}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Delete structure failed: ${res.status}`)
  },

  // ── Event Snapshots ────────────────────────────────────────────────────────

  async saveSnapshot(data: SnapshotPayload): Promise<{ event_id: string }> {
    return measureRequest('snapshot-save', async () => {
      const res = await fetch(`${BACKEND_URL}/api/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ..._authHeaders() },
        body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Save snapshot failed: ${res.status}`)
    return res.json()
    })
  },

  async getSnapshots(sessionId: string): Promise<EventSnapshot[]> {
    const res = await fetch(`${BACKEND_URL}/api/snapshots?session_id=${encodeURIComponent(sessionId)}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get snapshots failed: ${res.status}`)
    return res.json()
  },

  async getSnapshot(eventId: string, sessionId: string): Promise<EventSnapshot> {
    const res = await fetch(
      `${BACKEND_URL}/api/snapshots/${encodeURIComponent(eventId)}?session_id=${encodeURIComponent(sessionId)}`,
      { headers: _authHeaders() },
    )
    if (!res.ok) throw new Error(`Get snapshot failed: ${res.status}`)
    return res.json()
  },

  async deleteSnapshots(sessionId: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/snapshots?session_id=${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Delete snapshots failed: ${res.status}`)
  },

  // ── Fine Chart Structures ──────────────────────────────────────────────────

  async fineStructureListDefinitions(): Promise<FineDefinition[]> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/definitions`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`List fine definitions failed: ${res.status}`)
    const data = await res.json()
    return data.definitions
  },

  async fineStructureCreateDefinition(data: { name: string; sub_types: string[] }): Promise<FineDefinition> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/definition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Create fine definition failed: ${res.status}`)
    return res.json()
  },

  async fineStructureUpdateDefinition(id: string, data: { name: string; sub_types: string[] }): Promise<FineDefinition> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/definition/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Update fine definition failed: ${res.status}`)
    return res.json()
  },

  async fineStructureDeleteDefinition(id: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/definition/${id}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Delete fine definition failed: ${res.status}`)
  },

  async fineStructureListFlows(opts: { symbol?: string; start_date?: string; end_date?: string } = {}): Promise<FineFlow[]> {
    const params = new URLSearchParams()
    if (opts.symbol) params.set('symbol', opts.symbol)
    if (opts.start_date) params.set('start_date', opts.start_date)
    if (opts.end_date) params.set('end_date', opts.end_date)
    const qs = params.toString()
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/flows${qs ? '?' + qs : ''}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`List fine flows failed: ${res.status}`)
    const data = await res.json()
    return data.flows
  },

  async fineStructureGetFlow(flowId: string): Promise<FineFlow> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/flow/${flowId}`, {
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Get fine flow failed: ${res.status}`)
    return res.json()
  },

  async fineStructureCreateFlow(data: { symbol: string; date: string; steps: FlowStep[]; instrument_type?: string; right?: string | null; interval_minutes?: number }): Promise<FineFlow> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/flow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Create fine flow failed: ${res.status}`)
    return res.json()
  },

  async fineStructureUpdateFlow(flowId: string, steps: FlowStep[], intervalMinutes?: number): Promise<FineFlow> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/flow/${flowId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify({ steps, interval_minutes: intervalMinutes }),
    })
    if (!res.ok) throw new Error(`Update fine flow failed: ${res.status}`)
    return res.json()
  },

  async fineStructureDeleteFlow(flowId: string): Promise<void> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/flow/${flowId}`, {
      method: 'DELETE',
      headers: _authHeaders(),
    })
    if (!res.ok) throw new Error(`Delete fine flow failed: ${res.status}`)
  },

  async fineStructureSearch(data: {
    query_steps: { name: string; type?: string; direction?: string }[]
    symbol?: string; start_date?: string; end_date?: string; instrument_type?: string
  }): Promise<FineSearchResult[]> {
    const res = await fetch(`${BACKEND_URL}/api/fine-structures/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHeaders() },
      body: JSON.stringify(data),
    })
    if (!res.ok) throw new Error(`Search fine flows failed: ${res.status}`)
    const json = await res.json()
    return json.results
  },

  async fineStructureGetOHLC(symbol: string, date: string, intervalMinutes = 3, daysBack?: number): Promise<{
    symbol: string; date: string; interval_minutes: number
    candles: OHLCCandle[]; flow: FineFlow | null
  }> {
    let url = `${BACKEND_URL}/api/fine-structures/ohlc/${encodeURIComponent(symbol)}/${encodeURIComponent(date)}?interval_minutes=${intervalMinutes}`
    if (daysBack) url += `&days_back=${daysBack}`
    const res = await fetch(url, { headers: _authHeaders() },
    )
    if (!res.ok) throw new Error(`Get fine OHLC failed: ${res.status}`)
    return res.json()
  },

  async fineStructureGetOptionsOHLC(symbol: string, date: string, strike: number, expiry: string | undefined, right: string, intervalMinutes = 3, daysBack?: number): Promise<{
    symbol: string; date: string; interval_minutes: number
    candles: OHLCCandle[]; flow: FineFlow | null
  }> {
    const params = new URLSearchParams({
      strike: String(strike), right, interval_minutes: String(intervalMinutes),
    })
    if (expiry) params.set('expiry', expiry)
    if (daysBack) params.set('days_back', String(daysBack))
    const res = await fetch(
      `${BACKEND_URL}/api/fine-structures/ohlc-options/${encodeURIComponent(symbol)}/${encodeURIComponent(date)}?${params}`,
      { headers: _authHeaders() },
    )
    if (!res.ok) throw new Error(`Get fine options OHLC failed: ${res.status}`)
    return res.json()
  },
}

// All request failures enter the same non-blocking journal, including errors
// caught by a panel or a background chart loader. Expected lookup misses remain
// control flow, and request callers still receive the original rejection.
const notifiedApi: typeof api = new Proxy(api, {
  get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver)
    if (typeof value !== 'function') return value
    // URL construction is synchronous. Turning this helper into a Promise
    // makes EventSource request '[object Promise]' instead of the replay stream.
    if (property === 'getSSEUrl') return value.bind(target)
    return async (...args: unknown[]) => {
      const scope = getNotificationScope(); const requestContext = getNotificationContext()
      try { return await value.apply(target, args) }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const expectedMissing = ['patternGetChartByDate', 'getActiveSimulation'].includes(String(property)) &&
          ((error instanceof ApiError && error.status === 404) || /(?:^|\D)404(?:\D|$)/.test(message))
        const name = String(property)
        const source = /wallet/i.test(name) ? 'Wallet' : /settings/i.test(name) ? 'Settings' : /kotak/i.test(name) ? 'Kotak' : /order|buy|sell|square|flatten/i.test(name) ? 'Orders' : /simulation|session|group/i.test(name) ? 'Sessions' : /histor|preSession|expiry|strike|indicator|chart/i.test(name) ? 'Charts' : /behavior/i.test(name) ? 'Behavior' : /pattern|analysis|label/i.test(name) ? 'Analysis' : 'Website request'
        if (!expectedMissing && scope === getNotificationScope()) flashError(error, source, requestContext)
        throw error
      }
    }
  },
})
export default notifiedApi
