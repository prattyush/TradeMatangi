/**
 * "History tools on trading charts" (Phase 28 Sprint 12): the Day / Week history view and the extra scroll-back on the trading charts,
 * one switch for the whole feature. It is a fail-safe for real trading: the default is `off`, which leaves every trading chart exactly as it
 * was. `sim` allows it on Replay, Stepwise and Paper sessions only; `all` includes Real. Analysis, Patterns, Deep Dive and Browse are not
 * trading charts and do not ask.
 */
export type HistoryToolsSetting = "off" | "sim" | "all";

export const HISTORY_TOOLS_DEFAULT: HistoryToolsSetting = "off";
export const HISTORY_TOOLS_CHOICES: ReadonlyArray<{ value: HistoryToolsSetting; label: string }> = [
  { value: "off", label: "Off" },
  { value: "sim", label: "Replay, Stepwise and Paper only" },
  { value: "all", label: "All sessions including Real" },
];

export const readHistoryTools = (value: unknown): HistoryToolsSetting =>
  value === "sim" || value === "all" ? value : HISTORY_TOOLS_DEFAULT;

/** Whether the history tools may be shown on a trading chart of this session type (`sim`, `stepwise`, `paper`, `real`; anything else counts as not allowed). */
export function historyToolsAllowed(setting: unknown, sessionType: string | null | undefined): boolean {
  const mode = readHistoryTools(setting);
  if (mode === "off") return false;
  if (mode === "all") return sessionType === "sim" || sessionType === "stepwise" || sessionType === "paper" || sessionType === "real";
  return sessionType === "sim" || sessionType === "stepwise" || sessionType === "paper";
}

/** The calendar day before a `YYYY-MM-DD` date: where the trading charts' History view ends, so it never shows the session's own day. */
export function previousCalendarDay(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** Scroll-back on a trading chart stops asking for older candles once this many are held (a bound on memory and on the work a page of data causes). */
export const SCROLL_BACK_MAX_BARS = 20000;

/** Older candles (oldest first) joined to the ones a page just brought, without a repeated time, never more than `SCROLL_BACK_MAX_BARS`. */
export function joinOlder<T extends { time: number }>(held: readonly T[], page: readonly T[]): T[] {
  const times = new Set(held.map((row) => row.time));
  const merged = [...page.filter((row) => !times.has(row.time)), ...held].sort((a, b) => a.time - b.time);
  return merged.length > SCROLL_BACK_MAX_BARS ? merged.slice(merged.length - SCROLL_BACK_MAX_BARS) : merged;
}

/**
 * Whether a Windows tile shows the History button: only the underlying ("spot") tile of a running trading session (a Browse tile, an option or a
 * futures tile has none), signed in, and the setting allows that session type.
 */
export function tileHistoryAllowed(tile: { kind: string; hasSession: boolean; signedIn: boolean }, setting: unknown, sessionType: string | null | undefined): boolean {
  return tile.hasSession && tile.signedIn && tile.kind === "spot" && historyToolsAllowed(setting, sessionType);
}
