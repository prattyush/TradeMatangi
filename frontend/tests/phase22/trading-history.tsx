import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { init } from "klinecharts";
import TradingChartHost from "../../src/components/TradingChartHost";
import { analysisRendererCacheKey } from "../../src/services/analysisRendererPreference";

// A trading pane (the live Chart / KLine host) with the History view switched on or off from the test (`window.setProps`).
// `?renderer=kline` picks the History view's renderer (the Analysis renderer setting); `?trading=kline` the live chart's.
const w = window as any;
const params = new URLSearchParams(location.search);
localStorage.setItem("auth_user", JSON.stringify({ userId: "owner" }));
localStorage.setItem(analysisRendererCacheKey(), params.get("renderer") === "kline" ? "kline" : "lightweight");
localStorage.setItem("website-chart-renderer::owner", params.get("trading") === "kline" ? "kline" : "lightweight");
w.requests = [] as Array<{ method: string; url: string }>;
w.tickCount = 0;
const base = Date.parse("2026-10-16T09:15:00Z") / 1000;
const minute = Array.from({ length: 400 }, (_, i) => ({ time: base - 86400 + i * 180, open: 100 + Math.sin(i), high: 104 + Math.sin(i), low: 97 + Math.sin(i), close: 101 + Math.sin(i) }));
const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: any, options: any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.origin);
  if (!url.pathname.startsWith("/api/")) return originalFetch(input, options);
  w.requests.push({ method: options.method ?? "GET", url: url.pathname + url.search });
  const path = url.pathname;
  if (path === "/api/users/settings") return json({ historical_days: 2, website_chart_renderer: params.get("trading") === "kline" ? "kline" : "lightweight" });
  if (path === "/api/data/symbols") return json({ symbols: [{ symbol: "NIFTY", display_name: "NIFTY", chart_type: "index", option_eligible: true }] });
  if (path.includes("/api/data/historical")) return json({ candles: minute });
  if (path.includes("/api/data/pre-session")) return json({ candles: [] });
  if (path === "/api/desktop/v1/chart-settings") return json({ settings: {} });
  if (path === "/api/desktop/v1/browse/history") {
    const interval = Number(url.searchParams.get("interval"));
    if (interval >= 1000 && url.searchParams.get("before")) return json({ interval, candles: [], more: false, before: null });
    if (interval < 1000) {
      // Minute scroll-back: pages of 80 candles ending just before the cursor, two pages in all.
      const before = Number(url.searchParams.get("before"));
      w.pages = (w.pages ?? 0) + 1;
      const candles = Array.from({ length: 80 }, (_, i) => ({ time: before - (80 - i) * interval * 60, open: 90, high: 95, low: 85, close: 92 }));
      return json({ interval, candles, more: w.pages < 2, before: candles[0].time });
    }
    const start = Date.parse("2026-07-01T00:00:00Z") / 1000;
    const daily = Array.from({ length: 108 }, (_, i) => ({ time: start + i * 86400, open: 24000 + i * 5, high: 24080 + i * 5, low: 23950 + i * 5, close: 24040 + i * 5 }));
    return json({ interval, candles: daily, more: true, before: daily[0].time });
  }
  if (path.startsWith("/api/desktop/v1/drawings")) return json({ version: 1, drawings: [] });
  return json({});
};

function Harness() {
  const [props, setProps] = useState<any>({
    symbol: "NIFTY", tradingDate: "2026-10-16", startTime: "09:15:00", intervalMinutes: 3, historyMode: "replay", height: 480, chartKind: "index", paneType: "equity",
    isActive: true, latestTick: null, historyEnabled: params.get("history") === "1", historicalDays: 2,
    onCandlesChange: (rows: any[]) => { w.tickCount++; w.published = rows.length; },
  });
  w.setProps = (change: any) => setProps((current: any) => ({ ...current, ...change }));
  return <div style={{ position: "relative", height: 480, width: 900 }}><TradingChartHost {...props} /></div>;
}
createRoot(document.getElementById("test-root")!).render(<Harness />);

w.chart = () => {
  const element = document.querySelector(".kline") as HTMLElement;
  element.id = element.getAttribute("k-line-chart-id") ?? "";
  return init(element);
};
