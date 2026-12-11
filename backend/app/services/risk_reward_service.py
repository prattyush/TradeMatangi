"""
Risk Reward Measurement (Phase 28, Sprint 40): the first stoploss of a round trip and what the exits earned against it.

Derived at read time from the stoploss log (sl_log_service, Sprint 39) and the cycle's own fills; nothing here is stored per trade,
so the numbers always follow the trades. ``attach_risk`` adds a ``risk`` block to each cycle; ``compute_risk`` is the pure part.

Definitions (owner decisions, 2026-12-11)
  first stop     the stop the trader attached to the FIRST entry ("Use as SL": the log's ``entry_sl`` event, or the entry's recorded
                 ``initial_stop``), else the first stoploss order placed after the first entry fill. Later stops never replace it.
  risk_pts       |first entry average price - first stop|, a stop that is not on the losing side of the entry is no stop
  Plan R:R       (exit price - first entry price) / risk_pts for a long, mirrored for a short: of the quantity-weighted AVERAGE exit,
                 of the BEST exit and of the WORST PROFITABLE exit. ``rr_worst`` is the worst exit of all (negative = a loss in R).
  Realized R     the trade's net P&L / (risk_pts x first entry quantity): extra size and averaging change it, Plan R:R does not.
  breach         the worst loss in R when it is worse than the stop that was set (> 1R + tolerance): slippage, or the stop was moved.
  widening       the stop moved further from the first entry. ``widen_factor`` = widest stop distance / first distance;
                 ``rr_avg_widest`` is the average exit's R:R against that widest stop. Moves toward the entry are "tightened".

A trade with no recorded stop has ``has_stop: false`` and nothing else to measure: it is counted as its own bucket, never guessed.
"""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

BREACH_TOLERANCE = 0.05          # a loss of up to 1.05R is still "the stop" (price steps, slippage)
SMALL_WIN_RR = 0.5               # an average exit below 0.5R is a small win for the risk taken
WIDEN_EPS = 1.0001
MAX_PATH = 50


def _f(value) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def _round(value, places=3):
    return None if value is None else round(float(value), places)


def _same_contract(event: dict, cycle: dict) -> bool:
    from app.services.instrument_identity import strike_number
    if (event.get("symbol") or "") != (cycle.get("symbol") or ""):
        return False
    if (event.get("right") or None) != (cycle.get("right") or None):
        return False
    if (event.get("expiry") or None) != (cycle.get("expiry") or None):
        return False
    a, b = event.get("strike"), cycle.get("strike")
    if a is None and b is None:
        return True
    if a is None or b is None:
        return False
    try:
        return strike_number(a) == strike_number(b)
    except Exception:
        return str(a) == str(b)


def _entry_order_ids(cycle: dict) -> set[str]:
    return {str(r.get("order_id")) for r in cycle.get("executions", []) if r.get("role") == "entry" and r.get("order_id")}


def compute_risk(cycle: dict, events: list[dict]) -> dict:
    """The ``risk`` block of one cycle from the session's stoploss events (any order; filtered here)."""
    sign = 1 if cycle.get("direction") == "LONG" else -1
    stop_side = "SELL" if sign > 0 else "BUY"
    entries = cycle.get("entries") or []
    if not entries:
        return {"has_stop": False, "reason": "no_entry"}
    first = entries[0]
    entry_price = _f(first.get("average_price")) or _f(first.get("first_price"))
    entry_qty = int(first.get("quantity") or 0)
    start = int(cycle.get("entry_time") or 0)
    end = cycle.get("exit_time")
    window_end = int(end) if end is not None else None

    mine = [e for e in events if _same_contract(e, cycle)]
    ordered = sorted(mine, key=lambda e: str(e.get("event_id", "")))

    def in_window(event) -> bool:
        ts = event.get("ts")
        if ts is None:
            return False
        ts = int(ts)
        return ts >= start - 1 and (window_end is None or ts <= window_end + 1)

    entry_ids = _entry_order_ids(cycle)
    first_sl, source, first_ts = None, None, None
    for e in ordered:
        if e.get("kind") == "entry_sl" and str(e.get("order_id")) in entry_ids:
            first_sl, source, first_ts = _f(e.get("price")), "entry_sl", e.get("ts")
            break
    if first_sl is None:
        stop = _f((first.get("analytics") or {}).get("initial_stop"))
        if stop is not None:
            first_sl, source, first_ts = stop, "initial_stop", first.get("timestamp")
    stop_events = [e for e in ordered if e.get("side") == stop_side and e.get("kind") in ("placed", "moved") and in_window(e)]
    if first_sl is None and stop_events:
        e = stop_events[0]
        first_sl, source, first_ts = _f(e.get("price")), "placed", e.get("ts")

    if first_sl is None or entry_price is None:
        return {"has_stop": False, "reason": "no_stop_recorded"}
    risk_pts = sign * (entry_price - first_sl)
    if risk_pts <= 0:
        return {"has_stop": False, "reason": "stop_not_on_loss_side", "first_sl": _round(first_sl, 2)}

    # Stop path: every price a stop was set to while the trade was open, in order. Distance = how far from the first entry (loss side).
    path = [{"ts": first_ts, "price": _round(first_sl, 2), "kind": source}]
    widest, widened_moves, tightened_moves = first_sl, 0, 0
    previous = first_sl
    for e in stop_events:
        price = _f(e.get("price"))
        if price is None:
            continue
        if e.get("kind") == "moved":
            if sign * (previous - price) > 1e-9:
                widened_moves += 1
            elif sign * (price - previous) > 1e-9:
                tightened_moves += 1
        if len(path) < MAX_PATH and price != previous:   # the auto entry-SL and split siblings repeat the same price: not a change
            path.append({"ts": e.get("ts"), "price": _round(price, 2), "kind": e.get("kind")})
        if sign * (entry_price - price) > sign * (entry_price - widest):
            widest = price
        previous = price
    widen_factor = sign * (entry_price - widest) / risk_pts

    exits = [x for x in cycle.get("exits", []) if _f(x.get("price")) and int(x.get("quantity") or 0) > 0]
    rr_avg = rr_best = rr_worst = rr_worst_profit = None
    if exits:
        total_qty = sum(int(x["quantity"]) for x in exits)
        avg_exit = sum(_f(x["price"]) * int(x["quantity"]) for x in exits) / total_qty
        rrs = [sign * (_f(x["price"]) - entry_price) / risk_pts for x in exits]
        rr_avg = sign * (avg_exit - entry_price) / risk_pts
        rr_best, rr_worst = max(rrs), min(rrs)
        winners = [r for r in rrs if r > 0]
        rr_worst_profit = min(winners) if winners else None

    closed = cycle.get("state") == "closed"
    realized_r = None
    if closed and entry_qty > 0:
        realized_r = _f(cycle.get("net_pnl")) / (risk_pts * entry_qty) if _f(cycle.get("net_pnl")) is not None else None
    total_entry_qty = sum(int(e.get("quantity") or 0) for e in entries)
    breach = None
    if rr_worst is not None and rr_worst < -(1 + BREACH_TOLERANCE):
        breach = -rr_worst

    flags = []
    if rr_avg is not None and 0 < rr_avg < SMALL_WIN_RR:
        flags.append("small_win_big_risk")
    if widen_factor > WIDEN_EPS:
        flags.append("widened")
    if len(entries) > 1 and rr_avg is not None and 0 < rr_avg < SMALL_WIN_RR:
        flags.append("averaged_early_exit")
    if breach is not None:
        flags.append("beyond_stop")

    return {
        "has_stop": True,
        "source": source,
        "first_sl": _round(first_sl, 2),
        "first_sl_ts": first_ts,
        "first_entry_price": _round(entry_price, 2),
        "first_entry_qty": entry_qty,
        "risk_pts": _round(risk_pts, 2),
        "rr_avg": _round(rr_avg),
        "rr_best": _round(rr_best),
        "rr_worst_profit": _round(rr_worst_profit),
        "rr_worst": _round(rr_worst),
        "realized_r": _round(realized_r),
        "widest_sl": _round(widest, 2),
        "widen_factor": _round(widen_factor),
        "rr_avg_widest": _round(rr_avg / widen_factor) if rr_avg is not None and widen_factor > 0 else None,
        "moves": widened_moves + tightened_moves,
        "widened_moves": widened_moves,
        "tightened_moves": tightened_moves,
        "size_multiple": _round(total_entry_qty / entry_qty, 2) if entry_qty else None,
        "breach": _round(breach),
        "flags": flags,
        "stop_path": path,
    }


def attach_risk(session: dict, cycles: list[dict]) -> list[dict]:
    """Add ``risk`` to every cycle of an intraday session (one log read). Never raises: on a problem the cycles are left without it."""
    try:
        if not cycles or session.get("trading_style") == "swing":
            return cycles
        from app.services import sl_log_service
        events = sl_log_service.events_for_session(session.get("session_id", ""))
        for cycle in cycles:
            cycle["risk"] = compute_risk(cycle, events)
    except Exception:
        logger.exception("risk attach failed for session %s (ignored)", session.get("session_id"))
    return cycles


# ── Aggregation for the Stats "Risk" view ────────────────────────────────────────────────────────────────────────────────────────

RR_BUCKETS = (("below_0", "Loss", None, 0.0), ("0_0.5", "0 to 0.5R", 0.0, 0.5), ("0.5_1", "0.5 to 1R", 0.5, 1.0),
              ("1_2", "1 to 2R", 1.0, 2.0), ("2_plus", "2R and more", 2.0, None))


def _mean(values):
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def _median(values):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    mid = len(values) // 2
    return values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2


def _outcome(rows):
    pnls = [float(c.get("net_pnl") or 0) for c in rows]
    wins = sum(1 for p in pnls if p > 0.005)
    return {
        "count": len(rows), "wins": wins, "win_pct": 100 * wins / len(rows) if rows else None, "net_pnl": sum(pnls),
        "mean_rr_avg": _mean([c["risk"].get("rr_avg") for c in rows]),
        "mean_realized_r": _mean([c["risk"].get("realized_r") for c in rows]),
    }


def risk_summary(cycles: list[dict]) -> dict:
    """The Stats ``risk`` block over the closed cycles of the current filter. Trades with no recorded stop are counted, never guessed."""
    closed = [c for c in cycles if c.get("state") == "closed"]
    measured = [c for c in closed if (c.get("risk") or {}).get("has_stop")]
    unmeasured = [c for c in closed if c not in measured]
    reasons: dict[str, int] = {}
    for c in unmeasured:
        reason = (c.get("risk") or {}).get("reason") or "not_available"
        reasons[reason] = reasons.get(reason, 0) + 1

    def values(name):
        return [c["risk"].get(name) for c in measured]

    buckets = []
    for key, label, low, high in RR_BUCKETS:
        rows = [c for c in measured if (r := c["risk"].get("rr_avg")) is not None
                and (low is None or r >= low) and (high is None or r < high)]
        buckets.append({"key": key, "label": label, **_outcome(rows)} if rows else {"key": key, "label": label, "count": 0})

    flag_names = ("small_win_big_risk", "widened", "averaged_early_exit", "beyond_stop")
    flags = []
    for name in flag_names:
        rows = [c for c in measured if name in c["risk"].get("flags", [])]
        flags.append({"key": name, **_outcome(rows)} if rows else {"key": name, "count": 0})

    widened = [c for c in measured if "widened" in c["risk"].get("flags", [])]
    steady = [c for c in measured if "widened" not in c["risk"].get("flags", [])]
    beyond = sorted((c for c in measured if c["risk"].get("breach") is not None), key=lambda c: -c["risk"]["breach"])[:20]

    return {
        "closed": len(closed),
        "measured": len(measured),
        "unmeasured": len(unmeasured),
        "unmeasured_reasons": reasons,
        "rr_avg": {"mean": _mean(values("rr_avg")), "median": _median(values("rr_avg"))},
        "rr_best": {"mean": _mean(values("rr_best")), "median": _median(values("rr_best"))},
        "rr_worst_profit": {"mean": _mean(values("rr_worst_profit")), "median": _median(values("rr_worst_profit"))},
        "rr_avg_widest": {"mean": _mean(values("rr_avg_widest")), "median": _median(values("rr_avg_widest"))},
        "realized_r": {"mean": _mean(values("realized_r")), "median": _median(values("realized_r"))},
        "buckets": buckets,
        "flags": flags,
        "widened": {"widened": _outcome(widened) if widened else {"count": 0},
                    "not_widened": _outcome(steady) if steady else {"count": 0}},
        "beyond_stop": [{"cycle_id": c["cycle_id"], "session_id": c.get("session_id"), "date": c.get("date"), "symbol": c.get("symbol"),
                         "breach": c["risk"]["breach"], "net_pnl": c.get("net_pnl")} for c in beyond],
    }
