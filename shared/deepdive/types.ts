/** Patterns Strategy Deep Dive (Phase 26): the data shapes of `/api/deep-dive` and the client every host injects. */
import type { PatternAnnotation } from '../analysis/api'

export type Side = 'buy' | 'sell'
export type Outcome = 'success' | 'failed'
/** How good a successful day was. A failed day has none. */
export type Strength = 'ideal' | 'average' | 'poor'
/** Risk : Reward of a successful setup, 1 : x (0.25 to 2.5). A failed setup has none. */
export type RiskRatio = number
export type StrikeMode = 'max_price' | 'otm' | 'manual'
/** A tag on one day: marked valid (true), not valid (false), or not looked at yet (absent). */
export type TagValue = boolean
export type TagState = 'valid' | 'not_valid' | 'unmarked'

export interface DiveRef { category: string; strategy: string }
/** `setup_no` is 1 (or absent, as from an older server) for the first setup of a day, symbol and side; 2 and up for later ones. */
export interface SetupRef extends DiveRef { symbol: string; date: string; side: Side; setup_no?: number }

export interface DeepDiveTag {
  tag_id: string
  name: string
  status: 'active' | 'archived'
  sort_order: number
  created_at: string
  archived_at: string | null
}

/** One marked day and side of a dive. `tag_values` has an entry only for tags the user has marked. */
export interface DeepDiveSetup extends SetupRef {
  strike_ce: number | null
  strike_pe: number | null
  strike_mode: StrikeMode | null
  interval_minutes: number
  annotations: PatternAnnotation[]
  outcome: Outcome | null
  /** Only with a success; `null` for an older success that was never graded. */
  strength?: Strength | null
  /** 1 : x of a success (0.25 to 2.5); `null` for a failure or when none was chosen (absent from an older server). */
  risk_ratio?: RiskRatio | null
  tag_values: Record<string, TagValue>
  notes: string
  created_at: string
  updated_at: string
}

/** A setup as `GET /dive` returns it: with the active tags it has not marked yet. */
/** `missing_risk_ratio`: a success with no Risk : Reward chosen yet, open work like an unmarked tag (absent from an older server). */
export interface DiveSetup extends DeepDiveSetup { missing: string[]; complete: boolean; missing_risk_ratio?: boolean }

export interface Dive extends DiveRef {
  owner_id: string
  can_edit: boolean
  setups: DiveSetup[]
  tags: DeepDiveTag[]
  incomplete_days: number
  unmarked_total: number
  /** Successes with no Risk : Reward yet (absent from an older server). */
  risk_ratio_open?: number
}

export interface DiveSummary extends DiveRef {
  owner_id: string
  can_edit: boolean
  days: number
  /** Marked setups (a day can hold several); absent from an older server, where it equals `days`. */
  setups?: number
  buy_days: number
  sell_days: number
  tags: number
  incomplete_days: number
}

export interface TagStat {
  tag_id: string
  name: string
  valid: number
  not_valid: number
  /** Days where this tag was marked: the n of the percentage. */
  marked: number
  pct: number | null
  few_days: boolean
}

/** One value of the Risk : Reward distribution: how many setups had it, and how many reached at least that much. */
export interface RiskRatioRow { value: RiskRatio; count: number; pct: number | null; at_least_pct: number | null }

/**
 * Aggregates of the Risk : Reward chosen on the successes. `n` is the successes that have a ratio (what every figure covers);
 * `missing` are successes with none yet. A failed setup has no ratio: it is counted in `failed`, never averaged in.
 */
export interface RiskRatioStats {
  n: number
  failed: number
  missing: number
  few_days: boolean
  median: number | null
  mean: number | null
  /** The most common value (ties go to the larger) and its share of `n`. */
  mode: RiskRatio | null
  mode_pct: number | null
  highest: RiskRatio | null
  lowest: RiskRatio | null
  /** A win pays its ratio and a loss costs 1 (the whole risk): the expected result per decided setup, in R. */
  expected_r: number | null
  /** The average ratio the successes would need for the failures to be paid back (failed / successes). */
  break_even: number | null
  distribution: RiskRatioRow[]
}

export interface StatsBlock {
  days: number
  /** Marked setups; a tag's n counts these. Absent from an older server. */
  setups?: number
  buy_days: number
  sell_days: number
  tags: TagStat[]
  success: number
  failed: number
  with_outcome: number
  success_pct: number | null
  outcome_few_days: boolean
  /** How the successful days were graded (absent from an older server). */
  strength?: StrengthCounts
  /** Risk : Reward aggregates (absent from an older server). */
  risk_ratio?: RiskRatioStats
}

/** One marked day as the group view needs it: which side it was and the tags marked on it. The live popups get these from `stats/all`. */
export interface GroupDay { date: string; side: Side; symbol?: string; setup_no?: number; tag_values: Record<string, TagValue> }

/** A tag chosen for the group view. */
export interface GroupTag { tag_id: string; name: string }

/** A count out of the days where both tags are marked, with its percentage. */
export interface GroupShare { n: number; of: number; pct: number | null; few_days: boolean }

/** The four ways two tags can fall on a day where both are marked. */
export type GroupCell = 'both' | 'a_only' | 'b_only' | 'neither'

/**
 * Two tags together, over the days where BOTH are marked (a day where either is not marked yet is "not counted").
 * `both` is AND true; `b_given_a` reads "of the days A was valid, B was valid on this many".
 */
export interface GroupStats<D extends GroupDay = GroupDay> {
  a: GroupTag
  b: GroupTag
  counted: number
  not_counted: number
  cells: Record<GroupCell, D[]>
  counts: Record<GroupCell, GroupShare>
  b_given_a: GroupShare
  b_given_not_a: GroupShare
  a_given_b: GroupShare
}

export interface StrengthCounts { ideal: number; average: number; poor: number; ungraded: number }

/** A day's entry and exit as read from its chart marks. `clock` is the IST time of the candle the mark sits on. */
export interface MarkTime { time: number; clock: string; price: number | null; instrument: string }
export interface SetupTimings { entry: MarkTime | null; exit: MarkTime | null; marks: Array<MarkTime & { type: 'entry' | 'exit' }> }

export interface DiveStats extends StatsBlock, DiveRef { owner_id: string; can_edit: boolean; side: Side | null }

/** One strategy's stats for the label forms: `all`, `buy` and `sell` blocks so the form can switch side without a request. */
export interface StatsAllEntry extends DiveRef {
  owner_id: string
  shared: boolean
  all: StatsBlock
  buy: StatsBlock
  sell: StatsBlock
  /** The marked days with their tag values, newest first and capped, for the group view in the label forms (absent from an older server). */
  days?: GroupDay[]
}

/** Only the fields present change; `null` clears outcome, strikes and strike mode. */
export interface SetupFields {
  strike_ce?: number | null
  strike_pe?: number | null
  strike_mode?: StrikeMode | null
  interval_minutes?: number
  annotations?: PatternAnnotation[]
  outcome?: Outcome | null
  /** Grading a day makes it a success; `null` removes the grade and keeps the success; ignored by the server for a failed day. */
  strength?: Strength | null
  /** 1 : x of a success; `null` clears it. Sending one with a failure is refused: a failure is always 1 : 0. */
  risk_ratio?: RiskRatio | null
  notes?: string
}

export interface SaveToPatternsResult { chart_id: string; merged: boolean; added: number }

/** Every deep dive operation. Implemented over the website's fetch and the desktop's patterns transport. */
export interface DeepDiveApi {
  listDives(): Promise<DiveSummary[]>
  /** Market holiday dates (`YYYY-MM-DD`): the Mark days calendar shows them closed. */
  holidays(): Promise<string[]>
  getDive(ref: DiveRef, ownerId?: string): Promise<Dive>
  getStats(ref: DiveRef, side?: Side, ownerId?: string): Promise<DiveStats>
  getStatsAll(): Promise<StatsAllEntry[]>
  saveSetup(ref: SetupRef, fields?: SetupFields): Promise<DeepDiveSetup>
  deleteSetup(ref: SetupRef): Promise<boolean>
  /** Add the next (empty) setup to a marked day; it takes the day's strikes and interval. */
  addSetup(ref: SetupRef): Promise<DeepDiveSetup>
  setTagValues(ref: SetupRef, tagValues: Record<string, TagValue | null>): Promise<DeepDiveSetup>
  saveToPatterns(ref: SetupRef): Promise<SaveToPatternsResult>
  addTag(ref: DiveRef, name: string): Promise<DeepDiveTag>
  updateTag(ref: DiveRef, tagId: string, name: string): Promise<DeepDiveTag>
  archiveTag(ref: DiveRef, tagId: string): Promise<DeepDiveTag>
  restoreTag(ref: DiveRef, tagId: string): Promise<DeepDiveTag>
}

/** The transport a client runs over: a path under `deep-dive/...` relative to the host's API root. */
export type DeepDiveRequest = <T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown) => Promise<T>
