import { emptyIndexState, legOf, openIndex, seedFromTrades, stepLeg, closedRoundTripPnl, type IndexState } from './roundTripIndexer'
import { afterSavedExit } from '../../../shared/analysis/labeling/pendingExit'
import { isBrokerSnapshot } from '../brokerSnapshot'
import { mergeOpenOrders } from '../services/brokerOrderState'
import { contractPosition, unrealizedPnl, advancePositionClock, mergeConfirmedTrade, PositionSnapshot, ContractPosition } from '../services/positionAccounting'
import { refreshedSessionCapital } from '../brokerSnapshot'
import { useState, useCallback, useRef, useEffect } from 'react'
import api, { Trade, Position, Order, TickEvent, BarCandle, InsufficientFundsError, ApiError, SimulationStartResponse, SessionGroupResponse } from '../services/api'

export type SessionState = 'idle' | 'running' | 'paused' | 'ended'

export interface PendingExitRt {
  right: string | null          // null = equity, 'CE' | 'PE' for options
  round_trip_index: number
  pnl: number
  closed_at: number             // unix ms timestamp when the leg went flat
  /** The Expected pair entered for this trade (copied when the leg closes, which clears it from activeEntryStrategies). */
  expected_category?: string
  expected_strategy?: string
}

export interface ActiveEntryStrategy {
  category: string
  strategy: string
  right: string | null
}

/** One pending-exit row for a leg that just went flat; carries the Expected strategy entered for it, if any. */
export function pendingExitEntry(
  right: string | null,
  rtIndex: number,
  pnl: number,
  strategies: Record<string, ActiveEntryStrategy> | undefined,
): PendingExitRt {
  const entry = strategies?.[right ?? 'EQ']
  return {
    right,
    round_trip_index: rtIndex,
    pnl: Math.round(pnl * 100) / 100,
    closed_at: Date.now(),
    ...(entry?.strategy ? { expected_category: entry.category, expected_strategy: entry.strategy } : {}),
  }
}

const FLAT_POSITION = (symbol: string): Position => ({
  symbol, quantity: 0, avg_entry_price: 0, side: 'FLAT', entry_commission: 0,
})

export interface SimulationState {
  realClosing: boolean
  sessionId: string | null
  groupId: string | null
  group: SessionGroupResponse | null
  sessionState: SessionState
  symbol: string
  date: string
  startTime: string | null
  // Equity price (or legacy single-right options price)
  currentPrice: number
  // Options dual-stream prices
  currentPriceCE: number
  currentPricePE: number
  // Per-type latest ticks for chart routing (single latestTick gets overwritten by batching)
  latestEquityTick: TickEvent | null
  latestCETick: TickEvent | null
  latestPETick: TickEvent | null
  trades: Trade[]
  historicalTrades: Trade[]    // trades from previous sessions (same symbol+date+type)
  position: Position           // equity position
  positionCE: Position         // options CE position
  positionPE: Position         // options PE position
  contractPositions: ContractPosition[]
  positionClock: { version: number; generation: string | null; retired: string[] }
  sseUrl: string | null
  openOrders: Order[]
  walletRefreshKey: number
  orderError: string | null
  // Session instrument info
  sessionInstrumentType: 'equity' | 'options'
  sessionCapital: number
  lotSize: number
  sessionStrike: number | null
  sessionStrikeCE: number | null   // CE streaming strike (may differ from PE when OTM offset != 0)
  sessionStrikePE: number | null   // PE streaming strike
  sessionExpiry: string | null
  sessionType: string              // 'sim' | 'paper' | 'real' | 'stepwise'
  brokeragePerOrder: number        // flat brokerage per trade (from user settings)
  // Stepwise replayer state
  stepwise: boolean
  barPaused: boolean               // true when waiting for user to press Next Bar
  barIndex: number                 // current bar index (1-based)
  totalBars: number                // total bars in the day
  lastCompletedBarEquity: BarCandle | null
  lastCompletedBarCE: BarCandle | null
  lastCompletedBarPE: BarCandle | null
  // In-session trade labeling
  pendingExitLabels: PendingExitRt[]
  savedEntryRtKeys: string[]       // dedupe: "sessionId#rtIdx#right" for entries already saved
  savedExitRtKeys: string[]        // dedupe: same for exits already saved
  activeEntryStrategies: Record<string, ActiveEntryStrategy>  // keyed by 'EQ'|'CE'|'PE'
  lastStartedContext: { symbol: string; date: string; sessionType: string; instrumentType: 'equity' | 'options' } | null
  /** Set for a Strategy Practice run: its strategy (never the recorded side or marks). */
  practice: { category: string; strategy: string } | null
}

interface SessionRuntimeCache {
  latestEquityTick: TickEvent | null
  latestCETick: TickEvent | null
  latestPETick: TickEvent | null
  currentPrice: number
  currentPriceCE: number
  currentPricePE: number
  lastCompletedBarEquity: BarCandle | null
  lastCompletedBarCE: BarCandle | null
  lastCompletedBarPE: BarCandle | null
  barPaused?: boolean
  barIndex?: number
  totalBars?: number
  sessionState?: SessionState
}

export interface InstrumentConfig {
  symbol?: string
  date?: string
  instrument_type: 'equity' | 'options'
  strike?: number
  expiry?: string
  strike_ce?: number
  strike_pe?: number
  brokerage_per_order?: number
  strategy_interval_secs?: number
  session_type?: 'sim' | 'paper' | 'real' | 'stepwise'
  execution_broker?: 'kotak' | 'kite'
  allocation_pct?: number
  override?: boolean
  group_id?: string
  session_alias?: string
  /** Strategy Practice (replay or stepwise): the strategy being practised on this symbol and date. */
  practice?: { category: string; strategy: string; start_offset_min: number }
}

export function useSimulation() {
  const realStopPending = useRef(false)
  // Ref keeps the latest equity tick accessible synchronously inside buy/sell/addTradeFromSSE
  // callbacks without adding latestEquityTick to their dependency arrays.
  const latestEquityTickRef = useRef<TickEvent | null>(null)
  const attachGenerationRef = useRef(0)
  const sessionRuntimeRef = useRef<Record<string, SessionRuntimeCache>>({})
  const positionSequenceRef = useRef(0)

  const [state, setState] = useState<SimulationState>({
    realClosing: false,
    sessionId: null,
    groupId: null,
    group: null,
    sessionState: 'idle',
    symbol: 'NIFTY',
    date: '2026-05-06',
    startTime: null,
    currentPrice: 0,
    currentPriceCE: 0,
    currentPricePE: 0,
    latestEquityTick: null,
    latestCETick: null,
    latestPETick: null,
    trades: [],
    historicalTrades: [],
    position: FLAT_POSITION('NIFTY'),
    positionCE: FLAT_POSITION('NIFTY'),
    positionPE: FLAT_POSITION('NIFTY'),
    contractPositions: [], positionClock: { version: -1, generation: null, retired: [] },
    sseUrl: null,
    openOrders: [],
    walletRefreshKey: 0,
    orderError: null,
    sessionInstrumentType: 'equity',
    sessionCapital: 0,
    lotSize: 1,
    sessionStrike: null,
    sessionStrikeCE: null,
    sessionStrikePE: null,
    sessionExpiry: null,
    sessionType: 'sim',
    brokeragePerOrder: 0,
    stepwise: false,
    barPaused: false,
    barIndex: 0,
    totalBars: 0,
    lastCompletedBarEquity: null,
    lastCompletedBarCE: null,
    lastCompletedBarPE: null,
    pendingExitLabels: [],
    savedEntryRtKeys: [],
    savedExitRtKeys: [],
    activeEntryStrategies: {},
    lastStartedContext: null,
    practice: null,
  })

  const applyPositionSnapshot = useCallback((snapshot: PositionSnapshot) => {
    if (snapshot.calculation_verified === false) return
    positionSequenceRef.current++
    setState(s => {
      if (s.sessionId !== snapshot.session_id || s.sessionType !== 'real') return s
      const clock = advancePositionClock(s.positionClock, snapshot)
      if (!clock) return s
      return { ...s, positionClock: clock, contractPositions: snapshot.positions,
        position: contractPosition(s.symbol, snapshot.positions, null, null, null),
        positionCE: contractPosition(s.symbol, snapshot.positions, 'CE', s.sessionStrikeCE, s.sessionExpiry),
        positionPE: contractPosition(s.symbol, snapshot.positions, 'PE', s.sessionStrikePE, s.sessionExpiry),
        trades: snapshot.trades ?? (snapshot.trade ? mergeConfirmedTrade(s.trades, snapshot.trade) : s.trades),
        openOrders: snapshot.application_orders ? mergeOpenOrders(s.openOrders, snapshot.application_orders, true) : s.openOrders,
      }
    })
  }, [])

  const activateSession = useCallback(async (res: SimulationStartResponse) => {
    const generation = ++attachGenerationRef.current
    positionSequenceRef.current++
    const sym = res.symbol
    const instrumentType = (res.instrument_type as 'equity' | 'options') || 'equity'
    const sessionType = res.session_type ?? 'sim'
    const restoredState = res.state === 'paused' ? 'paused' : 'running'
    const cached = sessionRuntimeRef.current[res.session_id]
    if (cached?.latestEquityTick) latestEquityTickRef.current = cached.latestEquityTick
    else latestEquityTickRef.current = null
    setState(s => ({
      ...s,
      realClosing: res.real_closing ?? false,
      sessionId: res.session_id,
      groupId: res.group_id,
      group: s.group?.group_id === res.group_id ? s.group : null,
      sessionState: restoredState,
      symbol: sym,
      date: res.date,
      startTime: res.start_time,
      sseUrl: api.getSSEUrl(res.session_id),
      latestEquityTick: cached?.latestEquityTick ?? null,
      latestCETick: cached?.latestCETick ?? null,
      latestPETick: cached?.latestPETick ?? null,
      currentPrice: cached?.currentPrice ?? 0,
      currentPriceCE: cached?.currentPriceCE ?? 0,
      currentPricePE: cached?.currentPricePE ?? 0,
      trades: [],
      historicalTrades: [],
      position: FLAT_POSITION(sym),
      positionCE: FLAT_POSITION(sym),
      positionPE: FLAT_POSITION(sym),
      contractPositions: [], positionClock: { version: -1, generation: null, retired: [] },
      openOrders: [],
      walletRefreshKey: s.walletRefreshKey + 1,
      orderError: null,
      sessionInstrumentType: instrumentType,
      sessionCapital: res.session_capital,
      lotSize: res.lot_size ?? 1,
      sessionStrike: res.strike,
      sessionStrikeCE: res.strike_ce ?? res.strike,
      sessionStrikePE: res.strike_pe ?? res.strike,
      sessionExpiry: res.expiry,
      sessionType,
      lastStartedContext: { symbol: sym, date: res.date, sessionType, instrumentType },
      practice: res.practice ?? null,
      brokeragePerOrder: res.brokerage_per_order ?? 0,
      stepwise: res.stepwise === true,
      barPaused: cached?.barPaused ?? false,
      barIndex: cached?.barIndex ?? 0,
      totalBars: res.total_bars ?? 0,
      lastCompletedBarEquity: cached?.lastCompletedBarEquity ?? null,
      lastCompletedBarCE: cached?.lastCompletedBarCE ?? null,
      lastCompletedBarPE: cached?.lastCompletedBarPE ?? null,
    }))

    // A practice run starts clean: earlier trades of that day (the server also leaves practice runs out of a day's history) stay hidden.
    if (!res.practice) api.getTradesByContext(sym, res.date, instrumentType, sessionType).then(({ trades }) => {
      if (generation !== attachGenerationRef.current) return
      setState(s => ({ ...s, historicalTrades: trades.filter(t => t.session_id !== res.session_id && (sessionType !== 'real' ||
        ((t.execution_broker ?? 'kotak').toLowerCase().replace('neo', '') === (res.execution_broker ?? 'kotak').toLowerCase().replace('neo', '')))) }))
    }).catch(() => {})

    const sequence = positionSequenceRef.current
    const [trades, posEq, posCE, posPE, openOrders] = await Promise.all([
      api.getTrades(res.session_id).catch(() => []),
      api.getPosition(res.session_id).catch(() => FLAT_POSITION(sym)),
      api.getPosition(res.session_id, 'CE').catch(() => FLAT_POSITION(sym)),
      api.getPosition(res.session_id, 'PE').catch(() => FLAT_POSITION(sym)),
      api.getOrders(res.session_id, true).catch(() => []),
    ])
    if (generation !== attachGenerationRef.current || sequence !== positionSequenceRef.current) return
    // A reloaded or resumed session already has trades: number from them so labels keep the backend's round-trip numbers.
    const seed = seedFromTrades(trades)
    indexStateRef.current = seed.state
    lastNetQtyRef.current = seed.qty
    setState(s => s.sessionId !== res.session_id ? s : ({
      ...s,
      trades,
      position: posEq,
      positionCE: posCE,
      positionPE: posPE,
      contractPositions: sessionType === 'real' ? [
        { ...posEq, right: null, strike: null, expiry: null },
        { ...posCE, right: 'CE', strike: res.strike_ce ?? res.strike, expiry: res.expiry },
        { ...posPE, right: 'PE', strike: res.strike_pe ?? res.strike, expiry: res.expiry },
      ] : s.contractPositions,
      openOrders,
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
    if (sessionType === 'real' && generation === attachGenerationRef.current) {
      const snapshot = await api.getPositionSnapshot(res.session_id)
      if (generation === attachGenerationRef.current) applyPositionSnapshot(snapshot)
    }
  }, [applyPositionSnapshot])

  const restoreActiveGroup = useCallback(async () => {
    const group = await api.getActiveSessionGroup()
    if (!group?.members.length) {
      let status
      try { status = await api.executionBrokerStatus() }
      catch (error) { if (error instanceof ApiError && (error.status === 403 || error.status === 401)) return null; throw error }
      if (!status.active_session_id) return null
      let response
      // Login attaches to a live engine; recovery/start requires an explicit action.
      try { response = await api.getActiveSimulation(status.active_session_id) }
      catch (error) { if (error instanceof ApiError && [404, 410].includes(error.status)) return null; throw error }
      await activateSession(response)
      return response
    }
    const saved = localStorage.getItem(`session-group:${group.group_id}`)
    let selected = group.members[0].session_id
    try {
      const candidate = JSON.parse(saved || '{}').selectedSessionId
      if (group.members.some(m => m.session_id === candidate)) selected = candidate
    } catch {}
    let response
    try { response = await api.getActiveSimulation(selected) }
    catch (error) { if (error instanceof ApiError && [404, 410].includes(error.status)) return null; throw error }
    await activateSession(response)
    setState(s => ({ ...s, groupId: group.group_id, group }))
    return response
  }, [activateSession])

  const selectGroupMember = useCallback(async (sessionId: string) => {
    const response = await api.getActiveSimulation(sessionId)
    await activateSession(response)
    if (response.group_id) {
      localStorage.setItem(`session-group:${response.group_id}`, JSON.stringify({ version: 2, selectedSessionId: sessionId }))
      const group = await api.getActiveSessionGroup().catch(() => null)
      setState(s => ({ ...s, groupId: response.group_id, group }))
    }
    return response
  }, [activateSession])

  const refreshGroup = useCallback(async () => {
    const group = await api.getActiveSessionGroup()
    setState(s => ({ ...s, groupId: group?.group_id ?? null, group }))
    return group
  }, [])

  const setLatestTick = useCallback((tick: TickEvent) => {
    const eventSessionId = tick.session_id
    setState(s => {
      const sid = eventSessionId ?? s.sessionId
      if (!sid) return s
      const cached = sessionRuntimeRef.current[sid] ?? {
        latestEquityTick: null,
        latestCETick: null,
        latestPETick: null,
        currentPrice: 0,
        currentPriceCE: 0,
        currentPricePE: 0,
        lastCompletedBarEquity: null,
        lastCompletedBarCE: null,
        lastCompletedBarPE: null,
      }
      const update: Partial<SessionRuntimeCache> = {}
      if (!tick.right) {
        update.currentPrice = tick.close
        update.latestEquityTick = tick
      } else if (tick.right === 'CE') {
        update.currentPriceCE = tick.close
        update.latestCETick = tick
      } else if (tick.right === 'PE') {
        update.currentPricePE = tick.close
        update.latestPETick = tick
      }
      const nextCache = { ...cached, ...update }
      sessionRuntimeRef.current[sid] = nextCache
      if (sid !== s.sessionId) return s
      // Update ref synchronously so any concurrent buy/sell/handleOrderFilled reads the latest price.
      if (!tick.right) latestEquityTickRef.current = tick
      return { ...s, ...update }
    })
  }, [])

  const handleSessionEnded = useCallback((sessionId?: string) => {
    const sid = sessionId
    if (sid && sessionRuntimeRef.current[sid]) {
      sessionRuntimeRef.current[sid] = { ...sessionRuntimeRef.current[sid], sessionState: 'ended' }
    }
    setState(s => {
      const group = s.group ? { ...s.group, members: s.group.members.map(member =>
        member.session_id === (sid ?? s.sessionId) ? { ...member, state: 'ended' as const } : member) } : s.group
      if (sid && sid !== s.sessionId) return { ...s, group }
      return {
        ...s, group, realClosing: false, sessionState: 'ended', sseUrl: null,
        latestEquityTick: null, latestCETick: null, latestPETick: null,
      }
    })
  }, [])

  const updateSymbol = useCallback((symbol: string) => {
    setState(s => ({ ...s, symbol }))
  }, [])

  const updateDate = useCallback((date: string) => {
    setState(s => ({ ...s, date }))
  }, [])

  const updateSessionStrike = useCallback((right: 'CE' | 'PE', strike: number) => {
    setState(s => {
      const clearCE = right === 'CE'
      if (s.sessionId && sessionRuntimeRef.current[s.sessionId]) {
        const cached = sessionRuntimeRef.current[s.sessionId]
        sessionRuntimeRef.current[s.sessionId] = {
          ...cached,
          ...(clearCE
            ? { currentPriceCE: 0, latestCETick: null, lastCompletedBarCE: null }
            : { currentPricePE: 0, latestPETick: null, lastCompletedBarPE: null }),
        }
      }
      return {
        ...s,
        sessionStrikeCE: clearCE ? strike : s.sessionStrikeCE,
        sessionStrikePE: clearCE ? s.sessionStrikePE : strike,
        ...(clearCE
          ? { currentPriceCE: 0, latestCETick: null, lastCompletedBarCE: null }
          : { currentPricePE: 0, latestPETick: null, lastCompletedBarPE: null }),
      }
    })
  }, [])

  const startSession = useCallback(async (
    startTime: string,
    speed: number,
    instrumentConfig?: InstrumentConfig,
  ) => {
    const res = await api.startSimulation({
      symbol: instrumentConfig?.symbol ?? state.symbol,
      date: instrumentConfig?.date ?? state.date,
      start_time: startTime,
      speed,
      ...(instrumentConfig || { instrument_type: 'equity' }),
    })
    await activateSession(res)
    // The start response describes the selected member; fetch the authoritative
    // member list so the switcher is available immediately after first start.
    if (res.group_id) {
      const group = await api.getActiveSessionGroup().catch(() => null)
      setState(s => s.sessionId === res.session_id && s.groupId === res.group_id
        ? { ...s, group: group?.group_id === res.group_id ? group : null } : s)
    }
    return res.session_id
  }, [state.symbol, state.date, activateSession])

  const attachToActiveSession = useCallback(async (sessionId: string, recoverReal = false) => {
    let res
    try { res = await api.getActiveSimulation(sessionId) }
    catch (error) {
      if (!recoverReal || !(error instanceof ApiError) || ![404, 410].includes(error.status)) throw error
      res = await api.recoverRealSession(sessionId)
    }
    await activateSession(res)
    return res
  }, [activateSession])

  const setRealClosing = useCallback((closing: boolean) => setState(s => ({ ...s, realClosing: closing })), [])

  const realPresenceIds = [...new Set([
    ...(state.group?.members.filter(member => member.session_type === 'real').map(member => member.session_id) ?? []),
    ...(state.sessionType === 'real' && state.sessionId && state.sessionState !== 'ended' ? [state.sessionId] : []),
  ])].sort().join('|')
  useEffect(() => {
    if (!realPresenceIds) return
    const ids = realPresenceIds.split('|')
    let active = true
    let pending = false
    const acknowledge = async () => {
      if (pending) return
      pending = true
      try { await Promise.all(ids.map(id => api.realHeartbeat(id))) }
      catch (error) { if (active) setState(s => ({ ...s, orderError: `Session connection needs attention: ${String(error)}` })) }
      finally { pending = false }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void acknowledge() }
    void acknowledge()
    const timer = window.setInterval(() => { void acknowledge() }, 180_000)
    window.addEventListener('online', acknowledge)
    document.addEventListener('visibilitychange', onVisible)
    return () => { active = false; clearInterval(timer); window.removeEventListener('online', acknowledge); document.removeEventListener('visibilitychange', onVisible) }
  }, [realPresenceIds])

  const refreshSessionData = useCallback(async () => {
    const id = state.sessionId
    if (!id) return
    if (state.sessionType === 'real') {
      const snapshot = await api.getPositionSnapshot(id)
      applyPositionSnapshot(snapshot)
      return
    }
    const sequence = positionSequenceRef.current
    const sym = state.symbol
    const [trades, posEq, posCE, posPE, openOrders] = await Promise.all([
      api.getTrades(id).catch(() => []),
      api.getPosition(id).catch(() => FLAT_POSITION(sym)),
      api.getPosition(id, 'CE').catch(() => FLAT_POSITION(sym)),
      api.getPosition(id, 'PE').catch(() => FLAT_POSITION(sym)),
      api.getOrders(id, true).catch(() => []),
    ])
    if (sequence !== positionSequenceRef.current) return
    setState(s => s.sessionId !== id ? s : ({
      ...s,
      trades,
      position: posEq,
      positionCE: posCE,
      positionPE: posPE,
      openOrders,
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
  }, [state.sessionId, state.symbol, state.sessionType, applyPositionSnapshot])

  const stopSession = useCallback(async () => {
    const id = state.sessionId
    if (id && state.sessionType === 'real') {
      if (realStopPending.current) return
      realStopPending.current = true
      try {
        const summary = await api.realCloseSummary(id)
        if (summary.restrictions_enabled !== false && !window.confirm(`Stop this Real session? ${summary.position_count} open position(s) will be closed and ${summary.pending_order_count} pending order(s) reconciled. Cancel to close them yourself. This does not lock your trading day.`)) return
        const result = await api.stopSimulation(id)
        if (result.status === 'stopped') handleSessionEnded(id)
        if (result.status === 'closing') setState(s => s.sessionId === id ? { ...s, realClosing: true } : s)
        // Enforced closure keeps its stream until broker-confirmed completion.
        return
      } catch (error) {
        setState(s => s.sessionId === id ? { ...s, orderError: String(error) } : s)
        return
      } finally { realStopPending.current = false }
    }
    // Stop must really stop: only reset the UI once the server confirmed (or
    // reports the session already gone).  A swallowed failure used to leave a
    // live backend session behind an idle-looking UI and lock the wallet.
    if (id) {
      try { await api.stopSimulation(id) } catch (error) {
        const alreadyGone = error instanceof ApiError && error.status === 404
        if (!alreadyGone) {
          setState(s => s.sessionId === id ? { ...s, orderError: String(error) } : s)
          return
        }
      }
    }
    setState(s => ({
      ...s,
      sessionId: null,
      sessionState: 'idle',
      startTime: null,
      sseUrl: null,
      currentPrice: 0,
      currentPriceCE: 0,
      currentPricePE: 0,
      latestEquityTick: null,
      latestCETick: null,
      latestPETick: null,
      trades: [],
      historicalTrades: [],
      position: FLAT_POSITION(s.symbol),
      positionCE: FLAT_POSITION(s.symbol),
      positionPE: FLAT_POSITION(s.symbol),
      openOrders: [],
    }))
  }, [state.sessionId, state.sessionType, handleSessionEnded])

  const pauseSession = useCallback(async () => {
    if (!state.sessionId) return
    await api.pauseSimulation(state.sessionId)
    setState(s => ({ ...s, sessionState: 'paused' }))
  }, [state.sessionId])

  const resumeSession = useCallback(async () => {
    if (!state.sessionId) return
    await api.resumeSimulation(state.sessionId)
    setState(s => ({ ...s, sessionState: 'running' }))
  }, [state.sessionId])

  const computeNetQty = useCallback((trades: Trade[]) => {
    let eq = 0, ce = 0, pe = 0
    for (const t of trades) {
      const sign = t.side === 'BUY' ? 1 : -1
      if (!t.right) eq += sign * t.quantity
      else if (t.right === 'CE') ce += sign * t.quantity
      else if (t.right === 'PE') pe += sign * t.quantity
    }
    return { eq, ce, pe }
  }, [])

  // Add a trade and detect RT open/close in a single setState — no separate
  // effect needed. This avoids the race where a subsequent position-update
  // setState overwrites the pendingExitLabels update.
  const addTradeAndDetectLabels = useCallback((trade: Trade) => {
    setState(s => {
      if (!s.sessionId) return { ...s, trades: [...s.trades, trade] }
      const updatedTrades = [...s.trades, trade]
      const { eq, ce, pe } = computeNetQty(updatedTrades)
      const prev = lastNetQtyRef.current
      console.log(`[LabelWatcher] addTradeAndDetect: trades=${updatedTrades.length} prev_eq=${prev.eq} cur_eq=${eq} ce=${prev.ce}->${ce} pe=${prev.pe}->${pe} counter=${indexStateRef.current.counter}`)

      let newPending = s.pendingExitLabels
      const strategiesToClear: string[] = []

      const check = (
        right: string | null,
        prevQty: number,
        curQty: number,
      ) => {
        // The number is assigned when a leg opens (as the backend does) and kept until it closes.
        const step = stepLeg(indexStateRef.current, legOf(right), prevQty, curQty)
        indexStateRef.current = step.state
        if (step.closed !== undefined) {
          strategiesToClear.push(right ?? 'EQ')
          const rtIdx = step.closed
          const legTrades = updatedTrades.filter(t => (right === null ? !t.right : t.right === right))
          const pnl = closedRoundTripPnl(legTrades)
          const key = `${s.sessionId}#${rtIdx}#${right ?? 'EQ'}`
          if (!(s.savedExitRtKeys ?? []).includes(key)) {
            console.log(`[LabelWatcher] CLOSE right=${right} rtIdx=${rtIdx} pnl=${pnl} key=${key}`)
            newPending = [...newPending, pendingExitEntry(right, rtIdx, pnl, s.activeEntryStrategies)]
          }
        }
      }

      check(null, prev.eq, eq)
      check('CE', prev.ce, ce)
      check('PE', prev.pe, pe)

      lastNetQtyRef.current = { eq, ce, pe }

      let newStrategies = s.activeEntryStrategies
      if (strategiesToClear.length > 0) {
        newStrategies = { ...newStrategies }
        for (const k of strategiesToClear) delete newStrategies[k]
      }

      return { ...s, trades: updatedTrades, pendingExitLabels: newPending, activeEntryStrategies: newStrategies }
    })
  }, [computeNetQty])

  const buy = useCallback(async (right?: string) => {
    if (!state.sessionId) return
    const resp = await api.buy(state.sessionId, right)
    if ('status' in resp && resp.status === 'broker_pending') return
    const trade = resp as import('../services/api').Trade
    if (trade.right && latestEquityTickRef.current) {
      trade.underlying_price = latestEquityTickRef.current.close
    }
    if (state.sessionType === 'real') {
      applyPositionSnapshot(await api.getPositionSnapshot(state.sessionId))
      return
    }
    const sequence = positionSequenceRef.current
    addTradeAndDetectLabels(trade)
    if (right === 'CE' || right === 'PE') {
      const pos = await api.getPosition(state.sessionId, right)
      setState(s => right === 'CE'
        ? { ...s, positionCE: pos, walletRefreshKey: s.walletRefreshKey + 1 }
        : { ...s, positionPE: pos, walletRefreshKey: s.walletRefreshKey + 1 }
      )
    } else {
      const pos = await api.getPosition(state.sessionId)
      if (sequence !== positionSequenceRef.current) return
      setState(s => s.sessionId !== state.sessionId ? s : ({ ...s, position: pos, walletRefreshKey: s.walletRefreshKey + 1 }))
    }
  }, [state.sessionId, state.sessionType, applyPositionSnapshot, addTradeAndDetectLabels])

  const sell = useCallback(async (right?: string) => {
    if (!state.sessionId) return
    const resp = await api.sell(state.sessionId, right)
    if ('status' in resp && resp.status === 'broker_pending') return
    const trade = resp as import('../services/api').Trade
    if (trade.right && latestEquityTickRef.current) {
      trade.underlying_price = latestEquityTickRef.current.close
    }
    if (state.sessionType === 'real') {
      applyPositionSnapshot(await api.getPositionSnapshot(state.sessionId))
      return
    }
    const sequence = positionSequenceRef.current
    addTradeAndDetectLabels(trade)
    if (right === 'CE' || right === 'PE') {
      const pos = await api.getPosition(state.sessionId, right)
      setState(s => right === 'CE'
        ? { ...s, positionCE: pos, walletRefreshKey: s.walletRefreshKey + 1 }
        : { ...s, positionPE: pos, walletRefreshKey: s.walletRefreshKey + 1 }
      )
    } else {
      const pos = await api.getPosition(state.sessionId)
      if (sequence !== positionSequenceRef.current) return
      setState(s => s.sessionId !== state.sessionId ? s : ({ ...s, position: pos, walletRefreshKey: s.walletRefreshKey + 1 }))
    }
  }, [state.sessionId, state.sessionType, applyPositionSnapshot, addTradeAndDetectLabels])

  const clearOrderError = useCallback(() => {
    setState(s => ({ ...s, orderError: null }))
  }, [])

  const updateOrder = useCallback(async (
    orderId: string,
    triggerPrice: number | undefined,
    limitPrice: number | undefined,
    targetDeviationPct?: number,
    quantity?: number,
  ) => {
    if (!state.sessionId) return
    const updated = await api.updateOrder(state.sessionId, orderId, triggerPrice, limitPrice, targetDeviationPct, quantity)
    setState(s => s.sessionId === state.sessionId ? ({
      ...s,
      openOrders: s.openOrders.map(o => o.order_id === orderId ? updated : o),
      walletRefreshKey: s.walletRefreshKey + 1,
    }) : s)
    return updated
  }, [state.sessionId])

  const splitOrder = useCallback(async (orderId: string, operationId: string) => {
    const sessionId = state.sessionId
    if (!sessionId) return
    const orders = await api.splitOrder(sessionId, orderId, operationId)
    setState(s => s.sessionId === sessionId ? { ...s, openOrders: mergeOpenOrders(s.openOrders, orders) } : s)
  }, [state.sessionId])

  const placeOrder = useCallback(async (
    side: 'BUY' | 'SELL',
    orderType: 'TARGET' | 'LIMIT' | 'STOPLOSS',
    price: number,
    quantity: number | null,
    opts: { target_profit_pct?: number; sizing_target_price?: number; market_order?: boolean; execute_immediately?: boolean; is_stoploss?: boolean; funds_ratio_pct?: number; risk_pct?: number; risk_ratio_pct?: number; right?: string; strike?: number; expiry?: string; target_deviation_pct?: number; entry_sl_price?: number; group_id?: string } = {},
  ) => {
    if (!state.sessionId) return
    try {
      const order = await api.placeOrder(state.sessionId, side, orderType, price, quantity, {
        ...opts,
        ...(opts.target_deviation_pct != null ? { target_deviation_pct: opts.target_deviation_pct } : {}),
      })
      setState(s => s.sessionId !== state.sessionId ? s : ({
        ...s,
        openOrders: s.openOrders.some(o => o.order_id === order.order_id)
          ? s.openOrders
          : [...s.openOrders, order],
        walletRefreshKey: s.walletRefreshKey + 1,
        orderError: null,
      }))
    } catch (err) {
      if (err instanceof InsufficientFundsError) {
        setState(s => s.sessionId !== state.sessionId ? s : ({ ...s, orderError: err.message }))
      }
      throw err
    }
  }, [state.sessionId])

  const addOpenOrder = useCallback((order: Order) => {
    setState(s => {
      return { ...s, openOrders: mergeOpenOrders(s.openOrders, [order]) }
    })
  }, [])

  const cancelOrder = useCallback(async (orderId: string, force = false) => {
    if (!state.sessionId) return
    await api.cancelOrder(state.sessionId, orderId, force)
    setState(s => s.sessionId !== state.sessionId ? s : ({
      ...s,
      openOrders: s.openOrders.filter(o => o.order_id !== orderId),
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
  }, [state.sessionId])

  const handleOrderCancelled = useCallback((orderId: string) => {
    setState(s => ({
      ...s,
      openOrders: s.openOrders.filter(o => o.order_id !== orderId),
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
  }, [])

  const handleOrderConverted = useCallback((
    orderId: string,
    newOrderType: string,
    triggerPrice: number,
    limitPrice: number,
    isStoploss: boolean,
    conversion?: Order['broker_conversion'],
  ) => {
    setState(s => ({
      ...s,
      openOrders: s.openOrders.map(o =>
        o.order_id === orderId
          ? mergeOpenOrders([o], [{ ...o, order_type: newOrderType as Order['order_type'], trigger_price: triggerPrice, limit_price: limitPrice, is_stoploss: isStoploss, broker_conversion: conversion ?? o.broker_conversion }])[0] ?? o
          : o
      ),
    }))
  }, [])

  const handleOrderFilled = useCallback(async (orderId: string, right: string | null | undefined) => {
    setState(s => ({
      ...s,
      openOrders: s.openOrders.filter(o => o.order_id !== orderId),
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
    if (!state.sessionId) return
    // Capture equity price synchronously before the async fetch so we can stamp
    // underlying_price on newly-filled CE/PE trades (backend never sets this field)
    const equityTickAtFill = latestEquityTickRef.current
    if (state.sessionType === 'real') {
      applyPositionSnapshot(await api.getPositionSnapshot(state.sessionId))
      return
    }
    const sequence = positionSequenceRef.current
    const sessionId = state.sessionId
    // Use right from the event payload — order may not be in openOrders if placed by a strategy
    const [posCE, posPE, posEq, trades] = await Promise.all([
      right === 'CE' ? api.getPosition(state.sessionId, 'CE') : Promise.resolve(null),
      right === 'PE' ? api.getPosition(state.sessionId, 'PE') : Promise.resolve(null),
      (!right) ? api.getPosition(state.sessionId) : Promise.resolve(null),
      api.getTrades(state.sessionId),
    ])
    if (sequence !== positionSequenceRef.current) return
    setState(s => {
      if (s.sessionId !== sessionId) return s
      const prevById = new Map(s.trades.map(t => [t.trade_id, t]))
      const stamped = trades.map(t => {
        const prev = prevById.get(t.trade_id)
        if (prev?.underlying_price !== undefined) return { ...t, underlying_price: prev.underlying_price }
        if (t.right && equityTickAtFill) return { ...t, underlying_price: equityTickAtFill.close }
        return t
      })
      const { eq, ce, pe } = computeNetQty(stamped)
      const prev = lastNetQtyRef.current
      let newPending = s.pendingExitLabels
      const check = (rtRight: string | null, prevQty: number, curQty: number) => {
        const step = stepLeg(indexStateRef.current, legOf(rtRight), prevQty, curQty)
        indexStateRef.current = step.state
        if (step.closed !== undefined) {
          const rtIdx = step.closed
          const legTrades = stamped.filter(t => (rtRight === null ? !t.right : t.right === rtRight))
          const pnl = closedRoundTripPnl(legTrades)
          const key = `${s.sessionId}#${rtIdx}#${rtRight ?? 'EQ'}`
          if (!(s.savedExitRtKeys ?? []).includes(key)) {
            newPending = [...newPending, pendingExitEntry(rtRight, rtIdx, pnl, s.activeEntryStrategies)]
          }
        }
      }
      check(null, prev.eq, eq); check('CE', prev.ce, ce); check('PE', prev.pe, pe)
      lastNetQtyRef.current = { eq, ce, pe }
      return {
        ...s,
        ...(posCE ? { positionCE: posCE } : {}),
        ...(posPE ? { positionPE: posPE } : {}),
        ...(posEq ? { position: posEq } : {}),
        trades: stamped,
        pendingExitLabels: newPending,
      }
    })
  }, [state.sessionId, state.sessionType, applyPositionSnapshot, computeNetQty])

  // Day P&L: realized (closed trades) + unrealized (open position), equity
  const dayPnlEquity = (() => {
    let net = 0
    for (const t of state.trades) {
      if (t.right) continue  // skip options trades
      net += t.side === 'SELL' ? t.quantity * t.price : -t.quantity * t.price
    }
    const { position, currentPrice } = state
    if (position.side !== 'FLAT' && currentPrice > 0) {
      net += (position.side === 'LONG' ? 1 : -1) * position.quantity * currentPrice
    }
    return net
  })()

  // Day P&L: CE leg
  const dayPnlCE = (() => {
    let net = 0
    for (const t of state.trades) {
      if (t.right !== 'CE') continue
      net += t.side === 'SELL' ? t.quantity * t.price : -t.quantity * t.price
    }
    const { positionCE, currentPriceCE } = state
    if (positionCE.side !== 'FLAT' && currentPriceCE > 0) {
      net += (positionCE.side === 'LONG' ? 1 : -1) * positionCE.quantity * currentPriceCE
    }
    return net
  })()

  // Day P&L: PE leg
  const dayPnlPE = (() => {
    let net = 0
    for (const t of state.trades) {
      if (t.right !== 'PE') continue
      net += t.side === 'SELL' ? t.quantity * t.price : -t.quantity * t.price
    }
    const { positionPE, currentPricePE } = state
    if (positionPE.side !== 'FLAT' && currentPricePE > 0) {
      net += (positionPE.side === 'LONG' ? 1 : -1) * positionPE.quantity * currentPricePE
    }
    return net
  })()

  const dayPnl = state.sessionInstrumentType === 'options' ? dayPnlCE + dayPnlPE : dayPnlEquity

  const pnlEquity = unrealizedPnl(state.position, state.currentPrice, state.brokeragePerOrder) ?? 0
  const pnlCE = unrealizedPnl(state.positionCE, state.currentPriceCE, state.brokeragePerOrder) ?? 0
  const pnlPE = unrealizedPnl(state.positionPE, state.currentPricePE, state.brokeragePerOrder) ?? 0

  const pnlOptions = pnlCE + pnlPE

  const pnl = state.sessionInstrumentType === 'options' ? pnlOptions : pnlEquity

  // Realized P&L from previous sessions (net of commissions) — contributes to Day P&L header
  const prevDayPnl = (() => {
    let net = 0
    for (const t of state.historicalTrades) {
      net += t.side === 'SELL' ? t.quantity * t.price : -t.quantity * t.price
      net -= (t.commission ?? 0)
    }
    return net
  })()

  const incrementWalletRefreshKey = useCallback(() => {
    setState(s => ({ ...s, walletRefreshKey: s.walletRefreshKey + 1 }))
  }, [])

  const handleBarPaused = useCallback((
    barIndex: number,
    totalBars: number,
    equity: BarCandle | null,
    ce: BarCandle | null,
    pe: BarCandle | null,
    sessionId?: string,
  ) => {
    setState(s => {
      const sid = sessionId ?? s.sessionId
      if (sid) {
        const cached = sessionRuntimeRef.current[sid] ?? {
          latestEquityTick: null,
          latestCETick: null,
          latestPETick: null,
          currentPrice: 0,
          currentPriceCE: 0,
          currentPricePE: 0,
          lastCompletedBarEquity: null,
          lastCompletedBarCE: null,
          lastCompletedBarPE: null,
        }
        sessionRuntimeRef.current[sid] = {
          ...cached,
          barPaused: true,
          barIndex,
          totalBars,
          lastCompletedBarEquity: equity ?? cached.lastCompletedBarEquity,
          lastCompletedBarCE: ce ?? cached.lastCompletedBarCE,
          lastCompletedBarPE: pe ?? cached.lastCompletedBarPE,
        }
      }
      if (sid && sid !== s.sessionId) return s
      return {
        ...s,
        barPaused: true,
        barIndex,
        totalBars,
        lastCompletedBarEquity: equity ?? s.lastCompletedBarEquity,
        lastCompletedBarCE: ce ?? s.lastCompletedBarCE,
        lastCompletedBarPE: pe ?? s.lastCompletedBarPE,
      }
    })
  }, [])

  const nextBar = useCallback(async () => {
    if (!state.sessionId || !state.stepwise) return
    setState(s => ({ ...s, barPaused: false }))
    await api.nextBar(state.sessionId)
  }, [state.sessionId, state.stepwise])

  const applyBrokerSnapshot = useCallback((sessionId: string, snapshot: import('../services/api').BrokerSnapshot) => {
    if (!isBrokerSnapshot(snapshot)) throw new Error('Incomplete broker history response; existing trading state retained')
    positionSequenceRef.current++
    setState(s => {
      if (s.sessionId !== sessionId || s.sessionType !== 'real') return s
      const clock = advancePositionClock(s.positionClock, { ...snapshot, session_id: sessionId })
      if (!clock) return s
      const findPosition = (right: string | null, strike: number | null) => contractPosition(s.symbol, snapshot.positions, right, strike, s.sessionExpiry)
      return { ...s, sessionCapital: refreshedSessionCapital(s.sessionId, sessionId, s.sessionCapital, snapshot.session_capital),
        trades: snapshot.trades, historicalTrades: [], openOrders: mergeOpenOrders(s.openOrders, snapshot.application_orders, true),
        contractPositions: snapshot.positions, positionClock: clock,
        position: findPosition(null, null), positionCE: findPosition('CE', s.sessionStrikeCE),
        positionPE: findPosition('PE', s.sessionStrikePE), walletRefreshKey: s.walletRefreshKey + 1 }
    })
  }, [])

  const applyWalletSnapshot = useCallback((sessionId: string, wallet: import('../services/api').WalletResponse) => {
    setState(s => s.sessionType !== 'real' || s.sessionId !== sessionId ? s : ({
      ...s, sessionCapital: refreshedSessionCapital(s.sessionId, sessionId, s.sessionCapital, wallet.session_capital),
    }))
  }, [])

  const setTrades = useCallback((trades: Trade[]) => {
    const equityTick = latestEquityTickRef.current
    setState(s => {
      const prevById = new Map(s.trades.map(t => [t.trade_id, t]))
      const stamped = trades.map(t => {
        const prev = prevById.get(t.trade_id)
        if (prev?.underlying_price !== undefined) return { ...t, underlying_price: prev.underlying_price }
        if (t.right && equityTick) return { ...t, underlying_price: equityTick.close }
        return t
      })
      return { ...s, trades: stamped }
    })
  }, [])

  const fetchAndUpdatePosition = useCallback(async () => {
    if (!state.sessionId) return
    if (state.sessionType === 'real') {
      applyPositionSnapshot(await api.getPositionSnapshot(state.sessionId))
      return
    }
    const sequence = positionSequenceRef.current
    const [posEq, posCE, posPE] = await Promise.all([
      api.getPosition(state.sessionId),
      api.getPosition(state.sessionId, 'CE'),
      api.getPosition(state.sessionId, 'PE'),
    ])
    if (sequence !== positionSequenceRef.current) return
    setState(s => s.sessionId !== state.sessionId ? s : ({
      ...s,
      position: posEq,
      positionCE: posCE,
      positionPE: posPE,
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
  }, [state.sessionId, state.sessionType, applyPositionSnapshot])

  const addTradeFromSSE = useCallback(async (trade: Trade) => {
    if (trade.right && latestEquityTickRef.current && trade.underlying_price === undefined) {
      trade.underlying_price = latestEquityTickRef.current.close
    }
    // Deduplicate: UI-initiated trades are already in state from api.buy/sell response.
    // Use addTradeAndDetectLabels which handles both adding the trade AND running
    // RT open/close detection in the same setState (avoids race with position update).
    setState(s => {
      if (trade.session_id !== s.sessionId) return s
      const existing = s.trades.find(t => t.trade_id === trade.trade_id || (trade.kotak_order_id && t.kotak_order_id === trade.kotak_order_id))
      if (existing) {
        if (s.sessionType !== 'real' || trade.quantity <= existing.quantity) return s
        return { ...s, trades: s.trades.map(t => t === existing ? trade : t) }
      }
      // Delegate to addTradeAndDetectLabels logic inline to keep it atomic
      const updatedTrades = [...s.trades, trade]
      if (!s.sessionId) return { ...s, trades: updatedTrades }
      const { eq, ce, pe } = computeNetQty(updatedTrades)
      const prev = lastNetQtyRef.current
      let newPending = s.pendingExitLabels
      const check = (right: string | null, prevQty: number, curQty: number) => {
        const step = stepLeg(indexStateRef.current, legOf(right), prevQty, curQty)
        indexStateRef.current = step.state
        if (step.closed !== undefined) {
          const rtIdx = step.closed
          const legTrades = updatedTrades.filter(t => (right === null ? !t.right : t.right === right))
          const pnl = closedRoundTripPnl(legTrades)
          const key = `${s.sessionId}#${rtIdx}#${right ?? 'EQ'}`
          if (!(s.savedExitRtKeys ?? []).includes(key)) {
            newPending = [...newPending, pendingExitEntry(right, rtIdx, pnl, s.activeEntryStrategies)]
          }
        }
      }
      check(null, prev.eq, eq); check('CE', prev.ce, ce); check('PE', prev.pe, pe)
      lastNetQtyRef.current = { eq, ce, pe }
      return { ...s, trades: updatedTrades, pendingExitLabels: newPending }
    })
    if (!state.sessionId) return
    if (state.sessionType === 'real') {
      applyPositionSnapshot(await api.getPositionSnapshot(state.sessionId))
      return
    }
    const sequence = positionSequenceRef.current
    const right = trade.right as string | undefined
    const [posCE, posPE, posEq] = await Promise.all([
      right === 'CE' ? api.getPosition(state.sessionId, 'CE') : Promise.resolve(null),
      right === 'PE' ? api.getPosition(state.sessionId, 'PE') : Promise.resolve(null),
      (!right) ? api.getPosition(state.sessionId) : Promise.resolve(null),
    ])
    if (sequence !== positionSequenceRef.current) return
    setState(s => s.sessionId !== trade.session_id ? s : ({
      ...s,
      walletRefreshKey: s.walletRefreshKey + 1,
      ...(posCE ? { positionCE: posCE } : {}),
      ...(posPE ? { positionPE: posPE } : {}),
      ...(posEq ? { position: posEq } : {}),
    }))
  }, [state.sessionId, state.sessionType, applyPositionSnapshot, computeNetQty])

  const bulkUpdateOrders = useCallback((updatedOrders: Order[]) => {
    if (updatedOrders.length === 0) return
    setState(s => ({
      ...s,
      openOrders: mergeOpenOrders(s.openOrders, updatedOrders),
      walletRefreshKey: s.walletRefreshKey + 1,
    }))
  }, [])

  const refreshOpenOrders = useCallback(async (sessionId: string) => {
    const orders = await api.getOrders(sessionId)
    setState(s => s.sessionId === sessionId ? { ...s, openOrders: mergeOpenOrders(s.openOrders, orders, true), walletRefreshKey: s.walletRefreshKey + 1 } : s)
  }, [])

  // ── In-session trade labeling ───────────────────────────────────────────────
  // Per-leg net-qty snapshot — detect non-zero → 0 transitions to identify
  // completed round-trips. Works for ALL session types (sim/paper/real/stepwise).
  // Refs instead of state so the watcher can read them synchronously without
  // being in the dependency array of the effect that writes them.
  const lastNetQtyRef = useRef<{ eq: number; ce: number; pe: number }>({ eq: 0, ce: 0, pe: 0 })
  const indexStateRef = useRef<IndexState>(emptyIndexState())  // numbers round trips when they open, like the backend

  // Reset label state when a new session starts or ends
  const resetLabelTracking = useCallback(() => {
    lastNetQtyRef.current = { eq: 0, ce: 0, pe: 0 }
    indexStateRef.current = emptyIndexState()
    setState(s => ({
      ...s,
      pendingExitLabels: [],
      savedEntryRtKeys: [],
      savedExitRtKeys: [],
      activeEntryStrategies: {},
    }))
  }, [])

  const getOpenRtIndex = useCallback((right: string | null): number => {
    return openIndex(indexStateRef.current, legOf(right))
  }, [])

  const recordSavedEntry = useCallback((sessionId: string, rtIndex: number, right: string | null, fields?: { expected_category: string; expected_strategy: string }) => {
    const key = `${sessionId}#${rtIndex}#${right ?? 'EQ'}`
    const strategyKey = right ?? 'EQ'
    setState(s => {
      const updates: Partial<SimulationState> = {}
      if (!s.savedEntryRtKeys.includes(key)) {
        updates.savedEntryRtKeys = [...s.savedEntryRtKeys, key]
      }
      if (fields && fields.expected_strategy) {
        updates.activeEntryStrategies = {
          ...s.activeEntryStrategies,
          [strategyKey]: { category: fields.expected_category, strategy: fields.expected_strategy, right },
        }
      }
      return Object.keys(updates).length > 0 ? { ...s, ...updates } : s
    })
  }, [])

  // `expectedSaved` false (an exit saved on a trade that never got an Expected pattern) keeps the pending row, so it stays on the
  // panel until both the Expected and the Actual strategy are entered.
  const recordSavedExit = useCallback((sessionId: string, rtIndex: number, right: string | null, expectedSaved = true) => {
    const key = `${sessionId}#${rtIndex}#${right ?? 'EQ'}`
    setState(s => {
      const filteredPending = afterSavedExit(s.pendingExitLabels, rtIndex, right, expectedSaved)
      const nextExitKeys = s.savedExitRtKeys.includes(key)
        ? s.savedExitRtKeys
        : [...s.savedExitRtKeys, key]
      return { ...s, pendingExitLabels: filteredPending, savedExitRtKeys: nextExitKeys }
    })
  }, [])

  return {
    ...state,
    pnl,
    pnlEquity,
    pnlCE,
    pnlPE,
    pnlOptions,
    dayPnl,
    dayPnlEquity,
    dayPnlCE,
    dayPnlPE,
    prevDayPnl,
    updateSymbol,
    updateDate,
    updateSessionStrike,
    startSession,
    attachToActiveSession,
    restoreActiveGroup,
    setRealClosing,
    selectGroupMember,
    refreshGroup,
    refreshSessionData,
    stopSession,
    pauseSession,
    resumeSession,
    buy,
    sell,
    setLatestTick,
    handleSessionEnded,
    placeOrder,
    updateOrder,
    splitOrder,
    bulkUpdateOrders,
    refreshOpenOrders,
    cancelOrder,
    handleOrderFilled,
    handleOrderCancelled,
    handleOrderConverted,
    addOpenOrder,
    clearOrderError,
    incrementWalletRefreshKey,
    setTrades,
    applyBrokerSnapshot,
    applyPositionSnapshot,
    applyWalletSnapshot,
    addTradeFromSSE,
    fetchAndUpdatePosition,
    handleBarPaused,
    nextBar,
    resetLabelTracking,
    getOpenRtIndex,
    recordSavedEntry,
    recordSavedExit,
  }
}
