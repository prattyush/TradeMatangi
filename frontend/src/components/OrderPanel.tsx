import { useFlashError } from '../hooks/useFlashError'
import type { TargetSize } from '../../../shared/charts/targetSize'
import { useState, useEffect, useRef } from 'react'
import { Order, Position, StrategyResponse } from '../services/api'
import { SessionState } from '../hooks/useSimulation'
import { FundsRatios, QuantityTiers } from './SettingsModal'
import ConfirmModal from './ConfirmModal'

type OrderTypeFull = 'TARGET' | 'LIMIT' | 'STOPLOSS' | 'MARKET' | 'STRAT'

interface Props {
  sessionState: SessionState
  currentPrice: number
  currentPriceCE?: number
  currentPricePE?: number
  openOrders: Order[]
  position: Position
  sizingMode: 'quantity' | 'fundsRatio' | 'riskRatio'
  fundsRatios: FundsRatios
  riskRatios: { l: number; m: number; h: number }
  quantityTiers: QuantityTiers
  highTierDisabled: boolean
  defaultSlPct: number
  sessionCapital: number
  sessionType: string
  targetDeviationPct: number   // fraction e.g. 0.01 for 1%
  onPlaceOrder: (
    side: 'BUY' | 'SELL',
    orderType: 'TARGET' | 'LIMIT' | 'STOPLOSS',
    price: number,
    quantity: number | null,
    opts: { market_order?: boolean; execute_immediately?: boolean; is_stoploss?: boolean; funds_ratio_pct?: number; risk_pct?: number; risk_ratio_pct?: number; target_deviation_pct?: number; entry_sl_price?: number; group_id?: string; right?: 'CE' | 'PE' },
  ) => Promise<void>
  onSplitOrder?: (orderId: string, operationId: string) => Promise<void>
  onCancelOrder: (orderId: string) => Promise<void>
  onForceCancelOrder?: (orderId: string) => Promise<void>
  onConvertOrder?: (orderId: string, newOrderType: 'TARGET' | 'LIMIT' | 'STOPLOSS', price?: number) => Promise<void>
  onUpdateOrder: (orderId: string, triggerPrice?: number, limitPrice?: number, quantity?: number) => Promise<void>
  // Price-pick from chart
  onRequestPricePick: (orderId: string) => void
  injectedEditPrice: { orderId: string; price: number } | null
  onRequestTpPick?: (right?: 'CE' | 'PE') => void
  injectedTpPrice?: number | null
  onRequestUtpPick?: () => void
  injectedUtpPrice?: number | null
  // Strategy props
  instrumentType?: 'equity' | 'options'
  lotSize?: number
  activeRight?: 'CE' | 'PE' | null
  positionCE?: Position
  positionPE?: Position
  runningStrategies?: StrategyResponse[]
  autostopTriggerType?: 'bar' | 'deviation'
  autostopDeviationPct?: number
  breakevenMode?: 'shift_sl' | 'limit_order'
  targetProfitBufferTicks?: number
  aggrSlOnlyInProfit?: boolean
  onStartStrategy?: (
    strategyType: 'AutoStop' | 'BreakEven' | 'AggressiveStoploss' | 'TargetProfit' | 'LockProfit' | 'RiskFreeTarget' | 'UnderlyingTargetProfit' | 'UnderlyingStoploss',
    right: 'CE' | 'PE' | null,
    opts: {
      quantity?: number
      fundsRatioPct?: number
      riskRatioPct?: number
      direction?: 'BUY' | 'SELL'
      autostop_order_type?: 'TARGET' | 'LIMIT'
      onlyInProfit?: boolean
      targetProfitValue?: number
      targetProfitSize?: TargetSize
      targetProfitIsPct?: boolean
      lockProfitValue?: number
      lockProfitIsPct?: boolean
    }
  ) => Promise<void>
  onCancelAllStrategies?: () => Promise<void>
  onCancelStrategy?: (strategyId: string) => Promise<void>
  onUpdateStrategySize?: (strategyId: string, size: TargetSize) => Promise<void>
  onUpdateStrategyPrice?: (strategyId: string, price: number) => Promise<void>
  onBulkUpdateSL?: (triggerPrice: number, right: string | null, merge: boolean) => Promise<{ updated: number; merged_from?: number; merged_to?: number; cancelled_order_ids?: string[] }>
  onBulkConvert?: (newOrderType: 'TARGET' | 'LIMIT' | 'STOPLOSS', right: string | null, price: number | undefined, merge: boolean) => Promise<{ converted: number; results?: { order_id: string; state: string; message?: string | null }[]; merged_from?: number; merged_to?: number; cancelled_order_ids?: string[] }>
  onRequestLpPick?: (right?: 'CE' | 'PE') => void
  injectedLpPrice?: number | null
  onGuardRailBlocked?: (type: 'BLOCK' | 'COOLDOWN' | 'BAN' | 'TIMING' | 'RECTANGLE' | 'AVERAGING' | 'BARLOCK', reason: string) => void
  onSnapshotEvent?: (event: { type: string; description: string; details: Record<string, unknown> }) => void
}

const RATIO_LABELS = ['L', 'M', 'H'] as const
type RatioKey = 'l' | 'm' | 'h'

function isClosingOrderForPosition(order: Order, position: Position, activeRight: 'CE' | 'PE' | null): boolean {
  return order.status === 'PENDING' &&
    (order.right ?? null) === (activeRight ?? null) &&
    position.side !== 'FLAT' &&
    ((position.side === 'LONG' && order.side === 'SELL') ||
      (position.side === 'SHORT' && order.side === 'BUY'))
}

export default function OrderPanel({
  sessionState, currentPrice: chartPrice, currentPriceCE, currentPricePE, openOrders, position,
  sizingMode, fundsRatios, riskRatios, quantityTiers, highTierDisabled, defaultSlPct, sessionCapital, sessionType, targetDeviationPct,
  onPlaceOrder, onCancelOrder, onForceCancelOrder, onSplitOrder, onConvertOrder, onUpdateOrder,
  onRequestPricePick, injectedEditPrice,
  onRequestTpPick,
  injectedTpPrice,
  onRequestUtpPick,
  injectedUtpPrice,
  instrumentType = 'equity',
  lotSize = 1,
  activeRight = null,
  positionCE,
  positionPE,
  runningStrategies = [],
  autostopTriggerType = 'bar',
  autostopDeviationPct = 1.0,
  breakevenMode = 'shift_sl',
  aggrSlOnlyInProfit = false,
  onStartStrategy,
  onCancelAllStrategies,
  onCancelStrategy,
  onUpdateStrategySize,
  onUpdateStrategyPrice,
  onBulkUpdateSL,
  onBulkConvert,
  onRequestLpPick,
  injectedLpPrice,
  onGuardRailBlocked,
  onSnapshotEvent,
}: Props) {
  const [orderType, setOrderType] = useState<OrderTypeFull>('TARGET')
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY')
  const [orderRight, setOrderRight] = useState<'CE' | 'PE'>(activeRight ?? 'CE')
  // Price of a given contract (CE/PE); falls back to the chart price for equity.
  const priceForRight = (right: string | null | undefined) =>
    instrumentType === 'options' && right
      ? (right === 'CE' ? (currentPriceCE ?? 0) : (currentPricePE ?? 0))
      : chartPrice
  // Price of the contract being ordered (the CE/PE toggle), not the active chart.
  const currentPrice = priceForRight(orderRight)
  const [price, setPrice] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [ratio, setRatio] = useState<RatioKey>('l')
  // If the High tier becomes disabled while already selected, snap back to L
  // instead of leaving a disabled-looking button still silently selected
  // (matches FloatingOrderWindow.tsx's existing equivalent effect).
  useEffect(() => {
    if (highTierDisabled) {
      if (ratio === 'h') setRatio('l')
      if (quantity === quantityTiers.h) setQuantity(quantityTiers.l)
    }
  }, [highTierDisabled, ratio, quantity, quantityTiers])
  const [slQty, setSlQty] = useState('1')
  const [splittingId, setSplittingId] = useState<string | null>(null)
  const splitRequests = useRef<Record<string, string>>({})
  const [forceConfirmOrderId, setForceConfirmOrderId] = useState<string | null>(null)
  const [forceCancelling, setForceCancelling] = useState(false)
  const forceCancel = async (orderId: string) => {
    if (!onForceCancelOrder) return
    setForceCancelling(true)
    try {
      await onForceCancelOrder(orderId)
      setForceConfirmOrderId(null)
    } catch (err) { setError(String(err)) }
    finally { setForceCancelling(false) }
  }
  const split = async (order: Order) => {
    if (!onSplitOrder || splittingId) return
    setSplittingId(order.order_id)
    setEditError(null)
    const operationId = splitRequests.current[order.order_id] ?? crypto.randomUUID()
    splitRequests.current[order.order_id] = operationId
    try {
      await onSplitOrder(order.order_id, operationId)
      delete splitRequests.current[order.order_id]
      onSnapshotEvent?.({ type: 'order_split', description: `Split ${order.side} ${order.order_type} × ${order.quantity}`, details: {
        parent_order_id: order.order_id, operation_id: operationId, quantity: order.quantity,
        trigger_price: order.trigger_price, limit_price: order.limit_price, right: order.right, strike: order.strike, expiry: order.expiry,
      } })
      setEditingOrderId(null)
    } catch (error) { setEditError(String(error)) }
    finally { setSplittingId(null) }
  }
  const slQtyStep = instrumentType === 'options' ? Math.max(1, lotSize || 1) : 1
  const slQtyMin = instrumentType === 'options' ? slQtyStep : 1
  const parsedSlQty = slQty.trim() === '' ? NaN : Number(slQty)
  const [placing, setPlacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useFlashError(error, 'OrderPanel')

  // Auto-stoploss on entry state
  const [slOnEntry, setSlOnEntry] = useState(false)
  const [entrySlPrice, setEntrySlPrice] = useState('')
  const parsedEntrySl = parseFloat(entrySlPrice)

  // AutoStop strategy SL-on-entry state (separate from trade-panel SL)
  const [autostopLimit, setAutostopLimit] = useState(false)
  const [slOnEntryAuto, setSlOnEntryAuto] = useState(false)
  const [entrySlPriceAuto, setEntrySlPriceAuto] = useState('')
  const parsedEntrySlAuto = parseFloat(entrySlPriceAuto)

  // Strategy tab state
  const [stratDirection, setStratDirection] = useState<'BUY' | 'SELL'>('BUY')
  const [stratRight, setStratRight] = useState<'CE' | 'PE'>(activeRight ?? 'CE')
  const [stratRatio, setStratRatio] = useState<RatioKey>('l')
  const [stratQty, setStratQty] = useState(1)
  useEffect(() => {
    if (highTierDisabled) {
      if (stratRatio === 'h') setStratRatio('l')
      if (stratQty === quantityTiers.h) setStratQty(quantityTiers.l)
    }
  }, [highTierDisabled, stratRatio, stratQty, quantityTiers])
  const [stratLoading, setStratLoading] = useState<string | null>(null)
  const [stratError, setStratError] = useState<string | null>(null)
  useFlashError(stratError, 'OrderPanel')
  const [cancellingAll, setCancellingAll] = useState(false)
  const [tpValue, setTpValue] = useState('')
  const [tpSize, setTpSize] = useState<TargetSize>('full')
  const [tpIsPct, setTpIsPct] = useState(false)
  const [utpValue, setUtpValue] = useState('')
  const [uslSize, setUslSize] = useState<TargetSize>('full')
  const [uslValue, setUslValue] = useState('')
  const [lpValue, setLpValue] = useState('')
  const [lpIsPct, setLpIsPct] = useState(false)
  const [rfValue, setRfValue] = useState('')

  // Batch update SL state
  const [selectedStrategy, setSelectedStrategy] = useState<string>('AutoStop')
  const [bulkSLPrice, setBulkSLPrice] = useState('')
  const [bulkUpdating, setBulkUpdating] = useState(false)
  const [bulkMerge, setBulkMerge] = useState(false)

  // Per-strategy cancel/edit state
  const [cancellingStrategyId, setCancellingStrategyId] = useState<string | null>(null)
  const [editingStrategyId, setEditingStrategyId] = useState<string | null>(null)
  const [stratEditPrice, setStratEditPrice] = useState('')
  const [stratEditUpdating, setStratEditUpdating] = useState(false)

  // Inline edit state
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null)
  const [pendingConversion, setPendingConversion] = useState<'TARGET' | 'LIMIT' | 'STOPLOSS' | null>(null)
  const [editPrice, setEditPrice] = useState('')
  const [editQty, setEditQty] = useState('')
  const [updating, setUpdating] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  useFlashError(editError, 'OrderPanel')

  const isActive = sessionState === 'running' || sessionState === 'paused'
  const hasPosition = position.side !== 'FLAT'
  const parsedPrice = parseFloat(price)
  const deviation = targetDeviationPct  // fraction
  const slCoveredQty = openOrders
    .filter(o => isClosingOrderForPosition(o, position, activeRight) && (o.is_stoploss || o.order_type === 'LIMIT'))
    .reduce((sum, o) => sum + Math.max(0, o.quantity - (o.broker_filled_quantity ?? 0)), 0)
  const slAvailableQty = Math.max(0, position.quantity - slCoveredQty)

  // When SL tab selected, lock side to opposite of position; default qty = uncovered portion
  useEffect(() => {
    if (orderType === 'STOPLOSS') {
      if (position.side === 'LONG') setSide('SELL')
      else if (position.side === 'SHORT') setSide('BUY')
      const uncoveredQty = slAvailableQty
      setSlQty(String(instrumentType === 'options'
        ? Math.floor(uncoveredQty / slQtyStep) * slQtyStep
        : uncoveredQty))
    }
  }, [orderType, position.side, position.quantity, openOrders, activeRight, instrumentType, slQtyStep, slAvailableQty])

  useEffect(() => {
    if (orderType === 'STOPLOSS' && !hasPosition) setOrderType('TARGET')
  }, [hasPosition])

  // Inject chart-picked price into the placement field
  useEffect(() => {
    if (injectedEditPrice && injectedEditPrice.orderId === '__new__') {
      setPrice(injectedEditPrice.price.toFixed(2))
    }
  }, [injectedEditPrice])

  // Inject chart-picked price into SL-on-entry field
  useEffect(() => {
    if (injectedEditPrice && injectedEditPrice.orderId === '__sl__') {
      setEntrySlPrice(injectedEditPrice.price.toFixed(2))
    }
  }, [injectedEditPrice])

  // Inject chart-picked price into AutoStop SL-on-entry field
  useEffect(() => {
    if (injectedEditPrice && injectedEditPrice.orderId === '__sl_auto__') {
      setEntrySlPriceAuto(injectedEditPrice.price.toFixed(2))
    }
  }, [injectedEditPrice])

  // Inject chart-picked price into the edit field
  useEffect(() => {
    if (injectedEditPrice && injectedEditPrice.orderId === editingOrderId) {
      setEditPrice(injectedEditPrice.price.toFixed(2))
    }
  }, [injectedEditPrice])

  // Inject chart-picked price into TP field
  useEffect(() => {
    if (injectedTpPrice != null) setTpValue(injectedTpPrice.toFixed(2))
  }, [injectedTpPrice])

  // Inject chart-picked price into UTP field
  useEffect(() => {
    if (injectedUtpPrice != null) setUtpValue(injectedUtpPrice.toFixed(2))
  }, [injectedUtpPrice])

  // Inject chart-picked price into LP field
  useEffect(() => {
    if (injectedLpPrice != null) setLpValue(injectedLpPrice.toFixed(2))
  }, [injectedLpPrice])

  const autoLimit = orderType === 'TARGET' && !isNaN(parsedPrice)
    ? side === 'BUY'
      ? (parsedPrice * (1 + deviation)).toFixed(2)
      : (parsedPrice * (1 - deviation)).toFixed(2)
    : null

  const ratioPct = fundsRatios[ratio] / 100
  const riskEntryPrice = orderType === 'MARKET'
    ? (side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation))
    : parsedPrice
  const riskStopDistance = slOnEntry && Number.isFinite(parsedEntrySl) && parsedEntrySl > 0
    ? Math.abs(riskEntryPrice - parsedEntrySl)
    : riskEntryPrice * defaultSlPct
  const minimumRisk = riskStopDistance * (instrumentType === 'options' ? Math.max(1, lotSize || 1) : 1)
  const selectedRiskBudget = sessionCapital * riskRatios[ratio] / 100
  const minimumExceedsRisk = ['paper', 'sim', 'stepwise'].includes(sessionType) && sizingMode === 'riskRatio' && orderType !== 'STOPLOSS'
    && Number.isFinite(minimumRisk) && minimumRisk > selectedRiskBudget && selectedRiskBudget > 0

  const handlePlace = async () => {
    if (orderType === 'STRAT') return
    if (orderType === 'MARKET') {
      if (currentPrice <= 0) {
        setError('Waiting for price data')
        return
      }
    } else if (isNaN(parsedPrice) || parsedPrice <= 0) {
      setError(`Enter a valid ${orderType === 'LIMIT' ? 'limit' : 'trigger'} price`)
      return
    }
    if (orderType === 'STOPLOSS') {
      const maxQty = slAvailableQty
      if (!Number.isInteger(parsedSlQty) || parsedSlQty < slQtyMin || parsedSlQty > maxQty || (instrumentType === 'options' && parsedSlQty % slQtyStep !== 0)) {
        setError(instrumentType === 'options'
          ? `SL quantity must be a multiple of ${slQtyStep} and not exceed ${maxQty}`
          : `SL quantity must be 1–${maxQty}`)
        return
      }
    }
    if (slOnEntry && orderType !== 'STOPLOSS') {
      if (!Number.isFinite(parsedEntrySl) || parsedEntrySl <= 0) {
        setError('Enter a valid stoploss price')
        return
      }
      const entryPrice = orderType === 'MARKET'
        ? (side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation))
        : parsedPrice
      if ((side === 'BUY' && parsedEntrySl >= entryPrice) || (side === 'SELL' && parsedEntrySl <= entryPrice)) {
        setError(side === 'BUY' ? 'Long stop must be below entry price' : 'Short stop must be above entry price')
        return
      }
    }
    setError(null)
    setPlacing(true)
    // Build auto-stoploss opts for TARGET / LIMIT / MARKET orders
    const entrySlOpts = { right: instrumentType === 'options' ? orderRight : undefined, market_order: orderType === 'MARKET', execute_immediately: sessionType === 'real' && orderType === 'MARKET', ...((orderType === 'TARGET' || orderType === 'LIMIT' || (orderType === 'MARKET' && slOnEntry && !isNaN(parsedEntrySl) && parsedEntrySl > 0))
      ? { entry_sl_price: slOnEntry && !isNaN(parsedEntrySl) && parsedEntrySl > 0 ? parsedEntrySl : undefined, group_id: crypto.randomUUID() }
      : {}) }
    try {
      if (orderType === 'MARKET') {
        const mktPrice = side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation)
        if (sizingMode === 'riskRatio') {
          const riskPct = riskRatios[ratio]
          await onPlaceOrder(side, 'LIMIT', mktPrice, null, { risk_pct: riskPct, ...entrySlOpts })
        } else if (sizingMode === 'fundsRatio') {
          await onPlaceOrder(side, 'LIMIT', mktPrice, null, { funds_ratio_pct: ratioPct, ...entrySlOpts })
        } else {
          await onPlaceOrder(side, 'LIMIT', mktPrice, quantity, { ...entrySlOpts })
        }
      } else if (orderType === 'STOPLOSS') {
        await onPlaceOrder(side, 'STOPLOSS', parsedPrice, parsedSlQty, { is_stoploss: true, right: instrumentType === 'options' ? orderRight : undefined })
      } else if (sizingMode === 'riskRatio') {
        const riskPct = riskRatios[ratio]
        await onPlaceOrder(side, orderType, parsedPrice, null, {
          risk_pct: riskPct,
          target_deviation_pct: deviation,
          ...entrySlOpts,
        })
      } else if (sizingMode === 'fundsRatio') {
        await onPlaceOrder(side, orderType, parsedPrice, null, {
          funds_ratio_pct: ratioPct,
          target_deviation_pct: deviation,
          ...entrySlOpts,
        })
      } else {
        await onPlaceOrder(side, orderType, parsedPrice, quantity, { target_deviation_pct: deviation, ...entrySlOpts })
      }
      setPrice('')
      setEntrySlPrice('')
      setSlOnEntry(false)
      const rightTag = instrumentType === 'options' ? ` ${orderRight}` : ''
      onSnapshotEvent?.({
        type: 'order_placed',
        description: `${side} ${orderType === 'MARKET' ? 'LIMIT(Mkt)' : orderType} @ ${orderType === 'MARKET' ? (side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation)).toFixed(2) : parsedPrice.toFixed(2)}${rightTag}`,
        details: {
          side,
          orderType: orderType === 'MARKET' ? 'LIMIT' : orderType,
          price: orderType === 'MARKET' ? (side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation)) : parsedPrice,
          quantity: orderType === 'STOPLOSS' ? parsedSlQty : quantity,
          fundsRatioPct: sizingMode === 'fundsRatio' ? ratioPct : sizingMode === 'riskRatio' ? riskRatios[ratio] / 100 : undefined,
        },
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to place order'
      if (msg.startsWith('GUARDRAIL:') && onGuardRailBlocked) {
        const reason = msg.slice('GUARDRAIL:'.length).trim()
        const type = reason.startsWith('BAN') ? 'BAN' : reason.startsWith('COOLDOWN') ? 'COOLDOWN' : reason.startsWith('TIMING') ? 'TIMING' : reason.startsWith('RECTANGLE') ? 'RECTANGLE' : reason.startsWith('AVERAGING') ? 'AVERAGING' : reason.startsWith('BARLOCK') ? 'BARLOCK' : 'BLOCK'
        onGuardRailBlocked(type, reason)
      } else {
        setError(msg)
      }
    } finally {
      setPlacing(false)
    }
  }

  const startEdit = (order: Order) => {
    const currentVal = order.order_type === 'LIMIT' ? order.limit_price : order.trigger_price
    setEditingOrderId(order.order_id)
    setEditPrice(currentVal.toFixed(2))
    setEditQty(order.is_stoploss || order.order_type === 'STOPLOSS' ? String(order.quantity) : '')
    setEditError(null)
  }

  const cancelEdit = () => {
    setEditingOrderId(null)
    setEditPrice('')
    setEditQty('')
    setEditError(null)
    setPendingConversion(null)
  }

  const saveEdit = async (order: Order) => {
    const p = parseFloat(editPrice)
    if (isNaN(p) || p <= 0) {
      setEditError('Enter a valid price')
      return
    }
    const quantityEditable = order.is_stoploss || order.order_type === 'STOPLOSS'
    const nextQty = editQty.trim() === '' ? NaN : Number(editQty)
    const quantityChanged = quantityEditable && nextQty !== order.quantity
    const coveredElsewhere = openOrders
      .filter(item => item.order_id !== order.order_id && isClosingOrderForPosition(item, position, activeRight) && (item.is_stoploss || item.order_type === 'LIMIT'))
      .reduce((sum, item) => sum + Math.max(0, item.quantity - (item.broker_filled_quantity ?? 0)), 0)
    const maxQty = Math.max(0, position.quantity - coveredElsewhere) + (order.broker_filled_quantity ?? 0)
    if (quantityChanged && (!Number.isInteger(nextQty) || nextQty < slQtyMin || nextQty <= (order.broker_filled_quantity ?? 0) || nextQty > maxQty || (instrumentType === 'options' && nextQty % slQtyStep !== 0))) {
      setEditError(`SL quantity must be ${slQtyMin}–${maxQty}${instrumentType === 'options' ? ` in lots of ${slQtyStep}` : ''}`)
      return
    }
    setUpdating(true)
    setEditError(null)
    try {
      if (pendingConversion && onConvertOrder) {
        if (quantityChanged) await onUpdateOrder(order.order_id, undefined, undefined, nextQty)
        await onConvertOrder(order.order_id, pendingConversion, p)
      } else if (order.order_type === 'LIMIT') {
        await onUpdateOrder(order.order_id, undefined, p, quantityChanged ? nextQty : undefined)
      } else {
        await onUpdateOrder(order.order_id, p, undefined, quantityChanged ? nextQty : undefined)
      }
      onSnapshotEvent?.({
        type: pendingConversion ? 'order_converted' : 'order_edited',
        description: pendingConversion
          ? `${order.order_type}→${pendingConversion} @ ${p}${order.right ? ` ${order.right}` : ''}`
          : `${order.order_type}${order.right ? ` ${order.right}` : ''} edited to ${p}`,
        details: { orderId: order.order_id, newPrice: p, conversion: pendingConversion ?? null, oldType: order.order_type },
      })
      setEditingOrderId(null)
      setEditPrice('')
      setEditQty('')
      setPendingConversion(null)
    } catch (e) {
      setEditError(e instanceof Error ? e.message : 'Update failed')
    } finally {
      setUpdating(false)
    }
  }

  // Position for the selected strategy right (options) or equity position
  const stratPosition = instrumentType === 'options'
    ? (stratRight === 'CE' ? positionCE : positionPE) ?? { side: 'FLAT', quantity: 0, avg_entry_price: 0, symbol: '' }
    : position
  const stratHasPosition = stratPosition.side !== 'FLAT'

  const handleStartStrategy = async (
    strategyType: 'AutoStop' | 'BreakEven' | 'AggressiveStoploss' | 'TargetProfit' | 'LockProfit' | 'RiskFreeTarget' | 'UnderlyingTargetProfit' | 'UnderlyingStoploss',
  ) => {
    if (!onStartStrategy) return
    setStratError(null)
    setStratLoading(strategyType)
    try {
      const right = instrumentType === 'options' ? stratRight : null
      const direction = (instrumentType === 'options') ? 'BUY' : stratDirection
      const opts = sizingMode === 'riskRatio'
        ? { riskRatioPct: riskRatios[stratRatio] / 100, direction }
        : sizingMode === 'fundsRatio'
        ? { fundsRatioPct: fundsRatios[stratRatio] / 100, direction }
        : { quantity: stratQty, direction }
      let extraOpts: Record<string, unknown> = strategyType === 'AutoStop'
        ? { autostop_order_type: autostopLimit ? 'LIMIT' : 'TARGET' } : {}
      if (strategyType === 'AutoStop' && slOnEntryAuto && !isNaN(parsedEntrySlAuto) && parsedEntrySlAuto > 0) {
        extraOpts.entry_sl_price = parsedEntrySlAuto
      }
      if (strategyType === 'TargetProfit') {
        const v = parseFloat(tpValue)
        if (isNaN(v) || v <= 0) {
          setStratError('Enter a valid target value')
          setStratLoading(null)
          return
        }
        extraOpts = { targetProfitSize: tpSize, targetProfitValue: v, targetProfitIsPct: tpIsPct }
      } else if (strategyType === 'UnderlyingTargetProfit') {
        const v = parseFloat(utpValue)
        if (isNaN(v) || v <= 0) {
          setStratError('Enter a valid underlying target price')
          setStratLoading(null)
          return
        }
        extraOpts = { targetProfitSize: tpSize, targetProfitValue: v, targetProfitIsPct: false }
      } else if (strategyType === 'UnderlyingStoploss') {
        const v = parseFloat(uslValue)
        if (isNaN(v) || v <= 0) {
          setStratError('Enter a valid underlying stoploss price')
          setStratLoading(null)
          return
        }
        extraOpts = { underlyingSlPrice: v, underlyingStoplossSize: uslSize }
      } else if (strategyType === 'LockProfit') {
        const v = parseFloat(lpValue)
        if (isNaN(v) || v <= 0) {
          setStratError('Enter a valid lock price')
          setStratLoading(null)
          return
        }
        extraOpts = { lockProfitValue: v, lockProfitIsPct: lpIsPct }
      } else if (strategyType === 'RiskFreeTarget') {
        const v = parseFloat(rfValue)
        if (isNaN(v) || v <= 0) {
          setStratError('Enter a valid target price')
          setStratLoading(null)
          return
        }
        extraOpts = { riskFreeTargetPrice: v }
      }
      await onStartStrategy(strategyType, right, { ...opts, ...extraOpts })
      setEntrySlPriceAuto('')
      setSlOnEntryAuto(false)
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to start strategy')
    } finally {
      setStratLoading(null)
    }
  }

  // Determine what type to convert an order to based on current type + position context
  const getConvertTarget = (order: Order): 'TARGET' | 'LIMIT' | 'STOPLOSS' => {
    // TARGET / STOPLOSS → always convert to LIMIT
    if (order.order_type === 'TARGET' || order.order_type === 'STOPLOSS') {
      return 'LIMIT'
    }
    // LIMIT → TARGET, unless it's an exit order for an existing position → STOPLOSS
    if (order.order_type === 'LIMIT') {
      const isExitOrder =
        (position.side === 'LONG' && order.side === 'SELL') ||
        (position.side === 'SHORT' && order.side === 'BUY')
      return isExitOrder ? 'STOPLOSS' : 'TARGET'
    }
    return 'LIMIT' // fallback
  }

  const handleCancelStrategy = async (strategyId: string) => {
    if (!onCancelStrategy) return
    setCancellingStrategyId(strategyId)
    try {
      await onCancelStrategy(strategyId)
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to cancel strategy')
    } finally {
      setCancellingStrategyId(null)
    }
  }

  const handleSaveStrategyPrice = async (strategyId: string) => {
    if (!onUpdateStrategyPrice) return
    const p = parseFloat(stratEditPrice)
    if (isNaN(p) || p <= 0) return
    setStratEditUpdating(true)
    try {
      await onUpdateStrategyPrice(strategyId, p)
      setEditingStrategyId(null)
      setStratEditPrice('')
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to update price')
    } finally {
      setStratEditUpdating(false)
    }
  }

  const handleBulkUpdateSL = async () => {
    if (!onBulkUpdateSL) return
    const p = parseFloat(bulkSLPrice)
    if (isNaN(p) || p <= 0) return
    setBulkUpdating(true)
    try {
      const right = instrumentType === 'options' ? activeRight : null
      const result = await onBulkUpdateSL(p, right ?? null, bulkMerge)
      if (bulkMerge && result.merged_from !== undefined && result.merged_to !== undefined && result.merged_from !== result.merged_to) {
        setStratError(`Merged ${result.merged_from} orders into ${result.merged_to}`)
      }
      setBulkSLPrice('')
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to bulk update SL')
    } finally {
      setBulkUpdating(false)
    }
  }

  const handleBulkConvert = async (newType: 'TARGET' | 'LIMIT' | 'STOPLOSS') => {
    if (!onBulkConvert) return
    setBulkUpdating(true)
    try {
      const right = instrumentType === 'options' ? activeRight : null
      const p = parseFloat(bulkSLPrice)
      const result = await onBulkConvert(newType, right ?? null, !isNaN(p) && p > 0 ? p : undefined, bulkMerge)
      const pending = result.results?.filter(item => ['queued', 'modifying', 'cancelling', 'replacing', 'unknown'].includes(item.state)) ?? []
      const failed = result.results?.filter(item => item.state === 'failed') ?? []
      const mergeSuffix = bulkMerge && result.merged_from !== undefined && result.merged_to !== undefined && result.merged_from !== result.merged_to
        ? `, merged ${result.merged_from} into ${result.merged_to}` : ''
      setStratError(result.results ? `${result.converted} confirmed, ${pending.length} pending, ${failed.length} failed${mergeSuffix}${failed[0]?.message ? `: ${failed[0].message}` : ''}` : null)
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to bulk convert')
    } finally {
      setBulkUpdating(false)
    }
  }

  const handleCancelAll = async () => {
    if (!onCancelAllStrategies) return
    setCancellingAll(true)
    setStratError(null)
    try {
      await onCancelAllStrategies()
    } catch (e) {
      setStratError(e instanceof Error ? e.message : 'Failed to cancel strategies')
    } finally {
      setCancellingAll(false)
    }
  }

  const btn = (label: string, active: boolean, onClick: () => void, disabled = false, color?: string) => (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        flex: 1, padding: '4px 0', fontSize: 11, fontWeight: 600,
        cursor: disabled ? 'not-allowed' : 'pointer', border: 'none',
        background: active ? (color || '#1f3a5f') : '#161b22',
        color: active ? (color ? '#fff' : '#79c0ff') : '#484f58',
        transition: 'background 0.15s',
      }}
    >
      {label}
    </button>
  )

  // L/M/H ratio picker used for Mkt and fundsRatioMode
  const ratioButtons = (
    <div style={{ display: 'flex', gap: 4 }}>
      {RATIO_LABELS.map(lbl => {
        const key = lbl.toLowerCase() as RatioKey
        const tierDisabled = key === 'h' && highTierDisabled
        return (
          <button
            key={lbl}
            disabled={!isActive || tierDisabled}
            title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined}
            onClick={() => setRatio(key)}
            style={{
              flex: 1, padding: '5px 0', fontSize: 12, fontWeight: 700,
              borderRadius: 4, cursor: isActive && !tierDisabled ? 'pointer' : 'not-allowed',
              border: `1px solid ${tierDisabled ? '#5a2a2a' : ratio === key ? '#388bfd' : '#30363d'}`,
              background: tierDisabled ? '#2a1616' : ratio === key ? '#1f3a5f' : '#161b22',
              color: tierDisabled ? '#a35a5a' : ratio === key ? '#79c0ff' : '#8b949e',
              textDecoration: tierDisabled ? 'line-through' : 'none',
            }}
          >
            {lbl}
            <span style={{ fontSize: 10, display: 'block', color: ratio === key ? '#58a6ff' : '#484f58' }}>
              {fundsRatios[key]}%
            </span>
          </button>
        )
      })}
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: '#8b949e', textTransform: 'uppercase', letterSpacing: 1 }}>
        Orders
      </div>

      {/* Tgt / Lmt / SL / Mkt / Strat toggle */}
      <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d' }}>
        {btn('Tgt', orderType === 'TARGET', () => { setOrderType('TARGET'); setPrice('') }, !isActive)}
        {btn('Lmt', orderType === 'LIMIT', () => { setOrderType('LIMIT'); setPrice('') }, !isActive)}
        {btn('SL', orderType === 'STOPLOSS',
          () => { if (hasPosition) { setOrderType('STOPLOSS'); setPrice('') } },
          !isActive || !hasPosition,
          orderType === 'STOPLOSS' ? '#8b2300' : undefined,
        )}
        {btn('Mkt', orderType === 'MARKET', () => { setOrderType('MARKET'); setPrice('') }, !isActive)}
        {btn('Strat', orderType === 'STRAT', () => { setOrderType('STRAT'); setStratError(null) }, !isActive, orderType === 'STRAT' ? '#1a3a2f' : undefined)}
      </div>

      {/* ── Strategy panel (Strat tab) ─────────────────────────────────── */}
      {orderType === 'STRAT' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>

          {/* ── Strategy Selector Dropdown ── */}
          <div style={{ borderTop: '1px solid #21262d', paddingTop: 8 }}>
            {instrumentType === 'options' && (
              <div style={{ fontSize: 10, color: '#8b949e', marginBottom: 3 }}>Options Right</div>
            )}
            {instrumentType === 'options' && (
              <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                {(['CE', 'PE'] as const).map(r => (
                  <button key={r} onClick={() => setStratRight(r)} style={{
                    flex: 1, padding: '4px 0', fontSize: 12, fontWeight: 700,
                    border: `1px solid ${stratRight === r ? '#388bfd' : '#30363d'}`,
                    borderRadius: 4, cursor: 'pointer',
                    background: stratRight === r ? '#1f3a5f' : '#161b22',
                    color: stratRight === r ? '#79c0ff' : '#8b949e',
                  }}>{r}</button>
                ))}
              </div>
            )}
            <select
              value={selectedStrategy}
              onChange={e => setSelectedStrategy(e.target.value)}
              style={{
                width: '100%', padding: '5px 6px', fontSize: 11, fontWeight: 600,
                background: '#161b22', color: '#e6edf3',
                border: '1px solid #30363d', borderRadius: 4, cursor: 'pointer',
                marginBottom: 8,
              }}
            >
              <option value="AutoStop">Entry — AutoStop</option>
              <option value="BreakEven">{stratHasPosition ? '' : '🔒 '}Exit — BreakEven</option>
              <option value="TargetProfit">{stratHasPosition ? '' : '🔒 '}Exit — Target Profit</option>
              {instrumentType === 'options' && <option value="UnderlyingTargetProfit">{stratHasPosition ? '' : '🔒 '}Exit — Underlying Target</option>}
              {instrumentType === 'options' && <option value="UnderlyingStoploss">{stratHasPosition ? '' : '🔒 '}Exit — Underlying SL</option>}
              <option value="LockProfit">{stratHasPosition ? '' : '🔒 '}Exit — Lock Profit</option>
              <option value="RiskFreeTarget">{stratHasPosition ? '' : '🔒 '}Exit — Risk-Free Target</option>
              <option value="AggressiveStoploss">{stratHasPosition ? '' : '🔒 '}Mgmt — Aggressive SL</option>
            </select>

            {/* AutoStop */}
            {selectedStrategy === 'AutoStop' && (
            <div>
              <div style={{ fontSize: 10, color: '#3fb950', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Entry Strategy
              </div>
              {instrumentType === 'equity' && (
                <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                  {(['BUY', 'SELL'] as const).map(d => (
                    <button key={d} onClick={() => setStratDirection(d)} style={{
                      flex: 1, padding: '3px 0', fontSize: 11, fontWeight: 600,
                      border: 'none', cursor: 'pointer',
                      background: stratDirection === d ? (d === 'BUY' ? '#1f6feb' : '#da3633') : '#161b22',
                      color: stratDirection === d ? '#fff' : '#8b949e',
                    }}>{d}</button>
                  ))}
                </div>
              )}
              {sizingMode === 'fundsRatio' ? (
                <div style={{ display: 'flex', gap: 3, marginBottom: 4 }}>
                  {(['l', 'm', 'h'] as RatioKey[]).map(k => {
                    const tierDisabled = k === 'h' && highTierDisabled
                    return (
                      <button key={k} disabled={tierDisabled} title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined} onClick={() => setStratRatio(k)} style={{
                        flex: 1, padding: '3px 0', fontSize: 11, fontWeight: 700,
                        border: `1px solid ${tierDisabled ? '#5a2a2a' : stratRatio === k ? '#388bfd' : '#30363d'}`,
                        borderRadius: 4, cursor: tierDisabled ? 'not-allowed' : 'pointer',
                        background: tierDisabled ? '#2a1616' : stratRatio === k ? '#1f3a5f' : '#161b22',
                        color: tierDisabled ? '#a35a5a' : stratRatio === k ? '#79c0ff' : '#8b949e',
                        textDecoration: tierDisabled ? 'line-through' : 'none',
                      }}>{k.toUpperCase()}<span style={{ fontSize: 9, display: 'block' }}>{fundsRatios[k]}%</span></button>
                    )
                  })}
                </div>
              ) : sizingMode === 'riskRatio' ? (
                <div style={{ display: 'flex', gap: 3, marginBottom: 4 }}>
                  {(['l', 'm', 'h'] as RatioKey[]).map(k => {
                    const tierDisabled = k === 'h' && highTierDisabled
                    return (
                      <button key={k} disabled={tierDisabled} title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined} onClick={() => setStratRatio(k)} style={{
                        flex: 1, padding: '3px 0', fontSize: 11, fontWeight: 700,
                        border: `1px solid ${tierDisabled ? '#5a2a2a' : stratRatio === k ? '#f0883e' : '#30363d'}`,
                        borderRadius: 4, cursor: tierDisabled ? 'not-allowed' : 'pointer',
                        background: tierDisabled ? '#2a1616' : stratRatio === k ? '#3d2200' : '#161b22',
                        color: tierDisabled ? '#a35a5a' : stratRatio === k ? '#f0883e' : '#8b949e',
                        textDecoration: tierDisabled ? 'line-through' : 'none',
                      }}>RR {riskRatios[k]}%</button>
                    )
                  })}
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 3, marginBottom: 4 }}>
                  {(['l', 'm', 'h'] as RatioKey[]).map(k => {
                    const q = quantityTiers[k]
                    const tierDisabled = k === 'h' && highTierDisabled
                    return (
                      <button key={k} disabled={tierDisabled} title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined} onClick={() => setStratQty(q)} style={{
                        flex: 1, padding: '3px 0', fontSize: 11, borderRadius: 4,
                        border: `1px solid ${tierDisabled ? '#5a2a2a' : stratQty === q ? '#388bfd' : '#30363d'}`,
                        background: tierDisabled ? '#2a1616' : stratQty === q ? '#1f3a5f' : '#161b22',
                        color: tierDisabled ? '#a35a5a' : stratQty === q ? '#79c0ff' : '#8b949e',
                        textDecoration: tierDisabled ? 'line-through' : 'none',
                        cursor: tierDisabled ? 'not-allowed' : 'pointer',
                      }}>{q}</button>
                    )
                  })}
                </div>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, marginBottom: 4 }}>
                <input type="checkbox" checked={autostopLimit} onChange={e => setAutostopLimit(e.target.checked)} />
                Limit
              </label>
              {autostopLimit && <div style={{ fontSize: 10, color: '#8b949e', marginBottom: 4 }}>At bar close, mirror the target gap to place a limit entry.</div>}
              <div style={{ fontSize: 9, color: '#484f58', marginBottom: 4 }}>
                {autostopTriggerType === 'bar'
                  ? `Trigger: ${stratDirection === 'BUY' || instrumentType === 'options' ? 'bar high' : 'bar low'}`
                  : `Trigger: close ± ${autostopDeviationPct}%`}
              </div>
              <div
                onClick={() => { setSlOnEntryAuto(v => !v); if (!slOnEntryAuto) { setEntrySlPriceAuto('') } }}
                style={{ fontSize: 10, color: '#8b949e', cursor: 'pointer', userSelect: 'none', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <span>{slOnEntryAuto ? '▼' : '▶'}</span>
                <span>Stoploss on entry</span>
                {slOnEntryAuto && parsedEntrySlAuto > 0 ? (
                  <span style={{ color: '#f0883e', fontWeight: 600 }}>@ {parsedEntrySlAuto.toFixed(2)}</span>
                ) : null}
              </div>
              {slOnEntryAuto && (
                <div style={{ marginBottom: 4, padding: '4px 6px', background: '#0d1117', borderRadius: 4, border: '1px solid #21262d' }}>
                  <div style={{ display: 'flex', gap: 3 }}>
                    <input
                      type="number"
                      value={entrySlPriceAuto}
                      onChange={e => setEntrySlPriceAuto(e.target.value)}
                      placeholder="SL Price"
                      style={{
                        flex: 1, minWidth: 0, padding: '4px 6px', background: '#161b22',
                        border: '1px solid #30363d', borderRadius: 4,
                        color: '#e6edf3', fontSize: 11, boxSizing: 'border-box',
                      }}
                    />
                    <button
                      onClick={() => onRequestPricePick?.('__sl_auto__')}
                      title="Pick SL price from chart"
                      style={{
                        padding: '3px 5px', background: '#21262d', border: '1px solid #30363d',
                        borderRadius: 4, color: '#8b949e', cursor: 'pointer', fontSize: 10,
                      }}
                    >⊕</button>
                  </div>
                </div>
              )}
              <button
                onClick={() => handleStartStrategy('AutoStop')}
                disabled={stratLoading === 'AutoStop'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: '1px solid #2ea043', borderRadius: 4, cursor: stratLoading === 'AutoStop' ? 'not-allowed' : 'pointer',
                  background: '#1f4d2e', color: '#56d364',
                }}
              >
                {stratLoading === 'AutoStop' ? 'Starting…' : autostopLimit ? '▶ Start AutoStop Limit' : '▶ Start AutoStop'}
              </button>
            </div>
            )}

            {/* BreakEven */}
            {selectedStrategy === 'BreakEven' && (
            <div>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title={breakevenMode === 'limit_order'
                  ? 'Places limit order at breakeven + buffer when reached'
                  : 'Shifts SL to breakeven + buffer when price hits threshold'}
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                {breakevenMode === 'limit_order'
                  ? 'Places limit order at breakeven + buffer when reached'
                  : 'Shifts SL to breakeven + buffer when price hits threshold'}
              </div>
              <button
                onClick={() => handleStartStrategy('BreakEven')}
                disabled={!stratHasPosition || stratLoading === 'BreakEven'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'BreakEven' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#3a2a10' : '#161b22',
                  color: stratHasPosition ? '#f0883e' : '#484f58',
                }}
              >
                {stratLoading === 'BreakEven' ? 'Starting…' : '▶ Start BreakEven'}
              </button>
            </div>
            )}

            {/* Target Profit */}
            {selectedStrategy === 'TargetProfit' && <label style={{ fontSize: 11 }}>Position size <select aria-label="Take profit position size" value={tpSize} onChange={e => setTpSize(e.target.value as TargetSize)}><option value="full">Full</option><option value="half">Half</option><option value="three_quarter">3/4</option></select></label>}
            {selectedStrategy === 'TargetProfit' && (
            <div>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title="When option price reaches target, places a LIMIT order to exit. Buffer ticks ensure trigger is past the target."
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                When price reaches target, places a LIMIT order to exit.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  type="number"
                  value={tpValue}
                  onChange={e => setTpValue(e.target.value)}
                  placeholder={tpIsPct ? '% of capital' : 'price'}
                  min={0}
                  step={tpIsPct ? 0.1 : 0.05}
                  style={{
                    width: 95, padding: '4px 6px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 4,
                    color: '#e6edf3', fontSize: 12,
                  }}
                />
                {!tpIsPct && onRequestTpPick && (
                  <button
                    onClick={() => onRequestTpPick?.(instrumentType==='options'?stratRight:undefined)}
                    title="Pick price from chart"
                    style={{
                      padding: '4px 7px', background: '#21262d',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: '#8b949e', cursor: 'pointer', fontSize: 11,
                    }}
                  >⊕</button>
                )}
                <label style={{ fontSize: 10, color: '#8b949e', display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  <input
                    type="checkbox"
                    checked={tpIsPct}
                    onChange={e => setTpIsPct(e.target.checked)}
                    style={{ accentColor: '#79c0ff' }}
                  />
                  % of Capital
                </label>
              </div>
              <button
                onClick={() => handleStartStrategy('TargetProfit')}
                disabled={!stratHasPosition || stratLoading === 'TargetProfit'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'TargetProfit' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#3a2a10' : '#161b22',
                  color: stratHasPosition ? '#f0883e' : '#484f58',
                }}
              >
                {stratLoading === 'TargetProfit' ? 'Starting…' : '▶ Start TargetProfit'}
              </button>
            </div>
            )}

            {/* Underlying Target (options only) */}
            {selectedStrategy === 'UnderlyingTargetProfit' && <label style={{ fontSize: 11 }}>Position size <select aria-label="Take profit position size" value={tpSize} onChange={e => setTpSize(e.target.value as TargetSize)}><option value="full">Full</option><option value="half">Half</option><option value="three_quarter">3/4</option></select></label>}
            {selectedStrategy === 'UnderlyingTargetProfit' && (
            <div>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title="Monitors underlying price. When reached, shifts SL to option LTP ± buffer ticks. Creates SL if none exist."
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                Monitors underlying price. When reached, shifts SL to option LTP ± buffer ticks.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  type="number"
                  value={utpValue}
                  onChange={e => setUtpValue(e.target.value)}
                  placeholder="underlying price"
                  min={0}
                  step={0.05}
                  style={{
                    width: 95, padding: '4px 6px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 4,
                    color: '#e6edf3', fontSize: 12,
                  }}
                />
                {onRequestUtpPick && (
                  <button
                    onClick={onRequestUtpPick}
                    title="Pick price from chart"
                    style={{
                      padding: '4px 7px', background: '#21262d',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: '#8b949e', cursor: 'pointer', fontSize: 11,
                    }}
                  >⊕</button>
                )}
              </div>
              <button
                onClick={() => handleStartStrategy('UnderlyingTargetProfit')}
                disabled={!stratHasPosition || stratLoading === 'UnderlyingTargetProfit'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'UnderlyingTargetProfit' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#1a2a3a' : '#161b22',
                  color: stratHasPosition ? '#58a6ff' : '#484f58',
                }}
              >
                {stratLoading === 'UnderlyingTargetProfit' ? 'Starting…' : '▶ Start Underlying Target'}
              </button>
            </div>
            )}

            {/* Underlying SL (options only) */}
            {selectedStrategy === 'UnderlyingStoploss' && (
            <div>
              <label>Exit size <select value={uslSize} onChange={e => setUslSize(e.target.value as TargetSize)}><option value="full">Full</option><option value="half">Half</option><option value="three_quarter">3/4</option></select></label>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title="Monitors underlying price. When it moves against your position, shifts SL to option LTP ± buffer ticks. Creates SL if none exist."
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                Monitors underlying price. When it moves against you, shifts SL to option LTP ± buffer ticks.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  type="number"
                  value={uslValue}
                  onChange={e => setUslValue(e.target.value)}
                  placeholder="underlying SL price"
                  min={0}
                  step={0.05}
                  style={{
                    width: 95, padding: '4px 6px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 4,
                    color: '#e6edf3', fontSize: 12,
                  }}
                />
                {onRequestUtpPick && (
                  <button
                    onClick={() => onRequestUtpPick()}
                    title="Pick price from chart"
                    style={{
                      padding: '4px 7px', background: '#21262d',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: '#8b949e', cursor: 'pointer', fontSize: 11,
                    }}
                  >⊕</button>
                )}
              </div>
              <button
                onClick={() => handleStartStrategy('UnderlyingStoploss')}
                disabled={!stratHasPosition || stratLoading === 'UnderlyingStoploss'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'UnderlyingStoploss' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#2a1a1a' : '#161b22',
                  color: stratHasPosition ? '#f85149' : '#484f58',
                }}
              >
                {stratLoading === 'UnderlyingStoploss' ? 'Starting…' : '▶ Start Underlying SL'}
              </button>
            </div>
            )}

            {/* Lock Profit */}
            {selectedStrategy === 'LockProfit' && (
            <div>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title="When price hits lock level, shifts ALL SL orders to that price (one-time). Creates SL if none exist."
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                When price hits lock level, shifts ALL SL orders to that price (one-time).
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  type="number"
                  value={lpValue}
                  onChange={e => setLpValue(e.target.value)}
                  placeholder={lpIsPct ? '% of capital' : 'price'}
                  min={0}
                  step={lpIsPct ? 0.1 : 0.05}
                  style={{
                    width: 95, padding: '4px 6px', background: '#0d1117',
                    border: '1px solid #30363d', borderRadius: 4,
                    color: '#e6edf3', fontSize: 12,
                  }}
                />
                {!lpIsPct && onRequestLpPick && (
                  <button
                    onClick={() => onRequestLpPick?.(instrumentType==='options'?stratRight:undefined)}
                    title="Pick price from chart"
                    style={{
                      padding: '4px 7px', background: '#21262d',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: '#8b949e', cursor: 'pointer', fontSize: 11,
                    }}
                  >⊕</button>
                )}
                {!lpIsPct && (
                  <button
                    onClick={() => currentPrice > 0 && setLpValue(currentPrice.toFixed(2))}
                    disabled={currentPrice <= 0}
                    title="Use last traded price"
                    style={{
                      padding: '4px 6px', background: '#21262d',
                      border: '1px solid #30363d', borderRadius: 4,
                      color: currentPrice > 0 ? '#8b949e' : '#484f58',
                      cursor: currentPrice > 0 ? 'pointer' : 'not-allowed',
                      fontSize: 10,
                    }}
                  >LTP</button>
                )}
                <label style={{ fontSize: 10, color: '#8b949e', display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  <input
                    type="checkbox"
                    checked={lpIsPct}
                    onChange={e => setLpIsPct(e.target.checked)}
                    style={{ accentColor: '#79c0ff' }}
                  />
                  %
                </label>
              </div>
              <button
                onClick={() => handleStartStrategy('LockProfit')}
                disabled={!stratHasPosition || stratLoading === 'LockProfit'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'LockProfit' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#2a1f4a' : '#161b22',
                  color: stratHasPosition ? '#b392f0' : '#484f58',
                }}
              >
                {stratLoading === 'LockProfit' ? 'Starting…' : '▶ Start Lock Profit'}
              </button>
            </div>
            )}

            {/* Risk-Free Target */}
            {selectedStrategy === 'RiskFreeTarget' && (
            <div>
              <div style={{ fontSize: 10, color: '#f0883e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Exit Strategy {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title="At the target the position stays open and a stoploss goes to breakeven + charges + 4 ticks. An existing stoploss is only moved up (long) or down (short), never loosened."
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                At the target, a stoploss goes to breakeven + charges + 4 ticks, so the trade cannot end in a loss.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  type="number"
                  aria-label="Risk-free target price"
                  value={rfValue}
                  onChange={e => setRfValue(e.target.value)}
                  placeholder="target price"
                  min={0}
                  step={0.05}
                  style={{ width: 95, padding: '4px 6px', background: '#0d1117', border: '1px solid #30363d', borderRadius: 4, color: '#e6edf3', fontSize: 12 }}
                />
                <button
                  onClick={() => currentPrice > 0 && setRfValue(currentPrice.toFixed(2))}
                  disabled={currentPrice <= 0}
                  title="Use last traded price"
                  style={{ padding: '4px 6px', background: '#21262d', border: '1px solid #30363d', borderRadius: 4, color: currentPrice > 0 ? '#8b949e' : '#484f58', cursor: currentPrice > 0 ? 'pointer' : 'not-allowed', fontSize: 10 }}
                >LTP</button>
              </div>
              <button
                onClick={() => handleStartStrategy('RiskFreeTarget')}
                disabled={!stratHasPosition || stratLoading === 'RiskFreeTarget'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'RiskFreeTarget' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#2a1f4a' : '#161b22',
                  color: stratHasPosition ? '#b392f0' : '#484f58',
                }}
              >
                {stratLoading === 'RiskFreeTarget' ? 'Starting…' : '▶ Start Risk-Free Target'}
              </button>
            </div>
            )}

            {/* Aggressive Stoploss */}
            {selectedStrategy === 'AggressiveStoploss' && (
            <div>
              <div style={{ fontSize: 10, color: '#79c0ff', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
                Trade Management {!stratHasPosition && <span style={{ fontWeight: 400, fontSize: 9 }}>(need position)</span>}
              </div>
              <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6 }}>
                <span title={`One-shot: places a STOPLOSS at 1% from bar close to lock in profit.${aggrSlOnlyInProfit ? ' Only triggers when bar closes in profit.' : ''}`}
                  style={{ cursor: 'help' }}>ⓘ</span>{' '}
                One-shot: places a STOPLOSS at 1% from bar close to lock in profit.
                {aggrSlOnlyInProfit && ' Only triggers when bar closes in profit.'}
              </div>
              <button
                onClick={() => handleStartStrategy('AggressiveStoploss')}
                disabled={!stratHasPosition || stratLoading === 'AggressiveStoploss'}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: 'none', borderRadius: 4,
                  cursor: stratHasPosition && stratLoading !== 'AggressiveStoploss' ? 'pointer' : 'not-allowed',
                  background: stratHasPosition ? '#1a2a4a' : '#161b22',
                  color: stratHasPosition ? '#79c0ff' : '#484f58',
                }}
              >
                {stratLoading === 'AggressiveStoploss' ? 'Starting…' : '▶ Start Aggressive SL'}
              </button>
            </div>
            )}
          </div>

          {/* ── Running Strategies ── */}
          {runningStrategies.length > 0 && (
            <div style={{ borderTop: '1px solid #21262d', paddingTop: 8 }}>
              <div style={{ fontSize: 10, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 5 }}>
                Running ({runningStrategies.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                {runningStrategies.map(s => {
                  const isEditing = editingStrategyId === s.strategy_id
                  const canEditPrice = s.strategy_type === 'LockProfit' || s.strategy_type === 'RiskFreeTarget' || s.strategy_type === 'TargetProfit' || s.strategy_type === 'UnderlyingTargetProfit' || s.strategy_type === 'UnderlyingStoploss'
                  return (
                    <div key={s.strategy_id} style={{ background: '#0d1117', borderRadius: 5, border: '1px solid #21262d', overflow: 'hidden' }}>
                      <div style={{ fontSize: 10, color: '#3fb950', display: 'flex', alignItems: 'center', gap: 4, padding: '4px 6px' }}>
                        <span>•</span>
                        <span style={{ flex: 1 }}>{s.strategy_type}</span>
                        {(s.strategy_type === 'TargetProfit' || s.strategy_type === 'UnderlyingTargetProfit' || s.strategy_type === 'UnderlyingStoploss') && <select aria-label="Edit take profit size" value={s.target_profit_size ?? 'full'} disabled={!onUpdateStrategySize} onChange={e => void onUpdateStrategySize?.(s.strategy_id, e.target.value as TargetSize).catch(err => setStratError(String(err)))}><option value="full">Full</option><option value="half">Half</option><option value="three_quarter">3/4</option></select>}
                        {s.right && <span style={{ color: '#58a6ff' }}>{s.right}</span>}
                        {s.triggered && (
                          <span style={{ color: '#8b949e', fontSize: 9, background: '#21262d', padding: '1px 4px', borderRadius: 3 }}>triggered</span>
                        )}
                        {canEditPrice && onUpdateStrategyPrice && !isEditing && (
                          <button
                            onClick={() => { setEditingStrategyId(s.strategy_id); setStratEditPrice('') }}
                            title="Update price"
                            style={{ background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 11, padding: '0 2px' }}
                          >✎</button>
                        )}
                        {onCancelStrategy && (
                          <button
                            onClick={() => handleCancelStrategy(s.strategy_id)}
                            disabled={cancellingStrategyId === s.strategy_id}
                            title="Cancel this strategy"
                            style={{ background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 12, padding: '0 2px' }}
                          >✕</button>
                        )}
                      </div>
                      {isEditing && (
                        <div style={{ padding: '5px 6px', borderTop: '1px solid #21262d', display: 'flex', gap: 4 }}>
                          <input
                            type="number"
                            value={stratEditPrice}
                            onChange={e => setStratEditPrice(e.target.value)}
                            placeholder="new price"
                            autoFocus
                            step={0.05}
                            style={{
                              width: 95, padding: '3px 5px', background: '#161b22',
                              border: '1px solid #388bfd', borderRadius: 4,
                              color: '#e6edf3', fontSize: 11,
                            }}
                          />
                          <button
                            onClick={() => currentPrice > 0 && setStratEditPrice(currentPrice.toFixed(2))}
                            disabled={currentPrice <= 0}
                            style={{ padding: '3px 5px', background: '#21262d', border: '1px solid #30363d', borderRadius: 4, color: '#8b949e', cursor: 'pointer', fontSize: 10 }}
                          >LTP</button>
                          <button
                            onClick={() => handleSaveStrategyPrice(s.strategy_id)}
                            disabled={stratEditUpdating}
                            style={{ padding: '3px 6px', background: '#1f6feb', border: 'none', borderRadius: 4, color: '#fff', cursor: 'pointer', fontSize: 10, fontWeight: 600 }}
                          >{stratEditUpdating ? '…' : 'Set'}</button>
                          <button
                            onClick={() => setEditingStrategyId(null)}
                            style={{ padding: '3px 5px', background: '#21262d', border: '1px solid #30363d', borderRadius: 4, color: '#8b949e', cursor: 'pointer', fontSize: 10 }}
                          >✕</button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              <button
                onClick={handleCancelAll}
                disabled={cancellingAll}
                style={{
                  width: '100%', padding: '5px 0', fontSize: 11, fontWeight: 600,
                  border: '1px solid #6e2a2a', borderRadius: 4,
                  cursor: cancellingAll ? 'not-allowed' : 'pointer',
                  background: '#21262d', color: '#f85149',
                }}
              >
                {cancellingAll ? 'Cancelling…' : '✕ Cancel All Strategies'}
              </button>
            </div>
          )}


        </div>
      )}

      {/* ── Order form (hidden when Strat tab is active) ─────────────── */}
      {orderType !== 'STRAT' && (
      <>
      {/* CE / PE toggle (options) — choose the contract without selecting a chart */}
      {instrumentType === 'options' && (
        <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d' }}>
          {(['CE', 'PE'] as const).map(r => (
            <button
              key={r}
              disabled={!isActive}
              onClick={() => setOrderRight(r)}
              title={`Place orders on ${r}`}
              style={{
                flex: 1, padding: '5px 0', fontSize: 12, fontWeight: 600,
                cursor: isActive ? 'pointer' : 'not-allowed',
                border: 'none',
                background: orderRight === r ? (r === 'CE' ? '#238636' : '#da3633') : '#161b22',
                color: orderRight === r ? '#fff' : '#8b949e',
                transition: 'background 0.15s',
              }}
            >
              {r}
            </button>
          ))}
        </div>
      )}

      {/* BUY / SELL toggle */}
      <div style={{ display: 'flex', gap: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid #30363d' }}>
        {(['BUY', 'SELL'] as const).map(s => (
          <button
            key={s}
            disabled={!isActive || orderType === 'STOPLOSS'}
            onClick={() => setSide(s)}
            style={{
              flex: 1, padding: '5px 0', fontSize: 12, fontWeight: 600,
              cursor: (isActive && orderType !== 'STOPLOSS') ? 'pointer' : 'not-allowed',
              border: 'none',
              background: side === s ? (s === 'BUY' ? '#1f6feb' : '#da3633') : '#161b22',
              color: side === s ? '#fff' : '#8b949e',
              transition: 'background 0.15s',
            }}
          >
            {s}{orderType === 'STOPLOSS' ? ' (SL)' : ''}
          </button>
        ))}
      </div>

      {/* Price input — hidden for Market orders */}
      {orderType !== 'MARKET' && (
        <div>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>
            {orderType === 'LIMIT' ? 'Limit Price' : 'Trigger / SL Price'}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
          <input
            type="number"
            value={price}
            onChange={e => setPrice(e.target.value)}
            placeholder={currentPrice > 0 ? currentPrice.toFixed(2) : '0.00'}
            disabled={!isActive}
            style={{
              flex: 1, minWidth: 0, padding: '5px 8px', background: '#0d1117',
              border: '1px solid #30363d', borderRadius: 6,
              color: '#e6edf3', fontSize: 13, boxSizing: 'border-box',
            }}
          />
          <button
            onClick={() => onRequestPricePick('__new__')}
            disabled={!isActive}
            title="Pick price from chart"
            style={{
              padding: '4px 7px', background: '#21262d',
              border: '1px solid #30363d', borderRadius: 6,
              color: isActive ? '#8b949e' : '#484f58',
              cursor: isActive ? 'pointer' : 'not-allowed', fontSize: 11,
            }}
          >⊕</button>
          <button
            onClick={() => currentPrice > 0 && setPrice(currentPrice.toFixed(2))}
            disabled={!isActive || currentPrice <= 0}
            title="Use last traded price"
            style={{
              padding: '4px 7px', background: '#21262d',
              border: '1px solid #30363d', borderRadius: 6,
              color: isActive && currentPrice > 0 ? '#8b949e' : '#484f58',
              cursor: isActive && currentPrice > 0 ? 'pointer' : 'not-allowed',
              fontSize: 10, whiteSpace: 'nowrap',
            }}
          >LTP</button>
          </div>
          {orderType === 'TARGET' && (
            <div style={{ fontSize: 10, color: '#484f58', marginTop: 2 }}>
              Exec limit: {autoLimit ?? '—'} (±{(deviation * 100).toFixed(1)}%)
            </div>
          )}
          {orderType === 'LIMIT' && (
            <div style={{ fontSize: 10, color: '#484f58', marginTop: 2 }}>
              Fills when price {side === 'BUY' ? '≤' : '≥'} {isNaN(parsedPrice) ? '—' : parsedPrice.toFixed(2)}
            </div>
          )}
          {orderType === 'STOPLOSS' && (
            <div style={{ fontSize: 10, color: '#f0883e', marginTop: 2 }}>
              Exits at market when price {side === 'SELL' ? '≤' : '≥'} trigger
            </div>
          )}
        </div>
      )}

      {/* Market info hint */}
      {orderType === 'MARKET' && (
        <div style={{ fontSize: 10, color: '#484f58' }}>
          {currentPrice > 0
            ? `Limit ${side === 'BUY' ? '≤' : '≥'} ${(side === 'BUY' ? currentPrice * (1 + deviation) : currentPrice * (1 - deviation)).toFixed(2)} (${(deviation * 100).toFixed(2)}% ${side === 'BUY' ? 'above' : 'below'} ${currentPrice.toFixed(2)})`
            : 'Waiting for price data…'}
        </div>
      )}

      {/* Quantity / FundsRatio / SL qty */}
      {orderType === 'STOPLOSS' ? (
        <div>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>
            SL Quantity (max {slAvailableQty}{instrumentType === 'options' ? `, lot ${slQtyStep}` : ''})
          </div>
          <input
            type="number"
            value={slQty}
            min={0}
            max={slAvailableQty}
            step={slQtyStep}
            onChange={e => setSlQty(e.target.value)}
            disabled={!isActive}
            style={{
              width: '100%', padding: '5px 8px', background: '#0d1117',
              border: '1px solid #30363d', borderRadius: 6,
              color: '#e6edf3', fontSize: 13, boxSizing: 'border-box',
            }}
          />
          <div style={{ fontSize: 9, color: '#484f58', marginTop: 3 }}>0 means no SL order. Positive options quantities use lot size {slQtyStep}.</div>
          {/* Split hint for large index options SL orders */}
          {instrumentType === 'options' && (() => {
            const sym = position.symbol?.toUpperCase() ?? ''
            const maxPerOrder = sym.startsWith('NIFTY') ? 1800 : sym.startsWith('SENSEX') ? 1000 : sym.startsWith('BANKNIFTY') ? 900 : null
            if (!maxPerOrder || !Number.isFinite(parsedSlQty) || parsedSlQty <= maxPerOrder) return null
            const n = Math.ceil(parsedSlQty / maxPerOrder)
            return (
              <div style={{ fontSize: 9, color: '#8b949e', marginTop: 3 }}>
                Will create {n} orders (max {maxPerOrder}/order)
              </div>
            )
          })()}
        </div>
      ) : sizingMode === 'fundsRatio' ? (
        <div>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>Capital Used</div>
          {ratioButtons}
          {instrumentType === 'equity' && (
            <div style={{ fontSize: 9, color: '#484f58', marginTop: 3 }}>
              Equity uses 5x buying power; wallet usage stays at the selected %
            </div>
          )}
        </div>
      ) : sizingMode === 'riskRatio' ? (
        <div>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>Risk Ratio</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {(['l', 'm', 'h'] as const).map(key => {
              const tierDisabled = key === 'h' && highTierDisabled
              return (
                <button
                  key={key}
                  disabled={!isActive || tierDisabled}
                  title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined}
                  onClick={() => setRatio(key)}
                  style={{
                    padding: '3px 8px', fontSize: 12, borderRadius: 4,
                    border: `1px solid ${tierDisabled ? '#5a2a2a' : ratio === key ? '#f0883e' : '#30363d'}`,
                    background: tierDisabled ? '#2a1616' : ratio === key ? '#3d2200' : '#161b22',
                    color: tierDisabled ? '#a35a5a' : ratio === key ? '#f0883e' : '#8b949e',
                    textDecoration: tierDisabled ? 'line-through' : 'none',
                    cursor: isActive && !tierDisabled ? 'pointer' : 'not-allowed',
                  }}
                >
                  RR {riskRatios[key]}%
                </button>
              )
            })}
          </div>
          {minimumExceedsRisk && (
            <div style={{ fontSize: 10, color: '#f0883e', marginTop: 4 }}>
              Minimum {instrumentType === 'options' ? 'one lot' : 'one share'} risks ₹{minimumRisk.toFixed(2)} at this stop, above the selected ₹{selectedRiskBudget.toFixed(2)} risk budget. The minimum quantity will be placed if funds and other checks allow it.
            </div>
          )}
        </div>
      ) : (
        <div>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 3 }}>Quantity</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {(['l', 'm', 'h'] as const).map(key => {
              const q = quantityTiers[key]
              const tierDisabled = key === 'h' && highTierDisabled
              return (
                <button
                  key={key}
                  disabled={!isActive || tierDisabled}
                  title={tierDisabled ? 'High tier disabled by the GuardRails BAN P&L % threshold' : undefined}
                  onClick={() => setQuantity(q)}
                  style={{
                    padding: '3px 8px', fontSize: 12, borderRadius: 4,
                    border: `1px solid ${tierDisabled ? '#5a2a2a' : quantity === q ? '#388bfd' : '#30363d'}`,
                    background: tierDisabled ? '#2a1616' : quantity === q ? '#1f3a5f' : '#161b22',
                    color: tierDisabled ? '#a35a5a' : quantity === q ? '#79c0ff' : '#8b949e',
                    textDecoration: tierDisabled ? 'line-through' : 'none',
                    cursor: isActive && !tierDisabled ? 'pointer' : 'not-allowed',
                  }}
                >
                  {q}
                </button>
              )
            })}
          </div>
        </div>
      )}



      {/* Auto-Stoploss on Entry — expandable section for TARGET / LIMIT / MARKET */}
      {isActive && (orderType === 'TARGET' || orderType === 'LIMIT' || orderType === 'MARKET') && (
        <div style={{ marginTop: 4 }}>
          <div
            onClick={() => { setSlOnEntry(v => !v); if (!slOnEntry) { setEntrySlPrice('') } }}
            style={{ fontSize: 11, color: '#8b949e', cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <span>{slOnEntry ? '▼' : '▶'}</span>
            <span>Stoploss on entry</span>
            {slOnEntry && parsedEntrySl > 0 ? (
              <span style={{ color: '#f0883e', fontWeight: 600 }}>@ {parsedEntrySl.toFixed(2)}</span>
            ) : null}
          </div>
          {slOnEntry && (
            <div style={{ marginTop: 4, padding: '6px 8px', background: '#0d1117', borderRadius: 5, border: '1px solid #21262d' }}>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  type="number"
                  value={entrySlPrice}
                  onChange={e => setEntrySlPrice(e.target.value)}
                  placeholder={currentPrice > 0 ? currentPrice.toFixed(2) : 'SL Price'}
                  disabled={!isActive}
                  style={{
                    flex: 1, minWidth: 0, padding: '5px 8px', background: '#161b22',
                    border: '1px solid #30363d', borderRadius: 6,
                    color: '#e6edf3', fontSize: 12, boxSizing: 'border-box',
                  }}
                />
                <button
                  onClick={() => onRequestPricePick('__sl__')}
                  disabled={!isActive}
                  title="Pick SL price from chart"
                  style={{
                    padding: '4px 7px', background: '#21262d', border: '1px solid #30363d',
                    borderRadius: 6, color: isActive ? '#8b949e' : '#484f58',
                    cursor: isActive ? 'pointer' : 'not-allowed', fontSize: 11,
                  }}
                >⊕</button>
                <button
                  onClick={() => currentPrice > 0 && setEntrySlPrice(currentPrice.toFixed(2))}
                  disabled={!isActive || currentPrice <= 0}
                  title="Use LTP"
                  style={{
                    padding: '4px 7px', background: '#21262d', border: '1px solid #30363d',
                    borderRadius: 6, color: isActive && currentPrice > 0 ? '#8b949e' : '#484f58',
                    cursor: isActive && currentPrice > 0 ? 'pointer' : 'not-allowed', fontSize: 10,
                  }}
                >LTP</button>
              </div>
              <div style={{ fontSize: 10, color: '#484f58', marginTop: 3 }}>
                Auto-places STOPLOSS when entry fills.
                {orderType === 'MARKET' && ' Uses market limit price for SL trigger validation.'}
              </div>
            </div>
          )}
        </div>
      )}

      <button
        disabled={!isActive || placing || (orderType === 'STOPLOSS' && (!Number.isInteger(parsedSlQty) || parsedSlQty < slQtyMin))}
        onClick={handlePlace}
        style={{
          padding: '7px 0',
          background: isActive
            ? orderType === 'STOPLOSS' ? '#8b2300'
            : side === 'BUY' ? '#1f6feb' : '#da3633'
            : '#21262d',
          color: isActive ? '#fff' : '#8b949e',
          border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600,
          cursor: isActive && !placing ? 'pointer' : 'not-allowed',
        }}
      >
        {placing ? 'Placing…'
          : orderType === 'STOPLOSS' ? `Set SL (${side} @ trigger)`
          : orderType === 'MARKET' ? `${side} Mkt [RR ${sizingMode === 'riskRatio' ? riskRatios[ratio] : fundsRatios[ratio]}%]`
          : sizingMode === 'fundsRatio'
            ? `Place ${side} ${orderType} [${ratio.toUpperCase()} · ${fundsRatios[ratio]}%]`
          : sizingMode === 'riskRatio'
            ? `Place ${side} ${orderType} [RR ${riskRatios[ratio]}%]`
            : `Place ${side} ${orderType}`}
      </button>
      </>
      )}

      {/* Open orders */}
      {openOrders.length > 0 && (
        <div style={{ marginTop: 4 }}>
          <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Open Orders ({openOrders.length})
          </div>

          {/* Batch Update exits — shown when 2+ closing orders exist for active tab */}
          {(() => {
            const closingOrders = openOrders.filter(o => isClosingOrderForPosition(o, position, activeRight ?? null))
            if (closingOrders.length < 2 || !onBulkUpdateSL) return null
            const rightLabel = activeRight ? ` ${activeRight}` : ''
            return (
              <div style={{ marginBottom: 6, padding: '6px 8px', background: '#0d1117', borderRadius: 5, border: '1px solid #4a2000' }}>
                <div style={{ fontSize: 9, color: '#f0883e', marginBottom: 4, fontWeight: 600 }}>
                  Update All{rightLabel} Exits ({closingOrders.length} orders)
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    type="number"
                    value={bulkSLPrice}
                    onChange={e => setBulkSLPrice(e.target.value)}
                    placeholder="price"
                    step={0.05}
                    style={{
                      width: 95, padding: '3px 6px', background: '#161b22',
                      border: '1px solid #4a2000', borderRadius: 4,
                      color: '#e6edf3', fontSize: 11,
                    }}
                  />
                  <button
                    onClick={() => currentPrice > 0 && setBulkSLPrice(currentPrice.toFixed(2))}
                    disabled={currentPrice <= 0}
                    title="Use last traded price"
                    style={{ padding: '3px 6px', background: '#21262d', border: '1px solid #30363d', borderRadius: 4, color: currentPrice > 0 ? '#8b949e' : '#484f58', cursor: currentPrice > 0 ? 'pointer' : 'not-allowed', fontSize: 10 }}
                  >LTP</button>
                  <button
                    onClick={handleBulkUpdateSL}
                    disabled={bulkUpdating || !bulkSLPrice}
                    style={{
                      padding: '3px 8px', background: bulkSLPrice ? '#3a2000' : '#161b22',
                      border: '1px solid #4a2000', borderRadius: 4,
                      color: bulkSLPrice ? '#f0883e' : '#484f58',
                      cursor: bulkSLPrice && !bulkUpdating ? 'pointer' : 'not-allowed',
                      fontSize: 10, fontWeight: 600, whiteSpace: 'nowrap',
                    }}
                  >{bulkUpdating ? '…' : 'Update All'}</button>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 9, color: '#8b949e', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={bulkMerge}
                    onChange={e => setBulkMerge(e.target.checked)}
                    style={{ margin: 0 }}
                  />
                  Merge into fewest orders
                </label>
                {onBulkConvert && (
                  <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                    <button
                      onClick={() => handleBulkConvert('STOPLOSS')}
                      disabled={bulkUpdating}
                      title="Convert all closing orders to Stoploss"
                      style={{
                        flex: 1, padding: '3px 6px', background: '#2a1a1a',
                        border: '1px solid #4a2000', borderRadius: 4,
                        color: '#f85149', cursor: bulkUpdating ? 'not-allowed' : 'pointer',
                        fontSize: 10, fontWeight: 600, whiteSpace: 'nowrap',
                      }}
                    >All SL</button>
                    <button
                      onClick={() => handleBulkConvert('LIMIT')}
                      disabled={bulkUpdating}
                      title="Convert all closing orders to Limit"
                      style={{
                        flex: 1, padding: '3px 6px', background: '#1a2a1a',
                        border: '1px solid #204a20', borderRadius: 4,
                        color: '#3fb950', cursor: bulkUpdating ? 'not-allowed' : 'pointer',
                        fontSize: 10, fontWeight: 600, whiteSpace: 'nowrap',
                      }}
                    >All Lmt</button>
                  </div>
                )}
              </div>
            )
          })()}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {openOrders.map(order => {
              const isEditing = editingOrderId === order.order_id
              const displayPrice = order.order_type === 'LIMIT' ? order.limit_price : order.trigger_price
              const conversionPending = ['queued', 'modifying', 'cancelling', 'replacing', 'unknown'].includes(order.broker_conversion?.state ?? '')

              return (
                <div
                  key={order.order_id}
                  style={{
                    background: '#161b22', borderRadius: 6,
                    border: `1px solid ${order.is_stoploss ? '#4a2000' : isEditing ? '#388bfd' : '#21262d'}`,
                    fontSize: 11,
                    overflow: 'hidden',
                  }}
                >
                  {order.split_operation && ['prepared', 'modifying', 'submitting', 'unknown', 'failed'].includes(order.split_operation.state) && <div role="status" style={{ padding: '4px 8px', color: '#d29922', fontSize: 10 }}>
                    {order.split_operation.message ?? 'Order split pending broker confirmation; refresh broker orders'}
                  </div>}
                  {order.broker_conversion && order.broker_conversion.state !== 'confirmed' && (
                    <div role="status" style={{ padding: '4px 8px', color: '#d29922', fontSize: 10 }}>
                      {conversionPending ? `Conversion to ${order.broker_conversion.requested_type ?? 'requested type'} pending Kotak confirmation` : 'Conversion failed'}
                      {order.broker_conversion.message ? `: ${order.broker_conversion.message}` : ''}
                    </div>
                  )}
                  {/* Order summary row */}
                  <div
                    style={{
                      display: 'flex', alignItems: 'center',
                      padding: '4px 8px', cursor: isActive ? 'pointer' : 'default',
                      gap: 4,
                    }}
                    onClick={() => isActive && !isEditing && !splittingId && !['prepared', 'modifying', 'submitting', 'unknown'].includes(order.split_operation?.state ?? '') && !['queued', 'modifying', 'cancelling', 'replacing', 'unknown'].includes(order.broker_conversion?.state ?? '') && startEdit(order)}
                    title={isActive ? 'Click to edit price' : undefined}
                  >
                    <span style={{
                      padding: '1px 5px', borderRadius: 4,
                      background: order.side === 'BUY' ? '#1f3a5f' : '#3d1a1a',
                      color: order.side === 'BUY' ? '#79c0ff' : '#ff7b72',
                      fontWeight: 600,
                    }}>
                      {order.side}
                    </span>
                    <span style={{ color: order.is_stoploss ? '#f0883e' : '#484f58', fontSize: 10 }}>
                      {order.is_stoploss ? 'SL' : order.order_type}
                    </span>
                    {order.right && (
                      <span style={{ color: order.right === 'CE' ? '#26a641' : '#f85149', fontSize: 10, fontWeight: 600 }}>
                        {order.right}
                      </span>
                    )}
                    <span style={{ color: '#e6edf3', flex: 1 }}>
                      {displayPrice.toFixed(2)} × {order.quantity}
                    </span>
                    {isActive && !isEditing && (
                      <span style={{ color: '#484f58', fontSize: 10, marginRight: 2 }} title="Edit">✎</span>
                    )}
                    {onSplitOrder && <button
                      aria-label="Split order" title="Split into two orders in whole lots"
                      disabled={!isActive || updating || !!splittingId || conversionPending || ['prepared', 'modifying', 'submitting', 'unknown'].includes(order.split_operation?.state ?? '') || (order.quantity - (order.broker_filled_quantity ?? 0)) < 2 * (order.right ? Math.max(1, lotSize) : 1)}
                      onClick={e => { e.stopPropagation(); void split(order) }}
                      style={{ background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 14, padding: '0 3px' }}
                    ><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M8 14V9L3 4M8 9l5-5M1 4h4V0M11 0v4h4" /></svg></button>}
                    <button
                      onClick={e => { e.stopPropagation(); onCancelOrder(order.order_id) }}
                      style={{
                        background: 'none', border: 'none', color: '#8b949e',
                        cursor: 'pointer', fontSize: 13, padding: '0 2px', lineHeight: 1,
                      }}
                      title="Cancel order"
                    >
                      ✕
                    </button>
                    {onForceCancelOrder && <button
                      aria-label="Force cancel order"
                      onClick={e => { e.stopPropagation(); setForceConfirmOrderId(order.order_id) }}
                      style={{
                        background: 'none', border: 'none', color: '#f85149',
                        cursor: 'pointer', fontSize: 13, padding: '0 2px', lineHeight: 1,
                      }}
                      title="Force cancel (bypass broker confirmation)"
                    >
                      ⊗
                    </button>}
                  </div>

                  {/* Inline edit row */}
                  {isEditing && (
                    <div style={{ padding: '6px 8px', borderTop: '1px solid #21262d', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 10, color: '#8b949e' }}>
                        {order.order_type === 'LIMIT' ? 'New limit price' : 'New trigger price'}
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="number"
                          value={editPrice}
                          step={0.5}
                          onChange={e => setEditPrice(e.target.value)}
                          autoFocus
                          style={{
                            width: 95, padding: '4px 6px', background: '#0d1117',
                            border: '1px solid #388bfd', borderRadius: 4,
                            color: '#e6edf3', fontSize: 12,
                          }}
                        />
                        <button
                          onClick={() => onRequestPricePick(order.order_id)}
                          title="Pick price from chart"
                          style={{
                            padding: '4px 7px', background: '#21262d',
                            border: '1px solid #30363d', borderRadius: 4,
                            color: '#8b949e', cursor: 'pointer', fontSize: 11,
                          }}
                        >
                          ⊕
                        </button>
                        <button
                          onClick={() => priceForRight(order.right) > 0 && setEditPrice(priceForRight(order.right).toFixed(2))}
                          disabled={priceForRight(order.right) <= 0}
                          title="Use last traded price"
                          style={{
                            padding: '4px 7px', background: '#21262d',
                            border: '1px solid #30363d', borderRadius: 4,
                            color: priceForRight(order.right) > 0 ? '#8b949e' : '#484f58',
                            cursor: priceForRight(order.right) > 0 ? 'pointer' : 'not-allowed',
                            fontSize: 10, whiteSpace: 'nowrap',
                          }}
                        >LTP</button>
                        {onConvertOrder && (
                          <button
                            onClick={() => setPendingConversion(
                              pendingConversion === getConvertTarget(order) ? null : getConvertTarget(order)
                            )}
                            title={`Convert to ${getConvertTarget(order)}`}
                            style={{
                              padding: '4px 7px', background: pendingConversion === getConvertTarget(order) ? '#1f6feb' : '#21262d',
                              border: `1px solid ${pendingConversion === getConvertTarget(order) ? '#58a6ff' : '#30363d'}`,
                              borderRadius: 4,
                              color: pendingConversion === getConvertTarget(order) ? '#fff' : '#8b949e',
                              cursor: 'pointer', fontSize: 10, whiteSpace: 'nowrap',
                            }}
                          >
                            ↻ {getConvertTarget(order)}
                          </button>
                        )}
                      </div>
                      {(order.is_stoploss || order.order_type === 'STOPLOSS') && (() => {
                        const coveredElsewhere = openOrders
                          .filter(item => item.order_id !== order.order_id && isClosingOrderForPosition(item, position, activeRight) && (item.is_stoploss || item.order_type === 'LIMIT'))
                          .reduce((sum, item) => sum + Math.max(0, item.quantity - (item.broker_filled_quantity ?? 0)), 0)
                        const maxQty = Math.max(0, position.quantity - coveredElsewhere) + (order.broker_filled_quantity ?? 0)
                        return <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#8b949e', fontSize: 10 }}>
                          SL Qty
                          <input type="number" min={slQtyMin} max={maxQty} step={slQtyStep} value={editQty} onChange={e => setEditQty(e.target.value)} style={{ width: 90, padding: '4px 6px', background: '#0d1117', border: '1px solid #388bfd', borderRadius: 4, color: '#e6edf3', fontSize: 12 }} />
                          <span>max {maxQty}{instrumentType === 'options' ? ` · lot ${slQtyStep}` : ''}</span>
                        </label>
                      })()}
                      {order.order_type === 'TARGET' && editPrice && !isNaN(parseFloat(editPrice)) && (
                        <div style={{ fontSize: 10, color: '#484f58' }}>
                          New limit: {
                            order.side === 'BUY'
                              ? (parseFloat(editPrice) * (1 + deviation)).toFixed(2)
                              : (parseFloat(editPrice) * (1 - deviation)).toFixed(2)
                          } (±{(deviation * 100).toFixed(1)}%)
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          onClick={() => saveEdit(order)}
                          aria-label={pendingConversion ? `Save as ${pendingConversion}` : "Save order edits"}
                          title={pendingConversion ? `Save as ${pendingConversion}` : "Save order edits"}
                          disabled={updating || !!splittingId}
                          style={{
                            width: 28, padding: '4px 0', background: '#1f6feb',
                            border: 'none', borderRadius: 4, color: '#fff',
                            cursor: updating ? 'not-allowed' : 'pointer', fontSize: 11, fontWeight: 600,
                          }}
                        >
                          {updating ? '…' : '✓'}
                        </button>
                        <button
                          onClick={cancelEdit}
                          aria-label="Cancel order edits" title="Cancel order edits"
                          disabled={updating || !!splittingId}
                          style={{
                            width: 28, padding: '4px 0', background: '#21262d',
                            border: '1px solid #30363d', borderRadius: 4, color: '#8b949e',
                            cursor: 'pointer', fontSize: 11,
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {forceConfirmOrderId && (
        <ConfirmModal
          message="This order's broker confirmation couldn't be resolved. Force-cancel it locally anyway? This will be flagged for review against the broker's own order book."
          onYes={() => void forceCancel(forceConfirmOrderId)}
          onNo={() => !forceCancelling && setForceConfirmOrderId(null)}
        />
      )}
    </div>
  )
}
