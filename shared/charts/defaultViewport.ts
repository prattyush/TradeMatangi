/**
 * Default chart viewport: the selected date plus the previous trading day from
 * 14:00 IST onwards.
 *
 * Candle times are "IST-as-UTC" epoch seconds (the backend attaches the UTC
 * label to IST wall-clock values), so the IST date of a candle is its UTC date
 * and 14:00 IST on day D is `D + "T14:00:00Z"`.
 *
 * The previous trading day is the latest date present in the loaded candles
 * that is before the selected date, so weekends and market holidays are
 * handled by the data itself and no calendar is needed.
 */

export interface ViewRange {
  /** Epoch seconds (IST-as-UTC), inclusive. */
  from: number;
  /** Epoch seconds (IST-as-UTC), inclusive. */
  to: number;
}

/** Previous trading day's window opens at this IST hour. */
export const PREVIOUS_DAY_START_HOUR = 14;

const DAY_SECONDS = 86400;

export const istDateOf = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

const dayStart = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 1000;

/** True for the daily chart interval, which has no 14:00 cutoff. */
export const isDailyInterval = (interval?: string | null): boolean =>
  typeof interval === "string" && /^1d$/i.test(interval.trim());

/**
 * Returns the range to show first, or `null` when the caller should keep its
 * existing behaviour (no candles, or a daily chart).
 *
 * @param candleTimes epoch seconds, any order, may repeat
 * @param selectedDate `YYYY-MM-DD`; defaults to the date of the latest candle
 * @param interval chart interval such as `3m` or `1D`
 */
export function defaultViewRange(
  candleTimes: ReadonlyArray<number>,
  selectedDate?: string | null,
  interval?: string | null,
): ViewRange | null {
  if (isDailyInterval(interval)) return null;
  let first = Infinity;
  let last = -Infinity;
  for (const t of candleTimes) {
    if (!Number.isFinite(t)) continue;
    if (t < first) first = t;
    if (t > last) last = t;
  }
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;

  const selected =
    selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
      ? selectedDate
      : istDateOf(last);
  const selectedStart = dayStart(selected);
  const selectedEnd = selectedStart + DAY_SECONDS - 1;

  // Latest candle date strictly before the selected date.
  let previousDay = -Infinity;
  let firstOfSelected = Infinity;
  let lastOfSelected = -Infinity;
  for (const t of candleTimes) {
    if (!Number.isFinite(t)) continue;
    if (t < selectedStart) {
      const day = Math.floor(t / DAY_SECONDS) * DAY_SECONDS;
      if (day > previousDay) previousDay = day;
    } else if (t <= selectedEnd) {
      if (t < firstOfSelected) firstOfSelected = t;
      if (t > lastOfSelected) lastOfSelected = t;
    }
  }

  // Selected day has no candles in the data (for example a date past the end
  // of the loaded history): show the tail of what exists instead.
  if (!Number.isFinite(lastOfSelected)) return null;

  const to = lastOfSelected;
  if (!Number.isFinite(previousDay)) return { from: firstOfSelected, to };
  const from = Math.max(
    first,
    previousDay + PREVIOUS_DAY_START_HOUR * 3600,
  );
  // First candle at or after the cutoff. If the previous day ended before
  // 14:00 this is the selected day's open, so the range is never empty.
  let start = firstOfSelected;
  for (const t of candleTimes) {
    if (Number.isFinite(t) && t >= from && t < start) start = t;
  }
  return { from: start, to };
}
