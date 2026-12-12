"""
Automatic Review themes of a day card (Phase 28, Sprint 30).

Four rules look at one day card (a market date, a session type and a symbol) and suggest the system themes of ``review_theme_service``.
They are suggestions: the trader can remove one (it is then suppressed and never comes back) or add one the rules missed. The numbers
live in ``CONFIG`` in one place.

  sys:bad_trade_swing   the day was up at least ``swing_peak_pct`` of capital, then ONE losing trade bigger than that peak took the day's
                        P&L to ``swing_ban_share`` of the BAN limit or worse (+3% to -6% with a 12% limit). The peak and the swing are read
                        from the closed trades in the order they closed, so they need no candles.
  sys:low_win_rate      at least ``low_win_min_trades`` closed round trips and fewer than ``low_win_pct`` percent of them won.
  sys:crossed_ban       the day's lowest total P&L, closed trades plus open positions marked to the cached candles, reached the capital-loss
                        limit the session was created with (the fixed 12% for an older session: the detail says "estimated"). It is worked
                        out from the drawdown because a BAN event is stored only for desktop paper and real sessions.
  sys:crossed_max_win   the day's highest total P&L, marked the same way, reached the Max Win percent of capital the session was created
                        with (today's setting for an older session: "estimated").

A "trade" is a round trip (one contract and direction, as in the Analysis table). Practice runs are never read (the day score leaves them
out too). Nothing here changes a session, a trade, an order or a label.
"""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

CONFIG = {
    "swing_peak_pct": 3.0,        # the day's P&L peak, percent of capital
    "swing_ban_share": 0.5,       # the day must end at or below this share of the BAN limit as a loss
    "low_win_min_trades": 6,
    "low_win_pct": 25.0,
}

BAD_SWING, LOW_WIN, CROSSED_BAN, CROSSED_MAX_WIN = "sys:bad_trade_swing", "sys:low_win_rate", "sys:crossed_ban", "sys:crossed_max_win"

#: Remembers, per process, the inputs a card's themes were last calculated from, so a card is not recalculated on every read of its score.
_SEEN: dict[tuple, str] = {}
_SEEN_LIMIT = 5000


def _pct(amount: float, capital: float) -> float:
    return 100.0 * amount / capital if capital else 0.0


def bad_trade_swing(cycles, capital: float, ban_pct: float) -> dict | None:
    """The first losing trade that matches the swing rule, as ``{peak_pct, loss_pct, after_pct}``, or None."""
    from app.services.day_score_service import closed_in_order
    if not capital or ban_pct <= 0:
        return None
    running, peak = 0.0, 0.0
    for cycle in closed_in_order(cycles):
        pnl = float(cycle["net_pnl"])
        before = peak
        running += pnl
        peak = max(peak, running)
        peak_pct, loss_pct, after_pct = _pct(before, capital), _pct(-pnl, capital), _pct(running, capital)
        if pnl < 0 and peak_pct >= CONFIG["swing_peak_pct"] and loss_pct > peak_pct and after_pct <= -CONFIG["swing_ban_share"] * ban_pct:
            return {"peak_pct": round(peak_pct, 2), "loss_pct": round(loss_pct, 2), "after_pct": round(after_pct, 2)}
    return None


def low_win_rate(cycles) -> dict | None:
    from app.services.day_score_service import closed_in_order
    closed = closed_in_order(cycles)
    if len(closed) < CONFIG["low_win_min_trades"]:
        return None
    wins = sum(1 for c in closed if float(c["net_pnl"]) > 0)
    rate = 100.0 * wins / len(closed)
    return {"trades": len(closed), "wins": wins, "rate": round(rate, 1)} if rate < CONFIG["low_win_pct"] else None


def detect(cycles, *, capital: float, ban_pct: float, ban_source: str, max_win_pct: float, max_win_source: str, load_frame=None) -> dict[str, str]:
    """The system themes found on one day card, as ``{theme_id: why}``. ``cycles`` are the card's cycles (one date, one session type, one symbol)."""
    from app.services.day_score_service import worst_total
    if not any(c.get("state") == "closed" for c in cycles):
        return {}
    found: dict[str, str] = {}
    note = lambda source: " (estimated: the session did not save it)" if source == "estimated" else ""  # noqa: E731
    swing = bad_trade_swing(cycles, capital, ban_pct)
    if swing:
        found[BAD_SWING] = (f"The day peaked at +{swing['peak_pct']}% of capital, then one loss of {swing['loss_pct']}% took it to {swing['after_pct']}% "
                            f"(half the {ban_pct:g}% BAN limit is {CONFIG['swing_ban_share'] * ban_pct:g}%){note(ban_source)}")
    low = low_win_rate(cycles)
    if low:
        found[LOW_WIN] = f"{low['wins']} of {low['trades']} trades won ({low['rate']}%)"
    extremes = worst_total(cycles, load_frame)
    partial = " (candles missing for some contracts: the real extreme may be larger)" if extremes["missing"] else ""
    drawdown_pct = _pct(max(0.0, -extremes["worst"]), capital)
    if capital and ban_pct > 0 and drawdown_pct >= ban_pct:
        found[CROSSED_BAN] = f"The day's P&L reached -{drawdown_pct:.2f}% of capital, the BAN limit is {ban_pct:g}%{note(ban_source)}{partial}"
    peak_pct = _pct(max(0.0, extremes["best"]), capital)
    if capital and max_win_pct > 0 and peak_pct >= max_win_pct:
        found[CROSSED_MAX_WIN] = f"The day's P&L peaked at +{peak_pct:.2f}% of capital, Max Win is {max_win_pct:g}%{note(max_win_source)}{partial}"
    return found


def _current_max_win(user_id: str) -> float | None:
    try:
        from app.services.user_settings_service import get_settings
        return float(get_settings(user_id).get("pnl_max_win_pct", 10.0))
    except Exception:
        return None


def card_inputs(user_id: str, sessions: list[dict], cycles: list[dict]) -> dict:
    """The capital, limits and sources a card's rules need, from its sessions (the lowest limit of the card's sessions, as the day score does)."""
    from app.services.day_score_service import session_limit, session_max_win
    current = _current_max_win(user_id)
    limits = [session_limit(s) for s in sessions]
    wins = [session_max_win(s, current) for s in sessions]
    return {
        "capital": max([float(s.get("session_capital") or 0) for s in sessions] + [float(c.get("starting_capital") or 0) for c in cycles]),
        "ban_pct": min(p for p, _ in limits), "ban_source": "saved" if all(src == "saved" for _, src in limits) else "estimated",
        "max_win_pct": min(p for p, _ in wins), "max_win_source": "saved" if all(src == "saved" for _, src in wins) else "estimated",
    }


def refresh_card(user_id: str, date: str, mode: str, symbol: str, sessions: list[dict], cycles: list[dict], load_frame=None, *, force: bool = False) -> dict:
    """Calculate the system themes of one day card and bring its automatic links in line (``review_theme_service.write_auto``).

    Skipped when the same inputs were already calculated by this process (unless ``force``). Returns ``{found, added, removed}`` or
    ``{"skipped": True}``."""
    from app.services import review_theme_service
    from app.services.day_score_service import _fingerprint
    inputs = card_inputs(user_id, sessions, cycles)
    token = _fingerprint(date, sessions, cycles, mode, symbol) + repr(sorted(inputs.items()))
    key = (user_id, date, mode, symbol)
    if not force and _SEEN.get(key) == token:
        return {"skipped": True}
    found = detect(cycles, load_frame=load_frame, **inputs)
    written = review_theme_service.write_auto(user_id, date, mode, symbol, found)
    if len(_SEEN) >= _SEEN_LIMIT:
        _SEEN.clear()
    _SEEN[key] = token
    return {"found": sorted(found), **written}


def refresh_sessions(user_id: str, date: str, mode: str, by_session: dict[str, list[dict]], sessions: list[dict], load_frame=None, *, force: bool = False) -> list[dict]:
    """Refresh every symbol card among ``sessions`` (all of one date and session type). Never raises: a score must not fail because of a theme."""
    out = []
    try:
        symbols = sorted({str(s.get("symbol") or "").strip() for s in sessions} - {""})
        for symbol in symbols:
            mine = [s for s in sessions if str(s.get("symbol") or "").strip() == symbol]
            cycles = [c for s in mine for c in by_session.get(s["session_id"], [])]
            out.append({"symbol": symbol, **refresh_card(user_id, date, mode, symbol, mine, cycles, load_frame, force=force)})
    except Exception:
        logger.exception("Review themes: could not refresh %s %s", date, mode)
    return out


# ── Backfill (scripts/backfill-review-themes.py) ─────────────────────────────

def plan_cards(user_id: str, start: str, end: str, mode: str | None = None, symbol: str | None = None, load_frame=None) -> list[dict]:
    """What the rules find on every day card of a date range, and what writing it would change, without writing anything.

    One row per card with trades: ``{date, mode, symbol, found, add, remove, kept}`` where ``add`` and ``remove`` are the automatic links
    that would be created and deleted and ``kept`` are the themes the trader decided (manual or suppressed) that are never touched."""
    from app.services import performance_service, review_theme_service
    from app.services.day_score_service import _day_sessions, clean_date, clean_mode, clean_symbol, session_day_modes
    first, last = clean_date(start), clean_date(end)
    wanted_symbol = clean_symbol(symbol)
    rows = []
    for day, kind in session_day_modes(user_id, first, last, clean_mode(mode) if mode else None):
        sessions = _day_sessions(user_id, day, kind, wanted_symbol)
        by_session = {s["session_id"]: performance_service.load_session_cycles(s) for s in sessions}
        for name in sorted({str(s.get("symbol") or "").strip() for s in sessions} - {""}):
            mine = [s for s in sessions if str(s.get("symbol") or "").strip() == name]
            cycles = [c for s in mine for c in by_session[s["session_id"]]]
            found = detect(cycles, load_frame=load_frame, **card_inputs(user_id, mine, cycles))
            have = review_theme_service.card_themes(user_id, day, kind, name)
            current_auto = {t for t in have["auto"]}
            decided = {t for t in review_theme_service.SYSTEM_IDS if t in have["suppressed"] or (t in have["day"] and t not in have["auto"])}
            rows.append({"date": day, "mode": kind, "symbol": name, "found": sorted(found), "details": found,
                         "add": sorted(t for t in found if t not in current_auto and t not in decided),
                         "remove": sorted(current_auto - set(found)), "kept": sorted(decided)})
    return rows
