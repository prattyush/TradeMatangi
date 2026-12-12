import DayPathBehavior from "./DayPathBehavior";
import FuturesExecutionChart from "../FuturesExecutionChart";
import SwingStats from "../SwingStats";
import RealChargesEditor from "./RealChargesEditor";
import { completeCycleExport } from "./exportCycles";
import { useAnalysisError } from "./environment";
import { useAnalysisEnvironment } from "./environment";
import { AnalysisChart, OptionsChart } from "./TradeAnalysis";
import HabitsView from "./habits/HabitsView";
import RiskView from "./RiskView";
import { labelDimensionValue, patternName } from "./patternName";
import type { AnalysisTrade } from "./api";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  cyclesCsv,
  type CycleIdentity,
  type Comparison,
  type GuessBreakdown,
  type GuessRow,
  type PerformanceCycle,
  type PerformanceFilters,
  type PerformanceReport,
} from "./performance";
import CollapsibleCard from "./CollapsibleCard";
import "./performance.css";

interface Props {
  defaultTradingStyle?: string;
  defaultPortfolioId?: string;
  /** A cycle to open on mount; an identity alone is enough (its details are fetched). */
  selectedCycle?: PerformanceCycle | CycleIdentity;
  onChargesChanged?: () => void;
  onClose: () => void;
  defaultSymbol: string;
  defaultStartDate: string;
  defaultEndDate: string;
  defaultInstrumentType: string;
  defaultSessionType: string;
}
type View = "Overview" | "Entries" | "Exits" | "Sizing" | "Behavior" | "Risk" | "Habits";
const money = (n: number | null | undefined) =>
  n == null
    ? "—"
    : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const pct = (n: number | null | undefined) =>
  n == null ? "—" : `${n.toFixed(2)}%`;
const label = (s: string) =>
  s === "TARGET_PERCENT" ? "Target %" : s === "CAPITAL"
    ? "Capital %"
    : s === "RISK"
      ? "Risk %"
      : s === "QUANTITY"
        ? "Fixed quantity"
        : s === "sim"
          ? "Replay"
          : s === "stepwise"
            ? "Stepwise"
            : s === "UNKNOWN"
              ? "Unknown"
              : s.replace(/_/g, " ");
const clock = (t: number) => new Date(t * 1000).toISOString().slice(11, 19);
const tint = (n: number | null | undefined) =>
  n == null ? "" : n >= 0 ? "positive" : "negative";
function dateAgo(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function ComparisonTable({
  rows,
  onSelect,
  title,
  dimension,
}: {
  rows: Comparison[];
  title: string;
  dimension?: string;
  onSelect: (key: string, dimension?: string) => void;
}) {
  const [sort, setSort] = useState<"expectancy" | "count" | "net_pnl">(
    "expectancy",
  );
  return (
    <CollapsibleCard
      title={title}
      note={
        <p>Net outcomes after allocated fees · click a row to inspect trades</p>
      }
      actions={
        <select
          aria-label={`Sort ${title}`}
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="expectancy">Expectancy</option>
          <option value="count">Sample size</option>
          <option value="net_pnl">Net P&amp;L</option>
        </select>
      }
    >
      <div className="pa-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Method / group</th>
              <th>Closed N</th>
              <th>Realized P&amp;L</th>
              <th>Win %</th>
              <th>Mean / position</th>
              <th>Median</th>
              <th>Mean capital %</th>
              <th title="Net outcome divided by captured initial monetary risk">
                Mean R
              </th>
              <th>Fees</th>
              <th>Associated cycle mean*</th>
            </tr>
          </thead>
          <tbody>
            {[...rows]
              .sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity))
              .map((r) => (
                <tr key={r.key}>
                  <td>
                    <button onClick={() => onSelect(r.key, dimension)}>
                      {label(r.key)}
                    </button>
                    {r.exploratory && (
                      <small className="pa-badge">Exploratory</small>
                    )}
                    {r.days != null && <small>{r.days} market dates</small>}
                  </td>
                  <td>{r.count}</td>
                  <td className={tint(r.realized_pnl ?? r.net_pnl)}>
                    {money(r.realized_pnl ?? r.net_pnl)}
                  </td>
                  <td>{pct(r.win_pct)}</td>
                  <td className={tint(r.expectancy)}>{money(r.expectancy)}</td>
                  <td>{money(r.median_pnl)}</td>
                  <td>{pct(r.mean_pnl_pct)}</td>
                  <td>
                    {r.mean_r?.toFixed(2) ?? "—"}
                    <small>{r.r_count ?? 0} with initial risk</small>
                  </td>
                  <td>{money(r.fees)}</td>
                  <td>
                    {money(r.associated?.expectancy)}
                    {r.mean_interval && (
                      <small>
                        95% interval {money(r.mean_interval[0])} to{" "}
                        {money(r.mean_interval[1])}
                      </small>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="pa-muted">No executions in this selection.</p>
      )}
      <p className="pa-footnote">
        *Unique completed cycles containing this method. Cycles can appear in
        several groups; these contextual results are not additive.
      </p>
    </CollapsibleCard>
  );
}

/** Per setup: how often the other label agreed (a right guess) and what the trades were worth either way. */
/** The sentence above a breakdown: the costliest confusion and its share of the money lost on wrong guesses. */
export function guessBreakdownSummary(groups: GuessBreakdown[], side: "expected" | "actual"): string {
  const wrong = groups.filter((g) => !g.right);
  if (!wrong.length) return "No wrong guesses.";
  const worst = wrong[0];
  if (worst.net_pnl >= 0) return "The wrong guesses did not lose money.";
  const lost = wrong.reduce((sum, g) => sum + Math.min(0, g.net_pnl), 0);
  const share = lost < 0 ? Math.round((100 * worst.net_pnl) / lost) : 100;
  const trades = `${worst.count} trade${worst.count === 1 ? "" : "s"}`;
  return `Most costly mix-up: ${side === "expected" ? "actually" : "expected as"} ${label(worst.key)}, ${trades}, ${money(worst.net_pnl)} (${share}% of the money lost on wrong guesses).`;
}

/** What a guessed setup really was (or was expected as), costliest confusion first; a count opens those trades below. */
function GuessBreakdownTable({
  groups,
  side,
  onSelect,
}: {
  groups: GuessBreakdown[];
  side: "expected" | "actual";
  onSelect: (key: string, dimension?: string) => void;
}) {
  return (
    <div className="pa-breakdown">
      <p>{guessBreakdownSummary(groups, side)}</p>
      <table>
        <thead>
          <tr>
            <th>{side === "expected" ? "Was actually" : "Was expected as"}</th>
            <th>Trades</th>
            <th>Share of wrong</th>
            <th>Net</th>
            <th>Per trade</th>
            <th>Win %</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.pair} className={g.right ? "pa-breakdown-right" : undefined}>
              <td>
                {label(g.key)}
                {g.right && <small className="pa-badge">Right guess</small>}
              </td>
              <td>
                <button onClick={() => onSelect(g.pair, "label:guess_pair")}>
                  {g.count} trade{g.count === 1 ? "" : "s"}
                </button>
              </td>
              <td>{g.share_of_wrong == null ? "—" : `${g.share_of_wrong.toFixed(0)}%`}</td>
              <td className={tint(g.net_pnl)}>{money(g.net_pnl)}</td>
              <td className={tint(g.mean)}>{money(g.mean)}</td>
              <td>{g.win_pct == null ? "—" : `${g.win_pct.toFixed(0)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function GuessAccuracy({
  guessing,
  onSelect,
}: {
  guessing: { by_expected: GuessRow[]; by_actual: GuessRow[] };
  onSelect: (key: string, dimension?: string) => void;
}) {
  const [side, setSide] = useState<"expected" | "actual">("expected");
  const [opened, setOpened] = useState<string[]>([]);
  const toggle = (key: string) =>
    setOpened((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key]));
  const rows = side === "expected" ? guessing.by_expected : guessing.by_actual;
  const dimension = `label:${side}_guess`;
  return (
    <CollapsibleCard
      title="Guess accuracy"
      note={
        <p>
          A right guess is a trade whose expected and actual setup (category
          and strategy) are the same. Worst first · click a setup to see what
          it really was, or Right or Wrong to inspect those trades
        </p>
      }
      actions={
        <select
          aria-label="Group guess accuracy by"
          value={side}
          onChange={(e) => setSide(e.target.value as typeof side)}
        >
          <option value="expected">By expected setup</option>
          <option value="actual">By actual setup</option>
        </select>
      }
    >
      <div className="pa-table-wrap">
        <table>
          <thead>
            <tr>
              <th>{side === "expected" ? "Expected setup" : "Actual setup"}</th>
              <th>Compared</th>
              <th>Right</th>
              <th>Right %</th>
              <th>Net when right</th>
              <th>Net when wrong</th>
              <th>Net total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const id = `${side}:${r.key}`;
              const isOpen = opened.includes(id) && Boolean(r.breakdown?.length);
              return (
              <Fragment key={r.key}>
              <tr>
                <td>
                  {r.breakdown?.length ? (
                    <button
                      className="pa-setup-toggle"
                      aria-expanded={isOpen}
                      onClick={() => toggle(id)}
                    >
                      {isOpen ? "▾" : "▸"} {label(r.key)}
                    </button>
                  ) : (
                    label(r.key)
                  )}
                  {r.exploratory && (
                    <small className="pa-badge">Small sample</small>
                  )}
                </td>
                <td>{r.compared}</td>
                <td>
                  {r.right > 0 ? (
                    <button onClick={() => onSelect(`${r.key} · right`, dimension)}>
                      {r.right} right
                    </button>
                  ) : (
                    "0 right"
                  )}
                  {r.wrong > 0 ? (
                    <button onClick={() => onSelect(`${r.key} · wrong`, dimension)}>
                      {r.wrong} wrong
                    </button>
                  ) : (
                    <small>0 wrong</small>
                  )}
                </td>
                <td>{pct(r.right_pct)}</td>
                <td className={tint(r.right > 0 ? r.right_net : null)}>
                  {r.right > 0 ? money(r.right_net) : "—"}
                  {r.right > 0 && <small>{money(r.right_mean)} per trade</small>}
                </td>
                <td className={tint(r.wrong > 0 ? r.wrong_net : null)}>
                  {r.wrong > 0 ? money(r.wrong_net) : "—"}
                  {r.wrong > 0 && <small>{money(r.wrong_mean)} per trade</small>}
                </td>
                <td className={tint(r.net_pnl)}>{money(r.net_pnl)}</td>
              </tr>
              {isOpen && (
                <tr className="pa-breakdown-row">
                  <td colSpan={7}>
                    <GuessBreakdownTable groups={r.breakdown!} side={side} onSelect={onSelect} />
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="pa-muted">
          No trades with both an expected and an actual setup in this selection.
        </p>
      )}
    </CollapsibleCard>
  );
}

function Curve({
  report,
  select,
}: {
  report: PerformanceReport;
  select: (id: string) => void;
}) {
  const points = report.curve;
  const low = Math.min(0, ...points.map((p) => p.pnl)),
    high = Math.max(1, ...points.map((p) => p.pnl));
  const xy = (i: number, pnl: number) =>
    `${30 + ((i + 1) / Math.max(1, points.length)) * 930},${190 - ((pnl - low) / (high - low)) * 155}`;
  return (
    <CollapsibleCard
      title="How results accumulated"
      note={
        <p>
          Cumulative closed-cycle net P&amp;L · realized-P&amp;L drawdown
          excludes open equity risk
        </p>
      }
    >
      <svg
        className="pa-curve"
        viewBox="0 0 1000 225"
        role="img"
        aria-label="Cumulative net P and L"
      >
        <line
          x1="30"
          x2="960"
          y1={190 - ((0 - low) / (high - low)) * 155}
          y2={190 - ((0 - low) / (high - low)) * 155}
          stroke="#334155"
          strokeDasharray="4 5"
        />
        <polyline
          points={`30,${190 - ((0 - low) / (high - low)) * 155} ${points.map((p, i) => xy(i, p.pnl)).join(" ")}`}
          fill="none"
          stroke="#8b9dff"
          strokeWidth="3"
        />
        {points.map((p, i) => {
          const [x, y] = xy(i, p.pnl).split(",").map(Number);
          return (
            <circle
              key={p.cycle_id}
              cx={x}
              cy={y}
              r="5"
              fill="#a5b4fc"
              tabIndex={0}
              role="button"
              aria-label={`Inspect cycle ${p.cycle_id}: ${money(p.pnl)}`}
              onClick={() => select(p.cycle_id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") select(p.cycle_id);
              }}
            >
              <title>
                {money(p.pnl)} · drawdown {money(p.drawdown)}
              </title>
            </circle>
          );
        })}
        <text x="30" y="220" fill="#94a3b8">
          {points.length} completed cycles
        </text>
        <text x="740" y="220" fill="#94a3b8">
          {money(points[points.length - 1]?.pnl ?? 0)}
        </text>
      </svg>
    </CollapsibleCard>
  );
}

export default function PerformanceDashboard(props: Props) {
  const environment = useAnalysisEnvironment();
  const { getPerformance, getPerformanceCycles, getPerformanceDetail } =
    environment.performance;
  const [filters, setFilters] = useState<PerformanceFilters>({
    symbol: props.defaultSymbol,
    start_date: props.defaultStartDate || dateAgo(29),
    end_date: props.defaultEndDate || dateAgo(0),
    instrument_type: props.defaultInstrumentType,
    trading_style: props.defaultTradingStyle ?? "intraday",
    portfolio_id: props.defaultPortfolioId ?? "",
    session_type:
      props.defaultSessionType === "desktop_stepwise"
        ? "stepwise"
        : props.defaultSessionType,
  });
  const [tradingStyle, setTradingStyle] = useState(
    props.defaultTradingStyle ?? "intraday",
  );
  const swingLabels = useRef({ dirty: false, saving: false });
  const swingPortfolio = useRef(props.defaultPortfolioId ?? "");
  const changeTradingStyle = (style: string) => {
    if (
      swingLabels.current.saving ||
      (swingLabels.current.dirty &&
        !window.confirm("Discard unsaved trade labels?"))
    )
      return;
    swingLabels.current = { dirty: false, saving: false };
    environment.onDirtyChange?.(false);
    environment.onLabelSavingChange?.(false);
    setTradingStyle(style);
    setFilters((previous) => ({
      ...previous,
      trading_style: style,
      portfolio_id: style === "intraday" ? "" : swingPortfolio.current,
    }));
  };
  const [view, setView] = useState<View>("Overview");
  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [cycles, setCycles] = useState<PerformanceCycle[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useAnalysisError(error, "PerformanceDashboard");
  const [detail, setDetail] = useState<PerformanceCycle | null>(null);
  const [pendingIdentity,setPendingIdentity] = useState<CycleIdentity|null>(null);
  const [detailError, setDetailError] = useState("");
  useAnalysisError(detailError, "PerformanceDashboard");
  const [showChart, setShowChart] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [focus, setFocus] = useState<{
    key: string;
    dimension?: string;
  } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [chargesOpen, setChargesOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const generation = useRef(0);
  const detailGeneration = useRef(0);
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => {
    if (tradingStyle === "swing") return;
    const controller = new AbortController();
    const revision = ++generation.current;
    exportController.current?.abort();
    setExporting(false);
    setLoading(true);
    setError("");
    setFocus(null);
    setDetail(null);
    setReport(null);
    setCycles([]);
    setPendingIdentity(null);setDetail(null);setDetailBusy(false);setDetailError("");
    void Promise.all([
      getPerformance(filters, controller.signal),
      getPerformanceCycles(filters, 0, controller.signal),
    ])
      .then(([r, page]) => {
        if (generation.current !== revision) return;
        setReport(r);
        setCycles(page.items);
        setNextOffset(page.next_offset);
        setTotal(page.total);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      })
      .finally(() => {
        if (generation.current === revision) setLoading(false);
      });
    return () => {
      controller.abort();
      exportController.current?.abort();
      detailGeneration.current++;
    };
  }, [filters, refresh, environment.dataRevision, tradingStyle]);
  const select = (key: string, dimension?: string) =>
    setFocus({ key, dimension });
  const showDetail = async (c: PerformanceCycle | CycleIdentity, enrich = false) => {
    const revision = ++detailGeneration.current;
    setPendingIdentity(c);
    setDetail("executions" in c ? c : null);
    if (!enrich) setShowChart(false);
    setDetailBusy(true);
    setDetailError("");
    try {
      const d = await getPerformanceDetail(c, enrich);
      if (detailGeneration.current === revision) setDetail(d);
    } catch (e) {
      if (detailGeneration.current === revision) setDetailError(String(e));
    } finally {
      if (detailGeneration.current === revision) setDetailBusy(false);
    }
  };
  const loadMore = async () => {
    if (nextOffset == null) return;
    const revision = generation.current;
    setLoading(true);
    try {
      const page = await getPerformanceCycles(filters, nextOffset);
      if (revision === generation.current) {
        setCycles((c) => [...c, ...page.items]);
        setNextOffset(page.next_offset);
      }
    } catch (e) {
      if (revision === generation.current) setError(String(e));
    } finally {
      if (revision === generation.current) setLoading(false);
    }
  };
  const exportCsv = async () => {
    const revision = generation.current;
    const controller = new AbortController();
    exportController.current?.abort();
    exportController.current = controller;
    setExporting(true);
    try {
      const rows = await completeCycleExport(
        cycles,
        nextOffset,
        total,
        (offset) => getPerformanceCycles(filters, offset, controller.signal),
        controller.signal,
      );
      if (revision !== generation.current) return;
      const url = URL.createObjectURL(
        new Blob([cyclesCsv(rows)], { type: "text/csv;charset=utf-8" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "trade-matangi-performance.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      if (!controller.signal.aborted && revision === generation.current)
        setError(String(e));
    } finally {
      if (exportController.current === controller) {
        exportController.current = null;
        setExporting(false);
      }
    }
  };
  useEffect(() => {
    if (props.selectedCycle) void showDetail(props.selectedCycle);
  }, [props.selectedCycle]);
  const visible = useMemo(
    () =>
      cycles.filter(
        (c) =>
          !focus ||
          (focus.dimension === "matrix"
            ? c.matches.some(
                (m) => `${m.entry_method} → ${m.exit_method}` === focus.key,
              )
            : focus.dimension === "account"
              ? (c.shared ? c.owner_email || c.user_id : "Own account") ===
                focus.key
              : focus.dimension === "entry_method"
                ? c.entries.some((e) => e.entry_method === focus.key)
                : focus.dimension === "exit_method"
                  ? c.matches.some((m) => m.exit_method === focus.key)
                  : focus.dimension === "requested_size"
                    ? c.matches.some((m) => m.requested_size === focus.key)
                    : focus.dimension === "sizing_method"
                      ? c.entries.some((e) => e.sizing_method === focus.key)
                      : focus.dimension === "requested_pct"
                        ? c.entries.some(
                            (e) => String(e.requested_pct) === focus.key,
                          )
                        : focus.dimension === "client"
                          ? c.entries.some((e) => e.client === focus.key)
                          : focus.dimension === "mode"
                            ? c.mode === focus.key
                            : focus.dimension === "date"
                              ? c.date === focus.key
                              : focus.dimension?.startsWith("label:")
                                ? (labelDimensionValue(c.label, focus.dimension.slice(6)) ||
                                    "Unlabeled") === focus.key
                                : focus.dimension === "cycle"
                                  ? c.cycle_id === focus.key
                                  : c.behavior?.some(
                                      (b) =>
                                        b.dimension === focus.dimension &&
                                        b.key === focus.key,
                                    )),
      ),
    [cycles, focus],
  );
  const field = (name: string, value: string) =>
    setFilters((f) => ({ ...f, [name]: value }));
  // "Run on" selects sessions by the day they were run, which is unrelated to the replayed market date: choosing a
  // day clears the (default last-30-days) market-date range so replays of older dates are not silently filtered out.
  const runOn = (name: "created_from" | "created_to", value: string) =>
    setFilters((f) => ({
      ...f,
      [name]: value,
      ...(value ? { start_date: "", end_date: "" } : {}),
    }));
  const tradesPanel = (
    <CollapsibleCard
      memoryKey="the trades list"
      title={
        focus
          ? `Trades behind “${label(focus.key)}”`
          : "Trace the individual trades"
      }
      note={
        <p>
          {cycles.length} of {total} cycles loaded · quantities are
          contracts/shares
        </p>
      }
      actions={
        focus && <button onClick={() => setFocus(null)}>Clear selection</button>
      }
    >
      <div className="pa-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date / mode</th>
              <th>Contract</th>
              <th>Direction</th>
              <th>Entry / exit decisions</th>
              <th>Net realized</th>
              <th>Capital contribution</th>
              <th>State</th>
              <th>Inspect</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <tr key={c.cycle_id}>
                <td>
                  {c.date}
                  <small>{label(c.mode)}</small>
                </td>
                <td>
                  {c.symbol} {c.strike} {c.right}
                  <small>{c.expiry}</small>
                </td>
                <td>{c.direction}</td>
                <td>
                  {c.entry_count} / {c.exit_count}
                </td>
                <td className={tint(c.net_pnl)}>
                  {money(c.net_pnl)}
                  {c.mode === "real" && (
                    <small>
                      {c.fee_source === "allocated_actual"
                        ? "Allocated actual charges"
                        : c.fee_source === "mixed"
                          ? "Mixed charge sources"
                          : c.fee_source === "estimated_history_changed"
                            ? "Estimate · history changed"
                            : "Estimated charges"}
                    </small>
                  )}
                </td>
                <td>{pct(c.pnl_pct)}</td>
                <td>
                  {c.state}
                  {c.open_quantity > 0 && ` · ${c.open_quantity} open`}
                </td>
                <td>
                  <button onClick={() => void showDetail(c)}>Details →</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!visible.length && (
        <p>
          No loaded cycles match this selection. Load more cycles below if
          available.
        </p>
      )}
      {nextOffset != null && (
        <button disabled={loading} onClick={() => void loadMore()}>
          {loading ? "Loading…" : "Load more cycles"}
        </button>
      )}
    </CollapsibleCard>
  );

  if (tradingStyle === "swing" && environment.active === false) return null;
  if (tradingStyle === "swing")
    return (
      <div
        className="pa-overlay"
        role="dialog"
        aria-label="Trading performance"
      >
        <div className="pa-filters">
          <label>
            Trading style{" "}
            <select
              aria-label="Stats trading style"
              value={tradingStyle}
              onChange={(event) => changeTradingStyle(event.target.value)}
            >
              <option value="intraday">Day trading</option>
              <option value="swing">Swing trading</option>
            </select>
          </label>
        </div>
        {environment.performance.getSwingReport ? (
          <SwingStats
            initialPortfolioId={swingPortfolio.current}
            onPortfolioChange={(id) => {
              swingPortfolio.current = id;
            }}
            onDraftStateChange={(state) => {
              swingLabels.current = state;
              environment.onDirtyChange?.(state.dirty);
              environment.onLabelSavingChange?.(state.saving);
            }}
            load={environment.performance.getSwingReport}
            portfolioId={props.defaultPortfolioId}
            onClose={props.onClose}
            saveLabel={async (cycle, draft) => {
              await environment.api.saveLabels([
                {
                  session_id: cycle.session_id,
                  round_trip_index: cycle.index,
                  analytics_cycle_id: cycle.cycle_id,
                  expected_category: draft.expected_category ?? "",
                  expected_strategy: draft.expected_strategy ?? "",
                  actual_category: draft.actual_category ?? "",
                  actual_strategy: draft.actual_strategy ?? "",
                  entry_tag: draft.entry_tag ?? "AS_PER_PATTERN",
                  exit_tag: draft.exit_tag ?? "AS_PER_PATTERN",
                },
              ]);
            }}
          />
        ) : (
          <p>Swing statistics are unavailable in this client.</p>
        )}
      </div>
    );
  return (
    <div
      className="pa-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Trading performance"
    >
      <header className="pa-header">
        <div>
          <span className="pa-eyebrow">TRADE MATANGI / ANALYSIS</span>
          <h1>Your trading, understood.</h1>
          <p>
            Find your strengths. Trace the losses. Improve one decision at a
            time.
          </p>
        </div>
        <button
          className="pa-close"
          aria-label="Close analytics"
          onClick={props.onClose}
        >
          ×
        </button>
      </header>
      <div className="pa-filters">
        <label>
          Trading style{" "}
          <select
            aria-label="Stats trading style"
            value={tradingStyle}
            onChange={(event) => changeTradingStyle(event.target.value)}
          >
            <option value="intraday">Day trading</option>
            <option value="swing">Swing trading</option>
          </select>
        </label>
        <label>
          From
          <input
            type="date"
            value={filters.start_date}
            onChange={(e) => field("start_date", e.target.value)}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            value={filters.end_date}
            onChange={(e) => field("end_date", e.target.value)}
          />
        </label>
        <label title="Pick sessions by the day you ran them (replay and stepwise sessions can replay any older market date). Choosing a day clears the market-date range.">
          Run on: from
          <input
            type="date"
            aria-label="Session run on, from"
            value={filters.created_from ?? ""}
            onChange={(e) => runOn("created_from", e.target.value)}
          />
        </label>
        <label>
          to
          <input
            type="date"
            aria-label="Session run on, through"
            value={filters.created_to ?? ""}
            onChange={(e) => runOn("created_to", e.target.value)}
          />
        </label>
        <label>
          Mode
          <select
            value={filters.session_type}
            onChange={(e) => field("session_type", e.target.value)}
          >
            <option value="">All modes</option>
            {["paper", "real", "stepwise", "sim"].map((m) => (
              <option key={m} value={m}>
                {label(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Origin
          <select
            value={filters.client ?? ""}
            onChange={(e) => field("client", e.target.value)}
          >
            <option value="">Both clients</option>
            <option value="website">Website</option>
            <option value="desktop">Desktop</option>
          </select>
        </label>
        <label>
          Symbol
          <select
            value={filters.symbol}
            onChange={(e) => field("symbol", e.target.value)}
          >
            <option value="">All symbols</option>
            {["NIFTY", "BSESEN", "TATPOW", "TATMOT", "RELIND"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Instrument
          <select
            value={filters.instrument_type}
            onChange={(e) => field("instrument_type", e.target.value)}
          >
            <option value="">All</option>
            <option value="equity">Equity</option>
            <option value="options">Options</option>
            <option value="futures">Futures</option>
          </select>
        </label>
        <label>
          Direction
          <select
            value={filters.direction ?? ""}
            onChange={(e) => field("direction", e.target.value)}
          >
            <option value="">Both</option>
            <option value="LONG">Long</option>
            <option value="SHORT">Short</option>
          </select>
        </label>
        <details className="pa-more-filters">
          <summary>Method / labels / coverage</summary>
          <div className="pa-filters">
            <label>
              Entry method
              <select
                value={filters.entry_method || ""}
                onChange={(e) => field("entry_method", e.target.value)}
              >
                <option value="">All entries</option>
                {[
                  "MARKET",
                  "LIMIT",
                  "TARGET",
                  "AUTOSTOP",
                  "AUTOSTOP_LIMIT",
                  "UNKNOWN",
                ].map((m) => (
                  <option key={m} value={m}>
                    {label(m)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Exit controller
              <select
                value={filters.exit_method || ""}
                onChange={(e) => field("exit_method", e.target.value)}
              >
                <option value="">All exits</option>
                {[
                  "MARKET",
                  "LIMIT",
                  "TARGET",
                  "STOPLOSS",
                  "AggressiveStoploss",
                  "TargetProfit",
                  "UnderlyingTargetProfit",
                  "UnderlyingStoploss",
                  "BreakEven",
                  "LockProfit",
                  "RiskFreeTarget",
                  "SESSION_CLOSE",
                  "EOD_CLOSE",
                  "UNKNOWN",
                ].map((m) => (
                  <option key={m} value={m}>
                    {label(m)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sizing
              <select
                value={filters.sizing_method || ""}
                onChange={(e) => field("sizing_method", e.target.value)}
              >
                <option value="">All sizing</option>
                <option value="CAPITAL">Capital %</option>
                <option value="RISK">Risk %</option>
                <option value="TARGET_PERCENT">Target %</option>
                <option value="QUANTITY">Fixed quantity</option>
                <option value="UNKNOWN">Unknown</option>
              </select>
            </label>
            <label>
              Requested %
              <input
                type="number"
                min="0"
                max="100"
                step="0.1"
                placeholder="Any"
                value={filters.requested_pct || ""}
                onChange={(e) => field("requested_pct", e.target.value)}
              />
            </label>
            <label>
              Coverage
              <select
                value={filters.data_quality || ""}
                onChange={(e) => field("data_quality", e.target.value)}
              >
                <option value="">Include unknowns</option>
                <option value="known">Known entry and sizing</option>
                <option value="executions">Individual executions</option>
              </select>
            </label>
            {[
              "entry_tag",
              "exit_tag",
              "expected_strategy",
              "actual_strategy",
            ].map((name) => (
              <label key={name}>
                {label(name)}
                <input
                  placeholder="Exact saved label"
                  value={filters[name] || ""}
                  onChange={(e) => field(name, e.target.value)}
                />
              </label>
            ))}
          </div>
        </details>
        <button disabled={loading} onClick={() => setRefresh((r) => r + 1)}>
          Refresh
        </button>
        <button
          className="pa-export"
          disabled={!cycles.length || exporting}
          onClick={() => void exportCsv()}
        >
          {exporting ? "Exporting…" : "Export CSV"}
        </button>
      </div>
      <nav className="pa-tabs" aria-label="Performance sections">
        {(["Overview", "Entries", "Exits", "Sizing", "Behavior", "Risk", "Habits"] as View[]).map(
          (t) => (
            <button
              key={t}
              aria-pressed={view === t}
              className={view === t ? "active" : ""}
              onClick={() => {
                setView(t);
                setFocus(null);
              }}
            >
              {t}
            </button>
          ),
        )}
      </nav>
      <main className="pa-main">
        {filters.session_type === "real" &&
          environment.performance.getRealFees &&
          environment.performance.saveRealFees &&
          environment.performance.deleteRealFees && (
            <button onClick={() => setChargesOpen((value) => !value)}>
              Actual Real charges
            </button>
          )}
        {chargesOpen &&
          filters.session_type === "real" &&
          environment.performance.getRealFees &&
          environment.performance.saveRealFees &&
          environment.performance.deleteRealFees && (
            <RealChargesEditor
              initialDate={filters.end_date || dateAgo(0)}
              onClose={() => setChargesOpen(false)}
              onSaved={() => {
                setRefresh((value) => value + 1);
                props.onChargesChanged?.();
              }}
            />
          )}
        {error && !environment.reportError && (
          <div role="alert" className="pa-error">
            {error}
            <button onClick={() => setRefresh((r) => r + 1)}>Retry</button>
          </div>
        )}
        {view === "Habits" && <HabitsView filters={filters} refresh={refresh} onOpenTrade={(identity) => void showDetail(identity)} />}
        {loading && !report && view !== "Habits" && <p role="status">Reading your executions…</p>}
        {report && view !== "Habits" && (
          <>
            <div className="pa-kpis">
              {[
                [
                  "Realized P&L",
                  money(report.summary.realized_pnl),
                  "Includes closed portions of open cycles",
                ],
                [
                  "Expectancy",
                  money(report.summary.expectancy),
                  "Mean net outcome per completed cycle",
                ],
                [
                  "Win rate",
                  pct(report.summary.win_pct),
                  `${report.summary.wins} wins / ${report.summary.losses} losses / ${report.summary.breakeven} flat`,
                ],
                [
                  "Profit factor",
                  report.summary.profit_factor?.toFixed(2) ?? "—",
                  "Net winning outcomes ÷ absolute net losing outcomes",
                ],
                [
                  "Realized drawdown",
                  money(report.summary.drawdown),
                  "Closed-cycle P&L peak to trough; excludes open equity",
                ],
                [
                  "Open cycles",
                  String(report.summary.open_cycles),
                  `${money(report.summary.open_entry_fees)} entry fees remain allocated to open inventory`,
                ],
              ].map(([name, value, note]) => (
                <section key={name} className="pa-kpi" title={note}>
                  <span>{name}</span>
                  <strong>{value}</strong>
                  <small>{note}</small>
                </section>
              ))}
            </div>
            <div className="pa-coverage">
              <span>
                {report.summary.count} completed cycles · {report.summary.days}{" "}
                market dates
              </span>
              <span>
                Entry provenance {report.coverage.known_entries}/
                {report.coverage.entries} · labeled cycles{" "}
                {report.coverage.labeled_cycles}/{total} ·{" "}
                {report.coverage.order_level_cycles} order-level histories
              </span>
            </div>
            {!filters.session_type && (
              <p className="pa-footnote">
                The overview pools selected outcomes. Compare methods within a
                single trading mode; Paper, Replay and Real have different
                execution conditions.
              </p>
            )}
            {view === "Overview" && (
              <>
                <Curve report={report} select={(id) => select(id, "cycle")} />
                <div className="pa-columns">
                  <CollapsibleCard
                    title="Daily rhythm"
                    note={<p>Completed-cycle outcomes by market date</p>}
                  >
                    <div className="pa-calendar">
                      {report.daily.map((d) => (
                        <button
                          key={d.date}
                          className={tint(d.net_pnl)}
                          onClick={() => select(d.date, "date")}
                          title={`${d.cycles} cycles · fees ${money(d.fees)}`}
                        >
                          <span>{d.date.slice(5)}</span>
                          <strong>{money(d.net_pnl)}</strong>
                          <small>{d.cycles} cycles</small>
                        </button>
                      ))}
                    </div>
                  </CollapsibleCard>
                  <CollapsibleCard
                    title="Outcome distribution"
                    note={
                      <p>
                        Each bar is a completed trade cycle; click to inspect.
                      </p>
                    }
                  >
                    <div className="pa-distribution">
                      {report.distributions.map((d) => (
                        <button
                          key={d.cycle_id}
                          onClick={() => select(d.cycle_id, "cycle")}
                          title={`${d.date} · ${label(d.mode)} · ${money(d.pnl)}`}
                          style={{
                            height: `${12 + (100 * Math.abs(d.pnl)) / Math.max(1, ...report.distributions.map((p) => Math.abs(p.pnl)))}px`,
                            background: d.pnl >= 0 ? "#36c9a0" : "#ef7c8e",
                          }}
                          aria-label={`Trade ${money(d.pnl)}`}
                        />
                      ))}
                    </div>
                  </CollapsibleCard>
                </div>
                {tradesPanel}
                {report.comparisons.accounts && (
                  <ComparisonTable
                    title="Accounts — real versus practice"
                    dimension="account"
                    rows={report.comparisons.accounts}
                    onSelect={select}
                  />
                )}
                <ComparisonTable
                  rows={report.comparisons.modes}
                  title="Keep trading modes in perspective"
                  dimension="mode"
                  onSelect={select}
                />
              </>
            )}
            {view === "Entries" && (
              <>
                <ComparisonTable
                  rows={report.comparisons.entries}
                  title="Which entry methods work?"
                  dimension="entry_method"
                  onSelect={select}
                />
                <CollapsibleCard
                  title="Entry → exit combinations"
                  note={
                    <p>
                      Attributed matched-portion outcomes; select a combination
                      to inspect its entry cohort.
                    </p>
                  }
                >
                  <div className="pa-heatmap">
                    {report.matrix.map((r) => (
                      <button
                        key={`${r.entry}:${r.exit}`}
                        className={tint(r.net_pnl)}
                        onClick={() =>
                          select(`${r.entry} → ${r.exit}`, "matrix")
                        }
                      >
                        <span>
                          {label(r.entry)} → {label(r.exit)}
                        </span>
                        <strong>{money(r.net_pnl)}</strong>
                        <small>{r.count} matched portions</small>
                      </button>
                    ))}
                  </div>
                </CollapsibleCard>
                <ComparisonTable
                  rows={report.comparisons.entry_tag}
                  title="Your existing entry tags"
                  dimension="label:entry_tag"
                  onSelect={select}
                />
                <ComparisonTable
                  rows={report.comparisons.expected_pattern ?? report.comparisons.expected_strategy}
                  title="Expected setup"
                  dimension={report.comparisons.expected_pattern ? "label:expected_pattern" : "label:expected_strategy"}
                  onSelect={select}
                />
                <ComparisonTable
                  rows={report.comparisons.actual_pattern ?? report.comparisons.actual_strategy}
                  title="Actual setup"
                  dimension={report.comparisons.actual_pattern ? "label:actual_pattern" : "label:actual_strategy"}
                  onSelect={select}
                />
                {report.guessing && (
                  <>
                    <GuessAccuracy guessing={report.guessing} onSelect={select} />
                    <ComparisonTable
                      rows={report.comparisons.pattern_match ?? []}
                      title="Right guess versus wrong guess"
                      dimension="label:pattern_match"
                      onSelect={select}
                    />
                  </>
                )}
              </>
            )}
            {view === "Exits" && (
              <>
                <ComparisonTable
                  rows={report.comparisons.exits}
                  title="Which exits preserve your results?"
                  dimension="exit_method"
                  onSelect={select}
                />
                <ComparisonTable
                  rows={report.comparisons.exit_sizes}
                  title="Full, Half and 3/4 exit intent"
                  dimension="requested_size"
                  onSelect={select}
                />
                <CollapsibleCard
                  title="Beyond the final P&L"
                  note={
                    <p>
                      Open a cycle below and select “Analyze price path” for
                      sampled MFE (best movement), MAE (worst movement), profit
                      giveback and initial-risk multiples. Missing observations
                      stay unavailable.
                    </p>
                  }
                >
                  <p className="pa-footnote">
                    A target and a stoploss occur in different conditions.
                    Compare within an entry method, mode and setup; a higher
                    mean alone does not establish a better exit.
                  </p>
                </CollapsibleCard>
                <ComparisonTable
                  rows={report.comparisons.exit_tag}
                  title="Your existing exit tags"
                  dimension="label:exit_tag"
                  onSelect={select}
                />
              </>
            )}
            {view === "Sizing" && (
              <>
                <ComparisonTable
                  rows={report.comparisons.sizing}
                  title="Capital %, Risk %, Target %, or fixed quantity?"
                  dimension="sizing_method"
                  onSelect={select}
                />
                <ComparisonTable
                  rows={report.comparisons.percentages}
                  title="Requested percentage and outcomes"
                  dimension="requested_pct"
                  onSelect={select}
                />
                <CollapsibleCard
                  title="Size versus outcome"
                  note={
                    <p>
                      Effective capital allocation % at fill versus attributed
                      entry-position net P&amp;L. Points from open cycles retain
                      partial realized outcomes.
                    </p>
                  }
                >
                  <svg
                    viewBox="0 0 1000 230"
                    className="pa-curve"
                    role="img"
                    aria-label="Position sizing scatterplot"
                  >
                    {(() => {
                      const entries = cycles
                        .flatMap((c) => c.entries.map((e) => ({ e, c })))
                        .filter(
                          ({ e }) =>
                            e.analytics.effective_allocation_pct != null,
                        );
                      const maxX = Math.max(
                        1,
                        ...entries.map(
                          ({ e }) => e.analytics.effective_allocation_pct!,
                        ),
                      );
                      const maxY = Math.max(
                        1,
                        ...entries.map(({ e }) => Math.abs(e.net_pnl)),
                      );
                      return (
                        <>
                          <line
                            x1="30"
                            x2="960"
                            y1="115"
                            y2="115"
                            stroke="#334155"
                          />
                          {entries.map(({ e, c }) => (
                            <circle
                              key={`${c.cycle_id}:${e.entry_id}`}
                              cx={
                                30 +
                                (e.analytics.effective_allocation_pct! / maxX) *
                                  930
                              }
                              cy={115 - (e.net_pnl / maxY) * 95}
                              r="6"
                              fill={
                                e.analytics.budget_exceeded
                                  ? "#fbbf24"
                                  : e.net_pnl >= 0
                                    ? "#36c9a0"
                                    : "#ef7c8e"
                              }
                              onClick={() => void showDetail(c)}
                              tabIndex={0}
                              role="button"
                              aria-label={`Allocation ${pct(e.analytics.effective_allocation_pct)}, outcome ${money(e.net_pnl)}`}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") void showDetail(c);
                              }}
                            >
                              <title>
                                {label(e.sizing_method)} {pct(e.requested_pct)}{" "}
                                requested ·{" "}
                                {pct(e.analytics.effective_allocation_pct)}{" "}
                                effective · {money(e.net_pnl)}
                                {e.analytics.budget_exceeded
                                  ? " · budget exceeded"
                                  : ""}
                              </title>
                            </circle>
                          ))}
                          <text x="30" y="225" fill="#94a3b8">
                            0% capital allocation
                          </text>
                          <text x="820" y="225" fill="#94a3b8">
                            {pct(maxX)} allocation
                          </text>
                        </>
                      );
                    })()}
                  </svg>
                  <p className="pa-footnote">
                    Amber points exceeded the requested sizing budget. Capital
                    allocation uses captured margin; it is separate from
                    notional value.
                  </p>
                </CollapsibleCard>
              </>
            )}
            {view === "Behavior" && (
              <>
                <DayPathBehavior paths={report.day_paths??[]} onSelect={identity=>void showDetail(identity)}/>
                <CollapsibleCard title="Patterns worth reviewing">
                  {report.insights.length ? (
                    report.insights.map((i, n) => (
                      <button
                        className="pa-insight"
                        key={n}
                        onClick={() => select(i.key, i.dimension)}
                      >
                        {i.text}
                      </button>
                    ))
                  ) : (
                    <p>
                      No supported negative-outcome patterns yet. Explore the
                      groups below; small samples are not conclusions.
                    </p>
                  )}
                </CollapsibleCard>
                {[...new Set(report.behavior.map((r) => r.dimension))].map(
                  (d) => (
                    <ComparisonTable
                      key={d}
                      title={label(d ?? "Behavior")}
                      rows={report.behavior.filter((r) => r.dimension === d)}
                      dimension={d}
                      onSelect={select}
                    />
                  ),
                )}
                <ComparisonTable
                  rows={report.comparisons.expected_pattern ?? report.comparisons.expected_strategy}
                  title="Your expected strategy labels"
                  dimension={report.comparisons.expected_pattern ? "label:expected_pattern" : "label:expected_strategy"}
                  onSelect={select}
                />
                <ComparisonTable
                  rows={report.comparisons.actual_pattern ?? report.comparisons.actual_strategy}
                  title="Your actual strategy labels"
                  dimension={report.comparisons.actual_pattern ? "label:actual_pattern" : "label:actual_strategy"}
                  onSelect={select}
                />
              </>
            )}
            {view === "Risk" && <RiskView risk={report.risk} onOpenTrade={(identity) => void showDetail(identity)} />}
            {view !== "Overview" && tradesPanel}
          </>
        )}
        {!loading && !error && report && view !== "Habits" && total === 0 && (
          <section className="pa-card">
            <h3>A clear view starts with your trades.</h3>
            <p>
              No executions were found for these filters. Broaden the date range
              or choose another trading mode.
            </p>
          </section>
        )}
      </main>
      {!detail&&pendingIdentity&&(detailBusy||detailError)&&<aside className="pa-drawer" role="dialog" aria-label="Trade cycle details">
        <button aria-label="Close trade details" onClick={()=>{detailGeneration.current++;setPendingIdentity(null);setDetailBusy(false);setDetailError("")}}>×</button>
        {detailBusy?<p role="status">Reading trade details…</p>:<><p role="alert">{detailError}</p><button onClick={()=>void showDetail(pendingIdentity)}>Retry trade details</button></>}
      </aside>}
      {detail && (
        <aside
          className="pa-drawer"
          role="dialog"
          aria-label="Trade cycle details"
          data-cycle-id={detail.cycle_id}
          data-session-id={detail.session_id}
        >
          <div className="pa-card-title">
            <div>
              <span className="pa-eyebrow">EXECUTION STORY</span>
              <h2>
                {detail.symbol} {detail.strike} {detail.right}
              </h2>
              <p>
                {detail.date} · {label(detail.mode)} · {detail.direction}
              </p>
            </div>
            <button
              aria-label="Close trade details"
              onClick={() => {
                detailGeneration.current++;
                setDetail(null);setPendingIdentity(null);setDetailBusy(false);
              }}
            >
              ×
            </button>
          </div>
          <strong className={`pa-detail-pnl ${tint(detail.net_pnl)}`}>
            {money(detail.net_pnl)}{" "}
            <small>{pct(detail.pnl_pct)} of captured capital</small>
          </strong>
          <p>
            {detail.entry_count} entry decisions · {detail.exit_count} exit
            decisions · {money(detail.fees)} allocated fees
          </p>
          {detail.label && (
            <p>
              Expected:{" "}
              {patternName(detail.label.expected_category, detail.label.expected_strategy) || "—"} · Actual:{" "}
              {patternName(detail.label.actual_category, detail.label.actual_strategy) || "—"}
              <br />
              Entry: {detail.label.entry_tag || "—"} · Exit:{" "}
              {detail.label.exit_tag || "—"}
            </p>
          )}
          {detail.entries.map((e) => (
            <section className="pa-card" key={e.entry_id}>
              <h3>
                {clock(e.timestamp)} · {label(e.entry_method)}
              </h3>
              <p>
                {e.quantity} @ {money(e.average_price)} · {label(e.client)}
              </p>
              <p>
                {label(e.sizing_method)} {pct(e.requested_pct)} requested ·{" "}
                {pct(e.analytics.effective_allocation_pct)} capital allocation ·{" "}
                {pct(e.analytics.effective_risk_pct)} initial risk
              </p>
              {e.sizing_method === 'TARGET_PERCENT' && <p>Sizing target {money(e.analytics.sizing_target_price)} · projected gross profit {money(e.analytics.projected_target_profit)} ({pct(e.analytics.effective_target_pct)} of session capital). No target exit was created.</p>}
              <p>
                Initial sizing stop {money(e.analytics.initial_stop)} · {e.sizing_method === 'TARGET_PERCENT' ? 'desired gross profit' : 'budget'}{" "}
                {money(e.analytics.requested_budget)}
                {e.analytics.budget_exceeded && " · budget exceeded"}
              </p>
              <p className={tint(e.net_pnl)}>
                Attributed {money(e.net_pnl)} · {e.open_quantity} remain open ·
                R {e.r_multiple?.toFixed(2) ?? "—"}
              </p>
            </section>
          ))}
          <button onClick={() => setShowChart((value) => !value)}>
            {showChart ? "Hide execution chart" : "Show execution chart"}
          </button>
          {showChart &&
            (() => {
              const trades: AnalysisTrade[] = (detail.executions || []).map(
                (row) => ({
                  ...row,
                  trade_id: row.execution_id || row.trade_id,
                  analysis_cycle_id: detail.cycle_id,
                  session_id: detail.session_id,
                  user_id: "",
                  symbol: detail.symbol,
                  instrument_type:
                    detail.instrument_type === "futures"
                      ? "futures"
                      : detail.right
                        ? "options"
                        : "equity",
                  right: detail.right,
                  strike: detail.strike,
                  expiry: detail.expiry,
                }),
              );
              return (
                <section className="pa-card">
                  {detail.instrument_type === "futures" ? (
                    environment.swingRequest &&
                    environment.charts?.SwingChart &&
                    detail.portfolio_id &&
                    !detail.shared ? (
                      <FuturesExecutionChart
                        request={environment.swingRequest}
                        Renderer={environment.charts.SwingChart}
                        cycle={detail}
                        trades={trades}
                      />
                    ) : (
                      <p>
                        Exact Futures history requires access to its owned Swing
                        portfolio.
                      </p>
                    )
                  ) : detail.right && detail.strike && detail.expiry ? (
                    <OptionsChart
                      symbol={detail.symbol}
                      date={detail.date}
                      strike={detail.strike}
                      expiry={detail.expiry}
                      right={detail.right}
                      trades={trades}
                      historicalDays={0}
                    />
                  ) : (
                    <AnalysisChart
                      symbol={detail.symbol}
                      date={detail.date}
                      trades={trades}
                      historicalDays={0}
                    />
                  )}
                </section>
              );
            })()}
          <h3>FIFO matched portions</h3>
          {detail.matches.map((m, i) => (
            <section className="pa-card" key={i}>
              <p>
                {clock(m.entry_time)} → {clock(m.exit_time)} · {m.quantity}{" "}
                units
                <br />
                {label(m.entry_method)} → {label(m.exit_method)}{" "}
                {m.requested_size ?? ""}
              </p>
              <p>
                {money(m.entry_price)} → {money(m.exit_price)} · fees{" "}
                {money(m.fees)}
              </p>
              <strong className={tint(m.net_pnl)}>{money(m.net_pnl)}</strong> ·
              R {m.r_multiple?.toFixed(2) ?? "—"}
              {m.excursion && (
                <p>
                  {m.excursion.status === "unavailable" ? (
                    m.excursion.reason
                  ) : (
                    <>
                      Sampled MFE {money(m.excursion.mfe)} · MAE{" "}
                      {money(m.excursion.mae)}
                      <br />
                      Giveback {money(m.excursion.giveback)} · capture{" "}
                      {pct(m.excursion.capture_pct)}
                    </>
                  )}
                </p>
              )}
            </section>
          ))}
          <button
            disabled={detailBusy}
            onClick={() => void showDetail(detail, true)}
          >
            {detailBusy ? "Reading detail…" : "Analyze cached price path"}
          </button>
          {detail.excursion && (
            <p>
              {detail.excursion.status === "unavailable" ? (
                detail.excursion.reason
              ) : (
                <>
                  Cycle sampled MFE {money(detail.excursion.mfe)} · MAE{" "}
                  {money(detail.excursion.mae)} · giveback{" "}
                  {money(detail.excursion.giveback)}
                </>
              )}
            </p>
          )}
          {detailError && !environment.reportError && (
            <p role="alert" className="pa-error">
              {detailError}
            </p>
          )}
          <p className="pa-footnote">
            Price-path analysis uses available exact-contract caches. Boundary
            bars and missing observations are excluded. Sampled peaks are not
            guaranteed executable prices.
          </p>
        </aside>
      )}
    </div>
  );
}
