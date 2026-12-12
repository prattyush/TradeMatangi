import type { DesktopTrade } from "../../windowsapp/src/contracts";

export interface TradeMarker {
  id: string;
  timestamp: number;
  price: number;
  text: string;
  color: string;
}

const markerStyle = (side: DesktopTrade["side"]) =>
  side === "BUY"
    ? { color: "#FFFFFF", text: "B" }
    : { color: "#00AAFF", text: "S" };

const crossChartMarkerStyle = (
  right: "CE" | "PE",
  side: DesktopTrade["side"],
) => {
  if (right === "CE")
    return side === "BUY"
      ? { color: "#FFFFFF", text: "CB" }
      : { color: "#00AAFF", text: "CS" };
  return side === "BUY"
    ? { color: "#00AAFF", text: "PS" }
    : { color: "#FFFFFF", text: "PB" };
};

export const buildTradeMarkers = (
  trades: DesktopTrade[],
  instrument: Record<string, unknown>,
  intervalSeconds: number,
  showHistoricalMarkers = true,
  candleAnchorSeconds = 0,
): TradeMarker[] => {
  const isOption = instrument.kind === "option";
  const isFuture = instrument.kind === "future";
  const right = instrument.right as "CE" | "PE" | undefined;
  const strike = Number(instrument.strike);
  return trades.flatMap((trade) => {
    if (!trade) return [];
    if (!showHistoricalMarkers && trade.is_open !== true) return [];
    if (
      !Number.isFinite(trade.timestamp) ||
      !Number.isFinite(trade.price) ||
      trade.price <= 0
    )
      return [];
    if (isFuture) {
      if (
        trade.instrument_type !== "futures" ||
        trade.symbol !== instrument.underlying ||
        trade.expiry !== instrument.expiry
      )
        return [];
      return [
        {
          id: trade.trade_id,
          timestamp:
            Math.floor(
              (trade.timestamp - candleAnchorSeconds) / intervalSeconds,
            ) *
              intervalSeconds +
            candleAnchorSeconds,
          price: trade.price,
          ...markerStyle(trade.side),
        },
      ];
    }
    if (isOption) {
      if (instrument.underlying && trade.symbol !== instrument.underlying)
        return [];
      if (
        instrument.expiry &&
        trade.expiry &&
        trade.expiry !== instrument.expiry
      )
        return [];
      if (trade.right !== right || Number(trade.strike) !== strike) return [];
      const style = markerStyle(trade.side);
      return [
        {
          id: trade.trade_id,
          timestamp:
            Math.floor(
              (trade.timestamp - candleAnchorSeconds) / intervalSeconds,
            ) *
              intervalSeconds +
            candleAnchorSeconds,
          price: trade.price,
          ...style,
          text: "",
        },
      ];
    }
    if (trade.instrument_type === "futures") return [];
    if (instrument.symbol && trade.symbol !== instrument.symbol) return [];
    if (
      trade.right &&
      (!Number.isFinite(Number(trade.underlying_price)) ||
        Number(trade.underlying_price) <= 0)
    )
      return [];
    const style = trade.right
      ? crossChartMarkerStyle(trade.right, trade.side)
      : markerStyle(trade.side);
    const price = trade.right ? Number(trade.underlying_price) : trade.price;
    if (!Number.isFinite(price) || price <= 0) return [];
    return [
      {
        id: trade.trade_id,
        timestamp:
          Math.floor(
            (trade.timestamp - candleAnchorSeconds) / intervalSeconds,
          ) *
            intervalSeconds +
          candleAnchorSeconds,
        price,
        ...style,
      },
    ];
  });
};
