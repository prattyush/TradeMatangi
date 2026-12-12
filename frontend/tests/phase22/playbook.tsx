import React from "react";
import { createRoot } from "react-dom/client";
import Playbook from "../../src/pages/Playbook";
import NavIconButton from "../../src/components/NavIconButton";
import { analysisRendererCacheKey } from "../../src/services/analysisRendererPreference";

// (Phase 28 Sprint 44: the Playbook's Quiver.) The website's Playbook screen with a mocked /api/playbook.
const w = window as any;
const params = new URLSearchParams(location.search);
localStorage.setItem("auth_user", JSON.stringify({ userId: "owner" }));
localStorage.setItem(analysisRendererCacheKey(), "lightweight");
w.requests = [] as string[];
w.writes = [] as any[];
const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const ago = (days: number) => { const d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
const ready = (examples: number, failed: number) => { const needed = Math.ceil((Math.max(examples, 20) * 10) / 100); return { ready: examples >= 20 && failed >= needed, examples, failed, needed_examples: 20, needed_failed: needed, more_examples: Math.max(20 - examples, 0), more_failed: Math.max(needed - failed, 0) }; };
const dive = (n: number, f: number) => ({ days: n, setups: n, success: n - f, failed: f, with_outcome: n, success_pct: n ? Math.round(((n - f) / n) * 1000) / 10 : null, strength: { ideal: 0, average: 0, poor: 0, ungraded: n - f }, planned_r: { median: 1.5, mean: 1.4, expected_r: 0.4 } });
const notes = { notes_enter: "", notes_thesis_failed: "", notes_add: "", notes_trim: "", added_at: "t", updated_at: "t", retired: false };
const entries: any[] = params.get("empty") === "1" ? [] : [
  { category: "Breakout", strategy: "Opening range", ...notes, sides: ["buy", "sell"], readiness: ready(24, 3), deep_dive: dive(24, 3),
    trades: { trades: 31, wins: 19, win_pct: 61.3, net_pnl: 12400, mean_r: 0.84, r_measured: 22, last_run_date: ago(1), spark: [0.5, 1.2, -1, 2, null, 0.8, 1.6, 0.4, 1.1, 2.2], drift: { last: 1.1, prior: 0.4, direction: "up" } } },
  { category: "Reversal", strategy: "Double bottom", ...notes, sides: ["buy"], readiness: ready(14, 1), deep_dive: dive(14, 1),
    trades: { trades: 9, wins: 3, win_pct: 33.3, net_pnl: -3100, mean_r: -0.62, r_measured: 7, last_run_date: ago(15), spark: [-1, 0.4, -1, -0.5, 0.2, -1, -1], drift: { last: null, prior: null, direction: null } } },
  { category: "Trend", strategy: "Pullback to VWAP", ...notes, sides: ["sell"], readiness: ready(3, 0), deep_dive: dive(3, 0),
    trades: { trades: 0, wins: 0, win_pct: null, net_pnl: 0, mean_r: null, r_measured: 0, last_run_date: null, spark: [], drift: { last: null, prior: null, direction: null } } },
];
const addable = [{ category: "Range", strategy: "Fade the edge", readiness: ready(8, 1) }, { category: "Gap", strategy: "Gap fill", readiness: ready(21, 3) }];
// The Deep Dive behind "Opening range": four marked days (an ideal and an average success, a poor success, a failure), each with marks.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const weekdays: string[] = [];
for (let back = 1; weekdays.length < 4; back += 1) { const d = new Date(); d.setDate(d.getDate() - back); if (![0, 6].includes(d.getDay())) weekdays.push(iso(d)); }
const base = Date.parse("2026-10-16T09:15:00Z") / 1000;
const candles = Array.from({ length: 80 }, (_, i) => ({ time: base + i * 180, open: 100 + i, high: 104 + i, low: 97 + i, close: 101 + i }));
const mark = (id: string, type: string, instrument: string) => ({ id, time: base + 600, price: 24000, type, instrument, strategy_name: "Opening range", category: "Breakout", text: "" });
const setup = (date: string, extra: any) => ({ category: "Breakout", strategy: "Opening range", symbol: "NIFTY", date, side: "buy", setup_no: 1, strike_ce: null, strike_pe: null, strike_mode: null,
  interval_minutes: 3, annotations: [mark("m1", "entry", "underlying"), mark("m2", "exit", "underlying")], outcome: null, tag_values: { t1: true }, notes: "", created_at: "", updated_at: "", missing: [], complete: true, ...extra });
const diveSetups = [setup(weekdays[0], { outcome: "success", strength: "ideal" }), setup(weekdays[1], { outcome: "success", strength: "average" }), setup(weekdays[2], { outcome: "success", strength: "poor" }), setup(weekdays[3], { outcome: "failed" })];
const diveStats = { days: 4, setups: 4, success: 3, failed: 1, with_outcome: 4, success_pct: 75, strength: { ideal: 1, average: 1, poor: 1, ungraded: 0 },
  risk_ratio: { median: 1.5, mean: 1.4, expected_r: 0.4, break_even: 0.33 }, tags: [{ tag_id: "t1", name: "Second leg", valid: 3, not_valid: 1, marked: 4, pct: 75 }] };
w.noteSaves = [] as any[];
// What the owner traded with the strategy: five trades on three sessions (s2 has two), one of each kind of guess.
const tr = (id: string, session: string, idx: number, date: string, run: string, bucket: string, pnl: number, r: number | null, flags: string[], entry: number, extra: any = {}) => ({
  cycle_id: id, session_id: session, round_trip_index: idx, date, run_date: run, mode: "sim", practice: false, symbol: "NIFTY", right: null, direction: "LONG", state: "closed",
  entry_time: entry, exit_time: entry + 600, net_pnl: pnl, pnl_pct: pnl / 1000, matched_as: bucket === "matched" ? "both" : bucket === "misjudged" ? "expected" : "actual", side: "buy", bucket,
  expected: bucket === "unexpected" ? { category: "Trend", strategy: "Pullback to VWAP" } : { category: "Breakout", strategy: "Opening range" },
  actual: bucket === "misjudged" ? { category: "Reversal", strategy: "Double bottom" } : bucket === "unlabelled" ? { category: null, strategy: null } : { category: "Breakout", strategy: "Opening range" },
  r, risk: r === null ? { has_stop: false } : { has_stop: true, realized_r: r, flags }, ...extra });
const tradeRows = [
  tr("c1", "s1", 1, weekdays[0], ago(1), "matched", 500, 1.2, [], 3000),
  tr("c2", "s2", 1, weekdays[1], ago(3), "misjudged", -800, -1.5, ["widened", "beyond_stop"], 1000),
  tr("c3", "s2", 2, weekdays[1], ago(3), "unexpected", 200, 0.5, ["small_win_big_risk"], 2000),
  tr("c4", "s3", 1, weekdays[3], ago(5), "unlabelled", 90, null, [], 1000),
];
const bucketStats = { matched: { trades: 1, wins: 1, win_pct: 100, net_pnl: 500, mean_r: 1.2, r_measured: 1 }, misjudged: { trades: 1, wins: 0, win_pct: 0, net_pnl: -800, mean_r: -1.5, r_measured: 1 },
  unexpected: { trades: 1, wins: 1, win_pct: 100, net_pnl: 200, mean_r: 0.5, r_measured: 1 }, unlabelled: { trades: 1, wins: 1, win_pct: 100, net_pnl: 90, mean_r: null, r_measured: 0 } };
const riskBlock = { closed: 4, measured: 3, unmeasured: 1, unmeasured_reasons: { no_stop: 1 }, rr_avg: { mean: 0.6, median: 0.5 }, rr_best: { mean: 1.1, median: 1 }, rr_worst_profit: { mean: 0.3, median: 0.3 },
  rr_avg_widest: { mean: 0.4, median: 0.4 }, realized_r: { mean: 0.07, median: 0.5 }, buckets: [], flags: [], widened: { widened: { count: 1, win_pct: 0, net_pnl: -800 }, not_widened: { count: 2, win_pct: 100, net_pnl: 700 } }, beyond_stop: [] };
const when = (date: string, minutes: number) => Date.parse(date + "T03:45:00Z") / 1000 + minutes * 60;
const sessionOf = (id: string, date: string) => ({ session_id: id, user_id: "owner", symbol: "NIFTY", date, start_time: "09:15:00", instrument_type: "equity", session_type: "sim", strike: null, expiry: null,
  session_capital: 100000, net_pnl: 0, pnl_pct: 0, total_commission: 0, trade_count: 2, round_trip_count: 2, buy_count: 1, sell_count: 1, cycles: [],
  trades: [{ trade_id: id + "-b", session_id: id, user_id: "owner", symbol: "NIFTY", side: "BUY", quantity: 50, price: 24500, timestamp: when(date, 30), instrument_type: "equity", right: null, strike: null, expiry: null, commission: 0 },
    { trade_id: id + "-s", session_id: id, user_id: "owner", symbol: "NIFTY", side: "SELL", quantity: 50, price: 24520, timestamp: when(date, 60), instrument_type: "equity", right: null, strike: null, expiry: null, commission: 0 }] });
const sessionDates: Record<string, string> = { s1: weekdays[0], s2: weekdays[1], s3: weekdays[3] };
w.sessionReads = [] as string[];
// Every day also holds a trade of another strategy (index 9): the Playbook must not walk through it.
const tripsOf = (id: string) => (id === "s2" ? [1, 2, 9] : [1, 9]).map((index) => ({ index, state: "closed", right: null, pnl: 100, entry_trades: [{ trade_id: id + "-b" + index, side: "BUY", quantity: 50, price: 24500, timestamp: when(sessionDates[id], index === 9 ? 200 : 30 * index) }],
  exit_trades: [{ trade_id: id + "-s" + index, side: "SELL", quantity: 50, price: 24520, timestamp: when(sessionDates[id], index === 9 ? 220 : 30 * index + 20) }] }));
const savedNotes: Record<string, string> = { notes_enter: "Opening range break with volume", notes_thesis_failed: "", notes_add: "", notes_trim: "" };
const original = window.fetch.bind(window);
window.fetch = async (input: any, options: any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.origin);
  if (!url.pathname.startsWith("/api/")) return original(input, options);
  const method = (options.method || "GET").toUpperCase();
  w.requests.push(method + " " + url.pathname + url.search);
  if (url.pathname === "/api/playbook" && method === "GET") {
    if (params.get("fail") === "1") return json({ detail: "The Playbook could not be read" }, 500);
    return json({ entries, addable, totals: { strategies: entries.length, ready: entries.filter((e) => e.readiness.ready).length, developing: entries.filter((e) => !e.readiness.ready).length } });
  }
  if (url.pathname === "/api/playbook" && method === "POST") {
    const body = JSON.parse(options.body); w.writes.push(["add", body]);
    const found = addable.find((a) => a.category === body.category && a.strategy === body.strategy);
    entries.push({ ...body, ...notes, sides: [], readiness: found?.readiness ?? ready(0, 0), deep_dive: dive(0, 0), trades: { trades: 0, wins: 0, win_pct: null, net_pnl: 0, mean_r: null, r_measured: 0, last_run_date: null, spark: [], drift: { last: null, prior: null, direction: null } } });
    if (found) addable.splice(addable.indexOf(found), 1);
    return json({ ...body, ...notes });
  }
  if (url.pathname === "/api/playbook" && method === "DELETE") {
    w.writes.push(["remove", url.searchParams.get("strategy")]);
    const index = entries.findIndex((e) => e.strategy === url.searchParams.get("strategy")); if (index >= 0) entries.splice(index, 1);
    return json({ retired: true });
  }
  if (url.pathname === "/api/playbook/strategy") {
    // ?slowfilter=<ms> delays a read that has a filter; ?filterfail=1 refuses one (a server error).
    const q = url.searchParams;
    const echo: any = {};
    if (q.get("created_from")) echo.created_from = q.get("created_from");
    if (q.get("created_to")) echo.created_to = q.get("created_to");
    if (q.get("session_types")) echo.session_types = q.get("session_types")!.split(",");
    if (q.get("include_practice") === "false") echo.include_practice = false;
    if (q.get("side")) echo.side = q.get("side");
    const filtered = Object.keys(echo).length > 0;
    if (filtered && params.get("slowfilter")) await new Promise((resolve) => setTimeout(resolve, Number(params.get("slowfilter"))));
    if (filtered && params.get("filterfail") === "1") return json({ detail: "Run-on start date must not follow its end date" }, 400);
    const e = entries.find((x) => x.strategy === url.searchParams.get("strategy"))!;
    const opening = e.strategy === "Opening range";
    return json({ category: e.category, strategy: e.strategy, entry: { ...e, ...(opening ? savedNotes : {}) }, in_playbook: true, readiness: e.readiness,
      deep_dive: opening ? { all: diveStats, buy: diveStats, sell: diveStats, setups: diveSetups.map(({ date, symbol, side, outcome, strength }) => ({ date, symbol, side, outcome, strength })), tags: diveStats.tags }
        : { all: { success: 0, failed: 0, with_outcome: 0, success_pct: null, strength: { ideal: 0, average: 0, poor: 0, ungraded: 0 }, tags: [] }, buy: {}, sell: {}, setups: [], tags: [] },
      trades: opening ? { headline: { ...e.trades, trades: 4, wins: 3, win_pct: 75, net_pnl: -10, mean_r: 0.07, r_measured: 3 }, rows: tradeRows, buckets: bucketStats,
        by_run_date: [{ run_date: ago(5), trades: 1, wins: 1, net_pnl: 90, mean_r: null, modes: ["sim"] }, { run_date: ago(3), trades: 2, wins: 1, net_pnl: -600, mean_r: -0.5, modes: ["sim"] }, { run_date: ago(1), trades: 1, wins: 1, net_pnl: 500, mean_r: 1.2, modes: ["sim"] }],
        missed: [{ date: weekdays[2], symbol: "NIFTY", side: "buy", setup_no: 1, outcome: "success", strength: "ideal", risk_ratio: 1.5 }] }
        : { headline: e.trades, rows: [], buckets: {}, by_run_date: [], missed: [] }, report: null, risk: opening ? riskBlock : {}, filters: echo });
  }
  const sessionRead = url.pathname.match(/^\/api\/analysis\/sessions\/([^/]+)$/);
  if (sessionRead) { w.sessionReads.push(sessionRead[1]); return json(sessionOf(sessionRead[1], sessionDates[sessionRead[1]])); }
  if (url.pathname === "/api/whatif") return json({ scenarios: [] });
  if (url.pathname === "/api/analysis/round-trips") return json(tripsOf(url.searchParams.get("session_id")!));
  if (url.pathname === "/api/playbook/notes" && method === "POST") {
    const body = JSON.parse(options.body); w.noteSaves.push(body);
    if (params.get("notefail") === "1") return json({ detail: "Could not save" }, 500);
    for (const k of Object.keys(savedNotes)) if (k in body) savedNotes[k] = body[k];
    return json({ ...notes, ...savedNotes });
  }
  if (url.pathname === "/api/deep-dive/dive") return json({ owner_id: "owner", can_edit: true, category: "Breakout", strategy: "Opening range", setups: diveSetups, tags: [{ tag_id: "t1", name: "Second leg", status: "active", sort_order: 0, created_at: "", archived_at: null }], incomplete_days: 0, unmarked_total: 0 });
  const q = Object.fromEntries(url.searchParams.entries());
  if (url.pathname === "/api/pattern/ohlc/equity") return json({ symbol: q.symbol, candles });
  if (url.pathname === "/api/pattern/ohlc/options") return json({ symbol: q.symbol, strike: Number(q.strike), candles });
  if (url.pathname === "/api/data/price-at") return json({ symbol: q.symbol, date: q.date, time: q.time, price: 24512 });
  if (url.pathname === "/api/data/options/find-strike-by-price") return json({ strike: q.right === "CE" ? 24600 : 24400, price: 70, symbol: q.symbol, date: q.date });
  if (url.pathname === "/api/data/expiry") return json({ symbol: q.symbol, date: q.date, expiry: "2026-10-20" });
  if (url.pathname === "/api/data/historical") return json({ symbol: q.symbol, dates: [], candles: candles.map((c) => ({ ...c, time: c.time - 86400 })) });
  if (url.pathname === "/api/data/pre-session") return json({ candles });
  if (url.pathname === "/api/data/options-historical") return json({ candles });
  if (url.pathname === "/api/data/symbols") return json({ symbols: [{ symbol: "NIFTY", chart_type: "index" }] });
  if (url.pathname === "/api/desktop/v1/chart-settings") return json({ settings: {} });
  if (url.pathname.startsWith("/api/desktop/v1/drawings")) return json({ version: 1, drawings: [] });
  return json({});
};
createRoot(document.getElementById("test-root")!).render(
  <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    {params.get("icon") === "1" && <div style={{ padding: 10, display: "flex", gap: 8, background: "#161b22" }}>{(["analysis", "patterns", "structures", "playbook"] as const).map((i) => <NavIconButton key={i} icon={i} label={i} onClick={() => undefined} />)}</div>}
    <div style={{ flex: 1, minHeight: 0 }}><Playbook onClose={() => { w.closed = true; }} onDrill={(category: string, strategy: string) => { w.drilled = { category, strategy }; }} /></div>
  </div>);
