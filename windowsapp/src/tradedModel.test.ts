import { describe, expect, it } from 'vitest'
import { buildMarkers, TRADED_MARK_COLOR, tradedPlacement, tradedSegments } from '../../shared/analysis/patternMarkers'
import { clock, contractFor, DEFAULT_TRADE_SORT, filterMatched, MATCHED_FILTERS, nextSort, parseModes, sortTrades, toggleMode, TRADED_MODES, directionText, filterStrategies, instrumentName, matchedText, pnlText, saveText, timeRange, tradedMarks, TRADED_BAR_SECONDS, tradeInstrument } from '../../shared/traded/model'
import type { TradedStrategy, TradedTrade } from '../../shared/traded/types'

const base = Date.parse('2026-10-16T09:00:00Z') / 1000 // the chart clock: IST wall time written as UTC
const trade = (extra: Partial<TradedTrade> = {}): TradedTrade => ({
  session_id: 's1', round_trip_index: 2, date: '2026-10-16', symbol: 'NIFTY', session_type: 'paper', instrument_type: 'options',
  right: 'CE', strike: 24500, expiry: '2026-10-20', action: 'BUY', side: 'buy', state: 'closed',
  entry: { time: base + 21 * 60 + 5, price: 100, quantity: 65 }, exit: { time: base + 48 * 60 + 40, price: 130.5, quantity: 65 },
  pnl: 1950, pnl_pct: 1.9, expected: { category: 'Breakout', strategy: 'ORB' }, actual: { category: '', strategy: '' }, matched_as: 'expected', ...extra,
})
const ref = { category: 'Breakout', strategy: 'ORB' }

describe('traded marks', () => {
  it('draws a long option trade as a BUY entry and a SELL exit on its own leg, on 3-minute bars', () => {
    const [entry, exit] = tradedMarks(trade(), ref)
    expect([entry.type, entry.action, entry.instrument, entry.price]).toEqual(['entry', 'BUY', 'CE', 100])
    expect([exit.type, exit.action, exit.instrument, exit.price]).toEqual(['exit', 'SELL', 'CE', 130.5])
    expect(entry.time % TRADED_BAR_SECONDS).toBe(0)
    expect(clock(entry.time)).toBe('09:21') // 09:21:05 sits in the 09:21 bar
    expect(clock(exit.time)).toBe('09:48')
    expect([entry.source, entry.strategy_name, entry.category]).toEqual(['traded', 'ORB', 'Breakout'])
    expect(entry.id).not.toBe(exit.id)
  })

  it('draws a short trade as a SELL entry and a BUY exit, and a stock or index trade on the underlying', () => {
    const [entry, exit] = tradedMarks(trade({ action: 'SELL', right: null, strike: null, expiry: null, side: 'sell' }), ref)
    expect([entry.action, exit.action, entry.instrument]).toEqual(['SELL', 'BUY', 'underlying'])
    expect(tradeInstrument(trade({ right: 'PE' }))).toBe('PE')
    expect(tradeInstrument(trade({ right: null }))).toBe('underlying')
  })

  it('draws only the entry of a trade that is still open', () => {
    const marks = tradedMarks(trade({ exit: null, state: 'open' }), ref)
    expect(marks.map(m => m.type)).toEqual(['entry'])
  })

  it('gives the markers a gold, order-named look that never dims', () => {
    const marks = tradedMarks(trade(), ref)
    const markers = buildMarkers(marks, 'Some other strategy', 'Other', undefined, undefined)
    expect(markers.map(m => m.text)).toEqual(['⚑ BUY', '⚑ SELL'])
    expect(markers.every(m => m.color === TRADED_MARK_COLOR)).toBe(true)
    expect(markers.map(m => [m.position, m.shape])).toEqual([['belowBar', 'arrowUp'], ['aboveBar', 'arrowDown']])
    const short = buildMarkers(tradedMarks(trade({ action: 'SELL' }), ref), null, null)
    expect(short.map(m => m.text)).toEqual(['⚑ SELL', '⚑ BUY'])
    expect(short[0].position).toBe('aboveBar')
  })

  it('leaves ordinary pattern marks exactly as they were', () => {
    const ordinary = buildMarkers([{ id: 'a', time: 1, price: 1, type: 'entry', instrument: 'CE', strategy_name: 'ORB', category: 'Breakout', text: '' }], 'ORB', 'Breakout')
    expect(ordinary[0].color).toBe('#22c55e')
    expect(ordinary[0].text).toBe('Break/ORB')
  })
})

describe('wording', () => {
  it('names the instrument, the time range and the position', () => {
    expect(instrumentName(trade())).toBe('NIFTY CE 24500')
    expect(instrumentName(trade({ right: null, strike: null }))).toBe('NIFTY')
    expect(timeRange(trade())).toBe('09:21 → 09:48')
    expect(timeRange(trade({ exit: null }))).toBe('09:21 → open')
    expect(directionText(trade())).toBe('Bought · Buy setup')
    expect(directionText(trade({ action: 'SELL', right: 'PE', side: 'buy' }))).toBe('Sold · Buy setup') // a short PE is bullish
    expect(directionText(trade({ side: null }))).toBe('Bought')
    expect([pnlText(1950), pnlText(-12.5), pnlText(0)]).toEqual(['+1950.00', '-12.50', '+0.00'])
    expect([matchedText('expected'), matchedText('actual'), matchedText('both')]).toEqual(['Expected', 'Actual', 'Expected and actual'])
  })

  it('needs a strike and an expiry to draw an option chart', () => {
    expect(contractFor(trade())).toEqual({ right: 'CE', strike: 24500, expiry: '2026-10-20' })
    expect(contractFor(trade({ right: null }))).toBeNull()
    expect(contractFor(trade({ expiry: null }))).toBeNull()
  })

  it('filters strategies by category or name and words the save result', () => {
    const list: TradedStrategy[] = [
      { category: 'Breakout', strategy: 'ORB', trades: 3, expected: 3, actual: 1, last_date: '2026-10-16', sessions: 2 },
      { category: 'Reversal', strategy: 'Double top', trades: 1, expected: 0, actual: 1, last_date: '2026-10-01', sessions: 1 },
    ]
    expect(filterStrategies(list, '  ').length).toBe(2)
    expect(filterStrategies(list, 'rever').map(s => s.strategy)).toEqual(['Double top'])
    expect(filterStrategies(list, 'orb').map(s => s.strategy)).toEqual(['ORB'])
    expect(filterStrategies(list, 'zzz')).toEqual([])
    expect(saveText({ merged: false, added: 2 })).toBe('Saved as a new pattern chart with 2 marks')
    expect(saveText({ merged: true, added: 1 })).toBe("Added 1 mark to the day's pattern chart")
  })
})

describe('session modes', () => {
  it('lists Real, Paper, Stepwise and Replay (Replay is sim) and toggles them in that order', () => {
    expect(TRADED_MODES.map(m => [m.value, m.label])).toEqual([['real', 'Real'], ['paper', 'Paper'], ['stepwise', 'Stepwise'], ['sim', 'Replay']])
    expect(toggleMode([], 'sim')).toEqual(['sim'])
    expect(toggleMode(['sim'], 'real')).toEqual(['real', 'sim'])
    expect(toggleMode(['real', 'paper'], 'real')).toEqual(['paper'])
    expect(toggleMode(['paper'], 'paper')).toEqual([])
  })

  it('reads remembered modes back and drops anything else', () => {
    expect(parseModes('["paper","real"]')).toEqual(['real', 'paper'])
    expect(parseModes('["paper","bogus",3]')).toEqual(['paper'])
    expect([parseModes(null), parseModes(''), parseModes('{"a":1}'), parseModes('nope')]).toEqual([[], [], [], []])
  })
})

describe('ordering and filtering the trades of a strategy', () => {
  const at = (day: string, hh: number, extra: Partial<TradedTrade> = {}) => trade({ date: day, round_trip_index: hh, entry: { time: Date.parse(`${day}T${String(hh).padStart(2, '0')}:00:00Z`) / 1000, price: 100, quantity: 1 }, ...extra })
  const rr = (value: number | null) => ({ risk: value === null ? { has_stop: false } : { has_stop: true, rr_avg: value } }) as Partial<TradedTrade>
  const trades = [
    at('2026-10-14', 10, { matched_as: 'expected', pnl: 300, session_type: 'real', symbol: 'NIFTY', ...rr(0.5) }),
    at('2026-10-15', 9, { matched_as: 'actual', pnl: -200, session_type: 'paper', symbol: 'BANKNIFTY', ...rr(null) }),
    at('2026-10-16', 11, { matched_as: 'both', pnl: 50, session_type: 'sim', symbol: 'SENSEX', ...rr(2) }),
    at('2026-10-16', 9, { matched_as: 'actual', pnl: 900, session_type: 'paper', symbol: 'NIFTY', ...rr(1) }),
  ]
  const ids = (list: TradedTrade[]) => list.map(t => `${t.date}#${t.round_trip_index}`)

  it('is the newest day first until a column is chosen, and the server order inside a day', () => {
    expect(ids(sortTrades(trades, DEFAULT_TRADE_SORT))).toEqual(['2026-10-16#11', '2026-10-16#9', '2026-10-15#9', '2026-10-14#10'])
  })

  it('orders by Strategy as: Actual, then Expected, then Expected and actual, and the reverse', () => {
    const asc = sortTrades(trades, { key: 'matched', dir: 'asc' })
    expect(asc.map(t => matchedText(t.matched_as))).toEqual(['Actual', 'Actual', 'Expected', 'Expected and actual'])
    expect(sortTrades(trades, { key: 'matched', dir: 'desc' }).map(t => matchedText(t.matched_as))).toEqual(['Expected and actual', 'Expected', 'Actual', 'Actual'])
    expect(ids(asc).slice(0, 2)).toEqual(['2026-10-16#9', '2026-10-15#9']) // equal values keep the newest day first
  })

  it('orders by P&L, session, instrument and the time of day', () => {
    expect(sortTrades(trades, { key: 'pnl', dir: 'desc' }).map(t => t.pnl)).toEqual([900, 300, 50, -200])
    expect(sortTrades(trades, { key: 'pnl', dir: 'asc' }).map(t => t.pnl)).toEqual([-200, 50, 300, 900])
    expect(sortTrades(trades, { key: 'session', dir: 'asc' }).map(t => t.session_type)).toEqual(['paper', 'paper', 'real', 'sim'])
    expect(sortTrades(trades, { key: 'instrument', dir: 'asc' }).map(t => t.symbol)).toEqual(['BANKNIFTY', 'NIFTY', 'NIFTY', 'SENSEX'].map(s => s))
    expect(sortTrades(trades, { key: 'time', dir: 'asc' }).map(t => clock(t.entry.time))).toEqual(['09:00', '09:00', '10:00', '11:00'])
  })

  it('puts a trade with no recorded stop last in R:R, whichever way it is ordered', () => {
    expect(sortTrades(trades, { key: 'rr', dir: 'asc' }).map(t => t.risk?.rr_avg ?? null)).toEqual([0.5, 1, 2, null])
    expect(sortTrades(trades, { key: 'rr', dir: 'desc' }).map(t => t.risk?.rr_avg ?? null)).toEqual([2, 1, 0.5, null])
    expect(sortTrades([at('2026-10-16', 9, {})], { key: 'rr', dir: 'asc' }).length).toBe(1) // an older server sends no risk at all
  })

  it('does not change the list it is given', () => {
    const before = ids(trades)
    sortTrades(trades, { key: 'pnl', dir: 'asc' })
    expect(ids(trades)).toEqual(before)
  })

  it('a header click starts a column ascending and flips it on the next click', () => {
    expect(nextSort(DEFAULT_TRADE_SORT, 'day')).toEqual({ key: 'day', dir: 'asc' })
    expect(nextSort({ key: 'day', dir: 'asc' }, 'day')).toEqual({ key: 'day', dir: 'desc' })
    expect(nextSort({ key: 'day', dir: 'desc' }, 'matched')).toEqual({ key: 'matched', dir: 'asc' })
  })

  it('filters by how the strategy was labelled', () => {
    expect(MATCHED_FILTERS.map(f => f.value)).toEqual(['all', 'both', 'expected', 'actual'])
    expect(filterMatched(trades, 'all')).toHaveLength(4)
    expect(filterMatched(trades, 'actual').map(t => t.pnl)).toEqual([-200, 900])
    expect(filterMatched(trades, 'expected')).toHaveLength(1)
    expect(filterMatched(trades, 'both')).toHaveLength(1)
  })
})

describe('marks of real orders at the price they were filled', () => {
  it('puts a BUY below its price pointing up and a SELL above it pointing down, in gold', () => {
    const [entry, exit] = tradedMarks(trade(), ref)
    expect(tradedPlacement(entry)).toMatchObject({ price: 100, position: 'belowBar', shape: 'arrowUp', color: TRADED_MARK_COLOR, text: 'BUY 65 @ 100' })
    expect(tradedPlacement(exit)).toMatchObject({ price: 130.5, position: 'aboveBar', shape: 'arrowDown' })
    const [shortEntry, shortExit] = tradedMarks(trade({ action: 'SELL' }), ref)
    expect([tradedPlacement(shortEntry).position, tradedPlacement(shortExit).position]).toEqual(['aboveBar', 'belowBar'])
  })

  it('joins entry to exit with one line per trade, and not for a trade still open', () => {
    expect(tradedSegments(tradedMarks(trade(), ref))).toEqual([{ id: 'traded:s1:2', from: { time: expect.any(Number), price: 100 }, to: { time: expect.any(Number), price: 130.5 } }])
    expect(tradedSegments(tradedMarks(trade({ exit: null }), ref))).toEqual([])
    const two = [...tradedMarks(trade(), ref), ...tradedMarks(trade({ round_trip_index: 3 }), ref)]
    expect(tradedSegments(two).map(l => l.id)).toEqual(['traded:s1:2', 'traded:s1:3'])
    expect(tradedSegments([{ id: 'x:entry', time: 1, price: 1, type: 'entry' }, { id: 'x:exit', time: 2, price: 2, type: 'exit' }])).toEqual([]) // pattern marks have no line
  })
})
