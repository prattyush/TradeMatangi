import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChartTile } from "../../../windowsapp/src/ChartTile";

// The desktop chart tile (the same KLineChart the desktop window draws) in the shape a restored workspace starts in: no candles yet
// (an expired contract never gets any), the trades of an ended session, a flat position, no orders. `window.tile.set({...})` changes
// the props the way data arriving or being cleared does. Nothing may throw ("reading 'timestamp'").
const w = window as any;
const base = Date.parse("2026-11-26T09:15:00Z") / 1000;
const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ timestamp: base + i * 180, open: 100 + i, high: 104 + i, low: 97 + i, close: 101 + i, volume: 100 }));
const settings = {
  background: "#0d1117", textColor: "#c9d1d9", gridColor: "#30363d", gridOpacity: 0.5, gridStyle: "solid", gridSize: 1, movingAverageType: "MA", movingAveragePeriods: "9,21",
  showChartInfo: true, horizontalLineColor: "#facc15", horizontalLineWidth: 2, trendLineColor: "#60a5fa", trendLineWidth: 2, drawingLineColor: "#60a5fa", drawingLineWidth: 2,
  drawingFillColor: "#60a5fa", drawingFillOpacity: 0.16,
};
const trade = (id: string, side: string, t: number) => ({ trade_id: id, order_id: id, session_id: "s", symbol: "BSESEN", side, quantity: 20, price: 5 + t, timestamp: base + t * 180, right: "CE", strike: 85100, expiry: "2026-11-26", commission: 1, is_open: false });
const instrument = { kind: "option", exchange: "BSE", underlying: "BSESEN", expiry: "2026-11-26", strike: 85100, right: "CE" };
const request = async () => ({ drawings: [] });
const initial = { candles: [] as any[], trades: [trade("t1", "BUY", 3), trade("t2", "SELL", 9)] as any[], position: null as any, interval: "3m", message: "", loading: false };
w.tile = { set: (_: any) => undefined };

function Probe() {
  const [state, setState] = useState<any>(initial);
  w.tile.set = (next: any) => setState((current: any) => ({ ...current, ...next }));
  return (
    <div style={{ width: 900, height: 480, display: "flex" }}>
    <ChartTile
      symbol="BSESEN 2026-11-26 85100 CE" interval={state.interval} supportedIntervals={["1m", "3m", "5m"]} onIntervalChange={() => undefined} candles={state.candles}
      viewportResetKey={`${state.candles.length}`} loading={state.loading} message={state.message} settings={settings as any} isReplaying={false} isLive={false}
      instrument={instrument as any} baseUrl="" drawingRequest={request as any} onConfigure={() => undefined} onMaximize={() => undefined} maximized={false} active
      indicators={[]} drawingCommand={null} drawingAction={null} drawingMode="once" onDrawingComplete={() => undefined} onActivate={() => undefined}
      trades={state.trades} openOrders={[]} strategies={[]} position={state.position} levelsPosition={state.position} brokeragePerOrder={1} sessionCapital={100000}
      lotSize={20} tradingEnabled orderEntryEnabled={false} entryUnavailableReason="Trading session ended; press Start to trade again" shortEntryEnabled={false}
      underlyingStrategyEnabled={false} tradingSettings={null} swapTargets={[]}
    />
    </div>
  );
}
w.bars = bars;
createRoot(document.getElementById("test-root")!).render(<Probe />);
