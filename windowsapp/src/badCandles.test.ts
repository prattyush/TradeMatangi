// A null or half-written entry in a candle or tick list used to reach a render and take the whole window down with
// "Cannot read properties of undefined (reading 'timestamp')". Every list that enters a tile is cleaned first.
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { aggregateLiveCandles, appendLiveTick, isCandleLike, reconcileLiveTicks, recentLiveTicks, sanitizeCandles } from './liveCandles'
import { applyEvent, fromSnapshot, replayCandles } from './chartState'
import { browseCandles, mergeHistory, oldestDate } from './historyPaging'
import { applyLiveStreamPayloadToSnapshot, cleanLiveSnapshot, type LiveSnapshot } from './liveStreamState'
import { buildPlanTrades } from './tools/tradeWindows'
import { TileErrorBoundary } from './TileErrorBoundary'
import { buildTradeMarkers } from '../../shared/charts/tradeMarkers'

const bar = (timestamp: number, close = 1) => ({ timestamp, open: close, high: close, low: close, close })
const bad = [undefined, null, {}, { timestamp: Number.NaN }] as any[]

describe('candle lists with bad entries', () => {
  it('sanitizeCandles keeps real bars, returns the same array when it is clean, and an empty list for a non-list', () => {
    const clean = [bar(1), bar(2)]
    expect(sanitizeCandles(clean)).toBe(clean)
    expect(sanitizeCandles([bar(1), ...bad, bar(2)])).toEqual(clean)
    expect(sanitizeCandles(undefined)).toEqual([])
    expect(sanitizeCandles(null)).toEqual([])
    expect(isCandleLike(bar(1))).toBe(true)
    expect(bad.some(isCandleLike)).toBe(false)
  })
  it('the live helpers never throw and ignore the bad entries', () => {
    expect(aggregateLiveCandles([...bad, bar(60)], [...bad, bar(61, 2)], 1)).toEqual([{ timestamp: 60, open: 1, high: 2, low: 1, close: 2 }])
    expect(appendLiveTick([...bad, bar(1)], undefined as any)).toEqual([bar(1)])
    expect(appendLiveTick([...bad], bar(2))).toEqual([bar(2)])
    expect(reconcileLiveTicks([...bad, bar(1)], [...bad, bar(2)]).map(t => t.timestamp)).toEqual([1, 2])
    expect(recentLiveTicks([...bad, bar(100)], 110, 30)).toEqual([bar(100)])
  })
  it('replay, history and the first date never throw', () => {
    expect(replayCandles([...bad, bar(60)], 300, undefined, 60)).toEqual([bar(60)])
    expect(replayCandles([bar(60)], 300, null as any, 60)).toEqual([bar(60)])
    expect(replayCandles(undefined as any, undefined)).toEqual([])
    expect(oldestDate([...bad, bar(86400 * 3)], '2026-12-01')).toBe('1970-01-04')
    expect(oldestDate(bad, '2026-12-01')).toBe('2026-12-01')
    expect(mergeHistory([...bad], [...bad, bar(1)], '1970-01-02', 400).length).toBeLessThanOrEqual(1)
    expect(browseCandles({ candles: [...bad, { time: 5, open: 1, high: 1, low: 1, close: 1 }] as any, more: false, before: null, oldest_date: null }).map(c => c.timestamp)).toEqual([5])
  })
  it('a chart snapshot and a candle event with a missing candle are tolerated', () => {
    const state = fromSnapshot({ instrument: { kind: 'index', exchange: 'NSE', symbol: 'X' }, interval: '1m', generation: 1, eventId: 1, candles: [bar(2), ...bad, bar(1)] })
    expect(state.candles.map(c => c.timestamp)).toEqual([1, 2])
    expect(applyEvent(state, { type: 'candle', generation: 1, eventId: 2 } as any)).toMatchObject({ eventId: 2, candles: state.candles })
  })
  it('a live snapshot is cleaned of bad candles, ticks and tiles before anything renders it', () => {
    const raw = { stream_id: 's', event_id: 1, tiles: [{ tile_id: 'a', availability: 'available', candles: [bar(1), null], current_date_seconds: [undefined, bar(2)], latest_tick: null }, null] } as any as LiveSnapshot
    const cleaned = cleanLiveSnapshot(raw)
    expect(cleaned.tiles).toHaveLength(1)
    expect(cleaned.tiles[0]).toMatchObject({ candles: [bar(1)], current_date_seconds: [bar(2)], latest_tick: undefined })
    expect(applyLiveStreamPayloadToSnapshot(null, raw)?.tiles).toHaveLength(1)
    const fine = { stream_id: 's', event_id: 1, tiles: [{ tile_id: 'a', availability: 'available', candles: [bar(1)] }] } as any as LiveSnapshot
    expect(cleanLiveSnapshot(fine)).toBe(fine)
  })
  it('trade lists with a hole do not throw', () => {
    expect(buildPlanTrades([{ sessionId: 's', roundTrips: [{ index: 0, entry_trades: [undefined, { timestamp: 5 }], exit_trades: [null], state: 'open' }] }] as any)).toHaveLength(1)
    expect(buildTradeMarkers([undefined as any, { timestamp: 100, price: 5, side: 'BUY', quantity: 1, is_open: true } as any], { kind: 'index' }, 60)).toBeDefined()
  })
})

describe('one tile that cannot be drawn', () => {
  it('shows the message and a Retry in its place, and reports the error once', () => {
    expect(TileErrorBoundary.getDerivedStateFromError(new TypeError("Cannot read properties of undefined (reading 'timestamp')"))).toEqual({ error: "Cannot read properties of undefined (reading 'timestamp')" })
    const seen: unknown[] = []
    const boundary = new TileErrorBoundary({ label: 'BSESEN 2026-11-26 85100 CE', children: null, onError: (error, stack) => seen.push([String(error), stack]) })
    boundary.state = { error: 'boom' }
    const html = renderToStaticMarkup(boundary.render() as any)
    expect(html).toContain('This chart could not be drawn')
    expect(html).toContain('BSESEN 2026-11-26 85100 CE')
    expect(html).toContain('boom')
    expect(html).toContain('Retry')
    boundary.componentDidCatch(new Error('boom'), { componentStack: '\n at Tile' } as any)
    expect(seen).toEqual([['Error: boom', '\n at Tile']])
    boundary.state = { error: '' }
    expect(boundary.render()).toBe(null)
    void createElement
  })
})
