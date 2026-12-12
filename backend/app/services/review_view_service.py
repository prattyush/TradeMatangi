"""
The Review screen's cards (Phase 28, Sprint 32).

``review_theme_service.search`` says which day cards and trades carry the chosen themes; this turns those cards into the same cards the
Analysis Summary shows (``day_summary_service``: figures, strategies, journey, score, note) and attaches what matched, so the Review
screen can reuse the Summary's day card and deck. A card that no longer has trades (its sessions were deleted) is left out and counted.
Read only. Nothing here changes a session, a trade, an order, a label or a theme.
"""
from __future__ import annotations

MAX_CARDS = 62


def review_days(user_id: str, theme_ids, match: str = "any", start=None, end=None, mode=None, symbol=None, *, max_cards: int = MAX_CARDS) -> dict:
    """``{days, total, truncated, missing}``: the Summary cards of the matching day cards, newest first, each with a ``review`` block
    ``{day_themes, whole_day, auto, details, trades: [{session_id, round_trip_index, themes}]}``. ``total`` counts the matching cards."""
    from app.services import day_summary_service, performance_service, review_theme_service as themes
    found = themes.search(user_id, theme_ids, match, start, end, mode, symbol)
    cards = found["cards"]
    kept = cards[:max_cards]
    if not kept:
        return {"days": [], "total": len(cards), "truncated": False, "missing": 0}
    wanted = {(c["date"], c["mode"], c["symbol"]): c for c in kept}
    criteria = {"start_date": min(c["date"] for c in kept), "end_date": max(c["date"] for c in kept)}
    if mode:
        criteria["session_type"] = mode
    if symbol:
        criteria["symbol"] = symbol
    cycles = performance_service.load_cycles(user_id, **{**criteria, "trading_style": "intraday", "include_shared": False, "include_practice": False})
    cycles = [c for c in cycles if not c.get("shared") and c.get("user_id") == user_id and (c.get("date"), c.get("mode") or "sim", c.get("symbol") or "") in wanted]
    built = day_summary_service.cards_for(user_id, cycles, max_days=len(kept) + 1)["days"]
    order = {key: n for n, key in enumerate(wanted)}
    days = []
    for day in built:
        card = wanted.get((day["date"], day["mode"], day["symbol"]))
        if card is None:  # the summary groups by instrument too: one theme card can come out as two when a symbol was traded as both
            continue
        detail = themes.card_themes(user_id, day["date"], day["mode"], day["symbol"])
        days.append({**day, "review": {"day_themes": card["day_themes"], "whole_day": card["whole_day"], "auto": detail["auto"], "details": detail["details"], "trades": card["trades"]}})
    days.sort(key=lambda d: (order.get((d["date"], d["mode"], d["symbol"]), 0), d["key"]))
    return {"days": days, "total": len(cards), "truncated": len(cards) > len(kept), "missing": len(kept) - len({(d["date"], d["mode"], d["symbol"]) for d in days})}
