import { browseIntervalSupported, isCoarse } from '../charts/chartInterval'

/** One candle as `browse/history` returns it. */
export interface BrowseRow { time: number; timestamp?: number; open: number; high: number; low: number; close: number; volume?: number }
export interface BrowsePage { candles: BrowseRow[]; more: boolean; before: number | null; oldest_date?: string | null; partial?: boolean }
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume?: number }
export type BrowseRequest = (path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: Record<string, unknown>) => Promise<unknown>

export function browsePath(symbol: string, interval: number, anchor: string, before?: number): string {
  const query = new URLSearchParams({ symbol, interval: String(interval), date: anchor })
  if (before !== undefined) query.set('before', String(before))
  return `browse/history?${query}`
}

/** Valid candles of a page, oldest first (a malformed row is dropped, like the Browse screens do). */
export function pageCandles(page: BrowsePage | null | undefined): Candle[] {
  const rows = (page?.candles ?? []).filter(Boolean).map(row => ({ time: Number(row.time ?? row.timestamp), open: row.open, high: row.high, low: row.low, close: row.close, ...(row.volume !== undefined ? { volume: row.volume } : {}) }))
  return rows.filter(row => [row.time, row.open, row.high, row.low, row.close].every(Number.isFinite)).sort((a, b) => a.time - b.time)
}

/** The first page of Day or Week candles ending at `date` (the day is the last bar). */
export async function loadCoarseHistory(request: BrowseRequest, symbol: string, date: string, interval: number): Promise<{ candles: Candle[]; more: boolean }> {
  const page = (await request(browsePath(symbol, interval, date), 'GET')) as BrowsePage | null
  return { candles: pageCandles(page), more: Boolean(page?.more) }
}

export interface PagingOptions {
  request: BrowseRequest | undefined
  symbol: string
  interval: number
  date: string
  /** A CE / PE chart, or a chart set to show this day only (historicalDays 0), or one the host switched off: no scroll-back. */
  enabled: boolean
}

/**
 * `loadOlder` for a chart: the candles before `before` (epoch seconds of the oldest candle it holds), one request at a time.
 * `undefined` when scroll-back does not apply (no transport, a disabled chart, an interval Browse cannot serve).
 */
export function makeLoadOlder(options: PagingOptions): ((before: number) => Promise<{ candles: Candle[]; more: boolean }>) | undefined {
  const { request, symbol, interval, date, enabled } = options
  if (!request || !enabled || !symbol || !browseIntervalSupported(interval)) return undefined
  // Week is one page for the whole horizon, so there is never an older one.
  if (isCoarse(interval) && interval !== 1440) return undefined
  let flight: Promise<{ candles: Candle[]; more: boolean }> | null = null
  let flightBefore = -1
  return (before: number) => {
    if (flight && flightBefore === before) return flight
    flightBefore = before
    flight = (async () => {
      try {
        const page = (await request(browsePath(symbol, interval, date, before), 'GET')) as BrowsePage | null
        // Only candles older than the one held (a page edge can repeat it).
        return { candles: pageCandles(page).filter(candle => candle.time < before), more: Boolean(page?.more) }
      } finally { flight = null }
    })()
    return flight
  }
}
