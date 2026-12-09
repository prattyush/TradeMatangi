/** Trade Review themes (Phase 28): the shapes of `/api/review` and the source every host provides. */
import type { ScoreMode } from '../dayScore/types'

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

export interface ReviewSource {
  themes(includeArchived?: boolean): Promise<Theme[]>
  createTheme(name: string): Promise<Theme>
  card(ref: CardRef): Promise<CardThemes>
  /** Every card with a theme in a range, newest first. */
  cards(start?: string, end?: string): Promise<CardThemes[]>
  changeDay(ref: CardRef, add: string[], remove: string[]): Promise<CardThemes>
  changeTrades(ref: CardRef, trades: TripRef[], add: string[], remove: string[]): Promise<CardThemes>
}
