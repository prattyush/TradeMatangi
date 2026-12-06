import { useChartActivity } from "../../../shared/charts/chartActivity";
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import Chart, { type Props, type LightweightChartState } from "./Chart";
import { useChartDrawingStore } from "./useChartDrawingStore";
import { useWebsiteChartRenderer } from "../hooks/useWebsiteChartRenderer";
import api, { type OHLCCandle, type Order, type BrokerSnapshot } from "../services/api";
import { flashError } from "../services/notifications";

// Loaded only when the History view is opened, so with the setting off nothing of it is ever downloaded or run.
const TradingHistoryView = lazy(() => import("./TradingHistoryView"));
class ChartBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error("KLine chart failed", error, info.componentStack);
    flashError(error, "KLine chart");
  }
  render() {
    return this.state.error ? <div role="alert">
      KLine could not load or render. Trading controls remain available.{' '}
      <button onClick={this.props.onRetry}>Retry chart</button>
      <div>Change chart renderer in Settings. If Retry fails, refresh the page.</div>
      <details><summary>Chart error details</summary>{this.state.error.message}</details>
    </div> : this.props.children;
  }
}
export interface TradingChartProps extends Props {
  pendingStrategyIds?: ReadonlySet<string>;
  drawingRefreshKey?: number;
  onBrokerSnapshot?: (sessionId: string, snapshot: BrokerSnapshot) => void;
  liveChart?: boolean;
  realTrading?: boolean;
  chartKind?: string;
  drawingScope?: string;
  legacyDrawingScope?: string;
  swingChart?: boolean;
  onOrderDrag?: (order: Order, price: number) => Promise<Order | void>;
  onStrategyDrag?: (id: string, price: number) => Promise<void>;
  onStrategyCancel?: (id: string) => Promise<void>;
  onStrategyTargetProfitPct?: (id: string, pct: number) => Promise<void>;
  /** Show the History button (the Day / Week view over the pane). Set by the page from the "History tools on trading charts" setting; absent means off. */
  historyEnabled?: boolean;
}
export default function TradingChartHost(props: TradingChartProps) {
  const requestedRenderer = useWebsiteChartRenderer();
  const activity = useChartActivity();
  const [renderer, setRenderer] = useState(requestedRenderer);
  useEffect(() => {
    if (!activity) setRenderer(requestedRenderer);
  }, [requestedRenderer, activity]);
  const [attempt, setAttempt] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyOn = Boolean(props.historyEnabled) && props.paneType !== "options" && props.paneType !== "futures";
  // Turning the setting off (or leaving the underlying pane) closes the view at once.
  useEffect(() => {
    if (!historyOn) setHistoryOpen(false);
  }, [historyOn]);
  const lightweightState = useRef<LightweightChartState>({});
  // Shift on the Lightweight chart (Phase 28 Sprint 15): the same order update the KLine drag uses, then the broker's book is read back
  // for a Real order that has a broker id (as the KLine chart does after a drag).
  const { onOrderDrag, onBrokerSnapshot, realTrading } = props;
  const shiftOrder = useCallback(async (order: Order, price: number) => {
    await onOrderDrag!(order, price);
    if (realTrading && (order.broker_order_id ?? order.kotak_order_id)) {
      try {
        const result = await api.reconcileKotakOrders(order.session_id);
        onBrokerSnapshot?.(order.session_id, result);
      } catch (error) {
        flashError(error, "Charts");
      }
    }
  }, [onOrderDrag, onBrokerSnapshot, realTrading]);
  // The Lightweight chart saves its drawings to the database, as the KLine chart does (the same records for the same instrument).
  const drawingStore = useChartDrawingStore({
    enabled: renderer !== "kline",
    paneType: props.paneType,
    symbol: props.symbol,
    right: props.right,
    strike: props.strike,
    expiry: props.expiry,
    swingChart: props.swingChart,
    chartKind: props.chartKind,
    drawingStorageKey: props.drawingStorageKey,
    legacyDrawingScope: props.legacyDrawingScope,
  });
  const retained = useRef(new Map<number, OHLCCandle>());
  const identity = JSON.stringify([
    props.symbol,
    props.paneType,
    props.strike,
    props.expiry,
    props.right,
    props.intervalMinutes,
    props.tradingDate,
    props.markerSessionKey,
  ]);
  const KLine = useMemo(() => lazy(() => import("./WebsiteKLineChart")), [attempt, identity]);
  const last = useRef(identity);
  if (last.current !== identity) {
    last.current = identity;
    retained.current = new Map();
  }
  const chart = renderer === "kline" ? (
    <ChartBoundary key={`${identity}:${attempt}`} onRetry={() => setAttempt(v => v + 1)}>
      <Suspense
        fallback={
          <div role="status">
            Loading KLine… Change renderer in Settings if loading does not finish.
          </div>
        }
      >
        <KLine
          key={identity}
          {...props}
          retained={retained}
        />
      </Suspense>
    </ChartBoundary>
  ) : (
    <Chart {...props} lightweightState={lightweightState} persistDrawings drawingStore={drawingStore} onOrderShift={onOrderDrag ? shiftOrder : undefined} onStrategyShift={props.onStrategyDrag} />
  );
  // The chart is always the first child, so opening or closing the view never remounts it.
  return (
    <>
      {chart}
      {historyOn && !historyOpen && (
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); setHistoryOpen(true); }}
          title="Day / Week history of this symbol (not live; the live chart keeps running)"
          style={{ position: "absolute", left: 56, bottom: 30, zIndex: 12, background: "rgba(22,27,34,0.9)", border: "1px solid #30363d", color: "#8b949e", borderRadius: 4, cursor: "pointer", fontSize: 11, fontWeight: 600, padding: "1px 8px" }}
        >
          History
        </button>
      )}
      {historyOn && historyOpen && (
        <Suspense fallback={<div role="status" style={{ position: "absolute", inset: 0, zIndex: 30, background: "#0d1117", color: "#8b949e", fontSize: 12, padding: 8 }}>Loading history…</div>}>
          <TradingHistoryView symbol={props.symbol} sessionDate={props.tradingDate} historicalDays={props.historicalDays ?? 2} onBack={() => setHistoryOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
