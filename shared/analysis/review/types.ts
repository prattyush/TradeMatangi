/** Trade Review themes (Phase 28): the shapes of `/api/review` and the source every host provides. */
import type { ScoreMode } from '../dayScore/types'
import type { SummaryDay } from '../summary/types'

/** A theme: the trader's own, or one of the four system themes (`sys:*`, calculated for days, never renamed or archived). */
export interface Theme {
  theme_id: string
  name: string
  status: 'active' | 'archived'
  system: boolean
  /** Only the system themes: what the rule looks for. */
  description?: string
  /** How many day cards and trades carry the theme. */
  days: number
  trades: number
}

/** A day card: a market date, a session type and a symbol (the same identity as the Analysis card and the day score). */
export interface CardRef { date: string; mode: ScoreMode; symbol: string }

/** One round trip of a card. */
export interface TripRef { session_id: string; round_trip_index: number }

/** The themes of one day card. `day` is what the card shows; `auto` are the automatic ones among them; `trades` is `<session_id>#<index>` to theme ids. */
export interface CardThemes extends CardRef {
  day: string[]
  auto: string[]
  /** Why each automatic theme was found. */
  details: Record<string, string>
  /** Automatic themes the trader removed (they do not come back). */
  suppressed: string[]
  trades: Record<string, string[]>
}

/** Any: at least one chosen theme. All: every chosen theme (a trade's themes are its own plus its day's). */
export type ReviewMatch = 'any' | 'all'

/** What the Review screen asks for. */
export interface ReviewQuery { themes: string[]; match: ReviewMatch; start_date?: string; end_date?: string; mode?: ScoreMode; symbol?: string }

/** A Summary day card with what matched on it: the card's own themes, whether the whole day matched, and the matching trades with their own themes. */
export interface ReviewDay extends SummaryDay {
  review: { day_themes: string[]; whole_day: boolean; auto: string[]; details: Record<string, string>; trades: Array<{ session_id: string; round_trip_index: number; themes: string[] }> }
}
export interface ReviewDays { days: ReviewDay[]; total: number; truncated: boolean; missing: number }

export interface ReviewSource {
  themes(includeArchived?: boolean): Promise<Theme[]>
  createTheme(name: string): Promise<Theme>
  card(ref: CardRef): Promise<CardThemes>
  /** Every card with a theme in a range, newest first. */
  cards(start?: string, end?: string): Promise<CardThemes[]>
  changeDay(ref: CardRef, add: string[], remove: string[]): Promise<CardThemes>
  changeTrades(ref: CardRef, trades: TripRef[], add: string[], remove: string[]): Promise<CardThemes>
  /** The day cards (Summary cards) that carry the chosen themes, newest first. */
  days(query: ReviewQuery): Promise<ReviewDays>
}
