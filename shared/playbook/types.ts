/** Playbook (Phase 28): the shapes of `/api/playbook` and the source every host provides. */

export const NOTE_FIELDS = ['notes_enter', 'notes_thesis_failed', 'notes_add', 'notes_trim'] as const
export type NoteField = (typeof NOTE_FIELDS)[number]
export type Notes = Record<NoteField, string>
export type SessionType = 'real' | 'stepwise' | 'paper' | 'sim'
export type Side = 'buy' | 'sell'

export interface Readiness {
  ready: boolean
  examples: number
  failed: number
  needed_examples: number
  needed_failed: number
  more_examples: number
  more_failed: number
}

export interface Drift { last: number | null; prior: number | null; direction: 'up' | 'down' | 'flat' | null }

export interface TradeHeadline {
  trades: number
  wins: number
  win_pct: number | null
  net_pnl: number
  mean_r: number | null
  r_measured: number
  last_run_date: string | null
  /** Realized R of the newest trades, oldest first (null = no recorded stop). */
  spark: (number | null)[]
  drift: Drift
}

export interface DeepDiveHeadline {
  days: number
  setups: number
  success: number
  failed: number
  with_outcome: number
  success_pct: number | null
  strength: { ideal: number; average: number; poor: number; ungraded: number }
  planned_r: { median: number | null; mean: number | null; expected_r: number | null }
}

export interface PlaybookEntry extends Notes {
  category: string
  strategy: string
  added_at: string | null
  updated_at: string | null
  retired: boolean
}

export interface PlaybookCard extends PlaybookEntry {
  sides: Side[]
  readiness: Readiness
  deep_dive: DeepDiveHeadline
  trades: TradeHeadline
}

export interface Addable { category: string; strategy: string; readiness: Readiness }

export interface Overview {
  entries: PlaybookCard[]
  addable: Addable[]
  totals: { strategies: number; ready: number; developing: number }
}

/** What the screens filter a strategy's trades by. Dates are the day the session was RUN (YYYY-MM-DD). */
export interface PlaybookFilters {
  created_from?: string
  created_to?: string
  session_types?: SessionType[]
  include_practice?: boolean
  side?: Side
}

export interface RiskBlock {
  has_stop: boolean
  reason?: string
  first_sl?: number
  risk_pts?: number
  rr_avg?: number | null
  rr_best?: number | null
  rr_worst_profit?: number | null
  rr_worst?: number | null
  realized_r?: number | null
  widen_factor?: number
  flags?: string[]
  [key: string]: unknown
}

export interface StrategyTrade {
  cycle_id: string
  session_id: string
  round_trip_index: number | null
  /** The market day traded. */
  date: string
  /** The day the session was run. */
  run_date: string | null
  mode: SessionType
  practice: boolean
  symbol: string
  right: string | null
  direction: 'LONG' | 'SHORT'
  state: string
  entry_time: number
  exit_time: number | null
  net_pnl: number
  pnl_pct: number | null
  matched_as: 'both' | 'expected' | 'actual'
  /** The side the trade profits from (Buy: long equity, CE bought, PE sold). */
  side: Side | null
  /** How the trade relates to what you expected (see `BUCKET_TEXT`). */
  bucket: Bucket
  expected: { category: string | null; strategy: string | null }
  actual: { category: string | null; strategy: string | null }
  r: number | null
  risk: RiskBlock | null
}

export type Bucket = 'matched' | 'misjudged' | 'unexpected' | 'unlabelled'
export interface BucketStats { trades: number; wins: number; win_pct: number | null; net_pnl: number; mean_r: number | null; r_measured: number }
/** A Deep Dive example that worked on a day, symbol and side where no trade of the strategy was taken. */
export interface MissedSetup { date: string; symbol: string; side: Side; setup_no: number; outcome: 'success'; strength: 'ideal' | 'average' | 'poor' | null; risk_ratio: number | null }

export interface RunDateRow { run_date: string; trades: number; wins: number; net_pnl: number; mean_r: number | null; modes: SessionType[] }

export interface DiveSetup {
  date: string
  symbol: string
  side: Side
  setup_no?: number
  outcome?: 'success' | 'failed' | null
  strength?: 'ideal' | 'average' | 'poor' | null
  risk_ratio?: number | null
  complete?: boolean
}

export interface StrategyDetail {
  category: string
  strategy: string
  entry: PlaybookEntry | null
  in_playbook: boolean
  readiness: Readiness
  deep_dive: { all: any; buy: any; sell: any; setups: DiveSetup[]; tags: any[] }
  trades: {
    headline: TradeHeadline
    rows: StrategyTrade[]
    buckets: Record<Bucket, BucketStats>
    by_run_date: RunDateRow[]
    missed: MissedSetup[]
  }
  report: any | null
  risk: any
  filters: Record<string, unknown>
}

/** The Playbook over any transport: exact paths, GET, POST and DELETE only. */
export interface PlaybookSource {
  overview: (filters?: PlaybookFilters) => Promise<Overview>
  strategy: (category: string, strategy: string, filters?: PlaybookFilters) => Promise<StrategyDetail>
  add: (category: string, strategy: string) => Promise<PlaybookEntry>
  saveNotes: (category: string, strategy: string, notes: Partial<Notes>) => Promise<PlaybookEntry>
  remove: (category: string, strategy: string) => Promise<void>
}
