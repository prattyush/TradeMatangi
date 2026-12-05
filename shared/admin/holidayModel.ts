/** Pure helpers for the admin Holidays screen. Dates are `YYYY-MM-DD` strings; nothing here depends on the time zone. */

export interface HolidayRow { date: string; note: string; source: 'nse' | 'added' }
export interface HolidayList { added: { date: string; note: string }[]; built_in: string[]; all: HolidayRow[] }

/** The client of the screen: the website calls `/api/admin/holidays`, the Windows app its settings route `admin/holidays`. */
export interface HolidayApi {
  list(): Promise<HolidayList>
  add(date: string, note: string): Promise<HolidayList>
  remove(date: string): Promise<HolidayList>
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const weekdayName = (date: string): string => {
  const [year, month, day] = date.split('-').map(Number)
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
}

export const formatHolidayDate = (date: string): string => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`

export const isWeekendDate = (date: string): boolean => ['Saturday', 'Sunday'].includes(weekdayName(date))

/** Today in the user's own calendar (not UTC), as `YYYY-MM-DD`. */
export const todayString = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

/** The holidays of one year, in date order. */
export const holidaysOfYear = (list: HolidayList | null, year: number): HolidayRow[] =>
  (list?.all ?? []).filter(row => row.date.startsWith(`${year}-`)).sort((a, b) => a.date.localeCompare(b.date))

/** Whether the built-in NSE list has any date in `year`: when it has none (the list is written by hand each year), the admin must add them all. */
export const builtInCoversYear = (list: HolidayList | null, year: number): boolean => (list?.built_in ?? []).some(date => date.startsWith(`${year}-`))

/** Why a date cannot be added, or '' when it can. The server checks again; this saves the round trip. */
export function addProblem(date: string, list: HolidayList | null): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return 'Pick a date.'
  if (isWeekendDate(date)) return 'That date is a weekend: the market is closed anyway.'
  if ((list?.built_in ?? []).includes(date)) return 'That date is already a holiday in the built-in NSE list.'
  return ''
}

/** The server's own message from a transport error such as `Settings request failed (422): {"detail":"..."}`; the text unchanged when there is none. */
export function serverDetail(message: string): string {
  const start = message.indexOf('{')
  if (start < 0) return message
  try {
    const detail = (JSON.parse(message.slice(start)) as { detail?: unknown }).detail
    return typeof detail === 'string' && detail ? detail : message
  } catch { return message }
}
