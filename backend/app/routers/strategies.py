"""
Strategies router: start, cancel, and list automated trading strategies.

POST /api/strategies/start            — register a new strategy for a running session
POST /api/strategies/cancel-all       — cancel all running strategies for a session
POST /api/strategies/{id}/cancel      — cancel a single strategy
PATCH /api/strategies/{id}/price      — update lock price for LockProfit / TargetProfit
GET  /api/strategies                  — list running strategies for a session
"""
from app.services.strategy_presentation import strategy_line_price

from fastapi import APIRouter, Depends, HTTPException

from app.models.schemas import (
    StartStrategyRequest,
    UpdateStrategyPriceRequest,
    StrategyResponse,
    CancelAllStrategiesRequest,
    StrategyType,
    UpdateTargetProfitSizeRequest,
)
from app.services import simulation as sim_svc
from app.services import strategy_service
from app.services.trading import get_position
from app.dependencies import get_request_user_id

router = APIRouter(prefix="/api/strategies", tags=["strategies"])


def _session_or_404(session_id: str, user_id: str | None = None):
    session = sim_svc.get_session(session_id)
    if not session or (user_id is not None and session.user_id != user_id):
        raise HTTPException(status_code=404, detail="Session not found")
    return session


@router.post("/start", response_model=StrategyResponse)
def start_strategy(req: StartStrategyRequest, user_id: str = Depends(get_request_user_id)):
    session = _session_or_404(req.session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing, is_exit_strategy_type
    # An AutoStop only fires at a bar boundary, so it may be armed at any time. An exit strategy (it refuses to start on a flat book)
    # may be added at any time with "Allow exit edits"; every other strategy start is held to the window.
    enforce_order_timing(session, skip_timing=req.strategy_type == StrategyType.AUTO_STOP, exit_edit=is_exit_strategy_type(req.strategy_type))
    if getattr(session, 'session_type', 'sim') == 'real':
        from app.services.real_trading_day import state
        status = state(user_id)
        if status['state'] != 'active':
            raise HTTPException(403, 'Real trading is locked for this IST day; new strategies are disabled')

    right = req.right.upper() if req.right else None

    # Validate right for options sessions
    if right and right not in ("CE", "PE"):
        raise HTTPException(status_code=400, detail="right must be 'CE' or 'PE'")

    # Exit and TradeManagement strategies require an open position
    if req.strategy_type in (
        StrategyType.BREAK_EVEN,
        StrategyType.AGGRESSIVE_STOPLOSS,
        StrategyType.TARGET_PROFIT,
        StrategyType.LOCK_PROFIT,
        StrategyType.RISK_FREE_TARGET,
        StrategyType.UNDERLYING_TARGET_PROFIT,
        StrategyType.UNDERLYING_STOPLOSS,
    ):
        position = get_position(session.session_id, session.symbol, right, strike=req.strike, expiry=req.expiry)
        if position.side == "FLAT":
            raise HTTPException(
                status_code=400,
                detail=f"{req.strategy_type.value} requires an open position",
            )

    # AutoStop requires a sizing parameter
    if req.strategy_type == StrategyType.AUTO_STOP:
        if req.quantity is None and req.funds_ratio_pct is None and req.risk_ratio_pct is None:
            raise HTTPException(
                status_code=400,
                detail="AutoStop requires quantity, funds_ratio_pct, or risk_ratio_pct",
            )

    # TargetProfit and UnderlyingTargetProfit require a target value
    if req.strategy_type in (StrategyType.TARGET_PROFIT, StrategyType.UNDERLYING_TARGET_PROFIT):
        if req.target_profit_value is None:
            raise HTTPException(
                status_code=400,
                detail=f"{req.strategy_type.value} requires target_profit_value",
            )
        if req.target_profit_value <= 0:
            raise HTTPException(
                status_code=400,
                detail="target_profit_value must be positive",
            )

    # UnderlyingTargetProfit is options-only — right must be CE or PE
    if req.strategy_type == StrategyType.UNDERLYING_TARGET_PROFIT:
        if right not in ("CE", "PE"):
            raise HTTPException(
                status_code=400,
                detail="UnderlyingTargetProfit requires right='CE' or 'PE' (options only)",
            )

    # UnderlyingStoploss is options-only and requires underlying_sl_price
    if req.strategy_type == StrategyType.UNDERLYING_STOPLOSS:
        if right not in ("CE", "PE"):
            raise HTTPException(
                status_code=400,
                detail="UnderlyingStoploss requires right='CE' or 'PE' (options only)",
            )
        if req.underlying_sl_price is None or req.underlying_sl_price <= 0:
            raise HTTPException(
                status_code=400,
                detail="UnderlyingStoploss requires underlying_sl_price > 0",
            )

    # LockProfit requires a lock price value
    if req.strategy_type == StrategyType.LOCK_PROFIT:
        if req.lock_profit_value is None:
            raise HTTPException(
                status_code=400,
                detail="LockProfit requires lock_profit_value",
            )
        if req.lock_profit_value <= 0:
            raise HTTPException(
                status_code=400,
                detail="lock_profit_value must be positive",
            )

    # RiskFreeTarget needs a target price that is worth waiting for: beyond the stop it will place (breakeven + charges + buffer)
    if req.strategy_type == StrategyType.RISK_FREE_TARGET:
        if req.risk_free_target_price is None or req.risk_free_target_price <= 0:
            raise HTTPException(status_code=400, detail="RiskFreeTarget requires risk_free_target_price > 0")
        strike_for_position = req.strike if req.strike is not None else (session.strike_ce if right == "CE" else session.strike_pe if right == "PE" else None)
        position = get_position(session.session_id, session.symbol, right, strike=strike_for_position, expiry=req.expiry or (session.expiry if right else None))
        buffer_ticks = max(1, min(8, req.risk_free_buffer_ticks))
        stop = strategy_service.risk_free_stop_price(position, getattr(session, "brokerage_per_order", 0.0), buffer_ticks)
        beyond = req.risk_free_target_price > stop if position.side == "LONG" else req.risk_free_target_price < stop
        if not beyond:
            raise HTTPException(
                status_code=400,
                detail=f"The target {req.risk_free_target_price:.2f} must be {'above' if position.side == 'LONG' else 'below'} the risk-free stop {stop:.2f} (breakeven + charges + buffer)",
            )

    # For options sessions AutoStop is always BUY
    direction = req.direction.upper()
    if session.instrument_type == "options" and req.strategy_type == StrategyType.AUTO_STOP:
        direction = "BUY"

    # Build metadata from request
    metadata: dict = {
        "autostop_order_type": req.autostop_order_type,
        "autostop_trigger_type": req.autostop_trigger_type,
        "autostop_deviation_pct": req.autostop_deviation_pct,
        "direction": direction,
        "only_in_profit": req.only_in_profit,
        "breakeven_mode": req.breakeven_mode,
        "target_profit_value": req.target_profit_value,
        "target_profit_size": req.target_profit_size,
        "underlying_stoploss_size": req.underlying_stoploss_size,
        "target_profit_is_pct": req.target_profit_is_pct,
        "target_profit_buffer_ticks": max(1, min(5, req.target_profit_buffer_ticks)),
        "triggered": False,
        "risk_free_target_price": req.risk_free_target_price,
        "risk_free_buffer_ticks": max(1, min(8, req.risk_free_buffer_ticks)),
    }
    if req.quantity is not None:
        metadata["quantity"] = req.quantity
    if req.funds_ratio_pct is not None:
        metadata["funds_ratio_pct"] = req.funds_ratio_pct
    if req.risk_ratio_pct is not None:
        metadata["risk_ratio_pct"] = req.risk_ratio_pct
    if req.entry_sl_price is not None:
        metadata["entry_sl_price"] = req.entry_sl_price
    if req.underlying_sl_price is not None:
        metadata["underlying_sl_price"] = req.underlying_sl_price

    if right:
        strike = req.strike if req.strike is not None else session.strike_ce if right == 'CE' else session.strike_pe
        expiry = req.expiry or session.expiry
        metadata.update(desktop_strike=strike, desktop_expiry=expiry,
                        desktop_contract_key=f"{session.symbol}:{expiry}:{strike}:{right}",
                        contract_scope=req.contract_scope)
        reference = get_position(session.session_id, session.symbol, right, strike=strike, expiry=expiry)
        metadata['underlying_reference_side'] = reference.side
    # LockProfit: resolve pct → absolute price at start time
    if req.strategy_type == StrategyType.LOCK_PROFIT:
        lock_value = req.lock_profit_value  # validated non-None above
        if req.lock_profit_is_pct:
            session_capital = float(getattr(session, "session_capital", 0))
            position = get_position(session.session_id, session.symbol, right, strike=req.strike, expiry=req.expiry)
            if position.side != "FLAT" and position.quantity > 0 and session_capital > 0:
                target_pnl = (lock_value / 100.0) * session_capital
                from app.services.strategy_service import _ceil_tick
                if position.side == "LONG":
                    lock_value = _ceil_tick(position.avg_entry_price + target_pnl / position.quantity)
                else:
                    lock_value = _ceil_tick(position.avg_entry_price - target_pnl / position.quantity)
        metadata["lock_profit_price"] = lock_value

    instance = strategy_service.start_strategy(
        session=session,
        strategy_type=req.strategy_type.value,
        right=right,
        metadata=metadata,
    )
    replaced = strategy_service.cancel_replaced_autostops(session.session_id, instance)
    return StrategyResponse(
        replaced_strategy_ids=replaced,
        strategy_id=instance.strategy_id,
        strategy_type=instance.strategy_type,
        symbol=instance.symbol,
        right=instance.right,
        status=instance.status.value,
        triggered=bool(instance.metadata.get("triggered", False)),
        price=strategy_line_price(instance),
        strike=instance.metadata.get("desktop_strike"),
        expiry=instance.metadata.get("desktop_expiry"),
        contract_key=instance.metadata.get("desktop_contract_key"),
        target_profit_value=instance.metadata.get("target_profit_value"),
        target_profit_size=instance.metadata.get("underlying_stoploss_size" if instance.strategy_type == "UnderlyingStoploss" else "target_profit_size", "full"),
        target_profit_is_pct=bool(instance.metadata.get("target_profit_is_pct", False)),
    )


@router.post("/cancel-all")
def cancel_all_strategies(
    req: CancelAllStrategiesRequest,
    user_id: str = Depends(get_request_user_id),
):
    _session_or_404(req.session_id, user_id)
    count = strategy_service.cancel_all(req.session_id)
    return {"cancelled": count}


@router.post("/{strategy_id}/cancel")
def cancel_strategy(
    strategy_id: str,
    req: CancelAllStrategiesRequest,
    user_id: str = Depends(get_request_user_id),
):
    _session_or_404(req.session_id, user_id)
    found = strategy_service.cancel_strategy(req.session_id, strategy_id)
    if not found:
        raise HTTPException(status_code=404, detail="Strategy not found or not running")
    return {"cancelled": strategy_id}


@router.patch("/{strategy_id}/price")
def update_strategy_price(
    strategy_id: str,
    req: UpdateStrategyPriceRequest,
    user_id: str = Depends(get_request_user_id),
):
    session = _session_or_404(req.session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing, is_exit_strategy
    enforce_order_timing(session, exit_edit=is_exit_strategy(req.session_id, strategy_id))
    if req.price <= 0:
        raise HTTPException(status_code=400, detail="price must be positive")
    found = strategy_service.update_strategy_price(req.session_id, strategy_id, req.price)
    if not found:
        raise HTTPException(status_code=404, detail="Strategy not found, not running, or not price-updatable")
    return {"updated": strategy_id, "price": req.price}


@router.get("", response_model=list[StrategyResponse])
def list_strategies(session_id: str, user_id: str = Depends(get_request_user_id)):
    _session_or_404(session_id, user_id)
    running = strategy_service.list_running(session_id)
    return [
        StrategyResponse(
            strategy_id=s.strategy_id,
            strategy_type=s.strategy_type,
            symbol=s.symbol,
            right=s.right,
            status=s.status.value,
            triggered=bool(s.metadata.get("triggered", False)),
            price=strategy_line_price(s),
            strike=s.metadata.get("desktop_strike"),
            expiry=s.metadata.get("desktop_expiry"),
            contract_key=s.metadata.get("desktop_contract_key"),
            target_profit_value=s.metadata.get("target_profit_value"),
            target_profit_size=s.metadata.get("underlying_stoploss_size" if s.strategy_type == "UnderlyingStoploss" else "target_profit_size", "full"),
            target_profit_is_pct=bool(s.metadata.get("target_profit_is_pct", False)),
        )
        for s in running
    ]


@router.patch("/{strategy_id}/size")
def update_target_profit_size(strategy_id: str, req: UpdateTargetProfitSizeRequest, user_id: str = Depends(get_request_user_id)):
    session = _session_or_404(req.session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing, is_exit_strategy
    enforce_order_timing(session, exit_edit=is_exit_strategy(session.session_id, strategy_id))
    if not strategy_service.update_target_profit_size(session.session_id, strategy_id, req.target_profit_size):
        raise HTTPException(status_code=404, detail="Take-profit strategy not found or no longer armed")
    session.queue.put_nowait(__import__("json").dumps({"type": "strategy_updated", "strategy_id": strategy_id, "target_profit_size": req.target_profit_size}))
    return {"updated": strategy_id, "target_profit_size": req.target_profit_size}
