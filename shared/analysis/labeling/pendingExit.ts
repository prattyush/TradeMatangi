/**
 * The pending exit rows left after an exit label was saved for one trade (round trip + leg).
 * With no Expected pattern saved for the trade (`expectedSaved` false) the row stays, so it remains on the panel until both the
 * Expected and the Actual strategy are entered.
 */
export function afterSavedExit<T extends { round_trip_index: number; right: string | null }>(
  pending: T[], rtIndex: number, right: string | null, expectedSaved: boolean,
): T[] {
  if (!expectedSaved) return pending
  return pending.filter(p => !(p.round_trip_index === rtIndex && (p.right ?? 'EQ') === (right ?? 'EQ')))
}
