"""
Day summary — one card per market date, session type and symbol for the Analysis Summary (Phase 27, S10; per type and symbol from 2026-12-01).

Read only. It reads the same cycles the Stats screen reads (``performance_service.load_cycles``, so the same filters mean the same
thing), keeps the user's own intraday cycles (no swing, no Strategy Practice, nothing shared) and, per market date, session type
(Real, Paper, Stepwise, Replay) and symbol, returns what a card needs without any candle read. A date with a Real NIFTY and a Real
SENSEX session is two cards listed one after the other, and Real and Paper are never added together (the owner, 2026-12-01):

  * ``key`` / ``mode`` / ``symbol`` / ``instrument_type``  which card it is (``date`` is the market date)
  * ``symbols``    the one symbol of the card (with its mode and the session ids, so the client can fetch the trades and charts when a card opens)
  * ``totals``     closed trades, wins and losses, win %, net P&L (rupees and the sum of the trades' % of their capital), fees
  * ``strategies`` the closed trades grouped by their expected strategy: trades, win %, net P&L, P&L % of capital, mean % per trade
  * ``labels``     how many closed trades are labelled, and how many followed the plan (expected equals actual strategy)
  * ``best`` / ``worst``  the trade with the largest win and the largest loss (by P&L %), only when there is a win or a loss
  * ``journeys``   the Day P&L Journey of the card (``day_journey.journeys``)
  * ``scores``     the stored day score of the card (its own symbol and type; no recompute here; empty when none yet)
  * ``note``       the date's note, only when something is written, and only on the first card of the date

Nothing here changes a trade, an order, a label or the broker.
"""
from __future__ import annotations

from collections import defaultdict

from app.services.pattern_names import label_pattern

MAX_DAYS = 62
UNLABELLED = "Unlabelled"
NO_STRATEGY = "No strategy named"
_NOTE_FIELDS = ("went_well", "to_improve", "specific_points", "context")


def _number(value, default=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _strategy(cycle) -> str:
    label = cycle.get("label")
    if not label:
        return UNLABELLED
    return label_pattern(label, "expected") or NO_STRATEGY


def _rank(cycle) -> float:
    """What best and worst are ordered by: the trade's % of its capital (the rupee amount only when it has none)."""
    pct = cycle.get("pnl_pct")
    return float(pct) if pct is not None else _number(cycle.get("net_pnl"))


def _pct_sum(cycles) -> float | None:
    values = [c["pnl_pct"] for c in cycles if c.get("pnl_pct") is not None]
    return sum(values) if values else None


def _trade(cycle) -> dict:
    label = cycle.get("label") or {}
    return {
        "cycle_id": cycle["cycle_id"], "session_id": cycle["session_id"], "mode": cycle.get("mode"), "symbol": cycle.get("symbol"),
        "right": cycle.get("right"), "strike": cycle.get("strike"), "direction": cycle.get("direction"),
        "entry_time": cycle.get("entry_time"), "exit_time": cycle.get("exit_time"),
        "net_pnl": _number(cycle.get("net_pnl")), "pnl_pct": cycle.get("pnl_pct"),
        "strategy": _strategy(cycle) if label else None,
    }


def _stats(cycles) -> dict:
    from app.services.performance_service import outcome_stats
    stats = outcome_stats(cycles)
    return {"trades": stats["count"], "wins": stats["wins"], "losses": stats["losses"], "win_pct": stats["win_pct"],
            "net_pnl": stats["net_pnl"], "pnl_pct": _pct_sum(cycles), "mean_pnl_pct": stats["mean_pnl_pct"], "fees": stats["fees"]}


def _strategies(closed) -> list[dict]:
    groups: dict[str, list[dict]] = defaultdict(list)
    for cycle in closed:
        groups[_strategy(cycle)].append(cycle)
    rows = [{"strategy": name, **_stats(items)} for name, items in groups.items()]
    special = {UNLABELLED: 1, NO_STRATEGY: 0}
    # the named strategies first (largest net P&L first), then the trades without a strategy name, then the unlabelled ones
    return sorted(rows, key=lambda r: (r["strategy"] in special, special.get(r["strategy"], 0), -r["net_pnl"], r["strategy"]))


def _labels(closed) -> dict:
    labelled = [c for c in closed if c.get("label")]
    followed = unfollowed = 0
    for cycle in labelled:
        label = cycle["label"]
        expected, actual = label_pattern(label, "expected"), label_pattern(label, "actual")
        if expected and actual:
            followed += expected == actual
            unfollowed += expected != actual
    return {"closed": len(closed), "labelled": len(labelled), "plan_followed": followed, "plan_not_followed": unfollowed,
            "plan_unknown": len(labelled) - followed - unfollowed}


def _symbols(cycles) -> list[dict]:
    groups: dict[str, list[dict]] = defaultdict(list)
    for cycle in cycles:
        groups[cycle.get("symbol") or ""].append(cycle)
    rows = []
    for symbol, items in groups.items():
        closed = [c for c in items if c.get("state") == "closed"]
        rows.append({"symbol": symbol, "instrument_type": items[0].get("instrument_type"), "trades": len(closed),
                     "net_pnl": sum(_number(c.get("net_pnl")) for c in closed),
                     "modes": sorted({c.get("mode") or "sim" for c in items}), "session_ids": sorted({c["session_id"] for c in items})})
    return sorted(rows, key=lambda r: (-r["trades"], r["symbol"]))


def _journey(row) -> dict:
    """A Day P&L Journey as the chart draws it, without the entry-sizing block (the Stats screen's)."""
    return {key: value for key, value in row.items() if key not in ("sizing", "sizing_ratio")}


MODE_ORDER = {"real": 0, "paper": 1, "stepwise": 2, "sim": 3}


def _scores(stored: list[dict], mode: str, symbol: str, symbols_of_mode: set[str]) -> list[dict]:
    """The stored score of a card: the one for its own symbol and session type, else the score of the whole type of the date when the
    card's symbol is the only one traded in that type (then they are the same score). Empty when there is none yet."""
    own = [r for r in stored if r.get("mode") == mode and r.get("symbol") == symbol]
    whole = [r for r in stored if r.get("mode") == mode and not r.get("symbol")] if len(symbols_of_mode) <= 1 else []
    return [{"mode": r["mode"], "score": r["score"], "limit_source": r.get("limit_source"), "partial": bool(r.get("partial"))} for r in (own or whole)[:1]]


def _note(row) -> dict | None:
    if not row or not any((row.get(field) or "").strip() for field in _NOTE_FIELDS):
        return None
    return {"date": row.get("date"), **{field: row.get(field) or "" for field in _NOTE_FIELDS}, "updated_at": row.get("updated_at")}


def build_days(cycles, scores: dict | None = None, notes: dict | None = None, *, max_days: int = MAX_DAYS) -> dict:
    """The cards for the dates of ``cycles``: newest date first, and within a date Real, Paper, Stepwise, then Replay, each type's symbols one after the other.
    At most ``max_days`` dates are kept (``truncated`` says older ones were left out).

    ``scores`` are the stored day-score rows by date (the whole-type rows, and the one-symbol rows that carry a ``symbol``) and ``notes`` the stored
    notes by date (``None`` is the same as nothing stored); a date's note goes on its first card only.
    """
    from app.services.day_journey import journeys
    by_date: dict[str, list[dict]] = defaultdict(list)
    for cycle in cycles:
        if cycle.get("date"):
            by_date[cycle["date"]].append(cycle)
    dates = sorted(by_date, reverse=True)
    kept = dates[:max_days]
    days = []
    for date in kept:
        stored = (scores or {}).get(date) or []
        cards: dict[tuple, list[dict]] = defaultdict(list)
        for cycle in by_date[date]:
            cards[(cycle.get("mode") or "sim", cycle.get("symbol") or "", cycle.get("instrument_type") or "")].append(cycle)
        symbols_of_mode: dict[str, set[str]] = defaultdict(set)
        for mode, symbol, _ in cards:
            symbols_of_mode[mode].add(symbol)
        first = True
        for (mode, symbol, instrument), items in sorted(cards.items(), key=lambda kv: (MODE_ORDER.get(kv[0][0], 9), -len([c for c in kv[1] if c.get("state") == "closed"]), kv[0][1], kv[0][2])):
            closed = sorted((c for c in items if c.get("state") == "closed"), key=lambda c: (c.get("exit_time") or 0, c["cycle_id"]))
            ranked = sorted(closed, key=lambda c: (_rank(c), c["cycle_id"]))
            best = ranked[-1] if ranked and _number(ranked[-1].get("net_pnl")) > 0 else None
            worst = ranked[0] if ranked and _number(ranked[0].get("net_pnl")) < 0 else None
            days.append({
                "key": f"{date}|{mode}|{symbol}|{instrument}", "date": date, "mode": mode, "symbol": symbol, "instrument_type": instrument or None,
                "symbols": _symbols(items), "open_trades": sum(c.get("state") != "closed" for c in items),
                "totals": _stats(closed), "strategies": _strategies(closed), "labels": _labels(closed),
                "best": _trade(best) if best else None, "worst": _trade(worst) if worst else None,
                "journeys": sorted((_journey(path) for path in journeys(items)), key=lambda p: (p.get("mode") or "", p.get("id") or "")),
                "scores": _scores(stored, mode, symbol, symbols_of_mode[mode]),
                "note": _note((notes or {}).get(date)) if first else None,
            })
            first = False
    return {"days": days, "total_days": len(dates), "truncated": len(dates) > len(kept)}


def day_summary(user_id: str, criteria: dict) -> dict:
    """The Summary for the Stats filters in ``criteria``: own intraday sessions only, Strategy Practice left out."""
    from app.services import performance_service
    cycles = performance_service.load_cycles(user_id, **{**criteria, "trading_style": "intraday", "include_shared": False, "include_practice": False})
    return cards_for(user_id, [c for c in cycles if not c.get("shared") and c.get("user_id") == user_id])


def cards_for(user_id: str, cycles, *, max_days: int = MAX_DAYS) -> dict:
    """The cards of ``cycles`` (the user's own intraday cycles) with the stored scores and notes of their dates; shared by the Summary and the Review screen."""
    from app.services import day_notes_service, day_score_service
    result = build_days(cycles, max_days=max_days)
    if not result["days"]:
        return result
    dates = sorted({day["date"] for day in result["days"]})
    first, last = dates[0], dates[-1]
    scores: dict[str, list[dict]] = defaultdict(list)
    for row in day_score_service.list_scores(user_id, first, last) + day_score_service.list_scores(user_id, first, last, by_symbol=True):
        scores[row["date"]].append(row)
    notes = day_notes_service.notes_between(user_id, first, last)
    # the scores and notes are looked up for the kept range only, so build again with them (the cards are cheap to build)
    return build_days(cycles, scores, notes, max_days=max_days)
