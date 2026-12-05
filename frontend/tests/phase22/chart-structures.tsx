import React from "react";
import { createRoot } from "react-dom/client";
import ChartStructures from "../../src/pages/ChartStructures";

// A mocked backend for Chart Structures (Broad and Fine): the structures gallery, the minute candles and the saved drawings.
const w = window as any;
localStorage.setItem("auth_user", JSON.stringify({ userId: "owner" }));
w.requests = [] as { path: string; query: Record<string, string>; method: string; body?: any }[];
const base = Date.parse("2026-10-16T09:15:00Z") / 1000;
const candles = Array.from({ length: 60 }, (_, i) => ({ time: base + i * 180, open: 100 + i, high: 104 + i, low: 97 + i, close: 101 + i }));
const structure = {
  chart_structure_id: "s1", symbol: "NIFTY", date: "2026-10-16", opening_type: "gap_up", midday_type: "range", closing_type: "trend_up",
  is_predefined: false, user_id: "owner", created_at: "", updated_at: "", can_delete: true,
};
const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const original = window.fetch.bind(window);
window.fetch = async (input: any, options: any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.origin);
  if (!url.pathname.startsWith("/api/")) return original(input, options);
  const method = options.method ?? "GET";
  const body = options.body ? JSON.parse(options.body) : undefined;
  w.requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams.entries()), method, body });
  const path = url.pathname;
  if (path === "/api/data/symbols") return json({ symbols: [{ symbol: "NIFTY", display_name: "Nifty 50", chart_type: "index" }] });
  if (path === "/api/data/expiry") return json({ expiry: "2026-10-20" });
  if (path === "/api/desktop/v1/browse/history") {
    const interval = Number(query.interval);
    if (query.before) return json({ interval, candles: [], more: false, before: null });
    const start = Date.parse("2026-07-01T00:00:00Z") / 1000;
    const step = interval === 10080 ? 7 * 86400 : 86400;
    const rows = Array.from({ length: interval === 10080 ? 16 : 100 }, (_, i) => ({ time: start + i * step, open: 24000 + i, high: 24080 + i, low: 23950 + i, close: 24020 + i, volume: 0 }));
    return json({ interval, candles: rows, more: interval !== 10080, before: rows[0].time });
  }
  if (path === "/api/desktop/v1/drawings" && method === "GET") return json({ drawings: [] });
  if (path === "/api/desktop/v1/drawings" && method === "POST") return json({ ...body, id: `d${w.requests.length}`, version: 1 });
  if (path === "/api/chart-structures/types") {
    const t = (v: string) => [{ value: v, label: v }];
    return json({ opening_types: t("gap_up"), midday_types: t("range"), closing_types: t("trend_up") });
  }
  if (path === "/api/chart-structures/structures") return json({ structures: [structure] });
  if (path.startsWith("/api/chart-structures/ohlc/")) return json({ symbol: "NIFTY", date: "2026-10-16", candles, structure });
  if (path === "/api/fine-structures/definitions") return json({ definitions: [] });
  if (path.startsWith("/api/fine-structures/ohlc/")) return json({ symbol: "NIFTY", date: "2026-10-16", interval_minutes: 3, candles, flow: null });
  if (path.startsWith("/api/fine-structures/ohlc-options/")) return json({ symbol: "NIFTY", date: "2026-10-16", interval_minutes: 3, candles, flow: null });
  return json({});
};
createRoot(document.getElementById("test-root")!).render(<ChartStructures onClose={() => undefined} />);
