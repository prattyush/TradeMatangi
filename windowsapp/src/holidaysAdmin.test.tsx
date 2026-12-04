import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import HolidaysAdmin from '../../shared/admin/HolidaysAdmin'
import { addProblem, builtInCoversYear, formatHolidayDate, holidaysOfYear, serverDetail, weekdayName, type HolidayList } from '../../shared/admin/holidayModel'

const list: HolidayList = {
  added: [{ date: '2026-11-11', note: 'Special closure' }],
  built_in: ['2025-12-25', '2026-01-26', '2026-11-24'],
  all: [
    { date: '2025-12-25', note: '', source: 'nse' },
    { date: '2026-01-26', note: '', source: 'nse' },
    { date: '2026-11-11', note: 'Special closure', source: 'added' },
    { date: '2026-11-24', note: '', source: 'nse' },
  ],
}

describe('holiday model', () => {
  it('lists one year in date order and says whether the built-in list covers it', () => {
    expect(holidaysOfYear(list, 2026).map(row => row.date)).toEqual(['2026-01-26', '2026-11-11', '2026-11-24'])
    expect(holidaysOfYear(null, 2026)).toEqual([])
    expect(builtInCoversYear(list, 2026)).toBe(true)
    expect(builtInCoversYear(list, 2027)).toBe(false)
  })

  it('names the weekday and writes the date', () => {
    expect(weekdayName('2026-11-11')).toBe('Wednesday')
    expect(formatHolidayDate('2026-01-05')).toBe('5 Jan 2026')
  })

  it('refuses a weekend, a built-in day or a half-typed date before asking the server', () => {
    expect(addProblem('2026-11-14', list)).toMatch(/weekend/)
    expect(addProblem('2026-11-24', list)).toMatch(/NSE list/)
    expect(addProblem('2026-11-', list)).toMatch(/Pick a date/)
    expect(addProblem('2026-11-12', list)).toBe('')
    expect(addProblem('2026-11-11', list)).toBe('') // an added day may be added again: that changes its note
  })

  it('shows the server wording of a failed request', () => {
    expect(serverDetail('Settings request failed (422): {"detail":"That date is a weekend"}')).toBe('That date is a weekend')
    expect(serverDetail('Settings request failed (500): boom')).toBe('Settings request failed (500): boom')
    expect(serverDetail('Settings request failed (422): {"detail":[{"msg":"x"}]}')).toContain('Settings request failed')
  })
})

describe('Holidays screen', () => {
  const api = { list: async () => list, add: async () => list, remove: async () => list }
  it('renders the add form and starts on the year of today', () => {
    const html = renderToStaticMarkup(<HolidaysAdmin api={api} today="2026-12-04" />)
    expect(html).toContain('ADD A MARKET HOLIDAY')
    expect(html).toContain('Holidays in 2026')
    expect(html).toContain('aria-label="Holiday date"')
    expect(html).toContain('aria-label="Previous year"')
  })
})
