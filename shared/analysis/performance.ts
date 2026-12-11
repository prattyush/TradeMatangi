export type PerformanceFilters = Record<string, string>;
export interface Metrics {
  mean_r?: number | null;
  r_count?: number;
  count: number;
  net_pnl: number;
  fees: number;
  wins: number;
  losses: number;
  breakeven: number;
  win_pct: number | null;
  expectancy: number | null;
  median_pnl: number | null;
  mean_pnl_pct: number | null;
  median_pnl_pct: number | null;
  profit_factor: number | null;
  quantity: number;
}
export interface Comparison extends Metrics {
  key: string;
  dimension?: string;
  exploratory?: boolean;
  days?: number;
  cycle_count?: number;
  realized_pnl?: number;
  associated?: Metrics;
  mean_interval?: number[] | null;
}
/** What a guessed setup really was (or was expected as, grouped by actual): one other-side setup of a guess row. */
export interface GuessBreakdown {
  key: string;
  /** "<expected> → <actual>", whichever side the row is; the same string `labelDimensionValue(label, "guess_pair")` gives. */
  pair: string;
  right: boolean;
  count: number;
  net_pnl: number;
  mean: number | null;
  win_pct: number | null;
  /** This group's trades as % of the row's wrong trades; null for the right group. */
  share_of_wrong: number | null;
}
/** One setup's row of the guess accuracy table (trades labelled on both sides only). */
export interface GuessRow {
  key: string;
  compared: number;
  right: number;
  wrong: number;
  right_pct: number;
  right_net: number;
  wrong_net: number;
  right_mean: number | null;
  wrong_mean: number | null;
  net_pnl: number;
  exploratory?: boolean;
  /** Costliest confusion first, the right guess last. Absent on an older backend. */
  breakdown?: GuessBreakdown[];
}
export interface Excursion {
  interval_seconds?: number;
  status: string;
  reason?: string;
  mfe?: number;
  mae?: number;
  giveback?: number;
  capture_pct?: number | null;
  provider?: string;
  coverage?: number;
}
export interface AnalyticsMetadata {
  [key: string]: unknown;
  version?: number;
  capital?: number;
  calculated_quantity?: number;
  reference_price?: number;
  initial_risk?: number;
  lot_size?: number;
  margin_rate?: number;
  stop_source?: string;
  entry_method?: string;
  exit_method?: string;
  action_id?: string;
  exit_action_id?: string;
  strategy_id?: string;
  execution_type?: string;
  controller_history?: Array<Record<string, unknown>>;
  sizing_method?: string;
  requested_pct?: number;
  initial_stop?: number;
  requested_budget?: number;
  effective_allocation_pct?: number;
  effective_risk_pct?: number;
  sizing_target_price?: number;
  projected_target_profit?: number;
  effective_target_pct?: number;
  budget_exceeded?: boolean;
  strategy_interval_seconds?: number;
  requested_size?: string;
}
export interface EntryPosition {
  entry_id: string;
  entry_method: string;
  client: string;
  timestamp: number;
  quantity: number;
  matched_quantity: number;
  open_quantity: number;
  average_price: number;
  net_pnl: number;
  pnl_pct: number | null;
  sizing_method: string;
  requested_pct: number | null;
  r_multiple: number | null;
  analytics: AnalyticsMetadata;
}
export interface MatchedPortion {
  gross_pnl?: number;
  pnl_pct?: number | null;
  capital?: number | null;
  initial_risk?: number | null;
  entry_execution_id?: string;
  exit_execution_id?: string;
  entry_id: string;
  exit_id: string;
  quantity: number;
  entry_price: number;
  exit_price: number;
  entry_time: number;
  exit_time: number;
  entry_method: string;
  exit_method: string;
  fees: number;
  net_pnl: number;
  r_multiple: number | null;
  excursion: Excursion | null;
  requested_size?: string;
}
/** Phase 28 S40: the first stop of a round trip and what the exits earned against it (backend `risk_reward_service.compute_risk`). */
export interface RiskBlock {
  has_stop: boolean;
  reason?: string;
  source?: "entry_sl" | "initial_stop" | "placed" | null;
  first_sl?: number | null;
  first_sl_ts?: number | null;
  first_entry_price?: number | null;
  first_entry_qty?: number;
  risk_pts?: number | null;
  /** Plan R:R of the average, the best, the worst profitable and the worst exit (negative = a loss in R). */
  rr_avg?: number | null;
  rr_best?: number | null;
  rr_worst_profit?: number | null;
  rr_worst?: number | null;
  /** Net P&L / (risk x first entry quantity), closed trades. */
  realized_r?: number | null;
  widest_sl?: number | null;
  widen_factor?: number | null;
  /** The average exit measured against the widest stop used. */
  rr_avg_widest?: number | null;
  moves?: number;
  widened_moves?: number;
  tightened_moves?: number;
  size_multiple?: number | null;
  /** Worst loss in R when it was beyond the stop that was set. */
  breach?: number | null;
  flags?: RiskFlag[];
  stop_path?: { ts: number | null; price: number | null; kind: string }[];
}
export type RiskFlag = "small_win_big_risk" | "widened" | "averaged_early_exit" | "beyond_stop";
export interface RiskOutcome {
  count: number;
  wins?: number;
  win_pct?: number | null;
  net_pnl?: number;
  mean_rr_avg?: number | null;
  mean_realized_r?: number | null;
}
export interface RiskStat { mean: number | null; median: number | null }
/** `report.risk`: absent on an older backend. */
export interface RiskSummary {
  closed: number;
  measured: number;
  unmeasured: number;
  unmeasured_reasons: Record<string, number>;
  rr_avg: RiskStat;
  rr_best: RiskStat;
  rr_worst_profit: RiskStat;
  rr_avg_widest: RiskStat;
  realized_r: RiskStat;
  buckets: (RiskOutcome & { key: string; label: string })[];
  flags: (RiskOutcome & { key: RiskFlag })[];
  widened: { widened: RiskOutcome; not_widened: RiskOutcome };
  beyond_stop: { cycle_id: string; session_id?: string; date?: string; symbol?: string; breach: number; net_pnl?: number }[];
}
export interface PerformanceCycle {
  risk?: RiskBlock;

  instrument_type?: "equity" | "options" | "futures";
  trading_style?: string;
  portfolio_id?: string;
  captured_margin?: number | null;
  return_on_margin_pct?: number | null;
  futures_category?: string | null;
  execution_broker?: string | null;
  broker_account_id?: string | null;
  fee_source?: string;
  /** Most capital in use at once during the cycle (open lots at cost, % of session capital). */
  peak_capital_pct?: number | null;
  /** The round-trip number Label Trades shows (the label index). */
  label_index?: number;
  holding_seconds?: number | null;

  shared?: boolean;
  owner_email?: string | null;
  user_id?: string;
  cycle_id: string;
  session_id: string;
  symbol: string;
  right: string | null;
  strike: number | null;
  expiry: string | null;
  date: string;
  mode: string;
  direction: string;
  state: string;
  entry_time: number;
  exit_time: number | null;
  exit_sort_time?: number | null;
  entry_count: number;
  exit_count: number;
  net_pnl: number;
  pnl_pct: number | null;
  fees: number;
  open_quantity: number;
  capital?: number;
  starting_capital?: number;
  exchange?: string;
  product?: string;
  exits?: Array<{
    exit_id: string;
    exit_method: string;
    quantity: number;
    price: number;
    timestamp: number;
    analytics: AnalyticsMetadata;
  }>;
  executions: Array<{
    role?: "entry" | "exit";
    analytics?: AnalyticsMetadata;
    order_id?: string;
    execution_broker?: string | null;
    broker_order_id?: string | null;
    kotak_order_id?: string;
    execution_sort_time?: number;
    trade_id: string;
    execution_id?: string;
    timestamp: number;
    side: "BUY" | "SELL";
    quantity: number;
    price: number;
    commission: number;
    underlying_price?: number;
  }>;
  entries: EntryPosition[];
  matches: MatchedPortion[];
  label: Record<string, string> | null;
  excursion?: Excursion;
  behavior?: { dimension: string; key: string }[];
}
export interface PerformanceReport {
  day_paths?: import("./dayJourney").DayPath[];
  version: number;
  summary: Metrics & {
    realized_pnl: number;
    open_cycles: number;
    open_entry_fees: number;
    drawdown: number;
    days: number;
    mean_interval: number[] | null;
  };
  comparisons: Record<string, Comparison[]>;
  /** Right guess = expected and actual setup agree. Absent on an older backend. */
  guessing?: { by_expected: GuessRow[]; by_actual: GuessRow[] };
  behavior: Comparison[];
  curve: { time: number; pnl: number; drawdown: number; cycle_id: string }[];
  daily: { date: string; net_pnl: number; fees: number; cycles: number }[];
  matrix: (Metrics & { entry: string; exit: string })[];
  distributions: {
    cycle_id: string;
    pnl: number;
    pnl_pct: number | null;
    date: string;
    mode: string;
  }[];
  coverage: {
    entries: number;
    known_entries: number;
    labeled_cycles: number;
    order_level_cycles: number;
  };
  insights: { text: string; dimension: string; key: string }[];
  risk?: RiskSummary;
}
export function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}
export function cyclesCsv(cycles: PerformanceCycle[]): string {
  const fields: (keyof PerformanceCycle)[] = [
    "cycle_id",
    "date",
    "mode",
    "execution_broker",
    "symbol",
    "right",
    "strike",
    "expiry",
    "direction",
    "state",
    "entry_count",
    "exit_count",
    "net_pnl",
    "pnl_pct",
    "fees",
    "open_quantity",
  ];
  return (
    "\uFEFF" +
    [
      fields.map(csvCell).join(","),
      ...cycles.map((c) => fields.map((f) => csvCell(c[f])).join(",")),
    ].join("\r\n")
  );
}

export interface RealFeesDay {
  date: string;
  accounts: Array<{
    execution_broker?: "kotak" | "kite";
    account_id: string;
    order_count: number;
    estimated_total: number;
    actual_total: number | null;
    updated_at: string | null;
    history_changed: boolean;
  }>;
}

export type CycleIdentity = Pick<PerformanceCycle, "session_id" | "cycle_id">;
