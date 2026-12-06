// The desktop Day card's trades table (Phase 28 Sprint 21). The desktop CSS is imported FIRST, like the built Windows app where dayJourney.css loads after it:
// that order is what made `.analysis-trades-top { align-items: start }` beat the desktop `stretch` and collapse the size-contained list to 0 px.
import "../../../shared/analysis/kline/desktopAnalysis.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { AnalysisProvider } from "../../../shared/analysis/environment";
import { GroupCard } from "../../../shared/analysis/TradeAnalysis";

const start = Date.parse("2026-12-04T11:06:08Z") / 1000;
const session: any = { session_id: "one", user_id: "u", symbol: "NIFTY", date: "2026-12-04", start_time: "09:15", instrument_type: "options", session_type: "real", session_capital: 100000, net_pnl: 700, pnl_pct: 0.7, total_commission: 60, trade_count: 10, round_trip_count: 3, buy_count: 5, sell_count: 5 };
const group: any = { key: "g", date: "2026-12-04", symbol: "NIFTY", instrument_type: "options", session_type: "real", sessions: [session], totalPnl: 700, totalTrades: 3, totalCommission: 60, sessionCapital: 100000 };
const cycle = (i: number, pnl: number) => ({ cycle_id: String(i), user_id: "u", session_id: "one", symbol: "NIFTY", mode: "real", date: "2026-12-04", trading_style: "intraday", starting_capital: 100000, capital: 100000, state: "closed", right: "CE", strike: 26200, expiry: "2026-12-08", entry_time: start + i * 600, exit_time: start + i * 600 + 300, pnl, net_pnl: pnl, pnl_pct: pnl / 1000, commission: 0, quantity: 65, entry_price: 30, exit_price: 31 });
const trade = (i: number) => ({ trade_id: "t" + i, session_id: "one", user_id: "u", symbol: "NIFTY", side: i % 2 ? "SELL" : "BUY", quantity: 65 * (1 + (i % 3)), price: 20 + i, timestamp: start + i * 600, instrument_type: "options", right: i < 2 ? "PE" : "CE", strike: i < 2 ? 25300 : 26200, expiry: "2026-12-08", commission: 2.5 });
const orders = Array.from({ length: 14 }, (_, i) => ({ order_id: "o" + i, broker_order_id: "b" + i, side: i % 2 ? "SELL" : "BUY", order_type: "LIMIT", quantity: 65, status: "FILLED", symbol: "NIFTY" }));
const api: any = {
  getSessionDetail: async () => ({ ...session, cycles: [cycle(0, 800), cycle(1, -400), cycle(2, 300)], trades: Array.from({ length: 10 }, (_, i) => trade(i)), orders }),
  patternGetChartByDate: async () => null,
};
const chart = () => <div className="analysis-panels" data-testid="price-charts" style={{ flex: "1 0 300px", display: "flex" }}><div style={{ flex: 1 }}>Underlying chart</div><div style={{ flex: 1 }}>Option chart</div></div>;

createRoot(document.getElementById("test-root")!).render(
  <AnalysisProvider value={{ api, performance: {}, desktop: true, charts: { AnalysisChartPanel: chart }, active: true } as any}>
    <div className="analysis-session-workspace" style={{ display: "grid", gridTemplateColumns: "260px 1fr", height: "100vh" }}>
      <aside style={{ overflow: "auto" }}>dates</aside>
      <div className="analysis-selected-session" style={{ height: "100%", boxSizing: "border-box" }}><GroupCard group={group} initiallyExpanded /></div>
    </div>
  </AnalysisProvider>,
);
