"""
GuardRail service: three in-session trading risk controls.

BLOCK    — manual, blocks trading for n bars from the trigger bar.
COOLDOWN — auto, watches for p consecutive loss trades then blocks n bars.
BAN      — auto, permanently stops trading when capital loss > x% or loss
            trade % > y%. No override — fires once and sticks for the session.

All runtime state lives on SimulationSession (in-memory). Settings are
snapshotted from UserSettings at create_session() time via initialize_guardrails().
"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone
from typing import TYPE_CHECKING

from app.models.schemas import TradeSide

if TYPE_CHECKING:
    from app.services.simulation import SimulationSession

logger = logging.getLogger(__name__)


# ── Helpers ───────────────────────────────────────────────────────────────────

def _current_bar_slot(session: "SimulationSession") -> int:
    """Return the Unix timestamp of the bar boundary the session is currently in."""
    try:
        ts = int(session.current_time) if session.current_time else 0
    except (TypeError, ValueError):
        ts = 0
    interval = session.strategy_interval_secs or 180
    return (ts // interval) * interval


def _emit_guardrail_event(session: "SimulationSession", guardrail_type: str, reason: str, until_bar: int = 0) -> None:
    """Push a guardrail_activated SSE event onto the session queue."""
    session.guardrail_last_type = guardrail_type
    session.guardrail_last_reason = reason
    if getattr(session, "desktop_origin", None) == "desktop_paper" or (getattr(session, "session_type", None) == "real" and getattr(session, "trading_style", "intraday") != "swing"):
        from app.services.simulation import _upsert_session_to_db
        _upsert_session_to_db(session, strict=True)
    event = {
        "type": "guardrail_activated",
        "guardrail_type": guardrail_type,
        "reason": reason,
        "until_bar": until_bar,
    }
    try:
        session.queue.put_nowait(json.dumps(event))
    except Exception:
        pass  # QueueFull or session already stopped — non-critical


# ── Initialisation ────────────────────────────────────────────────────────────

def guardrail_limit_snapshot(user_id: str) -> dict | None:
    """The limits as they are when a session is created: ``{"ban_capital_pct", "ban_enabled", "max_win_pct"}`` (the capital-loss limit and the Max Win
    percent the Review themes judge a day against), or None when the settings
    cannot be read (the day score then uses its fixed fallback). Saved once on the Sessions row so a later change of the setting does not
    move the limit a past day is scored against. Never raises: creating a session must not depend on it."""
    try:
        from app.services.user_settings_service import get_settings
        settings = get_settings(user_id)
        return {"ban_capital_pct": float(settings.get("guardrail_ban_capital_pct", 10.0)), "ban_enabled": bool(settings.get("guardrail_ban_enabled", False)),
                "max_win_pct": float(settings.get("pnl_max_win_pct", 10.0))}
    except Exception:
        logger.warning("Could not read the guardrail limit to save with the session")
        return None


def initialize_guardrails(session: "SimulationSession", user_id: str) -> None:
    """Snapshot guardrail settings from UserSettings onto the session at creation time."""
    try:
        from app.services.user_settings_service import get_settings
        settings = get_settings(user_id)
    except Exception:
        logger.warning("Could not load user settings for guardrails; using defaults")
        settings = {}

    session.guardrail_block_bars = int(settings.get("guardrail_block_bars", 3))
    session.guardrail_cooldown_block_bars = int(settings.get("guardrail_cooldown_block_bars", 3))
    session.guardrail_cooldown_losses = int(settings.get("guardrail_cooldown_losses", 3))
    session.guardrail_ban_capital_pct = float(settings.get("guardrail_ban_capital_pct", 10.0))
    session.guardrail_ban_loss_trade_pct = float(settings.get("guardrail_ban_loss_trade_pct", 60.0))
    session.guardrail_ban_min_trades = int(settings.get("guardrail_ban_min_trades", 5))
    session.guardrail_ban_enabled = bool(settings.get("guardrail_ban_enabled", False))
    session.guardrail_ban_halfway_alert_enabled = bool(settings.get("guardrail_ban_halfway_alert_enabled", False))
    session.high_tier_pnl_threshold_pct = float(settings.get("high_tier_pnl_threshold_pct", 0.0))
    session.guardrail_cooldown_enabled = bool(settings.get("guardrail_cooldown_enabled", False))
    session.guardrail_maxsize_enabled = bool(settings.get("guardrail_maxsize_enabled", False))
    session.guardrail_maxsize_alert_enabled = bool(settings.get("guardrail_maxsize_alert_enabled", False))
    session.guardrail_maxsize_mode = str(settings.get("guardrail_maxsize_mode", "percentage"))
    session.guardrail_maxsize_pct = float(settings.get("guardrail_maxsize_pct", 20.0))
    session.guardrail_maxsize_value = float(settings.get("guardrail_maxsize_value", 0.0))
    session.guardrail_maxentry_enabled = bool(settings.get("guardrail_maxentry_enabled", False))
    session.guardrail_maxentry_mode = str(settings.get("guardrail_maxentry_mode", "percentage"))
    session.guardrail_maxentry_pct = float(settings.get("guardrail_maxentry_pct", 12.0))
    session.guardrail_maxentry_value = float(settings.get("guardrail_maxentry_value", 0.0))
    session.guardrail_mingap_enabled = bool(settings.get("guardrail_mingap_enabled", False))
    session.guardrail_mingap_minutes = int(settings.get("guardrail_mingap_minutes", 5))
    session.guardrail_timing_enabled = bool(settings.get("guardrail_timing_enabled", False))
    session.guardrail_timing_interval_min = int(settings.get("guardrail_timing_interval_min", 3))
    session.guardrail_timing_window_secs = _clean_window_secs(settings.get("guardrail_timing_window_secs", TIMING_WINDOW_SECS))
    session.guardrail_timing_exit_edits_enabled = bool(settings.get("guardrail_timing_exit_edits_enabled", False))
    session.guardrail_averaging_enabled = bool(settings.get("guardrail_averaging_enabled", False))
    mode = settings.get("guardrail_averaging_mode", "block")
    session.guardrail_averaging_mode = mode if mode in AVERAGING_MODES else "block"
    seed_chart_averaging(session)
    session.guardrail_block_until_bar = 0
    session.guardrail_ban_active = False
    session.guardrail_consecutive_losses = 0
    session.guardrail_cooldown_trips_seen = 0


# ── Check (called on every buy/sell attempt) ──────────────────────────────────

def check_guardrails(session: "SimulationSession") -> tuple[bool, str]:
    """
    Return (blocked, reason). Called from trading.py buy() and sell() before
    any order logic. Returns True if the user must not trade right now.
    """
    if session.guardrail_ban_active:
        return True, "BAN: trading suspended for this session due to risk limit breach"

    if session.guardrail_block_until_bar > 0:
        current_slot = _current_bar_slot(session)
        if current_slot <= session.guardrail_block_until_bar:
            n = session.guardrail_block_bars
            expiry_time = datetime.fromtimestamp(session.guardrail_block_until_bar, tz=timezone.utc).strftime("%H:%M")
            return True, f"BLOCK: trading paused for {n} bars — resumes after {expiry_time}"

    return False, ""


# ── Manual BLOCK trigger ──────────────────────────────────────────────────────

def trigger_block(session: "SimulationSession") -> tuple[str, int]:
    """
    Manually trigger the BLOCK guardrail. Blocks the current bar + n more bars.
    Returns (reason, until_bar).
    """
    interval = session.strategy_interval_secs or 180
    current_slot = _current_bar_slot(session)
    n = session.guardrail_block_bars
    # Block current bar + n more: until_bar is the last blocked bar's start timestamp
    until_bar = current_slot + n * interval
    session.guardrail_block_until_bar = until_bar
    reason = f"BLOCK: trading paused for {n} bars"
    _emit_guardrail_event(session, "BLOCK", reason, until_bar)
    logger.info("BLOCK guardrail triggered on session %s until bar %s", session.session_id, until_bar)
    return reason, until_bar


# ── Post-trade hook ──────────────────────────────────────────────────────────

def on_trade_record(session_id: str) -> None:
    """
    Called from trading.record_trade() after every fill.
    Updates consecutive loss count for COOLDOWN and checks BAN conditions.
    """
    try:
        from app.services.simulation import get_session
        session = get_session(session_id)
        if session is None:
            return

        if session.guardrail_cooldown_enabled and not session.guardrail_ban_active:
            _check_cooldown(session)

        if session.guardrail_ban_enabled and not session.guardrail_ban_active:
            _check_ban(session)
    except Exception:
        logger.exception("Error in on_trade_record for session %s", session_id)


def _check_cooldown(session: "SimulationSession") -> None:
    """Update consecutive loss count; trigger a bar-block if threshold is reached."""
    from app.services.trading import get_trades
    trades = get_trades(session.session_id)
    if not trades:
        return

    # Compute all completed round-trips, then skip those already consumed
    # by a previous cooldown trigger so old losses don't re-trigger the block.
    all_trips = _compute_round_trips(trades)
    seen = session.guardrail_cooldown_trips_seen
    new_trips = all_trips[seen:]  # only round-trips completed since last cooldown

    # Count consecutive losses from the most recent new round-trips
    losses = 0
    for pnl in reversed(new_trips):
        if pnl < 0:
            losses += 1
        else:
            break

    session.guardrail_consecutive_losses = losses
    p = session.guardrail_cooldown_losses
    if losses >= p:
        interval = session.strategy_interval_secs or 180
        current_slot = _current_bar_slot(session)
        n = session.guardrail_cooldown_block_bars
        until_bar = current_slot + n * interval
        session.guardrail_block_until_bar = until_bar
        session.guardrail_consecutive_losses = 0
        session.guardrail_cooldown_trips_seen = len(all_trips)  # mark these trips as consumed
        expiry_time = datetime.fromtimestamp(until_bar, tz=timezone.utc).strftime("%H:%M")
        reason = f"COOLDOWN: {p} consecutive losses — trading paused for {n} bars (resumes after {expiry_time})"
        _emit_guardrail_event(session, "COOLDOWN", reason, until_bar)
        logger.info("COOLDOWN triggered on session %s until bar %s (trips_seen=%d)",
                    session.session_id, until_bar, len(all_trips))


def refresh_real_ban(session: "SimulationSession") -> None:
    """Reevaluate Real Day bans without resetting cooldowns or manual blocks."""
    from app.services.trading import get_trades
    if session.session_type != "real" or getattr(session, "trading_style", "intraday") == "swing":
        return
    if session.guardrail_ban_enabled:
        banned, reason = _compute_ban_check(session)
        # Capital-loss evaluation needs a flat book and a valid denominator.
        if not banned and session.guardrail_ban_active and (
            session.session_capital <= 0 or _has_open_positions(get_trades(session.session_id))
        ):
            return
    else:
        banned, reason = False, ""
    session.guardrail_ban_active = banned
    if banned:
        session.guardrail_last_type = "BAN"
        session.guardrail_last_reason = reason
    elif getattr(session, "guardrail_last_type", "") == "BAN":
        session.guardrail_last_type = ""
        session.guardrail_last_reason = ""


def _check_ban(session: "SimulationSession") -> None:
    """Evaluate BAN conditions; permanently suspend trading if triggered."""
    banned, reason = _compute_ban_check(session)
    if banned:
        session.guardrail_ban_active = True
        _emit_guardrail_event(session, "BAN", reason, 0)
        logger.info("BAN guardrail triggered on session %s: %s", session.session_id, reason)


# ── Internal calculations ──────────────────────────────────────────────────────

def _has_open_positions(trades: list) -> bool:
    """Check whether any exact contract still has a non-zero net quantity."""
    from collections import defaultdict

    groups: dict = defaultdict(int)
    for t in trades:
        key = (t.right, t.strike, t.expiry)
        if t.side == TradeSide.BUY:
            groups[key] += t.quantity
        else:
            groups[key] -= t.quantity

    return any(qty != 0 for qty in groups.values())


def _compute_ban_check(session: "SimulationSession") -> tuple[bool, str]:
    """Return (should_ban, reason) based on capital loss % and loss-trade %."""
    from app.services.trading import get_trades
    trades = get_trades(session.session_id)
    if not trades:
        return False, ""

    capital = session.session_capital
    if capital <= 0:
        return False, ""

    # Capital loss check — only evaluated when all positions are fully closed.
    # Open positions would incorrectly appear as losses since there's no
    # corresponding SELL to offset the BUY cost.
    if not _has_open_positions(trades):
        round_trips = _compute_round_trips(trades)
        total_commission = sum(t.commission for t in trades)
        realized_pnl = sum(round_trips) - total_commission

        if realized_pnl < 0:
            loss_pct = abs(realized_pnl) / capital * 100
            if loss_pct > session.guardrail_ban_capital_pct:
                return True, (
                    f"BAN: capital loss {loss_pct:.1f}% exceeds limit of "
                    f"{session.guardrail_ban_capital_pct:.1f}%"
                )

    # Loss-trade % based on completed round-trips — only evaluated once enough trades are done
    round_trips = _compute_round_trips(trades)
    min_trades = getattr(session, "guardrail_ban_min_trades", 5)
    if round_trips and len(round_trips) >= min_trades:
        loss_trades = sum(1 for pnl in round_trips if pnl < 0)
        loss_trade_pct = loss_trades / len(round_trips) * 100
        if loss_trade_pct > session.guardrail_ban_loss_trade_pct:
            return True, (
                f"BAN: {loss_trade_pct:.0f}% of trades in loss exceeds limit of "
                f"{session.guardrail_ban_loss_trade_pct:.0f}%"
            )

    return False, ""


def _count_consecutive_losses(session_id: str) -> int:
    """
    Count trailing consecutive loss round-trips across all rights (CE, PE, equity).
    A round-trip is a FIFO-matched BUY+SELL (or SELL+BUY for short) that fully closes.
    Partial open positions are ignored. Returns 0 if no completed round-trips.
    """
    from app.services.trading import get_trades
    trades = get_trades(session_id)
    if not trades:
        return 0

    round_trips = _compute_round_trips(trades)
    if not round_trips:
        return 0

    count = 0
    for pnl in reversed(round_trips):
        if pnl < 0:
            count += 1
        else:
            break
    return count


def _compute_round_trips(trades: list) -> list[float]:
    """
    Compute realized P&L for each completed round-trip across all exact
    contracts, ordered by close timestamp.

    Uses FIFO matching per (right, strike, expiry) group — not just `right` —
    so trades on different strikes/expiries of the same right (e.g. an ATM
    roll) are never netted against each other. When net qty returns to 0 for
    a given contract, a round-trip P&L is recorded. Multiple closes within
    one contract are each individual entries in the result list.
    """
    from collections import defaultdict, deque

    # Group by exact contract: (right, strike, expiry); None = equity
    groups: dict = defaultdict(list)
    for t in sorted(trades, key=lambda x: x.timestamp):
        groups[(t.right, t.strike, t.expiry)].append(t)

    # Each entry: (close_timestamp, pnl)
    completed: list[tuple[int, float]] = []

    for contract, contract_trades in groups.items():
        buy_queue: deque = deque()   # (price, qty)
        sell_queue: deque = deque()  # (price, qty) for short entries

        net_qty = 0
        for t in contract_trades:
            qty = t.quantity
            price = t.price

            if t.side == TradeSide.BUY:
                net_qty += qty
                buy_queue.append([price, qty])
            else:
                net_qty -= qty
                sell_queue.append([price, qty])

            # When net_qty reaches 0, a full round-trip has closed — compute P&L
            if net_qty == 0 and (buy_queue or sell_queue):
                pnl = _fifo_pnl(buy_queue, sell_queue)
                completed.append((t.timestamp, pnl))
                buy_queue.clear()
                sell_queue.clear()

    # Sort by close timestamp for temporal order (matters for consecutive count)
    completed.sort(key=lambda x: x[0])
    return [pnl for _, pnl in completed]


def _fifo_pnl(buy_queue: "deque", sell_queue: "deque") -> float:
    """
    Given matched buy and sell queues for one round-trip, return realized P&L.
    Works for both LONG (BUY then SELL) and SHORT (SELL then BUY) round-trips.
    """
    total_buy = sum(p * q for p, q in buy_queue)
    total_sell = sum(p * q for p, q in sell_queue)
    # LONG: profit = sell proceeds - buy cost
    # SHORT: profit = sell proceeds - buy cost (same formula, buy_cost > sell_proceeds when loss)
    return total_sell - total_buy


# ── MaxSize Guardrail ────────────────────────────────────────────────────────

def _capital_margin_rate(session, right: str | None) -> float:
    from app.config import EQUITY_MIS_MARGIN_RATE
    from app.services.trading import _uses_equity_intraday_margin
    return EQUITY_MIS_MARGIN_RATE if _uses_equity_intraday_margin(session, right) else 1.0


def _get_capital_in_use(session: "SimulationSession") -> float:
    """Opening margin for equity plus full premium for option positions."""
    from app.services.trading import get_position, get_trades

    if session.instrument_type == "options":
        defaults = [session.right] if session.right else ["CE", "PE"]
    else:
        defaults = [None]
    trades = get_trades(session.session_id)
    contracts = {(trade.right, trade.strike, trade.expiry) if trade.right else (None, None, None)
                 for trade in trades if trade.symbol == session.symbol}
    # Keep empty/default panes in the lookup, but do not aggregate a right again
    # when individual contracts for that right are already represented.
    contracts.update((right, None, None) for right in defaults if not any(key[0] == right for key in contracts))
    total = 0.0
    for right, strike, expiry in contracts:
        kwargs = {"strike": strike, "expiry": expiry} if strike is not None or expiry is not None else {}
        pos = get_position(session.session_id, symbol=session.symbol, right=right, **kwargs)
        if pos.side != "FLAT" and pos.quantity > 0:
            total += pos.avg_entry_price * pos.quantity * _capital_margin_rate(session, right)
    return total


def _simulate_post_trade_capital(
    session: "SimulationSession", price: float, quantity: int, side: str,
    right: str | None = None, strike: int | float | None = None, expiry: str | None = None,
) -> float:
    """Estimate margin/premium usage, closing only the targeted position first."""
    from app.services.trading import get_position

    if right is None and session.instrument_type == "options":
        right = session.right or "CE"
    kwargs = {"strike": strike, "expiry": expiry} if strike is not None or expiry is not None else {}
    position = get_position(session.session_id, symbol=session.symbol, right=right, **kwargs)
    current_capital = _get_capital_in_use(session)
    margin_rate = _capital_margin_rate(session, right)
    closes_position = (side == "BUY" and position.side == "SHORT") or (side == "SELL" and position.side == "LONG")
    if closes_position:
        closed_qty = min(quantity, position.quantity)
        released = position.avg_entry_price * closed_qty * margin_rate
        opening = max(0, quantity - position.quantity) * price * margin_rate
        return max(0.0, current_capital - released + opening)
    return current_capital + price * quantity * margin_rate


def _opening_quantity(
    session: "SimulationSession", side: str, quantity: int,
    right: str | None = None, strike: int | float | None = None, expiry: str | None = None,
) -> int:
    """
    The part of an order that opens or adds exposure: all of it for a new
    position or an add, none for a pure exit, and only the excess for a reversal.
    """
    from app.services.trading import get_position
    target_right = right
    if target_right is None and session.instrument_type == "options":
        target_right = session.right or "CE"
    kwargs = {"strike": strike, "expiry": expiry} if strike is not None or expiry is not None else {}
    position = get_position(session.session_id, symbol=session.symbol, right=target_right, **kwargs)
    closes_position = (side == "BUY" and position.side == "SHORT") or (side == "SELL" and position.side == "LONG")
    if not closes_position:
        return quantity
    return max(0, quantity - position.quantity)


def check_maxsize(
    session: "SimulationSession", price: float, quantity: int, side: str,
    right: str | None = None, strike: int | float | None = None, expiry: str | None = None,
) -> tuple[bool, str]:
    """
    Check whether executing this trade would exceed the MaxSize limit.
    Returns (blocked, reason).
    """
    if not session.guardrail_maxsize_enabled:
        return False, ""

    # Exits must remain possible after lowering the configured limit. Reversals
    # open a new position and must still satisfy it, even if exposure decreases.
    if _opening_quantity(session, side, quantity, right, strike, expiry) <= 0:
        return False, ""
    post_capital = _simulate_post_trade_capital(session, price, quantity, side, right, strike, expiry)

    if session.guardrail_maxsize_mode == "percentage":
        limit = (session.guardrail_maxsize_pct / 100.0) * session.session_capital
    else:
        limit = session.guardrail_maxsize_value

    if post_capital > limit:
        return True, (
            f"MAXSIZE: trade would bring capital-in-use to ₹{post_capital:,.2f} "
            f"exceeding limit of ₹{limit:,.2f}"
        )
    return False, ""


# ── Max per entry (reduces an entry to a cap instead of rejecting it) ─────────

def cap_entry_quantity(
    session: "SimulationSession", price: float, quantity: int, side: str,
    right: str | None = None, strike: int | float | None = None, expiry: str | None = None,
    lot_size: int = 1,
) -> tuple[int, int | None]:
    """
    Reduce an entry so the capital it uses stays within the per-entry cap.

    Returns (quantity, requested). `requested` is the original quantity when it
    was reduced and None otherwise. Exits are never reduced; a reversal only has
    its opening part capped. Raises ValueError when even one lot costs more than
    the cap (the caller turns it into a 403).
    """
    if getattr(session, "guardrail_maxentry_enabled", False) is not True or price <= 0 or quantity <= 0:
        return quantity, None
    opening = _opening_quantity(session, side, quantity, right, strike, expiry)
    if opening <= 0:
        return quantity, None

    if session.guardrail_maxentry_mode == "percentage":
        limit = (session.guardrail_maxentry_pct / 100.0) * session.session_capital
    else:
        limit = session.guardrail_maxentry_value
    margin_rate = _capital_margin_rate(session, right)
    lot = max(1, lot_size)
    lots_allowed = int(limit // (price * margin_rate * lot)) if limit > 0 else 0
    if lots_allowed < 1:
        raise ValueError(
            f"MAXSIZE: one lot costs ₹{price * margin_rate * lot:,.2f}, "
            f"above the per-entry cap of ₹{limit:,.2f}"
        )
    allowed_opening = lots_allowed * lot
    if opening <= allowed_opening:
        return quantity, None
    reduced = quantity - (opening - allowed_opening)
    logger.info(
        "MAXENTRY reduced entry on session %s from %s to %s (cap ₹%.2f)",
        session.session_id, quantity, reduced, limit,
    )
    return reduced, quantity


# ── Minimum gap between entries ───────────────────────────────────────────────

def _last_entry_fill_time(session_id: str) -> int | None:
    """Timestamp of the latest fill that opened, added to or flipped a position, or None when the gap does not apply.

    The gap is about trading again too soon while a position is still on, so it **resets when the whole book is flat**:
    once every contract (CE and PE, every strike and expiry) is closed, the next entry is allowed at once. With a CE and a
    PE open, both must be closed before the timer resets; closing one of them does not.
    """
    from app.services.trading import get_trades
    net: dict[tuple, int] = {}
    last: int | None = None
    for trade in get_trades(session_id):
        key = (trade.right, trade.strike, trade.expiry)
        signed = trade.quantity if trade.side == TradeSide.BUY else -trade.quantity
        before = net.get(key, 0)
        after = before + signed
        net[key] = after
        if abs(after) > abs(before) or (before != 0 and (before > 0) != (after > 0) and after != 0):
            last = trade.timestamp if last is None else max(last, trade.timestamp)
        if not any(net.values()):
            last = None  # everything is closed: the gap starts over with the next entry
    return last


def check_min_gap(
    session: "SimulationSession", side: str, quantity: int,
    right: str | None = None, strike: int | float | None = None, expiry: str | None = None,
) -> tuple[bool, str]:
    """
    Refuse a new entry placed sooner than the configured minutes after the
    previous entry was filled. Exits are never refused. Uses the session clock,
    so replay and stepwise sessions follow simulated time.
    Returns (blocked, reason).
    """
    if getattr(session, "guardrail_mingap_enabled", False) is not True:
        return False, ""
    if _opening_quantity(session, side, quantity, right, strike, expiry) <= 0:
        return False, ""
    last = _last_entry_fill_time(session.session_id)
    if last is None or not session.current_time:
        return False, ""
    gap_secs = max(1, int(session.guardrail_mingap_minutes)) * 60
    elapsed = int(session.current_time) - int(last)
    if 0 <= elapsed < gap_secs:
        wait_min = -(-(gap_secs - elapsed) // 60)  # round up to whole minutes
        filled_at = datetime.fromtimestamp(int(last), tz=timezone.utc).strftime("%H:%M")
        return True, (
            f"MINGAP: next entry allowed in {wait_min} min "
            f"(previous entry filled at {filled_at}, minimum gap {int(session.guardrail_mingap_minutes)} min)"
        )
    return False, ""


# ── Order timing (manual actions only N s before to N s after a bar close; N is a setting, 10 to 30 s) ──

TIMING_WINDOW_SECS = 10   # the default
TIMING_WINDOW_MIN, TIMING_WINDOW_MAX = 10, 30


def _clean_window_secs(value) -> int:
    """A usable window: a whole number of seconds kept inside 10 to 30 (anything unreadable falls back to 10)."""
    try:
        secs = int(value)
    except (TypeError, ValueError):
        return TIMING_WINDOW_SECS
    return max(TIMING_WINDOW_MIN, min(TIMING_WINDOW_MAX, secs))


def timing_window_secs(session: "SimulationSession") -> int:
    """Seconds either side of a bar close that manual orders are allowed (the session's snapshot of the setting)."""
    value = getattr(session, "guardrail_timing_window_secs", TIMING_WINDOW_SECS)
    return _clean_window_secs(value) if isinstance(value, int) and not isinstance(value, bool) else TIMING_WINDOW_SECS


def _timing_clock(session: "SimulationSession") -> int | None:
    """The clock the window is measured on: wall-clock IST-as-UTC for paper and real, the session clock for replay."""
    if getattr(session, "session_type", "sim") in ("paper", "real"):
        return int(time.time()) + 19800
    try:
        return int(session.current_time) if session.current_time else None
    except (TypeError, ValueError):
        return None


def timing_window_status(session: "SimulationSession", now_ts: int | None = None) -> tuple[bool, int]:
    """(allowed_now, seconds_until_the_window_opens) for the session's timing interval. Stepwise sessions are allowed while parked at a
    bar end: they have no running clock, the pause is the bar close. 0 seconds means the window is open now."""
    if getattr(session, "stepwise", False) is True:
        step_event = getattr(session, "step_event", None)
        if step_event is not None and not step_event.is_set():
            return True, 0
    ts = now_ts if now_ts is not None else _timing_clock(session)
    if ts is None:
        return True, 0  # no clock yet (session not started): never block on a missing clock
    interval = max(1, int(session.guardrail_timing_interval_min)) * 60
    window = timing_window_secs(session)
    r = ts % interval
    if r >= interval - window or r < window:
        return True, 0
    return False, (interval - window) - r


def check_order_timing(session: "SimulationSession", now_ts: int | None = None) -> tuple[bool, str]:
    """Refuse a manual order, modification or strategy change outside the window around a bar close (10 s either side by default). Placed targets, stoplosses and
    strategy exits never come through here, and neither do cancels, Flatten / Exit All or AIHelper requests (``X-Order-Source``).
    Returns (blocked, reason)."""
    if getattr(session, "guardrail_timing_enabled", False) is not True:
        return False, ""
    from app.order_source import current_order_source
    if current_order_source.get() == "aihelper":
        return False, ""
    allowed, wait = timing_window_status(session, now_ts)
    if allowed:
        return False, ""
    minutes = int(session.guardrail_timing_interval_min)
    window = timing_window_secs(session)
    return True, (
        f"TIMING: orders only {window}s before to {window}s after a {minutes}-min bar close "
        f"(opens in {wait}s)"
    )


def is_exit_modification(session: "SimulationSession", order) -> bool:
    """True when `order` is a pending LIMIT, TARGET or STOPLOSS order that closes the contract's current position (not an entry, not a
    reversal). Used by the Order timing "allow exit edits" setting: only a price or quantity edit of such an order may bypass the window."""
    from app.models.schemas import OrderStatus, OrderType
    if order is None or getattr(order, "status", None) != OrderStatus.PENDING:
        return False
    if getattr(order, "order_type", None) not in (OrderType.LIMIT, OrderType.TARGET, OrderType.STOPLOSS):
        return False
    from app.services.simulation import _is_position_exit
    return bool(_is_position_exit(session, order))


# The strategies that only manage a held position (each refuses to start on a flat book); AutoStop is an entry strategy.
EXIT_STRATEGY_TYPES = frozenset({"BreakEven", "AggressiveStoploss", "TargetProfit", "LockProfit", "RiskFreeTarget",
                                 "UnderlyingTargetProfit", "UnderlyingStoploss"})


def is_exit_strategy_type(strategy_type) -> bool:
    return str(getattr(strategy_type, "value", strategy_type)) in EXIT_STRATEGY_TYPES


def is_exit_strategy(session_id: str, strategy_id: str) -> bool:
    """True when the running strategy is an exit strategy (its price, size or target value may be changed with "Allow exit edits")."""
    from app.services import strategy_service
    found = next((s for s in strategy_service.list_running(session_id) if s.strategy_id == strategy_id), None)
    return found is not None and is_exit_strategy_type(found.strategy_type)


def is_exit_order_request(session: "SimulationSession", req) -> bool:
    """True when a new order request only reduces the held position of its exact contract: it sells a long or buys back a short, with
    an explicit quantity no larger than the position, and no entry sizing or entry stoploss. Never a reversal or an add."""
    from app.models.schemas import OrderType
    if getattr(req, "quantity", None) is None or req.quantity < 1:
        return False
    if any(getattr(req, name, None) is not None for name in ("funds_ratio_pct", "risk_pct", "risk_ratio_pct", "target_profit_pct", "sizing_target_price", "entry_sl_price")):
        return False
    if req.order_type not in (OrderType.LIMIT, OrderType.TARGET, OrderType.STOPLOSS):
        return False
    right = (req.right or getattr(session, "right", None)) if (getattr(session, "instrument_type", "equity") == "options" or req.right) else None
    strike = expiry = None
    if right:
        strike = req.strike if req.strike is not None else (session.strike_ce if right == "CE" else session.strike_pe)
        expiry = req.expiry if req.expiry is not None else session.expiry
    from app.services.trading import get_position
    position = get_position(session.session_id, session.symbol, right=right, strike=strike, expiry=expiry)
    if position.quantity <= 0 or req.quantity > position.quantity:
        return False
    return (position.side == "LONG" and req.side.value == "SELL") or (position.side == "SHORT" and req.side.value == "BUY")


def enforce_order_timing(session: "SimulationSession", *, skip_timing: bool = False, exit_edit: bool = False) -> None:
    """Route-level gate for the manual-action guardrails (Order timing, then the Block Rectangle): raises the 403 the UI shows as
    'Trading Paused'. Call it from manual routes only; both guardrails share the same exemptions.

    `skip_timing` is for arming an AutoStop: it only ever fires at a bar boundary, which is inside the Order timing window by
    construction, so arming it at any time is allowed. The Block Rectangle still applies to it.

    `exit_edit` is for any exit-only action (edit, convert, combine, split or place a reduce-only exit order, add or shift an exit
    strategy; the caller has checked it is one). With the setting `guardrail_timing_exit_edits_enabled` on, that action skips the
    Order timing window only: entries wait for the window, exits do not. The Block Rectangle still applies."""
    if exit_edit and getattr(session, "guardrail_timing_exit_edits_enabled", False) is True:
        skip_timing = True
    blocked, reason = (False, "") if skip_timing else check_order_timing(session)
    if not blocked:
        blocked, reason = check_block_rect(session)
    if blocked:
        from fastapi import HTTPException
        raise HTTPException(status_code=403, detail=f"GUARDRAIL:{reason}")


# ── In-session toggles (Phase 28 Sprint 2) ────────────────────────────────────

# Every guardrail whose on / off state is reported to the screens, and the DYNAMIC ones that may be switched during a session. Only
# Order timing is dynamic (owner, 2026-12-03): Cooldown, Ban, Max size, Max per entry and Min gap are set in Settings and stay as they
# were when the session started, so they cannot be talked out mid-session. The toggle sets the session's own flag, so every check keeps
# reading `guardrail_<name>_enabled`; the saved user settings are never changed and the next session starts from them.
FLAG_NAMES = ("cooldown", "ban", "maxsize", "maxentry", "mingap", "timing")
DYNAMIC = ("timing",)
TOGGLEABLE = DYNAMIC


def guardrail_flags(session: "SimulationSession") -> dict[str, bool]:
    """Live on / off state of every guardrail (the dropdown shows the non-dynamic ones locked)."""
    return {name: getattr(session, f"guardrail_{name}_enabled", False) is True for name in FLAG_NAMES}


def set_guardrail_active(session: "SimulationSession", name: str, active: bool) -> dict[str, bool]:
    """Switch one dynamic guardrail on or off for this session. Raises ValueError for any other name. Returns the live flags."""
    if name not in DYNAMIC:
        if name in FLAG_NAMES:
            raise ValueError(f"'{name}' cannot be changed during a session; change it in Settings > GuardRails for the next session")
        raise ValueError(f"Unknown guardrail '{name}'")
    setattr(session, f"guardrail_{name}_enabled", bool(active))
    overrides = getattr(session, "guardrail_overrides", None)
    if not isinstance(overrides, dict):
        overrides = {}
        session.guardrail_overrides = overrides
    overrides[name] = bool(active)
    return guardrail_flags(session)


def apply_overrides(session: "SimulationSession", saved: dict | None) -> None:
    """Re-apply the dynamic toggles saved on the Sessions row after a resume re-read the user's settings. Overrides saved for a guardrail
    that is no longer dynamic (sessions from before 2026-12-03) are ignored, so a resume never keeps one switched off."""
    session.guardrail_overrides = {}
    for name, value in (saved or {}).items():
        if name in DYNAMIC:
            setattr(session, f"guardrail_{name}_enabled", bool(value))
            session.guardrail_overrides[name] = bool(value)


# ── Block Rectangle (Phase 28 Sprint 3) ───────────────────────────────────────
#
# The user draws a box on a chart (underlying, CE or PE) while the price is inside it. From then on manual orders are refused (the same
# routes and exemptions as Order timing) until a bar on that chart CLOSES above the top or below the bottom. A bar whose high or low
# pokes out but whose close stays inside does not lift it. The box lives on the session, so it works the same on every host.

def _rect_active(session: "SimulationSession") -> dict | None:
    rect = getattr(session, "block_rect", None)
    return rect if isinstance(rect, dict) and rect.get("active") is True else None


def check_block_rect(session: "SimulationSession") -> tuple[bool, str]:
    """Refuse a manual order, edit or strategy change while the block box is active. AIHelper requests are exempt like Order timing."""
    rect = _rect_active(session)
    if rect is None:
        return False, ""
    from app.order_source import current_order_source
    if current_order_source.get() == "aihelper":
        return False, ""
    return True, (
        f"RECTANGLE: orders are blocked until a bar closes above {rect['price_max']:.2f} or below {rect['price_min']:.2f}"
        f"{' on the ' + rect['right'] if rect.get('right') else ''} chart"
    )


def set_block_rect(session: "SimulationSession", *, right: str | None, strike, expiry: str | None, price_min: float, price_max: float,
                   interval_secs: int, current_price: float | None) -> dict:
    """Start (or replace) the block box. Raises ValueError when the box is empty or the price is not inside it right now."""
    if right not in (None, "CE", "PE"):
        raise ValueError("right must be CE, PE or empty")
    if not (price_max > price_min > 0):
        raise ValueError("The box needs a top above its bottom")
    if interval_secs < 60 or interval_secs % 60:
        raise ValueError("The chart interval must be whole minutes")
    if current_price is not None and current_price > 0 and not (price_min <= current_price <= price_max):
        raise ValueError(f"The price ({current_price:.2f}) must be inside the box when it is drawn")
    session.block_rect = {
        "right": right, "strike": strike, "expiry": expiry, "price_min": float(price_min), "price_max": float(price_max),
        "interval_secs": int(interval_secs), "drawn_at": int(session.current_time) if session.current_time else 0, "active": True,
    }
    session._blockrect_tracker = {}
    return session.block_rect


def clear_block_rect(session: "SimulationSession") -> None:
    session.block_rect = None
    session._blockrect_tracker = {}


def restore_block_rect(session: "SimulationSession", saved: dict | None) -> None:
    """Re-apply the box saved on the Sessions row after a resume. A box that already lifted is not restored."""
    session._blockrect_tracker = {}
    session.block_rect = None
    if not isinstance(saved, dict) or saved.get("active") is not True:
        return
    try:
        session.block_rect = {
            "right": saved.get("right"), "strike": saved.get("strike"), "expiry": saved.get("expiry"),
            "price_min": float(saved["price_min"]), "price_max": float(saved["price_max"]),
            "interval_secs": int(saved["interval_secs"]), "drawn_at": int(saved.get("drawn_at") or 0), "active": True,
        }
    except (KeyError, TypeError, ValueError):
        session.block_rect = None


def _lift_block_rect(session: "SimulationSession", close: float, slot: int) -> None:
    rect = session.block_rect
    if not isinstance(rect, dict):
        return
    rect["active"] = False
    session._blockrect_tracker = {}
    logger.info("Block rectangle lifted on session %s: bar %s closed at %.2f outside %.2f-%.2f",
                session.session_id, slot, close, rect["price_min"], rect["price_max"])
    try:
        session.queue.put_nowait(json.dumps({"type": "block_rect_lifted", "close": close, "bar_time": slot}))
    except Exception:
        pass
    from app.services.simulation import _upsert_session_to_db
    try:
        _upsert_session_to_db(session)
    except Exception:
        logger.warning("Could not save the lifted block rectangle for session %s", session.session_id)


def _closed_bar_outside(session: "SimulationSession", close: float, slot: int) -> None:
    rect = _rect_active(session)
    if rect is not None and (close > rect["price_max"] or close < rect["price_min"]):
        _lift_block_rect(session, close, slot)


def on_block_rect_tick(session: "SimulationSession", tick: dict, tick_right: str | None) -> None:
    """Follow the drawn chart's bars tick by tick; when a new bar starts, the previous bar has closed and its close decides."""
    rect = _rect_active(session)
    if rect is None or tick_right != rect.get("right"):
        return
    if tick_right and rect.get("strike") is not None and tick.get("strike") is not None:
        from app.services.instrument_identity import strike_number
        if strike_number(tick["strike"]) != strike_number(rect["strike"]):
            return
    try:
        interval = int(rect["interval_secs"])
        slot = (int(tick["time"]) // interval) * interval
        price = float(tick["close"])
    except (KeyError, TypeError, ValueError):
        return
    tracker = session._blockrect_tracker
    if "slot" not in tracker:
        session._blockrect_tracker = {"slot": slot, "close": price}
    elif slot > tracker["slot"]:
        closed_slot, closed_close = tracker["slot"], tracker["close"]
        session._blockrect_tracker = {"slot": slot, "close": price}
        _closed_bar_outside(session, closed_close, closed_slot)
    elif slot == tracker["slot"]:
        tracker["close"] = price


def on_block_rect_bar_paused(session: "SimulationSession") -> None:
    """Stepwise parks at a bar end before the next bar's first tick, so the closed bar is judged here instead of one step later."""
    rect = _rect_active(session)
    tracker = session._blockrect_tracker if rect is not None else None
    if rect is None or not tracker or "slot" not in tracker:
        return
    if int(rect["interval_secs"]) != int(getattr(session, "strategy_interval_secs", 0) or 0):
        return
    closed_slot, closed_close = tracker["slot"], tracker["close"]
    session._blockrect_tracker = {}
    _closed_bar_outside(session, closed_close, closed_slot)


# ── Per-chart guardrails (Phase 28 Sprint 24): BAN Averaging ──────────────────
# These are switched from a dropdown beside each chart's Maximize button, not from the header menu or the right-click menu. A chart is
# keyed by its right: "CE", "PE" or "UL" (the underlying chart; the only chart of an equity session). State lives on the session
# (`chart_averaging`), is saved on the Sessions row and restored on resume.

CHART_KEYS = ("CE", "PE", "UL")
AVERAGING_MODES = ("block", "cap")


def seed_chart_averaging(session: "SimulationSession") -> None:
    """The BAN Averaging setting (Phase 28 Sprint 38): at create, start it on for every chart that can hold a position, in the chosen
    mode: CE and PE of an options session, the one chart of an equity session. Off leaves the charts as they are (the user switches
    each on from its Guards dropdown). A resume restores the session's own saved state afterwards, so this is not re-applied there."""
    if getattr(session, "guardrail_averaging_enabled", False) is not True:
        return
    mode = getattr(session, "guardrail_averaging_mode", "block")
    if mode not in AVERAGING_MODES:
        return
    keys = ("CE", "PE") if getattr(session, "instrument_type", "equity") == "options" else ("UL",)
    state = getattr(session, "chart_averaging", None)
    if not isinstance(state, dict):
        state = {}
        session.chart_averaging = state
    for key in keys:
        state.setdefault(key, {"mode": mode})


class GuardrailConflict(ValueError):
    """A request that is well formed but not allowed right now (the routes answer 409)."""


def chart_key(session: "SimulationSession", right: str | None) -> str:
    """The chart an order belongs to: its right for options, "UL" for the equity underlying. An options order with no right follows
    the session's right (as `_opening_quantity` does)."""
    if right in ("CE", "PE"):
        return right
    if getattr(session, "instrument_type", "equity") == "options":
        session_right = getattr(session, "right", None)
        return session_right if session_right in ("CE", "PE") else "CE"
    return "UL"


def _order_right(session: "SimulationSession", right: str | None) -> str | None:
    """The right `get_position` needs: None for an equity session, the order's (or the session's) right for options."""
    if right is None and getattr(session, "instrument_type", "equity") == "options":
        return getattr(session, "right", None) or "CE"
    return right


def averaging_config(session: "SimulationSession", right: str | None) -> dict | None:
    state = getattr(session, "chart_averaging", None)
    if not isinstance(state, dict):
        return None
    cfg = state.get(chart_key(session, right))
    return cfg if isinstance(cfg, dict) and cfg.get("mode") in AVERAGING_MODES else None


def _market_price(session: "SimulationSession", right: str | None, strike, expiry) -> float:
    """The contract's last price as the order screens see it; 0 when unknown (the caller then does not block)."""
    try:
        from app.routers.desktop_trading import _last_price_for_right
        return float(_last_price_for_right(session, right, strike, expiry) or 0)
    except Exception:
        logger.debug("market price unavailable for averaging check", exc_info=True)
        return 0.0


def _same_contract(trade, right, strike, expiry) -> bool:
    from app.services.instrument_identity import strike_number
    if trade.right != right:
        return False
    if strike is not None and strike_number(trade.strike) != strike_number(strike):
        return False
    return expiry is None or trade.expiry == expiry


def first_entry_quantity(session_id: str, right: str | None, strike=None, expiry=None) -> int:
    """Size of the opening entry of the contract's current cycle (since it was last flat). Trades filled at the same time on the same
    side count as one entry, so an entry the exchange limit split into chunks is not understated. 0 when there is no open cycle."""
    from app.services.trading import get_trades
    net, first_qty, first_key = 0, 0, None
    for trade in get_trades(session_id):
        if not _same_contract(trade, right, strike, expiry):
            continue
        signed = trade.quantity if trade.side == TradeSide.BUY else -trade.quantity
        if net == 0:
            first_qty, first_key = abs(signed), (trade.timestamp, trade.side)
        elif first_key == (trade.timestamp, trade.side) and net * signed > 0 and first_qty == abs(net):
            first_qty += abs(signed)
        net += signed
        if net == 0:
            first_qty, first_key = 0, None
    return first_qty


def _position_open_on_chart(session: "SimulationSession", key: str) -> bool:
    """Is any contract on this chart's right still open?"""
    from app.services.trading import get_trades
    groups: dict = {}
    for trade in get_trades(session.session_id):
        if chart_key(session, trade.right) != key:
            continue
        slot = (trade.right, trade.strike, trade.expiry)
        groups[slot] = groups.get(slot, 0) + (trade.quantity if trade.side == TradeSide.BUY else -trade.quantity)
    return any(qty != 0 for qty in groups.values())


def set_averaging(session: "SimulationSession", key: str, enabled: bool, mode: str = "block") -> dict:
    """Switch BAN Averaging on or off for one chart. Switching it off while a position is open on that chart, or changing the mode
    then, raises GuardrailConflict. Returns the session's averaging state."""
    if key not in CHART_KEYS:
        raise ValueError(f"Unknown chart '{key}'")
    if mode not in AVERAGING_MODES:
        raise ValueError(f"Unknown BAN Averaging mode '{mode}'")
    if key == "UL" and getattr(session, "instrument_type", "equity") == "options":
        raise ValueError("BAN Averaging is for the CE and PE charts of an options session (the underlying holds no position)")
    state = getattr(session, "chart_averaging", None)
    if not isinstance(state, dict):
        state = {}
        session.chart_averaging = state
    current = state.get(key)
    if enabled:
        if current and current.get("mode") != mode and _position_open_on_chart(session, key):
            raise GuardrailConflict("BAN Averaging cannot change its mode while a position is open on this chart")
        state[key] = {"mode": mode}
    elif current:
        if _position_open_on_chart(session, key):
            raise GuardrailConflict("BAN Averaging cannot be switched off while a position is open on this chart")
        state.pop(key, None)
    return state


def check_averaging(
    session: "SimulationSession", side: str, quantity: int,
    right: str | None = None, strike=None, expiry=None,
) -> tuple[int, int | None, str]:
    """BAN Averaging for an order. Returns (quantity, requested, reason). `reason` is set when the order is refused (adding to a
    position that is in loss, mode "block"); `requested` is the original size when mode "cap" trimmed an add to the first entry's
    size. Anything that is not an add (an entry on a flat book, an exit, a reversal) and any add while the position is in profit
    passes untouched. A missing price lets the order through: a guardrail must not stop trading on an outage."""
    cfg = averaging_config(session, right)
    if cfg is None or quantity <= 0:
        return quantity, None, ""
    from app.order_source import current_order_source
    if current_order_source.get() == "aihelper":
        return quantity, None, ""
    from app.services.trading import get_position
    target_right = _order_right(session, right)
    kwargs = {"strike": strike, "expiry": expiry} if strike is not None or expiry is not None else {}
    position = get_position(session.session_id, symbol=session.symbol, right=target_right, **kwargs)
    adding = position.quantity > 0 and ((side == "BUY" and position.side == "LONG") or (side == "SELL" and position.side == "SHORT"))
    if not adding:
        return quantity, None, ""
    price = _market_price(session, target_right, strike, expiry)
    if price <= 0:
        return quantity, None, ""
    in_loss = price < position.avg_entry_price if position.side == "LONG" else price > position.avg_entry_price
    if not in_loss:
        return quantity, None, ""
    chart = chart_key(session, right)
    if cfg["mode"] == "block":
        return quantity, None, (
            f"AVERAGING: no adding to a losing {chart if chart != 'UL' else 'position'} trade "
            f"(price {price:.2f} against an average of {position.avg_entry_price:.2f})"
        )
    first = first_entry_quantity(session.session_id, target_right, strike, expiry)
    if first > 0 and quantity > first:
        logger.info("AVERAGING trimmed an add on session %s from %s to the first entry's %s", session.session_id, quantity, first)
        return first, quantity, ""
    return quantity, None, ""


# ── Per-chart guardrails (Phase 28 Sprint 25): wait for a bull or bear bar ──────
# A lock on one chart (CE, PE or the underlying) that refuses new entries until a bar of the chosen colour closes on it. It cannot be
# switched off: only its bar lifts it. A lock on the underlying holds back every instrument; a lock on CE or PE only that right.

BAR_BODY_MIN_FRACTION = 0.20            # a bull / bear bar's body must be at least this share of the bar's high to low
BAR_LOCK_INTERVALS = (180, 300, 900)    # 3, 5 and 15 minutes
BAR_LOCK_WANTS = ("bull", "bear")


def classify_bar(open_: float, high: float, low: float, close: float) -> str:
    """"bull" (close above open), "bear" (close below open) or "doji". A bar is bull or bear only when its body is at least 20% of its
    high to low (owner, 2026-12-07); a smaller body, or no range at all, is a doji and never lifts a lock."""
    bar_range = high - low
    body = abs(close - open_)
    if bar_range <= 0 or body < BAR_BODY_MIN_FRACTION * bar_range - 1e-9:
        return "doji"
    return "bull" if close > open_ else "bear"


def _lock_chart_name(key: str) -> str:
    return "Underlying" if key == "UL" else key


def bar_lock_reason(session: "SimulationSession", key: str) -> str:
    lock = session.chart_bar_locks[key]
    return f"BARLOCK: waiting for a {lock['want']} bar on the {int(lock['interval_secs']) // 60}-min {_lock_chart_name(key)} chart"


def arm_bar_lock(session: "SimulationSession", key: str, want: str, interval_secs: int) -> dict:
    """Start the lock on one chart. Raises ValueError for a bad request and GuardrailConflict when that chart is already locked
    (a lock cannot be replaced or removed; only its bar lifts it)."""
    if key not in CHART_KEYS:
        raise ValueError(f"Unknown chart '{key}'")
    if want not in BAR_LOCK_WANTS:
        raise ValueError(f"Unknown bar colour '{want}'")
    if int(interval_secs) not in BAR_LOCK_INTERVALS:
        raise ValueError("The candle interval must be 3, 5 or 15 minutes")
    if key != "UL" and getattr(session, "instrument_type", "equity") != "options":
        raise ValueError("An equity session has only its underlying chart")
    locks = getattr(session, "chart_bar_locks", None)
    if not isinstance(locks, dict):
        locks = {}
        session.chart_bar_locks = locks
    if key in locks:
        raise GuardrailConflict(f"The {_lock_chart_name(key)} chart is already locked until a {locks[key]['want']} bar closes")
    locks[key] = {"want": want, "interval_secs": int(interval_secs), "armed_at": int(_timing_clock(session) or 0)}
    trackers = getattr(session, "_barlock_tracker", None)
    if not isinstance(trackers, dict):
        session._barlock_tracker = {}
    session._barlock_tracker.pop(key, None)
    return locks


def check_bar_lock(
    session: "SimulationSession", side: str, quantity: int,
    right: str | None = None, strike=None, expiry=None,
) -> str:
    """The reason an order is refused by a bar lock, or "". Only an order that opens or adds exposure is refused (a stoploss, an
    exit and Flatten stay open); AIHelper is exempt like the other guardrails."""
    locks = getattr(session, "chart_bar_locks", None)
    if not isinstance(locks, dict) or not locks or quantity <= 0:
        return ""
    from app.order_source import current_order_source
    if current_order_source.get() == "aihelper":
        return ""
    order_chart = chart_key(session, right)
    applicable = [key for key in ("UL", order_chart) if key in locks]
    if not applicable:
        return ""
    if _opening_quantity(session, side, quantity, _order_right(session, right), strike, expiry) <= 0:
        return ""
    return bar_lock_reason(session, applicable[0])


def _lift_bar_lock(session: "SimulationSession", key: str, bar: dict) -> None:
    lock = session.chart_bar_locks.pop(key, None)
    if lock is None:
        return
    logger.info("Bar lock lifted on session %s: %s chart closed a %s bar", session.session_id, key, lock["want"])
    try:
        session.queue.put_nowait(json.dumps({
            "type": "bar_lock_lifted", "chart": key, "want": lock["want"], "interval_secs": lock["interval_secs"],
            "bar_time": bar.get("slot"), "close": bar.get("close"),
        }))
    except Exception:
        pass
    from app.services.simulation import _upsert_session_to_db
    try:
        _upsert_session_to_db(session)
    except Exception:
        logger.warning("Could not save the lifted bar lock for session %s", session.session_id)


def _judge_locked_bar(session: "SimulationSession", key: str, bar: dict) -> None:
    lock = getattr(session, "chart_bar_locks", {}).get(key)
    if lock is None:
        return
    if classify_bar(bar["open"], bar["high"], bar["low"], bar["close"]) == lock["want"]:
        _lift_bar_lock(session, key, bar)


def on_bar_lock_tick(session: "SimulationSession", tick: dict, tick_right: str | None) -> None:
    """Follow the locked chart's bars tick by tick; when a new bar starts, the previous bar has closed and is judged. The bar that was
    already forming when the lock was armed (or when the option strike changed) is never judged: only bars that start after it count."""
    locks = getattr(session, "chart_bar_locks", None)
    if not locks:
        return
    key = tick_right if tick_right in ("CE", "PE") else "UL"
    lock = locks.get(key)
    if lock is None:
        return
    try:
        interval = int(lock["interval_secs"])
        time_ = int(tick["time"])
        slot = (time_ // interval) * interval
        close = float(tick["close"])
        open_ = float(tick.get("open", close))
        high = float(tick.get("high", close))
        low = float(tick.get("low", close))
        from app.services.instrument_identity import strike_number
        strike = strike_number(tick.get("strike")) if tick.get("strike") is not None else None
    except (KeyError, TypeError, ValueError):
        return
    trackers = getattr(session, "_barlock_tracker", None)
    if not isinstance(trackers, dict):
        trackers = session._barlock_tracker = {}
    bar = trackers.get(key)
    if bar is None or bar["strike"] != strike:
        # The first tick we see: a bar that started before the lock was armed is only partly ours, so it does not count.
        trackers[key] = {"slot": slot, "open": open_, "high": high, "low": low, "close": close, "strike": strike,
                         "last_time": time_, "judge": slot >= int(lock.get("armed_at") or 0)}
    elif slot > bar["slot"]:
        trackers[key] = {"slot": slot, "open": open_, "high": high, "low": low, "close": close, "strike": strike,
                         "last_time": time_, "judge": True}
        if bar["judge"]:
            _judge_locked_bar(session, key, bar)
    elif slot == bar["slot"]:
        bar["high"], bar["low"], bar["close"], bar["last_time"] = max(bar["high"], high), min(bar["low"], low), close, time_


def on_bar_lock_bar_paused(session: "SimulationSession") -> None:
    """Stepwise parks at a bar end before the next bar's first tick, so a bar that is complete at the pause is judged here. A 15-minute
    lock on 3 or 5-minute Stepwise bars is judged at the pause that ends its 15-minute bar."""
    locks = getattr(session, "chart_bar_locks", None)
    trackers = getattr(session, "_barlock_tracker", None)
    if not locks or not isinstance(trackers, dict):
        return
    for key in list(locks):
        bar, lock = trackers.get(key), locks.get(key)
        if not bar or lock is None:
            continue
        interval = int(lock["interval_secs"])
        bar_end = (int(bar["last_time"]) // 60 + 1) * 60     # the end of the last minute seen
        if bar["slot"] + interval > bar_end:
            continue                                         # the locked bar is not complete yet
        trackers[key] = {**bar, "judge": False}              # the next bar is a new one; this one is judged once
        if bar["judge"]:
            _judge_locked_bar(session, key, bar)


def check_chart_guardrails(
    session: "SimulationSession", side: str, quantity: int,
    right: str | None = None, strike=None, expiry=None,
) -> tuple[int, int | None, str]:
    """All per-chart entry guardrails for one order (the bar lock, then BAN Averaging), called next to the Max per entry cap and the
    Minimum gap. Returns (quantity, requested, reason): `reason` is set when the order is refused, `requested` when it was trimmed."""
    reason = check_bar_lock(session, side, quantity, right, strike, expiry)
    if reason:
        return quantity, None, reason
    return check_averaging(session, side, quantity, right, strike, expiry)


def chart_guardrails_state(session: "SimulationSession") -> dict:
    """What the screens show: {"averaging": {chart: {"mode"}}, "bar_locks": {chart: {"want", "interval_secs", "armed_at"}}}."""
    averaging = getattr(session, "chart_averaging", None)
    locks = getattr(session, "chart_bar_locks", None)
    return {
        "averaging": {k: dict(v) for k, v in averaging.items()} if isinstance(averaging, dict) else {},
        "bar_locks": {k: dict(v) for k, v in locks.items()} if isinstance(locks, dict) else {},
    }


def chart_guardrails_record(session: "SimulationSession") -> dict:
    """The part saved on the Sessions row."""
    return chart_guardrails_state(session)


def restore_chart_guardrails(session: "SimulationSession", saved: dict | None) -> None:
    """Re-apply the per-chart guardrails saved on the Sessions row after a resume. The bars are followed afresh: the bar forming at
    the resume is not judged."""
    session.chart_averaging = {}
    session.chart_bar_locks = {}
    session._barlock_tracker = {}
    if not isinstance(saved, dict):
        return
    averaging = saved.get("averaging")
    if isinstance(averaging, dict):
        for key, cfg in averaging.items():
            if key in CHART_KEYS and isinstance(cfg, dict) and cfg.get("mode") in AVERAGING_MODES:
                session.chart_averaging[key] = {"mode": cfg["mode"]}
    locks = saved.get("bar_locks")
    if isinstance(locks, dict) and locks:
        resumed_at = int(_timing_clock(session) or 0)
        for key, cfg in locks.items():
            try:
                if key in CHART_KEYS and cfg["want"] in BAR_LOCK_WANTS and int(cfg["interval_secs"]) in BAR_LOCK_INTERVALS:
                    # armed_at moves to the resume: the bar already forming then is only partly seen, so it is not judged
                    session.chart_bar_locks[key] = {"want": cfg["want"], "interval_secs": int(cfg["interval_secs"]), "armed_at": resumed_at or int(cfg.get("armed_at") or 0)}
            except (KeyError, TypeError, ValueError):
                continue
