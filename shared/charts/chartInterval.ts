/**
 * Candle intervals in minutes, as the charts hold them. 1440 is Day and 10080 is Week; everything else is an intraday number of minutes.
 * Times everywhere are IST wall-clock labelled as UTC (CLAUDE.md), so a Day bar sits at 00:00 and a Week bar at Monday 00:00.
 */
export const DAY = 1440
export const WEEK = 10080
/** Intervals the Underlying analysis charts offer, minutes first. */
export const UNDERLYING_INTERVALS: readonly number[] = [1, 3, 5, 10, 15, 30, 60, DAY, WEEK]
/** What `browse/history` can serve (backend `browse_history.INTERVALS`). */
export const BROWSE_INTERVALS: readonly number[] = [1, 3, 5, 10, 15, 30, 60, DAY, WEEK]

export const isCoarse = (interval: number): boolean => interval >= DAY
export const browseIntervalSupported = (interval: number): boolean => BROWSE_INTERVALS.includes(interval)

export function intervalLabel(interval: number): string {
  return interval === DAY ? 'Day' : interval === WEEK ? 'Week' : `${interval}m`
}

/** 1 January 1970 was a Thursday; the first Monday of the epoch is 5 January 1970. */
const FIRST_MONDAY = 4 * 86400
const WEEK_SECONDS = 7 * 86400

/**
 * The open time of the bar that holds `timestamp` (seconds). Minutes and Day floor to the epoch-aligned slot (the frontend and the
 * backend resample must agree: CLAUDE.md), Week floors to Monday 00:00.
 */
export function candleBucket(timestamp: number, interval: number): number {
  if (interval === WEEK) return Math.floor((timestamp - FIRST_MONDAY) / WEEK_SECONDS) * WEEK_SECONDS + FIRST_MONDAY
  const seconds = interval * 60
  return Math.floor(timestamp / seconds) * seconds
}

/** The KLine period of an interval. */
export function klinePeriod(interval: number): { span: number; type: 'minute' | 'day' | 'week' } {
  if (interval === DAY) return { span: 1, type: 'day' }
  if (interval === WEEK) return { span: 1, type: 'week' }
  return { span: interval, type: 'minute' }
}

/** The label the default viewport helpers know ('1D' for Day and Week, '<n>m' otherwise). */
export const viewportInterval = (interval: number): string => (isCoarse(interval) ? '1D' : `${interval}m`)
