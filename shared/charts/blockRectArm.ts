/**
 * "Draw block rectangle" (Phase 28): the trading header arms this, and the next rectangle finished on ANY chart (KLine or
 * Lightweight) is reported here instead of only being saved as an ordinary drawing. The chart still saves its rectangle as usual, so
 * the box stays visible; the host sends the bounds to the backend, which owns the block.
 */
export interface BlockRectDrawn {
  /** The drawing identity of the chart the box was drawn on: `{kind:'option', right, strike, expiry, ...}` or an underlying. */
  instrument: Record<string, unknown>;
  points: { timestamp: number; price: number }[];
  /** The chart's candle interval in seconds; the block lifts on a bar close of this length. */
  intervalSecs: number;
}

/** Bar sizes from a day up are never a block box. */
export const BLOCK_RECT_MAX_INTERVAL_SECS = 86400;

type Handler = (drawn: BlockRectDrawn) => void;
let armed: Handler | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function armBlockRect(handler: Handler) {
  armed = handler;
  notify();
}
export function disarmBlockRect() {
  if (!armed) return;
  armed = null;
  notify();
}
export const isBlockRectArmed = () => armed !== null;
export function onBlockRectArmChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by a chart when a rectangle is finished. Returns true when it was taken as the block box (one box per arming). */
export function reportBlockRect(drawn: BlockRectDrawn): boolean {
  const handler = armed;
  // A Day or Week chart (the trading charts' History view) never defines a block: the backend judges bar closes of the box's own bar size.
  if (!handler || drawn.points.length < 2 || !(drawn.intervalSecs >= 60) || drawn.intervalSecs >= BLOCK_RECT_MAX_INTERVAL_SECS) return false;
  armed = null;
  notify();
  handler(drawn);
  return true;
}

/** The backend's view of a drawn chart: `right` is null for the underlying; strike and expiry only for an option chart. */
export function blockRectTarget(instrument: Record<string, unknown>) {
  const right = instrument.right === "CE" || instrument.right === "PE" ? (instrument.right as "CE" | "PE") : null;
  const strike = right && typeof instrument.strike === "number" ? (instrument.strike as number) : null;
  const expiry = right && typeof instrument.expiry === "string" ? (instrument.expiry as string) : null;
  return { right, strike, expiry };
}

export function blockRectBounds(points: { price: number }[]) {
  const prices = points.map((point) => point.price);
  return { price_min: Math.min(...prices), price_max: Math.max(...prices) };
}
