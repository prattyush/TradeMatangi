import asyncio
import time
import json
import logging
from contextlib import asynccontextmanager
from fastapi import APIRouter, HTTPException, Query, Depends
from pydantic import BaseModel, Field
from app.dependencies import get_request_user_id
from app.models.schemas import Order, OrderType, TradeSide, PlaceOrderRequest, UpdateOrderRequest, SplitOrderRequest, BulkUpdateSLRequest, ConvertOrderRequest, BulkConvertRequest
from app.services import order_service, simulation as sim_svc, trading as trading_service
from app.services.wallet_service import InsufficientFundsError, get_balance, get_ledger_balance
from app.config import LOT_SIZES, EQUITY_MIS_MARGIN_RATE

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/orders", tags=["orders"])


def _desktop_order_source(session) -> str | None:
    if getattr(session, "desktop_mode", None) == "paper" or getattr(session, "desktop_origin", None) == "desktop_paper":
        return "desktop_paper"
    if session.session_type == "stepwise":
        return "desktop_stepwise"
    if getattr(session, "desktop_origin", None) == "desktop_replay":
        return "desktop_replay"
    return None


def _ledger_kind(session) -> str:
    if session.session_type == "paper":
        return "paper"
    if session.session_type == "real":
        return "real"
    from app.services.practice_wallets import ledger_kind_of
    return ledger_kind_of(getattr(session, "wallet_ledger_id", ""))


def _wallet_balance_for_session(session) -> float:
    ledger_id = getattr(session, "wallet_ledger_id", "")
    if ledger_id:
        return get_ledger_balance(session.user_id, session.date, ledger_id, _ledger_kind(session))
    return get_balance(session.user_id, session.date)


def _reservation_ledger_id(session) -> str | None:
    return getattr(session, "wallet_ledger_id", "") or None


def _uses_equity_intraday_margin(session, order_right: str | None = None) -> bool:
    if getattr(session, "trading_style", "intraday") == "swing" or order_right is not None or session.instrument_type != "equity":
        return False
    return session.session_type in ("sim", "stepwise", "paper", "real")


def _is_closing_order_for_position(order: Order, position) -> bool:
    return (
        position.side != "FLAT"
        and (
            (position.side == "LONG" and order.side == TradeSide.SELL)
            or (position.side == "SHORT" and order.side == TradeSide.BUY)
        )
    )


def _get_closing_orders(session, right: str | None) -> list[Order]:
    return [
        order for order in order_service.get_open_orders(session.session_id)
        if (order.right or None) == right and sim_svc._is_position_exit(session, order)
    ]


def _stoploss_available_quantity(
    session,
    right: str | None,
    strike: int | float | None,
    expiry: str | None,
    exclude_order_id: str | None = None,
) -> tuple[int, int]:
    """Return available closing quantity and current position quantity for a contract."""
    position = trading_service.get_position(
        session.session_id, session.symbol, right=right, strike=strike, expiry=expiry,
    )
    if position.side == "FLAT" or position.quantity <= 0:
        return 0, 0
    exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
    covered = sum(
        max(0, order.quantity - order.broker_filled_quantity)
        for order in order_service.get_open_orders(session.session_id)
        if order.order_id != exclude_order_id
        and order.status == order_service.OrderStatus.PENDING
        and order.side == exit_side
        and (order.right or None) == right
        and (order.strike if order.strike is not None else None) == strike
        and (order.expiry if order.expiry is not None else None) == expiry
        and (order.is_stoploss or order.order_type in (OrderType.STOPLOSS, OrderType.LIMIT, OrderType.TARGET))
    )
    return max(0, position.quantity - covered), position.quantity


def _sync_kotak_after_convert(session, order: Order, new_order_type: OrderType, *, reprice: bool = False) -> None:
    from app.services.broker_order_service import sync_order_edit
    from app.services.kotak_service import KotakError
    try:
        sync_order_edit(session, order, new_order_type, reprice=reprice)
    except KotakError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _convert_with_broker(session, order, new_type, price=None):
    # Compatibility for desktop/strategy callers that still use the sync path.
    from app.services.broker_order_service import convert_order
    from app.services.kotak_service import KotakError
    try:
        return convert_order(session, order, new_type, price)
    except KotakError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@asynccontextmanager
async def _session_edit_lock(session):
    from app.services.protection_recovery import session_lock
    from app.services.kotak_protection import configured, foreground
    if configured(session):
        async with foreground(session), session_lock(session):
            yield
    else:
        async with session_lock(session):
            yield


def _require_confirmed_recovery(order):
    from app.services.order_split import ACTIVE
    if (order.split_operation or {}).get('state') in ACTIVE:
        raise HTTPException(409, detail="Split is unconfirmed; refresh broker orders before changing this order")
    from app.services.broker_conversion import busy
    if busy(order):
        raise HTTPException(status_code=409, detail="Conversion is unconfirmed; refresh broker state before changing this order")
    if order.recovery_state in ("prepared", "submitting", "unknown"):
        raise HTTPException(status_code=409, detail="Recovery submission is unconfirmed; refresh broker state before changing it")


async def _require_cancelable(session, order, *, force=False):
    """Cancelling an exit must never be hard-blocked forever by this exact
    order's own submission ambiguity -- unlike edit/convert/split, cancel
    carries no risk of inventing a duplicate submission: the user's intent
    (get rid of this order) is unambiguous whether or not it ever reached
    the broker. Split-active and conversion-busy stay hard blocks (racing
    either really can act on a stale/duplicate identity); only the
    recovery_state branch of `_require_confirmed_recovery` is replaced here.
    """
    from app.services.order_split import ACTIVE
    if (order.split_operation or {}).get('state') in ACTIVE:
        raise HTTPException(409, detail="Split is unconfirmed; refresh broker orders before changing this order")
    from app.services.broker_conversion import busy
    if busy(order):
        raise HTTPException(status_code=409, detail="Conversion is unconfirmed; refresh broker state before changing this order")
    if order.broker_order_id or order.recovery_state not in ("prepared", "submitting", "unknown"):
        return  # a known broker order, or nothing ambiguous about this one
    from app.services.execution_broker import get_service as get_kotak
    from app.services.real_broker_state import resolve_pending_tag
    try:
        if await resolve_pending_tag(session, order, get_kotak(session), timeout=3.0):
            return  # resolved either way: matched at the broker, or proven never placed
    except Exception:
        logger.warning("resolve_pending_tag_failed order=%s", order.order_id, exc_info=True)
    if force:
        order.analytics = {**(order.analytics or {}), 'cancel_forced_unconfirmed': True}
        logger.warning("order_cancel_forced_unconfirmed order=%s session=%s", order.order_id, session.session_id)
        from app.services import protection_recovery
        protection_recovery.emit(session, order, order.recovery_operation_id or '', 'needs_attention',
                                  "Cancelled while this order's broker acknowledgement was still unconfirmed; verify at the broker")
        return
    raise HTTPException(status_code=409, detail={
        "code": "cancel_confirmation_ambiguous",
        "message": "Couldn't confirm this order's status with the broker within a few seconds; retry, or cancel with force=true",
    })


async def _convert_with_broker_async(session, order, new_type, price=None):
    from app.services.broker_order_service import convert_order_async
    from app.services.kotak_service import KotakError
    try:
        async with _session_edit_lock(session):
            current = order_service.get_order(session.session_id, order.order_id)
            if current is None or current.status != order_service.OrderStatus.PENDING:
                raise HTTPException(status_code=404, detail="Order not found or not pending")
            _require_confirmed_recovery(current)
            result = await convert_order_async(session, current, new_type, price)
        if result.broker_conversion:
            from app.services.broker_conversion import wait
            await wait(result)
        return order_service.get_order(session.session_id, result.order_id) or result
    except KotakError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


class MissingStoplossRequest(BaseModel):
    session_id: str
    trigger_price: float = Field(gt=0, allow_inf_nan=False)
    request_id: str = Field(min_length=1, max_length=100)
    right: str | None = None
    strike: int | float | None = None
    expiry: str | None = None


@router.post("/fill-missing-stoploss")
async def fill_missing_stoploss(req: MissingStoplossRequest, user_id: str = Depends(get_request_user_id)):
    session = sim_svc.get_session(req.session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=409, detail="Session has ended")
    if getattr(session, "paper_lease_lost", False) or (getattr(session, "paper_engine_token", None) and time.monotonic() >= getattr(session, "paper_engine_valid_until", 0)):
        raise HTTPException(status_code=409, detail="Session engine ownership expired; reattach")
    right = req.right.upper() if req.right else None
    if right not in (None, "CE", "PE") or (right is None and session.instrument_type == "options"):
        raise HTTPException(status_code=400, detail="Select a traded equity or option chart")
    strike = (req.strike if req.strike is not None else session.strike_ce if right == "CE" else session.strike_pe) if right else None
    expiry = (req.expiry or session.expiry) if right else None
    if right and (strike is None or not expiry):
        raise HTTPException(status_code=400, detail="Full option identity is required")
    lock = getattr(session, "missing_stoploss_lock", None)
    if lock is None:
        lock = session.missing_stoploss_lock = asyncio.Lock()
    async with lock:
        group = "missing-sl:" + req.request_id
        existing = [o for o in order_service.get_all_orders(session.session_id) if o.group_id == group]
        if existing:
            if any((o.right, o.strike, o.expiry, o.trigger_price) != (right, strike, expiry, req.trigger_price) for o in existing):
                raise HTTPException(status_code=409, detail="Stop-loss request identity reused with different parameters")
            if any(o.status == order_service.OrderStatus.CANCELLED for o in existing):
                raise HTTPException(status_code=409, detail="Previous stop-loss request was cancelled or rejected; refresh and select SL again")
            return {"orders": existing, "quantity": sum(o.quantity for o in existing)}
        position = trading_service.get_position(session.session_id, session.symbol, right=right, strike=strike, expiry=expiry)
        available, _ = _stoploss_available_quantity(session, right, strike, expiry)
        if available <= 0:
            raise HTTPException(status_code=409, detail="Position is flat or already fully covered by exit orders")
        price = float(session.last_price or 0)
        if right:
            key = f"{session.symbol}:{expiry}:{strike}:{right}"
            quote = getattr(session, "desktop_contract_quotes", {}).get(key)
            if quote:
                price = float(quote.get("price", 0))
            elif strike == (session.strike_ce if right == "CE" else session.strike_pe) and expiry == session.expiry:
                price = float(session.last_price_ce if right == "CE" else session.last_price_pe)
            else:
                price = 0
        if price <= 0:
            raise HTTPException(status_code=409, detail="No authoritative price available for this chart")
        if (position.side == "LONG" and req.trigger_price >= price) or (position.side == "SHORT" and req.trigger_price <= price):
            raise HTTPException(status_code=400, detail="Long stop must be below current price; short stop above current price")
        lot_size = LOT_SIZES.get(session.symbol, 1) if right else 1
        if available % lot_size:
            raise HTTPException(status_code=409, detail="Uncovered option quantity must be complete lots")
        created = []
        # Submit each chunk through the full route so every Real broker error is
        # surfaced, rather than relying on the legacy best-effort extra chunks.
        chunks = [available]
        if right:
            capacity = (order_service.get_max_contracts(session.symbol) // lot_size) * lot_size
            if capacity < lot_size:
                raise HTTPException(status_code=409, detail="Broker order capacity is smaller than one option lot")
            chunks = [min(capacity, available - offset) for offset in range(0, available, capacity)]
        for quantity in chunks:
            order = await place_order(PlaceOrderRequest(session_id=session.session_id,
                side=TradeSide.SELL if position.side == "LONG" else TradeSide.BUY,
                order_type=OrderType.STOPLOSS, trigger_price=req.trigger_price,
                quantity=quantity, is_stoploss=True, right=right, strike=strike,
                expiry=expiry, group_id=group))
            created.append(order)
        return {"orders": created, "quantity": sum(o.quantity for o in created)}


@router.post("", response_model=Order)
async def place_order(req: PlaceOrderRequest):
    session = sim_svc.get_session(req.session_id)
    if session and session.session_type == "real":
        async with _session_edit_lock(session):
            return await _place_order_locked(req)
    return await _place_order_locked(req)


async def _place_order_locked(req: PlaceOrderRequest):
    session = sim_svc.get_session(req.session_id)
    if session and session.session_type == "real" and getattr(session, "broker_refresh_events", None) is not None:
        from app.services.real_broker_state import await_refresh_barrier
        # New SL exits always talk to the broker immediately and must go
        # through. A new-position order only does so when execute_immediately
        # forces an instant submit_immediate() call below; without it, even a
        # market-priced LIMIT just stays a local trigger like any other new
        # entry, so it's fine to keep rejecting it during a refresh.
        broker_bound = req.order_type == OrderType.STOPLOSS or bool(req.execute_immediately)
        if not broker_bound or not await await_refresh_barrier(session):
            raise HTTPException(status_code=409, detail="Broker refresh is in progress; retry shortly")
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.current_time is None:
        raise HTTPException(status_code=400, detail="Simulation has not started yet")

    from app.services.guardrail_service import check_guardrails, enforce_order_timing
    blocked, reason = check_guardrails(session)
    if blocked:
        raise HTTPException(status_code=403, detail=f"GUARDRAIL:{reason}")
    from app.services.guardrail_service import is_exit_order_request
    # With "Allow exit edits" on, a reduce-only exit order (never an entry, add or reversal) may be placed outside the window.
    enforce_order_timing(session, exit_edit=is_exit_order_request(session, req))

    if req.order_type == OrderType.TARGET:
        if not req.trigger_price or req.trigger_price <= 0:
            raise HTTPException(status_code=400, detail="trigger_price is required and must be positive for TARGET orders")
    elif req.order_type == OrderType.STOPLOSS:
        if not req.trigger_price or req.trigger_price <= 0:
            raise HTTPException(status_code=400, detail="trigger_price is required and must be positive for STOPLOSS orders")
    else:  # LIMIT
        if not req.limit_price or req.limit_price <= 0:
            raise HTTPException(status_code=400, detail="limit_price is required and must be positive for LIMIT orders")

    # Resolve which options contract this order targets
    order_right: str | None = None
    order_strike: int | None = None
    order_expiry: str | None = None
    if session.instrument_type == "options" or req.right:
        order_right = req.right if req.right is not None else session.right
        if order_right is None:
            raise HTTPException(
                status_code=400,
                detail="right (CE or PE) is required when placing orders in a dual-stream options session",
            )
        order_strike = req.strike if req.strike is not None else (session.strike_ce if order_right == "CE" else session.strike_pe)
        order_expiry = req.expiry if req.expiry is not None else session.expiry

    target_sizing = req.target_profit_pct is not None or req.sizing_target_price is not None
    if target_sizing:
        if session.state == sim_svc.SimulationState.ENDED:
            raise HTTPException(409, 'Trading session has ended')
        if getattr(session, 'trading_style', 'intraday') == 'swing':
            raise HTTPException(422, 'Target % sizing is for Day Trading')
        if req.target_profit_pct is None or req.sizing_target_price is None:
            raise HTTPException(422, 'Provide both Target % and its sizing target price')
        if not req.market_order or req.is_stoploss or req.order_type != OrderType.LIMIT or req.entry_sl_price is None:
            raise HTTPException(422, 'Target % requires a market entry and its protective stoploss')
        if any(v is not None for v in (req.quantity, req.funds_ratio_pct, req.risk_pct, req.risk_ratio_pct)):
            raise HTTPException(422, 'Target % cannot be combined with another sizing method')

    if req.market_order:
        if req.order_type != OrderType.LIMIT:
            raise HTTPException(status_code=400, detail="Market execution requires a LIMIT order")
        if session.session_type == "real" or target_sizing:
            from app.services.execution_price_service import gap_for, limit_price
            # Read the exact contract quote on the server; do not trust a client price.
            quote = (getattr(session, "desktop_contract_quotes", {}) or {}).get(
                f"{session.symbol}:{order_expiry}:{order_strike}:{order_right}") if order_right else None
            current = float(quote.get("price", 0)) if quote else (
                session.last_price_ce if order_right == "CE" else session.last_price_pe if order_right == "PE" else session.last_price)
            active_strike = session.strike_ce if order_right == "CE" else session.strike_pe if order_right == "PE" else None
            if order_right and not quote and (order_strike != active_strike or order_expiry != session.expiry):
                raise HTTPException(status_code=409, detail="No authoritative quote available for the selected contract")
            import math
            if not math.isfinite(current) or current <= 0:
                raise HTTPException(status_code=409, detail="No authoritative market quote available")
            req.quote_price = current
            req.quote_timestamp = int(quote.get("timestamp", session.current_time)) if quote else int(session.current_time)
            req.quote_source = str(quote.get("source", "server_quote")) if quote else "session_quote"
            if target_sizing and session.session_type in ('sim', 'stepwise') and req.quote_timestamp > int(session.current_time):
                raise HTTPException(409, 'The target sizing quote is ahead of the replay clock')
            req.limit_price = limit_price(req.side, current, gap_for(session.user_id))

    # Naked short margin check for options sessions
    if (
        order_right is not None
        and req.side == TradeSide.SELL
        and not req.is_stoploss
        and req.order_type != OrderType.STOPLOSS
    ):
        from app.services.trading import get_position
        position = get_position(session.session_id, session.symbol, right=order_right, strike=order_strike, expiry=order_expiry)
        if position.side != "LONG":  # no open buy position — naked short
            from app.services.options_service import compute_short_margin, get_underlying_price_at
            current_ts = int(session.current_time) if session.current_time else 0
            underlying_price = get_underlying_price_at(session.symbol, session.date, current_ts)
            if underlying_price is None:
                underlying_price = session.last_price  # fallback
            margin = compute_short_margin(session.symbol, underlying_price)
            current_wallet = _wallet_balance_for_session(session)
            if current_wallet < margin:
                raise HTTPException(
                    status_code=402,
                    detail=(
                        f"Insufficient funds for naked short margin. "
                        f"Required: ₹{margin:,.2f}, Available: ₹{current_wallet:,.2f}"
                    ),
                )

    # Resolve lot_size: 1 for equity; actual lot size for options
    lot_size = LOT_SIZES.get(session.symbol, 1) if order_right is not None else 1

    # Brokers require option quantities to be complete lots.  Enforce this at
    # the API boundary for stop-loss exits as well, so clients cannot bypass
    # the website control and submit quantities such as 1 or 66 contracts.
    if order_right is not None and req.order_type == OrderType.STOPLOSS:
        if req.quantity is not None and (req.quantity < lot_size or req.quantity % lot_size != 0):
            raise HTTPException(
                status_code=400,
                detail=f"{session.symbol} option stop-loss quantity must be a positive multiple of {lot_size}",
            )

    # Equity intraday sessions reserve 20% margin while P&L remains full-notional.
    order_margin_rate = EQUITY_MIS_MARGIN_RATE if _uses_equity_intraday_margin(session, order_right) else 1.0

    if req.entry_sl_price is not None and not req.is_stoploss and req.order_type != OrderType.STOPLOSS:
        entry = req.limit_price if req.order_type == OrderType.LIMIT else req.trigger_price
        if req.entry_sl_price <= 0 or (req.side == TradeSide.BUY and req.entry_sl_price >= entry) or (req.side == TradeSide.SELL and req.entry_sl_price <= entry):
            raise HTTPException(status_code=400, detail="Long stop must be below entry; short stop must be above entry")

    sizing_stop = req.entry_sl_price
    # Resolve quantity: either from funds_ratio_pct (FundsRatio mode) or explicit quantity
    if target_sizing:
        from app.services.target_sizing import quantity as target_quantity
        entry = req.quote_price
        if (req.side == TradeSide.BUY and req.entry_sl_price >= entry) or (req.side == TradeSide.SELL and req.entry_sl_price <= entry):
            raise HTTPException(400, 'Long stop must be below market entry; short stop must be above it')
        try:
            quantity = target_quantity(symbol=session.symbol, capital=session.session_capital,
                target_pct=req.target_profit_pct, entry=entry, target=req.sizing_target_price,
                side=req.side.value, reservation_price=req.limit_price,
                wallet=_wallet_balance_for_session(session), lot_size=lot_size, margin_rate=order_margin_rate)
        except InsufficientFundsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    elif req.funds_ratio_pct is not None:
        if req.funds_ratio_pct <= 0 or req.funds_ratio_pct > 1:
            raise HTTPException(status_code=400, detail="funds_ratio_pct must be between 0 and 1")
        # Price for quantity computation: trigger for TARGET/SL, limit for LIMIT
        ratio_price = req.trigger_price if req.order_type in (OrderType.TARGET, OrderType.STOPLOSS) else req.limit_price
        if ratio_price is None or ratio_price <= 0:
            raise HTTPException(status_code=400, detail="A valid price is required for FundsRatio quantity computation")
        try:
            current_wallet = _wallet_balance_for_session(session)
            quantity = order_service.compute_funds_ratio_quantity(
                symbol=session.symbol,
                price=ratio_price,
                session_capital=session.session_capital,
                funds_ratio_pct=req.funds_ratio_pct,
                current_wallet=current_wallet,
                lot_size=lot_size,
                margin_rate=order_margin_rate,
            )
        except InsufficientFundsError as exc:
            raise HTTPException(status_code=402, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    elif req.risk_pct is not None or req.risk_ratio_pct is not None:
        if req.risk_pct is not None:
            if req.risk_pct <= 0 or req.risk_pct > 100:
                raise HTTPException(status_code=400, detail="risk_pct must be greater than 0 and at most 100")
            risk_fraction = req.risk_pct / 100.0
        else:
            # Backward compatibility for existing clients that send fractions.
            if req.risk_ratio_pct <= 0 or req.risk_ratio_pct > 1:
                raise HTTPException(status_code=400, detail="risk_ratio_pct must be between 0 and 1")
            risk_fraction = req.risk_ratio_pct

        # Entry price: trigger for TARGET/SL, limit for LIMIT
        entry_price = req.trigger_price if req.order_type in (OrderType.TARGET, OrderType.STOPLOSS) else req.limit_price
        if entry_price is None or entry_price <= 0:
            raise HTTPException(status_code=400, detail="A valid price is required for RiskRatio quantity computation")

        # Determine stoploss price
        sl_price = req.entry_sl_price  # user-provided SL
        if sl_price is None:
            # Use default SL % from user settings
            from app.services.user_settings_service import get_settings
            settings = get_settings(session.user_id)
            default_sl_pct = settings.get("default_sl_pct", 0.20)
            if req.side == TradeSide.BUY:
                sl_price = entry_price * (1 - default_sl_pct)
            else:
                sl_price = entry_price * (1 + default_sl_pct)

        sizing_stop = sl_price
        try:
            current_wallet = _wallet_balance_for_session(session)
            quantity = order_service.compute_risk_ratio_quantity(
                symbol=session.symbol,
                entry_price=entry_price,
                stoploss_price=sl_price,
                session_capital=session.session_capital,
                risk_ratio_pct=risk_fraction,
                current_wallet=current_wallet,
                lot_size=lot_size,
                margin_rate=order_margin_rate,
                allow_minimum_share_over_risk=session.session_type in ("paper", "sim", "stepwise"),
            )
        except InsufficientFundsError as exc:
            raise HTTPException(status_code=402, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    else:
        if req.quantity is None or req.quantity < 1:
            raise HTTPException(status_code=400, detail="quantity must be at least 1")
        quantity = req.quantity

    entry_cap_requested = None
    if req.order_type in (OrderType.TARGET, OrderType.LIMIT) and not req.is_stoploss:
        cap_price = req.limit_price if req.order_type == OrderType.LIMIT else req.trigger_price
        if cap_price is not None and cap_price > 0:
            from app.services.guardrail_service import cap_entry_quantity
            try:
                quantity, entry_cap_requested = cap_entry_quantity(
                    session, cap_price, quantity, req.side.value,
                    right=order_right, strike=order_strike, expiry=order_expiry, lot_size=lot_size)
            except ValueError as exc:
                raise HTTPException(status_code=403, detail=str(exc))
        # Per-chart guardrails (BAN Averaging): refuse an add to a losing position, or trim it to the first entry's size.
        from app.services.guardrail_service import check_chart_guardrails
        quantity, chart_requested, chart_reason = check_chart_guardrails(
            session, req.side.value, quantity, right=order_right, strike=order_strike, expiry=order_expiry)
        if chart_reason:
            raise HTTPException(status_code=403, detail=f"GUARDRAIL:{chart_reason}")
        if chart_requested is not None and entry_cap_requested is None:
            entry_cap_requested = chart_requested

    if order_right is not None and (quantity < lot_size or quantity % lot_size):
        raise HTTPException(status_code=400, detail=f"Option quantity must be a positive multiple of {lot_size}")

    # Auto-split large options orders that exceed per-symbol max contracts limit.
    # qty_chunks[0] goes through the existing full code path below.
    # Any additional chunks are created afterwards using the same parameters.
    from types import SimpleNamespace
    is_real_exit = session.session_type == "real" and sim_svc._is_position_exit(session,
        SimpleNamespace(side=req.side, right=order_right, strike=order_strike, expiry=order_expiry))
    if order_right is not None and (req.is_stoploss or (is_real_exit and req.order_type in (OrderType.STOPLOSS, OrderType.LIMIT))):
        qty_chunks = order_service.split_quantity(session.symbol, quantity)
        quantity = qty_chunks[0]  # first chunk processed by existing code
    else:
        qty_chunks = [quantity]

    if req.order_type in (OrderType.TARGET, OrderType.LIMIT) and not req.is_stoploss:
        from app.services.guardrail_service import check_maxsize
        maxsize_price = req.limit_price if req.order_type == OrderType.LIMIT else req.trigger_price
        if maxsize_price is not None and maxsize_price > 0:
            blocked, reason = check_maxsize(session, maxsize_price, quantity, req.side.value, right=order_right, strike=order_strike, expiry=order_expiry)
            if blocked:
                raise HTTPException(status_code=403, detail=reason)
            from app.services.guardrail_service import check_min_gap
            blocked, reason = check_min_gap(session, req.side.value, quantity, right=order_right, strike=order_strike, expiry=order_expiry)
            if blocked:
                raise HTTPException(status_code=403, detail=reason)

    from app.services.execution_analytics import from_request
    sizing_price = req.trigger_price if req.order_type in (OrderType.TARGET, OrderType.STOPLOSS) else req.limit_price
    analytics = from_request(session, req, sum(qty_chunks), float(sizing_price or 0), order_margin_rate, sizing_stop=sizing_stop)
    if entry_cap_requested is not None:
        analytics["entry_cap_requested_qty"] = entry_cap_requested

    try:
        order = order_service.place_order(
            session_id=req.session_id,
            symbol=session.symbol,
            side=req.side,
            order_type=req.order_type,
            quantity=quantity,
            created_at=int(session.current_time),
            trading_date=session.date,
            trigger_price=req.trigger_price,
            limit_price=req.limit_price,
            is_stoploss=req.is_stoploss,
            right=order_right,
            strike=order_strike,
            expiry=order_expiry,
            target_deviation_pct=req.target_deviation_pct,
            user_id=session.user_id,
            margin_rate=order_margin_rate,
            entry_sl_price=req.entry_sl_price,
            group_id=req.group_id,
            source=_desktop_order_source(session),
            quote_price=req.quote_price,
            quote_timestamp=req.quote_timestamp,
            quote_source=req.quote_source,
            market_order=req.market_order,
            analytics=analytics,
            wallet_ledger_id=_reservation_ledger_id(session),
            wallet_ledger_kind=_ledger_kind(session),
        )
    except InsufficientFundsError as exc:
        raise HTTPException(status_code=402, detail=str(exc))

    if req.execute_immediately and session.session_type == "real":
        if order.order_type != OrderType.LIMIT:
            order_service.cancel_order(session.session_id, order.order_id, session.date)
            raise HTTPException(status_code=400, detail="Immediate execution requires a marketable LIMIT")
        try:
            from app.services.broker_order_service import submit_immediate
            submit_immediate(session, order, asyncio.get_running_loop())
        except Exception as exc:
            if not order.broker_order_id and order.recovery_state not in ("submitting", "unknown"):
                order_service.cancel_order(session.session_id, order.order_id, session.date)
            raise HTTPException(status_code=502, detail=f"Broker placement failed: {exc}") from exc

    # Resting exits are broker-backed; new position orders are local triggers.
    if session.session_type == "real" and order.order_type in (OrderType.STOPLOSS, OrderType.LIMIT):
        try:
            sim_svc._register_kotak_sl_for_order(session, order, asyncio.get_running_loop())
        except Exception as exc:
            if not order.broker_order_id and order.recovery_state not in ("submitting", "unknown"):
                order_service.cancel_order(session.session_id, order.order_id, session.date)
            logger.warning("broker_exit_place_failed session=%s order=%s: %s", session.session_id, order.order_id, exc)
            raise HTTPException(status_code=502, detail=f"Broker exit placement failed: {exc}") from exc

    try:
        session.queue.put_nowait(json.dumps({
            "type": "order_placed",
            "order_id": order.order_id,
            "session_id": order.session_id,
            "user_id": order.user_id,
            "symbol": order.symbol,
            "side": order.side.value,
            "order_type": order.order_type.value,
            "quantity": order.quantity,
            "trigger_price": order.trigger_price,
            "limit_price": order.limit_price,
            "status": order.status.value,
            "created_at": order.created_at,
            "filled_at": order.filled_at,
            "filled_price": order.filled_price,
            "is_stoploss": order.is_stoploss,
            "right": order.right,
            "strike": order.strike,
            "expiry": order.expiry,
        }))
    except Exception:
        pass

    # Place additional split orders (chunks 2..N) for large options SL orders
    if len(qty_chunks) > 1:
        import asyncio as _asyncio
        _loop = _asyncio.get_event_loop()
        for extra_qty in qty_chunks[1:]:
            extra_order = None
            try:
                extra_order = order_service.place_order(
                    session_id=req.session_id,
                    symbol=session.symbol,
                    side=req.side,
                    order_type=req.order_type,
                    quantity=extra_qty,
                    created_at=int(session.current_time),
                    trading_date=session.date,
                    trigger_price=req.trigger_price,
                    limit_price=req.limit_price,
                    entry_sl_price=req.entry_sl_price,
                    is_stoploss=req.is_stoploss,
                    right=order_right,
                    strike=order_strike,
                    expiry=order_expiry,
                    group_id=req.group_id,
                    user_id=session.user_id,
                    margin_rate=order_margin_rate,
                    source=_desktop_order_source(session),
                    market_order=req.market_order,
            analytics=analytics,
                    quote_price=req.quote_price,
                    wallet_ledger_id=_reservation_ledger_id(session),
                    wallet_ledger_kind=_ledger_kind(session),
                )
                if session.session_type == "real" and req.order_type in (OrderType.STOPLOSS, OrderType.LIMIT):
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, extra_order, _loop)
                try:
                    session.queue.put_nowait(json.dumps({
                        "type": "order_placed",
                        "order_id": extra_order.order_id,
                        "session_id": extra_order.session_id,
                        "user_id": extra_order.user_id,
                        "symbol": extra_order.symbol,
                        "side": extra_order.side.value,
                        "order_type": extra_order.order_type.value,
                        "quantity": extra_order.quantity,
                        "trigger_price": extra_order.trigger_price,
                        "limit_price": extra_order.limit_price,
                        "status": extra_order.status.value,
                        "created_at": extra_order.created_at,
                        "filled_at": extra_order.filled_at,
                        "filled_price": extra_order.filled_price,
                        "is_stoploss": extra_order.is_stoploss,
                        "right": extra_order.right,
                        "strike": extra_order.strike,
                        "expiry": extra_order.expiry,
                    }))
                except Exception:
                    pass
            except Exception as exc:
                if extra_order and not extra_order.broker_order_id:
                    order_service.cancel_order(session.session_id, extra_order.order_id, session.date)
                logger.warning("broker_split_exit_failed session=%s quantity=%d: %s", session.session_id, extra_qty, exc)
                session.queue.put_nowait(json.dumps({"type": "broker_error", "message": f"Additional exit chunk ({extra_qty}) failed: {exc}"}))

    return order


@router.get("", response_model=list[Order])
async def get_orders(session_id: str = Query(...), open_only: bool = Query(default=True)):
    if open_only:
        return order_service.get_open_orders(session_id)
    return order_service.get_all_orders(session_id)


@router.delete("/{order_id}", response_model=Order)
async def cancel_order(order_id: str, session_id: str = Query(...), force: bool = False):
    session = sim_svc.get_session(session_id)
    if session and session.session_type == "real" and getattr(session, "broker_refresh_events", None) is not None:
        from app.services.real_broker_state import await_refresh_barrier
        existing = order_service.get_order(session_id, order_id)
        # Cancelling an open exit (SL/LIMIT) must go through; cancelling a pending
        # new-position LIMIT/TARGET order stays gate-able, same split as placement.
        is_exit = existing is not None and sim_svc._is_position_exit(session, existing)
        if not is_exit or not await await_refresh_barrier(session):
            raise HTTPException(status_code=409, detail="Broker refresh is in progress; retry shortly")
    if session:
        async with _session_edit_lock(session):
            return await _cancel_order_locked(order_id, session_id, session, force=force)
    return await _cancel_order_locked(order_id, session_id, session, force=force)


async def _cancel_order_locked(order_id, session_id, session, *, force=False):
    trading_date = session.date if session else ""
    existing = order_service.get_order(session_id, order_id)
    if existing is None or existing.status != order_service.OrderStatus.PENDING:
        raise HTTPException(status_code=404, detail="Order not found or already closed")
    await _require_cancelable(session, existing, force=force)
    if existing.broker_order_id:
        from app.services.kotak_protection import suppress, rollback_suppression, definitive_refusal
        previous = await suppress(session, existing, max(0, existing.quantity - existing.broker_filled_quantity))
        try:
            from app.services.execution_broker import get_service as get_kotak
            await asyncio.to_thread(get_kotak(session).cancel_order, existing.broker_order_id, initiator="user", purpose="user_cancel", context={"session_id": session_id, "order_id": order_id, "user_id": session.user_id})
        except Exception as exc:
            if definitive_refusal(exc):
                await rollback_suppression(existing, previous)
            logger.warning("broker_order_cancel_failed order=%s: %s", order_id, exc)
            raise HTTPException(status_code=502, detail=f"Broker rejected cancellation: {exc}") from exc
    if existing.status != order_service.OrderStatus.PENDING:
        return existing
    order = order_service.cancel_order(session_id, order_id, trading_date)

    return order


async def _bump_quantity_locked(session, order_id: str, new_quantity: int) -> Order | None:
    """Change only the quantity of a pending exit order.

    Bypasses the single-order availability check in `_update_order_locked`:
    that check treats every other still-open order on the same contract as
    "covering" it, which is exactly wrong mid-merge, since the redundant
    orders being folded into this one are deliberately still open at this
    point (see the bump-before-cancel ordering in `_apply_merge_plan`).
    `plan_merge` is itself the source of truth for quantity conservation.
    """
    async with _session_edit_lock(session):
        existing = order_service.get_order(session.session_id, order_id)
        if existing is None or existing.status != order_service.OrderStatus.PENDING:
            return existing
        candidate = existing.model_copy(deep=True)
        candidate.quantity = new_quantity
        from app.services.broker_order_service import sync_order_edit_async, persist_order_async
        from app.services.kotak_service import KotakError
        try:
            await sync_order_edit_async(session, candidate, candidate.order_type, reprice=False)
        except KotakError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        if existing.status != order_service.OrderStatus.PENDING:
            await persist_order_async(existing)
            return existing
        order = order_service.update_order(
            session_id=session.session_id, order_id=order_id, trading_date=session.date,
            quantity=new_quantity, persist=False,
        )
        if order is None:
            return existing
        order.broker_order_id = candidate.broker_order_id
        order.execution_role = candidate.execution_role
        await persist_order_async(order)
        return order


def _merge_lot_size(session, closing_orders: list[Order]) -> int:
    return LOT_SIZES.get(session.symbol, 1) if any(o.right for o in closing_orders) else 1


async def _cancel_merge_redundant(session, order: Order) -> tuple[Order, int, dict]:
    """Cancel one redundant merge order for a real session, waiting for a
    genuine broker-confirmed terminal state before the caller treats its
    quantity as freed. Never raises -- every outcome is captured in the
    returned results entry. Returns (final snapshot, freed quantity, result).
    """
    existing = order_service.get_order(session.session_id, order.order_id)
    if existing is None or existing.status != order_service.OrderStatus.PENDING:
        return existing or order, 0, {'order_id': order.order_id, 'state': 'skipped', 'message': 'Already closed'}
    try:
        await _require_cancelable(session, existing, force=False)
    except HTTPException as exc:
        return existing, 0, {'order_id': order.order_id, 'state': 'cancel_failed', 'message': str(exc.detail)}
    trading_date = session.date if session else ""
    if not existing.broker_order_id:
        remaining = max(0, existing.quantity - existing.broker_filled_quantity)
        cancelled = order_service.cancel_order(session.session_id, order.order_id, trading_date)
        return cancelled, remaining, {'order_id': order.order_id, 'state': 'cancelled', 'message': None}
    from app.services.kotak_protection import suppress, rollback_suppression, definitive_refusal
    from app.services.broker_order_service import cancel_and_confirm
    previous = await suppress(session, existing, max(0, existing.quantity - existing.broker_filled_quantity))
    try:
        outcome = await cancel_and_confirm(session, existing)
    except Exception as exc:
        if definitive_refusal(exc):
            await rollback_suppression(existing, previous)
        return existing, 0, {'order_id': order.order_id, 'state': 'cancel_failed', 'message': str(exc)}
    current = order_service.get_order(session.session_id, order.order_id) or existing
    if outcome == "cancelled":
        freed = max(0, current.quantity - current.broker_filled_quantity)
        return current, freed, {'order_id': order.order_id, 'state': 'cancelled', 'message': None}
    if outcome == "filled":
        return current, 0, {
            'order_id': order.order_id, 'state': 'cancel_raced_fill',
            'message': 'Order filled before the cancel reached the broker; quantity is a realized trade, not freed margin',
        }
    if outcome == "rejected":
        await rollback_suppression(existing, previous)
        return current, 0, {'order_id': order.order_id, 'state': 'cancel_rejected', 'message': 'Broker refused the cancellation; order remains open'}
    # ambiguous: do not roll back suppression, the cancel may still land later.
    from app.services import protection_recovery
    protection_recovery.emit(
        session, existing, existing.recovery_operation_id or '', 'needs_attention',
        "Cancellation could not be confirmed with the broker within the timeout; verify at the broker before relying on consolidated coverage",
    )
    return current, 0, {
        'order_id': order.order_id, 'state': 'cancel_ambiguous',
        'message': "Couldn't confirm cancellation with the broker within a few seconds; verify at the broker",
    }


async def _run_merge_cancel_phase(session, plan: "order_service.MergePlan") -> tuple[int, list[dict], list[str], list[Order]]:
    """Real-session merge Phase 1: cancel each redundant order sequentially,
    each confirmed before moving to the next."""
    total_freed = 0
    results: list[dict] = []
    cancelled_order_ids: list[str] = []
    snapshots: list[Order] = []
    for order in plan.cancel:
        snapshot, freed, result = await _cancel_merge_redundant(session, order)
        results.append(result)
        snapshots.append(snapshot)
        total_freed += freed
        if result['state'] == 'cancelled':
            cancelled_order_ids.append(order.order_id)
    return total_freed, results, cancelled_order_ids, snapshots


async def _run_merge_bump_phase(session, keep: list[tuple[Order, int]], total_freed: int, lot_size: int) -> tuple[list[Order], list[dict]]:
    """Real-session merge Phase 2: recompute keeper targets from what was
    actually freed (not the original static plan) and bump each, individually
    isolated so one keeper's failure doesn't affect the others."""
    max_qty = order_service.get_max_contracts(session.symbol)
    cap = (max_qty // lot_size) * lot_size if lot_size > 1 else max_qty
    bumps = order_service.distribute_freed_quantity(keep, total_freed, cap)
    placed = sum(new_target - order.quantity for order, new_target in bumps)
    bumped_ids = {order.order_id for order, _ in bumps}
    snapshots: list[Order] = []
    results: list[dict] = []
    for order, new_target in bumps:
        try:
            updated = await _bump_quantity_locked(session, order.order_id, new_target)
            snapshots.append(updated or order)
            results.append({'order_id': order.order_id, 'state': 'bumped', 'message': None})
        except HTTPException as exc:
            snapshots.append(order)
            results.append({'order_id': order.order_id, 'state': 'bump_failed', 'message': str(exc.detail)})
    for order, _target in keep:
        if order.order_id not in bumped_ids:
            snapshots.append(order)
    await _verify_bumps_with_broker(session, bumps, snapshots, results)
    if placed < total_freed:
        results.append({
            'order_id': None, 'state': 'excess_freed_quantity',
            'message': f'{total_freed - placed} units freed but could not be redistributed to any keeper within the per-order limit; review manually',
        })
    return snapshots, results


async def _verify_bumps_with_broker(session, bumps, snapshots: list, results: list) -> None:
    """Kotak RMS can silently refuse a quantity increase ("not modified"). Read
    the order book once after the bumps and, where the broker kept the old
    quantity, revert the local quantity so the UI never shows more than Kotak."""
    from app.services import kotak_reports
    from app.services.execution_broker import get_service
    bumped = [(o, t) for o, t in bumps if any(r['order_id'] == o.order_id and r['state'] == 'bumped' for r in results)]
    if not bumped:
        return
    try:
        broker = get_service(session)
        await asyncio.sleep(0.5)
        bundle = await kotak_reports.fetch(broker, force=True)
        from app.services import broker_reports
        rows = {broker_reports.order_id(raw): broker_reports.normalize_order(raw) for raw in bundle.orders or []}
    except Exception as exc:
        logger.warning("merge_bump_verification_unavailable session=%s: %s", session.session_id, exc)
        return
    reverted = False
    for order, target in bumped:
        local = order_service.get_order(session.session_id, order.order_id)
        row = rows.get(local.broker_order_id) if local and local.broker_order_id else None
        if row is None or local.status != order_service.OrderStatus.PENDING or not row['quantity'] or row['quantity'] == local.quantity:
            continue
        reason = row.get('reject_reason') if row.get('reject_reason') not in ('', '--') else 'broker kept the previous quantity'
        logger.warning("merge_bump_not_applied order=%s local=%d broker=%d reason=%s", local.order_id, local.quantity, row['quantity'], reason)
        fixed = order_service.update_order(session_id=session.session_id, order_id=local.order_id, trading_date=session.date,
                                           quantity=row['quantity'], persist=False)
        if fixed is not None:
            from app.services.broker_order_service import persist_order_async
            await persist_order_async(fixed)
            snapshots[:] = [fixed if s.order_id == fixed.order_id else s for s in snapshots]
        for r in results:
            if r['order_id'] == order.order_id and r['state'] == 'bumped':
                r['state'], r['message'] = 'bump_failed', f"Kotak did not apply the quantity increase ({reason})"
        reverted = True
    if reverted:
        from app.services import kotak_protection
        kotak_protection.request(session, reason='manual_completed')


async def _bulk_update_sl_merge_aware(session, closing_orders: list[Order], trigger_price: float, *, merge: bool) -> dict:
    """Reprice all closing SL orders; when merge, also consolidate into the fewest orders."""
    lot_size = _merge_lot_size(session, closing_orders)
    plan = (
        order_service.plan_merge(closing_orders, order_service.get_max_contracts(session.symbol), lot_size)
        if merge else order_service.MergePlan(keep=[], cancel=[])
    )

    async def _reprice_one(order: Order):
        update_kwargs = {"limit_price": trigger_price} if order.order_type == OrderType.LIMIT else {"trigger_price": trigger_price}
        try:
            updated = await update_order(order.order_id, UpdateOrderRequest(**update_kwargs), session_id=session.session_id)
            return updated, {'order_id': order.order_id, 'state': 'confirmed', 'message': None}
        except HTTPException as exc:
            return None, {'order_id': order.order_id, 'state': 'failed', 'message': str(exc.detail)}

    if not plan.keep and not plan.cancel:
        updated_orders, results = [], []
        for order in closing_orders:
            updated, result = await _reprice_one(order)
            results.append(result)
            if updated:
                updated_orders.append(updated)
        return {"updated": len(updated_orders), "orders": updated_orders, "results": results}

    # Phase 0 (both session types): reprice every closing order, keepers and
    # redundants alike -- repricing has no margin impact, and this leaves a
    # redundant order that fails to cancel in Phase 1 at the correct price.
    repriced: dict[str, Order] = {}
    results: list[dict] = []
    for order in closing_orders:
        updated, result = await _reprice_one(order)
        results.append(result)
        repriced[order.order_id] = updated or order
    confirmed_count = sum(1 for r in results if r['state'] == 'confirmed')

    if session.session_type == "real":
        fresh_keep = [(repriced[order.order_id], target) for order, target in plan.keep]
        total_freed, cancel_results, cancelled_order_ids, cancel_snapshots = await _run_merge_cancel_phase(session, plan)
        results.extend(cancel_results)
        bumped_snapshots, bump_results = await _run_merge_bump_phase(session, fresh_keep, total_freed, lot_size)
        results.extend(bump_results)
        updated_orders = bumped_snapshots + cancel_snapshots
    else:
        # Non-real: no margin concept -- bump keepers first (coverage only
        # rises), cancel redundant orders second, as originally designed.
        updated_orders = []
        for order, target_qty in plan.keep:
            updated = repriced[order.order_id]
            if updated and updated.status == order_service.OrderStatus.PENDING and updated.quantity != target_qty:
                try:
                    updated = await _bump_quantity_locked(session, updated.order_id, target_qty)
                    results.append({'order_id': order.order_id, 'state': 'bumped', 'message': None})
                except HTTPException as exc:
                    results.append({'order_id': order.order_id, 'state': 'bump_failed', 'message': str(exc.detail)})
            updated_orders.append(updated or order)

        cancelled_order_ids = []
        for order in plan.cancel:
            try:
                cancelled = await _cancel_order_locked(order.order_id, session.session_id, session)
                updated_orders.append(cancelled)
                cancelled_order_ids.append(order.order_id)
            except HTTPException as exc:
                results.append({'order_id': order.order_id, 'state': 'failed', 'message': str(exc.detail)})

    return {
        "updated": confirmed_count,
        "orders": updated_orders,
        "merged_from": len(closing_orders),
        "merged_to": len(closing_orders) - len(cancelled_order_ids),
        "cancelled_order_ids": cancelled_order_ids,
        "results": results,
    }


async def _bulk_convert_merge_aware(session, closing_orders: list[Order], new_order_type: OrderType, price: float | None, *, merge: bool) -> dict:
    """Convert all closing orders to one type/price; when merge, also consolidate into the fewest orders."""
    lot_size = _merge_lot_size(session, closing_orders)
    plan = (
        order_service.plan_merge(closing_orders, order_service.get_max_contracts(session.symbol), lot_size)
        if merge else order_service.MergePlan(keep=[], cancel=[])
    )

    async def _convert_one(order: Order):
        try:
            updated = await _convert_with_broker_async(session, order, new_order_type, price)
            state = (updated.broker_conversion or {}).get('state', 'confirmed')
            return updated, {'order_id': order.order_id, 'state': state, 'message': (updated.broker_conversion or {}).get('message')}
        except (HTTPException, ValueError) as exc:
            return None, {'order_id': order.order_id, 'state': 'failed', 'message': str(getattr(exc, 'detail', exc))}

    if not plan.keep and not plan.cancel:
        converted_orders, results = [], []
        for order in closing_orders:
            updated, result = await _convert_one(order)
            results.append(result)
            if updated is not None:
                converted_orders.append(updated)
        return {"converted": sum(r['state'] == 'confirmed' for r in results), "orders": converted_orders, "results": results}

    # Phase 0 (both session types): convert/reprice every closing order,
    # keepers and redundants alike -- see _bulk_update_sl_merge_aware.
    converted: dict[str, Order] = {}
    results: list[dict] = []
    for order in closing_orders:
        updated, result = await _convert_one(order)
        results.append(result)
        converted[order.order_id] = updated if updated is not None else order
    confirmed_count = sum(1 for r in results if r['state'] == 'confirmed')

    if session.session_type == "real":
        fresh_keep = [(converted[order.order_id], target) for order, target in plan.keep]
        total_freed, cancel_results, cancelled_order_ids, cancel_snapshots = await _run_merge_cancel_phase(session, plan)
        results.extend(cancel_results)
        bumped_snapshots, bump_results = await _run_merge_bump_phase(session, fresh_keep, total_freed, lot_size)
        results.extend(bump_results)
        converted_orders = bumped_snapshots + cancel_snapshots
    else:
        converted_orders = []
        for order, target_qty in plan.keep:
            updated = converted[order.order_id]
            if updated.status == order_service.OrderStatus.PENDING and updated.quantity != target_qty:
                try:
                    updated = await _bump_quantity_locked(session, updated.order_id, target_qty)
                    results.append({'order_id': order.order_id, 'state': 'bumped', 'message': None})
                except HTTPException as exc:
                    results.append({'order_id': order.order_id, 'state': 'bump_failed', 'message': str(exc.detail)})
            converted_orders.append(updated)

        cancelled_order_ids = []
        for order in plan.cancel:
            try:
                cancelled = await _cancel_order_locked(order.order_id, session.session_id, session)
                converted_orders.append(cancelled)
                cancelled_order_ids.append(order.order_id)
            except HTTPException as exc:
                results.append({'order_id': order.order_id, 'state': 'failed', 'message': str(exc.detail)})

    return {
        "converted": confirmed_count,
        "orders": converted_orders,
        "results": results,
        "merged_from": len(closing_orders),
        "merged_to": len(closing_orders) - len(cancelled_order_ids),
        "cancelled_order_ids": cancelled_order_ids,
    }


@router.patch("/bulk-update-sl")
async def bulk_update_sl_route(req: BulkUpdateSLRequest):
    """
    Set all pending stoploss closing orders for a session's symbol/right to the same price.
    Pending LIMIT/TARGET exit orders are intentionally left unchanged.
    Handles Kotak real-trading orders too. When req.merge is set, also
    consolidates the closing orders into the fewest possible, bounded by the
    exchange's per-order quantity limit.
    """
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if req.trigger_price <= 0:
        raise HTTPException(status_code=400, detail="trigger_price must be positive")
    from app.services.guardrail_service import enforce_order_timing
    enforce_order_timing(session, exit_edit=True)  # only pending closing stoplosses are touched

    right = req.right.upper() if req.right else None
    closing_orders = [
        order for order in _get_closing_orders(session, right)
        if order.is_stoploss
    ]

    if not closing_orders:
        return {"updated": 0, "orders": []}

    return await _bulk_update_sl_merge_aware(session, closing_orders, req.trigger_price, merge=req.merge)


@router.patch("/bulk-convert")
async def bulk_convert_route(req: BulkConvertRequest):
    """Convert all pending closing orders for a session's right to a different type, keeping same price.
    When req.merge is set, also consolidates the closing orders into the fewest possible,
    bounded by the exchange's per-order quantity limit."""
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    from app.services.guardrail_service import enforce_order_timing
    enforce_order_timing(session, exit_edit=True)  # closing orders only (position exits by construction), with or without merge

    right = req.right.upper() if req.right else None
    target_orders = _get_closing_orders(session, right)

    if not target_orders:
        return {"converted": 0, "orders": []}

    return await _bulk_convert_merge_aware(session, target_orders, req.new_order_type, req.price, merge=req.merge)



@router.post("/{order_id}/convert", response_model=Order)
async def convert_order(order_id: str, req: ConvertOrderRequest):
    """Convert a PENDING order to a different type (TARGET↔LIMIT, STOPLOSS→LIMIT)."""
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    from app.services.guardrail_service import enforce_order_timing, is_exit_modification
    existing = order_service.get_order(req.session_id, order_id)
    # Converting keeps the side and contract, so converting a pending exit (stoploss to limit or market) cannot open a position.
    enforce_order_timing(session, exit_edit=is_exit_modification(session, existing))
    if existing is None or existing.status != order_service.OrderStatus.PENDING:
        raise HTTPException(status_code=404, detail="Order not found or not pending")
    order = await _convert_with_broker_async(session, existing, req.new_order_type, req.price)
    if order.status != order_service.OrderStatus.PENDING or order.broker_conversion:
        return order

    # Emit SSE event so the frontend updates the order in-place
    try:
        import json as _json
        session.queue.put_nowait(_json.dumps({
            "type": "order_converted",
            "order_id": order.order_id,
            "new_order_type": order.order_type.value,
            "trigger_price": order.trigger_price,
            "limit_price": order.limit_price,
            "is_stoploss": order.is_stoploss,
        }))
    except Exception:
        pass

    return order


@router.patch("/{order_id}", response_model=Order)
async def update_order(order_id: str, req: UpdateOrderRequest, session_id: str = Query(...)):
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    from app.services.guardrail_service import enforce_order_timing, is_exit_modification
    # With "Allow exit edits" on, a price / quantity edit of a pending exit order is allowed outside the Order timing window.
    enforce_order_timing(session, exit_edit=is_exit_modification(session, order_service.get_order(session_id, order_id)))
    async with _session_edit_lock(session):
        return await _update_order_locked(session, order_id, req, session_id)


async def _update_order_locked(session, order_id, req, session_id, *, swing_amendment=False):
    existing = order_service.get_order(session_id, order_id)
    if existing is None or existing.status != order_service.OrderStatus.PENDING:
        raise HTTPException(status_code=404, detail="Order not found or not pending")
    _require_confirmed_recovery(existing)
    if req.trigger_price is None and req.limit_price is None and req.quantity is None:
        raise HTTPException(status_code=400, detail="Provide trigger_price, limit_price, or quantity to update")
    if req.quantity is not None and req.quantity != existing.quantity and not (swing_amendment and session.trading_style == "swing"):
        if not (existing.is_stoploss or existing.order_type == OrderType.STOPLOSS):
            raise HTTPException(status_code=400, detail="Quantity can only be updated for pending stop-loss orders")
        lot_size = LOT_SIZES.get(session.symbol, 1) if existing.right else 1
        if req.quantity < lot_size or req.quantity % lot_size != 0:
            raise HTTPException(status_code=400, detail=f"Stop-loss quantity must be a positive multiple of {lot_size}")
        available, position_quantity = _stoploss_available_quantity(
            session, existing.right, existing.strike, existing.expiry, exclude_order_id=order_id,
        )
        if req.quantity <= existing.broker_filled_quantity:
            raise HTTPException(status_code=400, detail="Stop-loss total quantity must exceed its already-filled quantity")
        if req.quantity - existing.broker_filled_quantity > available:
            raise HTTPException(
                status_code=400,
                detail=f"Stop-loss quantity exceeds available uncovered position ({available} of {position_quantity})",
            )

    if existing.order_type != OrderType.LIMIT and req.limit_price is not None:
        raise HTTPException(status_code=400, detail="Target and stoploss limits are calculated from their trigger")
    candidate = existing.model_copy(deep=True)
    for name in ("trigger_price", "limit_price", "quantity"):
        value = getattr(req, name)
        if value is not None:
            setattr(candidate, name, value)
    if req.quantity is None and session.session_type == "real" and existing.broker_order_id:
        # A price-only edit re-sends a quantity to Kotak. Never send a stale
        # local one (e.g. after a merge bump): trust a fresh broker report.
        from app.services import kotak_reports, real_broker_state
        from app.services.execution_broker import get_service
        try:
            row = kotak_reports.broker_row(get_service(session), existing.broker_order_id)
        except Exception:
            row = None
        if row and row["status"] in real_broker_state.OPEN and row["quantity"] and row["quantity"] != existing.quantity:
            logger.warning("order_edit_quantity_resynced order=%s local=%d broker=%d", existing.order_id, existing.quantity, row["quantity"])
            existing.quantity = candidate.quantity = row["quantity"]
    from app.services.broker_order_service import sync_order_edit_async, persist_order_async
    from app.services.kotak_service import KotakError
    from app.services.kotak_protection import suppress, rollback_suppression, definitive_refusal
    previous = await suppress(session, existing, max(0, existing.quantity - req.quantity) if req.quantity is not None else 0)
    try:
        await sync_order_edit_async(session, candidate, candidate.order_type, reprice=req.trigger_price is not None or req.limit_price is not None)
    except KotakError as exc:
        if definitive_refusal(exc):
            await rollback_suppression(existing, previous)
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    # A broker fill can arrive while the edit acknowledgement is in flight.
    if existing.status != order_service.OrderStatus.PENDING:
        await persist_order_async(existing)
        return existing

    order = order_service.update_order(
        session_id=session_id,
        order_id=order_id,
        trading_date=session.date,
        trigger_price=req.trigger_price,
        limit_price=req.limit_price,
        quantity=req.quantity,
        target_deviation_pct=req.target_deviation_pct,
        execution_gap_pct=candidate.execution_gap_pct,
        persist=False,
    )
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found or not pending")

    order.broker_order_id = candidate.broker_order_id
    order.execution_role = candidate.execution_role
    await persist_order_async(order, strict=swing_amendment)
    return order


@router.post("/{order_id}/split", response_model=list[Order])
async def split_order(order_id: str, req: SplitOrderRequest, session_id: str = Query(...),
                      user_id: str = Depends(get_request_user_id)):
    session = sim_svc.get_session(session_id)
    if session is None or session.user_id != user_id:
        raise HTTPException(404, detail="Session not found")
    if session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(409, detail="Session ended; pending orders cannot be split")
    from app.services.guardrail_service import enforce_order_timing, is_exit_modification
    enforce_order_timing(session, exit_edit=is_exit_modification(session, order_service.get_order(session_id, order_id)))
    async with _session_edit_lock(session):
        order = order_service.get_order(session_id, order_id)
        if order is None or order.user_id != user_id:
            raise HTTPException(404, detail="Order not found")
        # A confirmed operation is safe to retry even if a fill has since arrived.
        if (order.split_operation or {}).get('operation_id') != req.operation_id:
            _require_confirmed_recovery(order)
        from app.services.order_split import split
        return await split(session, order, req.operation_id)
