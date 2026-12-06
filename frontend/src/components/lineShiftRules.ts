/**
 * Rules for moving a strategy line or a pending order line on the Lightweight trading chart with Shift (Phase 28 Sprint 15): pure, so
 * they are unit-tested apart from the chart.
 */
export interface ShiftableOrder { side: string; order_type: string; is_stoploss?: boolean }

/**
 * A stoploss that would be on the wrong side of the last price fills at once (a sell stoploss above the market, a buy stoploss below
 * it). The server does not check this on an edit, so the Shift click does. Returns the reason, or null when the price is fine (or the
 * order is not a stoploss, or there is no last price to compare with).
 */
export function stoplossSideProblem(order: ShiftableOrder, last: number | null | undefined, price: number): string | null {
  const stoploss = order.is_stoploss === true || order.order_type === 'STOPLOSS'
  if (!stoploss || last == null || !Number.isFinite(last) || last <= 0) return null
  if (order.side === 'SELL' && price >= last) return `A sell stoploss must stay below the last price ${last.toFixed(2)}`
  if (order.side === 'BUY' && price <= last) return `A buy stoploss must stay above the last price ${last.toFixed(2)}`
  return null
}

/** The nearest line within `reach` pixels of `y` (ties: the first). `lines` give each line's pixel row, or null when it is off the scale. */
export function nearestLine<T extends { y: number | null }>(lines: T[], y: number, reach = 7): T | null {
  let best: T | null = null
  let bestDistance = Infinity
  for (const line of lines) {
    if (line.y === null) continue
    const distance = Math.abs(line.y - y)
    if (distance <= reach && distance < bestDistance) { best = line; bestDistance = distance }
  }
  return best
}
