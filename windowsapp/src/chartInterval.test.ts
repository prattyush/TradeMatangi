import { describe, expect, it } from 'vitest'
import { browseIntervalSupported, candleBucket, DAY, intervalLabel, isCoarse, klinePeriod, UNDERLYING_INTERVALS, viewportInterval, WEEK } from '../../shared/charts/chartInterval'
import { browsePath, loadCoarseHistory, makeLoadOlder, pageCandles } from '../../shared/browse/underlyingPaging'

const at = (iso: string) => Date.parse(`${iso}Z`) / 1000

describe('chart intervals', () => {
  it('labels and classifies', () => {
    expect(UNDERLYING_INTERVALS.slice(-2)).toEqual([DAY, WEEK])
    expect([intervalLabel(3), intervalLabel(DAY), intervalLabel(WEEK)]).toEqual(['3m', 'Day', 'Week'])
    expect([isCoarse(60), isCoarse(DAY), isCoarse(WEEK)]).toEqual([false, true, true])
    expect(browseIntervalSupported(10)).toBe(true)
    expect(browseIntervalSupported(7)).toBe(false)
    expect(viewportInterval(3)).toBe('3m')
    expect(viewportInterval(WEEK)).toBe('1D')
  })
  it('floors minutes on the epoch-aligned slot (the backend resample rule) and Day to midnight', () => {
    expect(candleBucket(at('2026-10-14T09:16:30'), 3)).toBe(at('2026-10-14T09:15:00'))
    expect(candleBucket(at('2026-10-14T09:16:30'), 5)).toBe(at('2026-10-14T09:15:00'))
    expect(candleBucket(at('2026-10-14T13:20:00'), DAY)).toBe(at('2026-10-14T00:00:00'))
  })
  it('floors Week to Monday 00:00 (the epoch starts on a Thursday)', () => {
    expect(new Date(at('2026-10-14T13:20:00') * 1000).getUTCDay()).toBe(3) // a Wednesday
    expect(candleBucket(at('2026-10-14T13:20:00'), WEEK)).toBe(at('2026-10-12T00:00:00')) // Monday
    expect(candleBucket(at('2026-10-12T00:00:00'), WEEK)).toBe(at('2026-10-12T00:00:00'))
    expect(candleBucket(at('2026-10-18T23:59:59'), WEEK)).toBe(at('2026-10-12T00:00:00')) // Sunday
    expect(candleBucket(at('2026-10-19T00:00:00'), WEEK)).toBe(at('2026-10-19T00:00:00'))
  })
  it('maps to a KLine period', () => {
    expect(klinePeriod(5)).toEqual({ span: 5, type: 'minute' })
    expect(klinePeriod(DAY)).toEqual({ span: 1, type: 'day' })
    expect(klinePeriod(WEEK)).toEqual({ span: 1, type: 'week' })
  })
})

describe('underlying paging', () => {
  const row = (time: number) => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 })
  it('builds the browse path', () => {
    expect(browsePath('NIFTY', 1440, '2026-10-14')).toBe('browse/history?symbol=NIFTY&interval=1440&date=2026-10-14')
    expect(browsePath('NIFTY', 3, '2026-10-14', 100)).toContain('before=100')
  })
  it('keeps valid candles, oldest first', () => {
    expect(pageCandles({ candles: [row(30), { ...row(10), open: Number.NaN }, row(20)], more: false, before: null }).map(c => c.time)).toEqual([20, 30])
  })
  it('loads the first coarse page', async () => {
    const seen: string[] = []
    const result = await loadCoarseHistory(async path => { seen.push(path); return { candles: [row(2), row(1)], more: true, before: 1 } }, 'NIFTY', '2026-10-14', WEEK)
    expect(seen).toEqual(['browse/history?symbol=NIFTY&interval=10080&date=2026-10-14'])
    expect(result).toEqual({ candles: [expect.objectContaining({ time: 1 }), expect.objectContaining({ time: 2 })], more: true })
  })
  it('is off for CE/PE or disabled charts, no transport, unsupported intervals and Week', () => {
    const request = async () => ({ candles: [], more: false, before: null })
    const base = { request, symbol: 'NIFTY', interval: 3, date: '2026-10-14', enabled: true }
    expect(makeLoadOlder(base)).toBeTypeOf('function')
    expect(makeLoadOlder({ ...base, enabled: false })).toBeUndefined()
    expect(makeLoadOlder({ ...base, request: undefined })).toBeUndefined()
    expect(makeLoadOlder({ ...base, interval: 7 })).toBeUndefined()
    expect(makeLoadOlder({ ...base, interval: WEEK })).toBeUndefined()
    expect(makeLoadOlder({ ...base, interval: DAY })).toBeTypeOf('function')
  })
  it('asks once per cursor at a time and drops a repeated edge candle', async () => {
    let calls = 0
    const loadOlder = makeLoadOlder({ request: async () => { calls += 1; return { candles: [row(5), row(10)], more: true, before: 5 } }, symbol: 'NIFTY', interval: 3, date: '2026-10-14', enabled: true })!
    const [one, two] = await Promise.all([loadOlder(10), loadOlder(10)])
    expect(calls).toBe(1)
    expect(one).toBe(two)
    expect(one.candles.map(c => c.time)).toEqual([5])
    expect(one.more).toBe(true)
  })
})
