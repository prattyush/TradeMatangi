import { describe, expect, it } from 'vitest'
import { HISTORY_TOOLS_CHOICES, historyToolsAllowed, joinOlder, previousCalendarDay, readHistoryTools, SCROLL_BACK_MAX_BARS, tileHistoryAllowed } from '../../shared/charts/historyTools'

describe('History tools on trading charts', () => {
  it('is off unless the setting says otherwise, and unknown values are off', () => {
    expect(readHistoryTools(undefined)).toBe('off')
    expect(readHistoryTools('yes')).toBe('off')
    expect(readHistoryTools('sim')).toBe('sim')
    expect(readHistoryTools('all')).toBe('all')
    expect(HISTORY_TOOLS_CHOICES.map(choice => choice.value)).toEqual(['off', 'sim', 'all'])
  })
  it('off allows no session, sim excludes Real, all includes it', () => {
    for (const type of ['sim', 'stepwise', 'paper', 'real']) expect(historyToolsAllowed('off', type)).toBe(false)
    expect(['sim', 'stepwise', 'paper', 'real'].map(type => historyToolsAllowed('sim', type))).toEqual([true, true, true, false])
    expect(['sim', 'stepwise', 'paper', 'real'].map(type => historyToolsAllowed('all', type))).toEqual([true, true, true, true])
  })
  it('never allows an unknown or missing session type, whatever the setting', () => {
    for (const setting of ['off', 'sim', 'all']) {
      expect(historyToolsAllowed(setting, undefined)).toBe(false)
      expect(historyToolsAllowed(setting, null)).toBe(false)
      expect(historyToolsAllowed(setting, 'live')).toBe(false)
    }
  })
  it('the History view ends the calendar day before the session, across month and year ends', () => {
    expect(previousCalendarDay('2026-10-16')).toBe('2026-10-15')
    expect(previousCalendarDay('2026-11-01')).toBe('2026-10-31')
    expect(previousCalendarDay('2027-01-01')).toBe('2026-12-31')
    expect(previousCalendarDay('2028-03-01')).toBe('2028-02-29')
  })
  it('joins an older page in front, once per time and in order', () => {
    const held = [{ time: 30 }, { time: 40 }]
    expect(joinOlder(held, [{ time: 10 }, { time: 20 }]).map(row => row.time)).toEqual([10, 20, 30, 40])
    expect(joinOlder(held, [{ time: 20 }, { time: 30 }]).map(row => row.time)).toEqual([20, 30, 40]) // a repeated edge candle is not doubled
    expect(joinOlder([], [])).toEqual([])
  })
  it('keeps at most SCROLL_BACK_MAX_BARS, dropping the oldest', () => {
    const held = Array.from({ length: SCROLL_BACK_MAX_BARS }, (_, i) => ({ time: 1000 + i }))
    const joined = joinOlder(held, [{ time: 1 }, { time: 2 }])
    expect(joined.length).toBe(SCROLL_BACK_MAX_BARS)
    expect(joined[0].time).toBe(1000) // the two newly added oldest rows went, the held ones stayed
    expect(joined.at(-1)!.time).toBe(1000 + SCROLL_BACK_MAX_BARS - 1)
  })
  it('a Windows tile has the History button only on the underlying tile of a signed-in trading session the setting allows', () => {
    const tile = { kind: 'spot', hasSession: true, signedIn: true }
    expect(tileHistoryAllowed(tile, 'off', 'sim')).toBe(false)
    expect(tileHistoryAllowed(tile, 'sim', 'paper')).toBe(true)
    expect(tileHistoryAllowed(tile, 'sim', 'real')).toBe(false)
    expect(tileHistoryAllowed(tile, 'all', 'real')).toBe(true)
    expect(tileHistoryAllowed({ ...tile, kind: 'option' }, 'all', 'sim')).toBe(false)
    expect(tileHistoryAllowed({ ...tile, kind: 'futures' }, 'all', 'sim')).toBe(false)
    expect(tileHistoryAllowed({ ...tile, hasSession: false }, 'all', 'sim')).toBe(false)
    expect(tileHistoryAllowed({ ...tile, signedIn: false }, 'all', 'sim')).toBe(false)
    expect(tileHistoryAllowed(tile, 'all', undefined)).toBe(false)
  })
})
