import { describe, expect, it } from 'vitest'
import { HISTORY_TOOLS_CHOICES, historyToolsAllowed, previousCalendarDay, readHistoryTools } from '../../shared/charts/historyTools'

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
})
