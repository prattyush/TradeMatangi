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
    const e = entries.find((x) => x.strategy === url.searchParams.get("strategy"))!;
    return json({ category: e.category, strategy: e.strategy, entry: e, in_playbook: true, readiness: e.readiness, deep_dive: { all: {}, buy: {}, sell: {}, setups: [], tags: [] },
      trades: { headline: e.trades, rows: [], matrix: { matched: 0, expected_only: 0, actual_only: 0 }, by_run_date: [] }, report: null, risk: {}, filters: {} });
  }
  return json({});
};
createRoot(document.getElementById("test-root")!).render(
  <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    {params.get("icon") === "1" && <div style={{ padding: 10, display: "flex", gap: 8, background: "#161b22" }}>{(["analysis", "patterns", "structures", "playbook"] as const).map((i) => <NavIconButton key={i} icon={i} label={i} onClick={() => undefined} />)}</div>}
    <div style={{ flex: 1, minHeight: 0 }}><Playbook onClose={() => { w.closed = true; }} /></div>
  </div>);
