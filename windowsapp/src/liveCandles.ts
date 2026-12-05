import type { Candle } from './contracts'

export const RECENT_LIVE_TICK_SECONDS = 15 * 60

/** A real bar or tick: an object with a finite timestamp. Anything else (null, undefined, a half-written row) is data that must not reach a render. */
export const isCandleLike = (value: unknown): value is Candle =>
  Boolean(value) && typeof value === 'object' && Number.isFinite((value as Candle).timestamp)

/**
 * The valid candles of a list that came from the backend, the local cache or a stream. Candle and tick lists are read during render
 * (`.timestamp` of every entry), so one null in a payload used to take the whole window down ("Cannot read properties of undefined
 * (reading 'timestamp')"). The same array comes back when it is clean, so memoisation is not disturbed.
 */
export const sanitizeCandles = (list: readonly (Candle | null | undefined)[] | null | undefined): Candle[] => {
  if (!Array.isArray(list)) return []
  return list.every(isCandleLike) ? (list as Candle[]) : list.filter(isCandleLike)
}

export const appendLiveTick = (rawTicks: Candle[], tick: Candle): Candle[] => {
  const ticks = sanitizeCandles(rawTicks)
  if (!isCandleLike(tick)) return ticks
  const existing = ticks.find(item => item.timestamp === tick.timestamp)
  // A duplicate/heartbeat tick that doesn't change the existing second's OHLCV
  // is the common steady-state case; keep the array reference stable so
  // downstream memoization doesn't redo work for it.
  if (
    existing &&
    existing.open === tick.open &&
    existing.high === tick.high &&
    existing.low === tick.low &&
    existing.close === tick.close &&
    (existing.volume ?? 0) === (tick.volume ?? 0)
  )
    return ticks
  const byTimestamp = new Map(ticks.map(item => [item.timestamp, item]))
  byTimestamp.set(tick.timestamp, tick)
  return [...byTimestamp.values()].sort((left, right) => left.timestamp - right.timestamp)
}

/** Merge local seconds with an authoritative refresh payload.
 *
 * Local ticks whose timestamp is not in the payload remain intact, while the
 * backend replaces the same timestamp.  This is deliberately independent of
 * candle interval: SQLite and memory hold only raw one-second OHLC.
 */
export const reconcileLiveTicks = (localTicks: Candle[], backendTicks: Candle[]): Candle[] => {
  const byTimestamp = new Map(sanitizeCandles(localTicks).map(item => [item.timestamp, item]))
  sanitizeCandles(backendTicks).forEach(tick => byTimestamp.set(tick.timestamp, tick))
  return [...byTimestamp.values()].sort((left, right) => left.timestamp - right.timestamp)
}

export const aggregateLiveCandles = (rawHistory: Candle[], rawTicks: Candle[], intervalMinutes: number): Candle[] => {
  const history = sanitizeCandles(rawHistory)
  const ticks = sanitizeCandles(rawTicks)
  const intervalSeconds = intervalMinutes * 60
  const byTimestamp = new Map(history.map(candle => [candle.timestamp, candle]))
  // Volume is summed only into bars the ticks started: a bar that came from history
  // already includes those seconds, so adding them again would double the volume.
  const builtFromTicks = new Set<number>()
  for (const tick of ticks) {
    const timestamp = Math.floor(tick.timestamp / intervalSeconds) * intervalSeconds
    const current = byTimestamp.get(timestamp)
    if (current) {
      const next: Candle = { timestamp, open: current.open, high: Math.max(current.high, tick.high), low: Math.min(current.low, tick.low), close: tick.close }
      if (builtFromTicks.has(timestamp)) {
        if (current.volume !== undefined || tick.volume !== undefined) next.volume = (current.volume ?? 0) + (tick.volume ?? 0)
      } else if (current.volume !== undefined) next.volume = current.volume
      byTimestamp.set(timestamp, next)
    } else {
      const started: Candle = { timestamp, open: tick.open, high: tick.high, low: tick.low, close: tick.close }
      if (tick.volume !== undefined) started.volume = tick.volume
      builtFromTicks.add(timestamp)
      byTimestamp.set(timestamp, started)
    }
  }
  return [...byTimestamp.values()].sort((left, right) => left.timestamp - right.timestamp)
}

/** An interval switch must not interpret bars from the old interval as new bars. */
export const aggregateLiveTileCandles = (history: Candle[], ticks: Candle[], selectedIntervalMinutes: number, baselineIntervalMinutes?: number): Candle[] =>
  aggregateLiveCandles(baselineIntervalMinutes === selectedIntervalMinutes ? history : [], ticks, selectedIntervalMinutes)

export const recentLiveTicks = (ticks: Candle[], now: number, seconds = RECENT_LIVE_TICK_SECONDS): Candle[] =>
  sanitizeCandles(ticks).filter(tick => tick.timestamp >= now - seconds)

export const mergeHistoryWithLiveTicks = (history: Candle[], ticks: Candle[], intervalMinutes: number): Candle[] =>
  aggregateLiveCandles(history, ticks, intervalMinutes)
