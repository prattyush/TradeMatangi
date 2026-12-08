"""
Strategy service: automated trading strategies that run alongside the simulation.

Strategy types:
  AutoStop           - Entry: places TARGET order at bar high/low (or % from close) on each bar close.
  BreakEven          - Exit: shifts / converts all open SL orders to breakeven on every tick.
  AggressiveStoploss - TradeManagement: shifts ALL open SL orders to 1% from bar close on each bar close.
  LockProfit         - TradeManagement: one-time move of ALL open SL orders to the lock price when triggered.
  RiskFreeTarget     - TradeManagement: when the target price is reached, a stoploss at breakeven + charges + a few ticks (never loosened).

Lifecycle:
  - start_strategy()  adds an instance to the in-memory registry and writes to DynamoDB.
  - on_tick()         is called from _emit_tick_and_check_orders for every tick; evaluates
                      bar-close and per-tick strategy logic.
  - cancel_all()      marks all running instances CANCELLED (in-memory + DynamoDB) and clears them.
  - clear_session()   called on session stop to purge registry state.

Cross-process cancellation:
  cancel_all() writes CANCELLED status to DynamoDB.  Strategies in a different process
  detect cancellation on their next trigger by re-reading DB status.  Same-process
  cancellation is immediate via the in-memory `status` flag.
"""
from __future__ import annotations

from app.services.practice_wallets import ledger_kind_of as _ledger_kind_of
from app.services import performance_diagnostics as diagnostics

from app.services.instrument_identity import strike_number
from app.services.execution_analytics import strategy_context

import logging
import math
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from enum import Enum

logger = logging.getLogger(__name__)

# ── Tick-size helpers ─────────────────────────────────────────────────────────

_TICK_SIZE = 0.05  # NSE/BSE minimum price increment


def _session_strike(session, tick_right: str | None, strategy=None) -> int | None:
    """Return the correct strike for the given tick right, using per-right strike when available."""
    if tick_right and strategy and strategy.metadata.get("desktop_strike") is not None:
        return strike_number(strategy.metadata["desktop_strike"])
    if tick_right == "CE":
        return getattr(session, "strike_ce", None) or getattr(session, "strike", None)
    if tick_right == "PE":
        return getattr(session, "strike_pe", None) or getattr(session, "strike", None)
    return getattr(session, "strike", None)


def _strategy_expiry(strategy, session, tick_right: str | None) -> str | None:
    return (strategy.metadata.get("desktop_expiry") or getattr(session, "expiry", None)) if tick_right else None


def _strategy_position(strategy, session, tick_right: str | None):
    from app.services.trading import get_position
    if not strategy.metadata.get("desktop_contract_key"):
        return get_position(session.session_id, session.symbol, tick_right)
    return get_position(session.session_id, session.symbol, tick_right,
        strike=_session_strike(session, tick_right, strategy) if tick_right else None,
        expiry=_strategy_expiry(strategy, session, tick_right))


def _margin_rate_for_quantity(session, tick_right: str | None) -> float:
    if (
        tick_right is None
        and getattr(session, "instrument_type", None) == "equity"
        and getattr(session, "session_type", None) in ("sim", "stepwise", "paper", "real")
    ):
        from app.config import EQUITY_MIS_MARGIN_RATE
        return EQUITY_MIS_MARGIN_RATE
    return 1.0


def _wallet_balance_for_quantity(session) -> float:
    from app.services import wallet_service
    ledger_id = getattr(session, "wallet_ledger_id", "")
    if ledger_id:
        ledger_kind = "paper" if session.session_type == "paper" else "real" if session.session_type == "real" else _ledger_kind_of(ledger_id)
        return wallet_service.get_ledger_balance(session.user_id, session.date, ledger_id, ledger_kind)
    return wallet_service.get_balance(session.user_id, session.date)


def _wallet_ledger_kwargs(session) -> dict:
    ledger_id = getattr(session, "wallet_ledger_id", "")
    if not ledger_id:
        return {}
    ledger_kind = "paper" if session.session_type == "paper" else "real" if session.session_type == "real" else _ledger_kind_of(ledger_id)
    return {"wallet_ledger_id": ledger_id, "wallet_ledger_kind": ledger_kind}


def _ceil_tick(price: float) -> float:
    """Round price UP to the nearest ₹0.05 tick."""
    return round(math.ceil(round(price / _TICK_SIZE, 10)) * _TICK_SIZE, 2)


def _floor_tick(price: float) -> float:
    """Round price DOWN to the nearest ₹0.05 tick."""
    return round(math.floor(round(price / _TICK_SIZE, 10)) * _TICK_SIZE, 2)


def risk_free_stop_price(position, brokerage_per_order: float, buffer_ticks: int = 4) -> float:
    """
    The stoploss price at which a position cannot end in a loss: breakeven plus the entry and exit charges per share plus
    `buffer_ticks` ticks (the buffer is slippage room for when the stop triggers). A long position's stop is rounded up, a short's down,
    so the tick never eats the buffer. The entry charge is the position's actual entry commission when known, else estimated at the
    average price; the exit charge is estimated at the average price (a stop near it, so the error is a few paise per share).
    """
    from app.models.schemas import TradeSide
    from app.services.trading import compute_commission
    if position.quantity <= 0 or position.side == "FLAT":
        raise ValueError("A risk-free stop needs an open position")
    long = position.side == "LONG"
    entry_side, exit_side = (TradeSide.BUY, TradeSide.SELL) if long else (TradeSide.SELL, TradeSide.BUY)
    avg = position.avg_entry_price
    entry = position.entry_commission if position.entry_commission > 0 else compute_commission(entry_side, avg, position.quantity, brokerage_per_order)
    cost_per_share = (entry + compute_commission(exit_side, avg, position.quantity, brokerage_per_order)) / position.quantity
    buffer = max(1, int(buffer_ticks)) * _TICK_SIZE
    return _ceil_tick(avg + cost_per_share + buffer) if long else _floor_tick(avg - cost_per_share - buffer)


def _main_buffer(price: float) -> float:
    """max(3 ticks, 0.25% of price), ceiled to tick."""
    return _ceil_tick(max(3 * _TICK_SIZE, 0.0025 * price))


def _trigger_buffer(price: float) -> float:
    """0.3% of price, ceiled to tick — ensures LTP is on the correct side of a new SL."""
    return _ceil_tick(0.003 * price)


class StrategyStatus(str, Enum):
    RUNNING = "RUNNING"
    CANCELLED = "CANCELLED"
    COMPLETED = "COMPLETED"


@dataclass
class StrategyInstance:
    strategy_id: str
    session_id: str
    user_id: str
    strategy_type: str   # "AutoStop" | "BreakEven" | "AggressiveStoploss"
    symbol: str
    right: str | None    # "CE" | "PE" | None (equity)
    status: StrategyStatus
    metadata: dict       # strategy-specific config (direction, qty, ratio, trigger settings…)
    # Bar OHLC tracking — reconstructed from ticks, not persisted
    _last_bar_slot: int | None = field(default=None, repr=False)
    _bar_open: float = field(default=0.0, repr=False)
    _bar_high: float = field(default=0.0, repr=False)
    _bar_low: float = field(default=0.0, repr=False)
    _bar_close: float = field(default=0.0, repr=False)


# session_id → list[StrategyInstance]
_registry: dict[str, list[StrategyInstance]] = {}


# ── Persistence ──────────────────────────────────────────────────────────────

def _write_strategy_to_db(strategy: StrategyInstance, *, strict: bool = False) -> None:
    session = None
    try:
        from app.services.db import get_dynamodb_resource
        table = get_dynamodb_resource().Table("Strategies")
        item: dict = {
            "strategy_id": strategy.strategy_id,
            "session_id": strategy.session_id,
            "user_id": strategy.user_id,
            "strategy_type": strategy.strategy_type,
            "symbol": strategy.symbol,
            "status": strategy.status.value,
        }
        if strategy.right is not None:
            item["right"] = strategy.right
        # Store metadata (convert floats to Decimal for DynamoDB)
        db_meta: dict = {}
        for k, v in strategy.metadata.items():
            if isinstance(v, float):
                db_meta[k] = Decimal(str(v))
            else:
                db_meta[k] = v
        item["metadata"] = db_meta
        from app.services import simulation as sim_svc
        session = sim_svc.get_session(strategy.session_id)
        if session and getattr(session, "desktop_origin", None) == "desktop_paper" and strategy.status != StrategyStatus.CANCELLED:
            from app.services import paper_wallet
            paper_wallet.fenced_put("Strategies", item, user_id=strategy.user_id,
                date=session.date, symbol=session.symbol, session_id=session.session_id,
                token=getattr(session, "paper_engine_token", None))
        else:
            table.put_item(Item=item)
    except Exception:
        if strict or (session and getattr(session, "desktop_origin", None) == "desktop_paper" and strategy.status != StrategyStatus.CANCELLED):
            raise
        logger.exception("DynamoDB write failed for strategy %s", strategy.strategy_id)


# ── Registry management ───────────────────────────────────────────────────────

def start_strategy(session, strategy_type: str, right: str | None, metadata: dict) -> StrategyInstance:
    """
    Register and persist a new strategy instance for a session.
    `session` is a SimulationSession instance.
    """
    strategy = StrategyInstance(
        strategy_id=str(uuid.uuid4()),
        session_id=session.session_id,
        user_id=session.user_id,
        strategy_type=strategy_type,
        symbol=session.symbol,
        right=right,
        status=StrategyStatus.RUNNING,
        metadata=metadata,
    )
    _registry.setdefault(session.session_id, []).append(strategy)
    try:
        _write_strategy_to_db(strategy)
    except Exception:
        _registry[session.session_id].remove(strategy)
        raise
    return strategy



def reload_running_strategies(session_id: str, user_id: str) -> None:
    """Restore durable strategy intent after a website Paper engine failure."""
    from app.services.db import get_dynamodb_resource
    from boto3.dynamodb.conditions import Key

    def numbers(value):
        if isinstance(value, Decimal):
            return int(value) if value == value.to_integral_value() else float(value)
        if isinstance(value, dict):
            return {key: numbers(item) for key, item in value.items()}
        if isinstance(value, list):
            return [numbers(item) for item in value]
        return value

    table = get_dynamodb_resource().Table("Strategies")
    params = {"IndexName": "SessionIdIndex", "KeyConditionExpression": Key("session_id").eq(session_id)}
    restored = []
    while True:
        page = table.query(**params)
        for item in page.get("Items", []):
            if item.get("user_id") != user_id or item.get("status") != "RUNNING":
                continue
            restored.append(StrategyInstance(strategy_id=item["strategy_id"], session_id=session_id,
                user_id=user_id, strategy_type=item["strategy_type"], symbol=item["symbol"],
                right=item.get("right"), status=StrategyStatus.RUNNING, metadata=numbers(item.get("metadata", {}))))
        if not page.get("LastEvaluatedKey"):
            break
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    _registry[session_id] = restored


def cancel_all(session_id: str) -> int:
    """Cancel all running strategies for a session. Returns number cancelled."""
    count = 0
    for s in _registry.get(session_id, []):
        if s.status == StrategyStatus.RUNNING:
            s.status = StrategyStatus.CANCELLED
            _write_strategy_to_db(s)
            count += 1
    _registry[session_id] = []
    return count


def cancel_persisted_for_session(session_id: str) -> int:
    """Cancel strategies left RUNNING in storage after an engine/process disappears."""
    from app.services.db import get_dynamodb_resource
    from boto3.dynamodb.conditions import Key
    table = get_dynamodb_resource().Table("Strategies")
    params = {"IndexName": "SessionIdIndex", "KeyConditionExpression": Key("session_id").eq(session_id)}
    count = 0
    while True:
        page = table.query(**params)
        for item in page.get("Items", []):
            if item.get("status") != "RUNNING":
                continue
            try:
                table.update_item(Key={"strategy_id": item["strategy_id"]},
                    UpdateExpression="SET #status = :cancelled",
                    ConditionExpression="#status = :running AND session_id = :session",
                    ExpressionAttributeNames={"#status": "status"},
                    ExpressionAttributeValues={":cancelled": "CANCELLED", ":running": "RUNNING", ":session": session_id})
                count += 1
            except Exception as exc:
                from botocore.exceptions import ClientError
                if isinstance(exc, ClientError) and exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                    continue
                raise
        if not page.get("LastEvaluatedKey"):
            break
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    clear_session(session_id)
    return count


def cancel_replaced_autostops(session_id: str, new: StrategyInstance) -> list[str]:
    """One waiting AutoStop per contract, direction and entry type: a newer one replaces the older one.

    AutoStop is a one-shot entry that places its order at the next bar close, so two waiting
    instances on the same contract would place two entries (a doubled position). Only RUNNING
    (not yet fired) instances are cancelled; one that already placed its order is COMPLETED and
    is left alone. AS (TARGET) and ASL (LIMIT) are different entry types and keep separate slots, so
    one of each can wait on the same contract. Returns the cancelled strategy ids.
    """
    if new.strategy_type != "AutoStop":
        return []

    def slot(strategy: StrategyInstance):
        m = strategy.metadata
        return (strategy.right, strike_number(m.get("desktop_strike")), m.get("desktop_expiry"),
                m.get("direction", "BUY"), m.get("autostop_order_type", "TARGET"))

    wanted = slot(new)
    replaced: list[str] = []
    for old in list(_registry.get(session_id, [])):
        if (old.strategy_id != new.strategy_id and old.strategy_type == "AutoStop"
                and old.status == StrategyStatus.RUNNING and slot(old) == wanted):
            if cancel_strategy(session_id, old.strategy_id):
                replaced.append(old.strategy_id)
    if replaced:
        logger.info("autostop_replaced session=%s new=%s replaced=%s", session_id, new.strategy_id, replaced)
    return replaced


def cancel_strategy(session_id: str, strategy_id: str) -> bool:
    """Cancel a single strategy by ID. Returns True if found and cancelled."""
    for s in _registry.get(session_id, []):
        if s.strategy_id == strategy_id and s.status == StrategyStatus.RUNNING:
            s.status = StrategyStatus.CANCELLED
            _write_strategy_to_db(s)
            _registry[session_id] = [x for x in _registry[session_id] if x.strategy_id != strategy_id]
            return True
    return False


def update_strategy_price(session_id: str, strategy_id: str, price: float) -> bool:
    """
    Update the trigger price for a LockProfit or TargetProfit strategy, re-arming it.
    Returns True if found and updated, False otherwise.
    """
    for s in _registry.get(session_id, []):
        if s.strategy_id == strategy_id and s.status == StrategyStatus.RUNNING:
            if s.strategy_type == "LockProfit":
                s.metadata["lock_profit_price"] = price
                s.metadata["triggered"] = False
                _write_strategy_to_db(s)
                return True
            elif s.strategy_type == "RiskFreeTarget":
                s.metadata["risk_free_target_price"] = price
                s.metadata["triggered"] = False
                _write_strategy_to_db(s)
                return True
            elif s.strategy_type == "TargetProfit":
                s.metadata["target_profit_value"] = price
                s.metadata["target_profit_is_pct"] = False
                s.metadata["triggered"] = False
                _write_strategy_to_db(s)
                return True
            elif s.strategy_type == "UnderlyingTargetProfit":
                s.metadata["target_profit_value"] = price
                s.metadata["triggered"] = False
                _write_strategy_to_db(s)
                return True
            elif s.strategy_type == "UnderlyingStoploss":
                s.metadata["underlying_sl_price"] = price
                s.metadata["triggered"] = False
                _write_strategy_to_db(s)
                return True
    return False


def update_target_profit(session_id: str, strategy_id: str, value: float, is_pct: bool) -> bool:
    """Update and re-arm a running TargetProfit strategy."""
    for strategy in _registry.get(session_id, []):
        if (strategy.strategy_id == strategy_id
                and strategy.strategy_type == "TargetProfit"
                and strategy.status == StrategyStatus.RUNNING):
            strategy.metadata["target_profit_value"] = value
            strategy.metadata["target_profit_is_pct"] = is_pct
            strategy.metadata["triggered"] = False
            _write_strategy_to_db(strategy)
            return True
    return False


def list_running(session_id: str) -> list[StrategyInstance]:
    return [s for s in _registry.get(session_id, []) if s.status == StrategyStatus.RUNNING]


# The sizes of a target or underlying strategy: the whole position, or a part of it exited at the trigger (the rest keeps its protection).
PARTIAL_SIZES = ("half", "three_quarter")
_SIZE_LABEL = {"half": "Half", "three_quarter": "3/4"}


def update_target_profit_size(session_id: str, strategy_id: str, size: str) -> bool:
    if size not in ("full", *PARTIAL_SIZES):
        raise ValueError("Size must be full, half or three_quarter")
    for strategy in list_running(session_id):
        if (strategy.strategy_id == strategy_id
                and strategy.strategy_type in ("TargetProfit", "UnderlyingTargetProfit", "UnderlyingStoploss")
                and not strategy.metadata.get("half_action_order_ids")
                and not strategy.metadata.get("half_action_started")):
            field = "underlying_stoploss_size" if strategy.strategy_type == "UnderlyingStoploss" else "target_profit_size"
            previous = strategy.metadata.get(field, "full")
            strategy.metadata[field] = size
            try:
                _write_strategy_to_db(strategy, strict=True)
            except Exception:
                strategy.metadata[field] = previous
                raise
            return True
    return False


def target_profit_quantity(quantity: int, lot_size: int, size: str) -> int:
    """Whole lots to exit: half is floor(lots / 2) and 3/4 is floor(lots x 3 / 4), both at least one lot (so 3/4 of 1 lot is the whole lot)."""
    if quantity <= 0:
        return 0
    if size == "full":
        return quantity
    lots = quantity // lot_size
    chosen = (lots * 3) // 4 if size == "three_quarter" else lots // 2
    return min(quantity, max(1, chosen) * lot_size)


def _apply_half_exit(strategy, session, position, price, right, ts, underlying=False, loop=None):
    """Split only the selected quantity; existing remainder keeps its protection.

    Committed action IDs make a later retry skip chunks already applied. Broker
    acknowledgement precedes local quantity/type changes.
    """
    from app.config import LOT_SIZES
    from app.models.schemas import TradeSide, OrderType
    from app.services import order_service as orders
    lot = LOT_SIZES.get(session.symbol, 1) if right else 1
    size = strategy.metadata.get("underlying_stoploss_size" if strategy.strategy_type == "UnderlyingStoploss" else "target_profit_size", "half")
    quantity = min(position.quantity, int(strategy.metadata.get("half_selected_quantity", target_profit_quantity(position.quantity, lot, size if size in PARTIAL_SIZES else "half"))))
    if not strategy.metadata.get("half_action_started"):
        logger.info("take_profit_half_allocated strategy=%s session=%s right=%s strike=%s expiry=%s position_qty=%d selected_qty=%d lot_size=%d", strategy.strategy_id, session.session_id, right, _session_strike(session, right, strategy), _strategy_expiry(strategy, session, right), position.quantity, quantity, lot)
        strategy.metadata["half_action_started"] = True
        strategy.metadata["half_selected_quantity"] = quantity
        strategy.metadata["half_position_quantity"] = position.quantity
    exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
    applied = strategy.metadata.setdefault("half_action_order_ids", [])
    already = sum(o.quantity for oid in applied if (o := orders.get_order(session.session_id, oid)))
    remaining = max(0, quantity - already)
    is_real = session.session_type == "real"

    def mark(order, role="remainder"):
        order.exit_allocation_id = strategy.strategy_id
        order.exit_position_side = position.side
        order.exit_allocation_role = role
        orders._write_order_to_db(order, strict=True)

    def place(qty, action_id):
        kind = OrderType.STOPLOSS if underlying and is_real else OrderType.TARGET if underlying else OrderType.LIMIT
        kwargs = {"trigger_price": price} if underlying else {"limit_price": price}
        order = orders.place_order(session_id=session.session_id, symbol=session.symbol,
            side=exit_side, order_type=kind, quantity=qty, created_at=ts,
            trading_date=session.date, right=right, strike=_session_strike(session, right, strategy) if right else None,
            expiry=_strategy_expiry(strategy, session, right), user_id=session.user_id,
            source=getattr(session, "desktop_origin", None), is_stoploss=True,
            order_id=action_id, exit_allocation_id=strategy.strategy_id,
            exit_position_side=position.side, exit_allocation_role="action",
            **_wallet_ledger_kwargs(session), **kwargs)
        if is_real:
            try:
                from app.services.simulation import _register_kotak_sl_for_order
                _register_kotak_sl_for_order(session, order, loop)
            except Exception:
                if not order.broker_order_id and order.recovery_state not in ("submitting", "unknown"):
                    orders.cancel_order(session.session_id, order.order_id, session.date)
                raise
        mark(order, "action")
        return order

    try:
        # A prepared chunk survives restart before protection is resized.
        _write_strategy_to_db(strategy, strict=True)
        intent = strategy.metadata.get("half_pending_chunk")
        if intent:
            action = orders.get_order(session.session_id, intent["action_id"])
            if action and action.exit_allocation_role == "action" and action.status.value != "CANCELLED":
                orders._write_order_to_db(action, strict=True)
                if action.order_id not in applied:
                    applied.append(action.order_id)
            elif intent.get("remainder_id"):
                if action:
                    orders._write_order_to_db(action, strict=True)
                remainder = orders.get_order(session.session_id, intent["remainder_id"])
                if remainder:
                    restored = min(int(intent["original_quantity"]), position.quantity)
                    if remainder.broker_order_id and is_real:
                        from app.services.execution_broker import get_service
                        _sync_broker_quantity(session, remainder, restored)
                    orders.update_order(session.session_id, remainder.order_id, session.date, quantity=restored)
                    orders._write_order_to_db(remainder, strict=True)
            remaining = max(0, quantity - sum(o.quantity for oid in applied if (o := orders.get_order(session.session_id, oid))))
        matching = sorted(_find_open_exit_orders(session.session_id, exit_side, right, strategy), key=lambda o: (o.created_at, o.order_id))
        if right:
            matching = [o for o in matching if o.strike == _session_strike(session, right, strategy)
                        and o.expiry == _strategy_expiry(strategy, session, right)]
        for order in matching:
            mark(order, "action" if order.order_id in applied else "remainder")
        # Existing protection may still reflect the position before a manual
        # reduction. Trim that excess before allocating the selected half.
        available = position.quantity
        current = []
        for order in matching:
            allowed = min(order.quantity, available)
            available -= allowed
            if allowed < order.quantity:
                broker_id = getattr(order, "broker_order_id", None)
                if broker_id and is_real:
                    from app.services.execution_broker import get_service
                    broker = get_service(session)
                    if not allowed:
                        broker.cancel_order(broker_id, purpose="position_resize")
                    elif order.order_type == OrderType.LIMIT:
                        broker.modify_sl_to_limit_order(broker_id, order.limit_price, allowed)
                    else:
                        broker.modify_sl_order(broker_id, order.trigger_price, order.limit_price, allowed)
                if allowed:
                    orders.update_order(session.session_id, order.order_id, session.date, quantity=allowed)
                else:
                    orders.cancel_order(session.session_id, order.order_id, session.date)
            if allowed:
                current.append(order)
        matching = current
        for order in matching:
            if not remaining:
                break
            if order.order_id in applied:
                continue
            selected = min(remaining, order.quantity)
            old_quantity = order.quantity
            broker_id = getattr(order, "broker_order_id", None)
            if selected == old_quantity:
                strategy.metadata["half_pending_chunk"] = {"action_id": order.order_id, "selected_quantity": selected}
                _write_strategy_to_db(strategy, strict=True)
                if underlying:
                    _update_exit_order_price(session, order, price)
                elif is_real:
                    from app.services.broker_order_service import convert_order as _convert_with_broker
                    _convert_with_broker(session, order, OrderType.LIMIT, price)
                else:
                    orders.convert_order(session.session_id, order.order_id, OrderType.LIMIT, session.date, price)
                    orders.update_order(session.session_id, order.order_id, session.date, limit_price=price)
                mark(order, "action")
                action = order
            else:
                import uuid
                action_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"half:{strategy.strategy_id}:{order.order_id}"))
                strategy.metadata["half_pending_chunk"] = {"action_id": action_id, "remainder_id": order.order_id,
                    "original_quantity": old_quantity, "selected_quantity": selected}
                _write_strategy_to_db(strategy, strict=True)
                try:
                    if broker_id and is_real:
                        from app.services.execution_broker import get_service
                        _sync_broker_quantity(session, order, old_quantity - selected)
                        _confirm_broker_quantity(session, order, old_quantity - selected)
                    orders.update_order(session.session_id, order.order_id, session.date, quantity=old_quantity - selected)
                    mark(order)
                    action = place(selected, action_id)
                except Exception:
                    action = orders.get_order(session.session_id, action_id)
                    if action and action.broker_order_id:
                        # Acknowledged broker actions remain tracked for reconciliation.
                        if action_id not in applied:
                            applied.append(action_id)
                        raise
                    if action:
                        orders.cancel_order(session.session_id, action_id, session.date)
                        orders._write_order_to_db(action, strict=True)
                    if broker_id and is_real:
                        _sync_broker_quantity(session, order, old_quantity)
                    orders.update_order(session.session_id, order.order_id, session.date, quantity=old_quantity)
                    orders._write_order_to_db(order, strict=True)
                    raise
            applied.append(action.order_id)
            _write_strategy_to_db(strategy, strict=True)
            remaining -= selected
        if remaining:
            import uuid
            action_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"half:{strategy.strategy_id}:unprotected"))
            strategy.metadata["half_pending_chunk"] = {"action_id": action_id, "selected_quantity": remaining}
            _write_strategy_to_db(strategy, strict=True)
            action = place(remaining, action_id)
            applied.append(action.order_id)
            _write_strategy_to_db(strategy, strict=True)
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy, strict=True)
        logger.info("take_profit_half_completed strategy=%s session=%s action_orders=%s", strategy.strategy_id, session.session_id, applied)
    except Exception as exc:
        strategy.status = StrategyStatus.RUNNING
        import time
        now = time.monotonic()
        if not hasattr(strategy, "_last_half_error_log") or now - strategy._last_half_error_log >= 60:
            strategy._last_half_error_log = now
            logger.exception("take_profit_half_deferred strategy=%s session=%s applied=%s", strategy.strategy_id, session.session_id, applied)
            session.queue.put_nowait(__import__("json").dumps({"type": "broker_error", "message": f"{_SIZE_LABEL.get(size, 'Partial')} take profit failed: {exc}"}))


def clear_session(session_id: str) -> None:
    """Remove registry state on session end (no DB update — cancel_all handles that)."""
    _registry.pop(session_id, None)


# ── Tick hook (called from simulation._emit_tick_and_check_orders) ────────────

@diagnostics.timed("strategy_evaluation")
def on_tick(session, tick: dict, tick_right: str | None, loop=None) -> None:
    """
    Evaluate all strategies for the given session on a single tick.
    tick_right matches the right of the tick (None=equity, "CE", "PE").
    Strategies are only evaluated when their right matches the tick's right.
    loop: asyncio event loop, provided by real sessions to enable broker-side order routing.
    """
    if getattr(session, "_protection_recovery_busy", False):
        return
    strategies = _registry.get(session.session_id)
    if not strategies:
        return

    ts: int = tick["time"]
    current_price: float = tick["close"]
    interval_secs: int = getattr(session, "strategy_interval_secs", 180)
    current_slot: int = (ts // interval_secs) * interval_secs

    for strategy in list(strategies):
        if strategy.status != StrategyStatus.RUNNING:
            continue

        if strategy.metadata.get("contract_scope") == "all_right" and strategy.strategy_type in ("UnderlyingTargetProfit", "UnderlyingStoploss"):
            if tick_right is None:
                _expand_underlying_exit(strategy, session, current_price, ts)
            continue
        # Only evaluate this strategy when the tick's right matches the strategy's right
        if strategy.right != tick_right:
            continue
        target_contract = strategy.metadata.get("desktop_contract_key")
        tick_contract = tick.get("contract_key")
        if tick_contract is None and tick_right:
            primary = session.strike_ce if tick_right == "CE" else session.strike_pe
            tick_contract = f"{session.symbol}:{tick.get('expiry') or session.expiry}:{tick.get('strike') or primary}:{tick_right}"
        if target_contract and target_contract != tick_contract:
            continue

        # ── Bar OHLC tracking ──────────────────────────────────────────────
        if strategy._last_bar_slot is None:
            # First tick: initialise bar state
            strategy._last_bar_slot = current_slot
            strategy._bar_open = tick["open"]
            strategy._bar_high = tick["high"]
            strategy._bar_low = tick["low"]
            strategy._bar_close = tick["close"]
        elif current_slot != strategy._last_bar_slot:
            # Slot changed → previous bar just closed
            closed_ohlc = {
                "open": strategy._bar_open,
                "high": strategy._bar_high,
                "low": strategy._bar_low,
                "close": strategy._bar_close,
            }
            # Reset for new bar
            strategy._last_bar_slot = current_slot
            strategy._bar_open = tick["open"]
            strategy._bar_high = tick["high"]
            strategy._bar_low = tick["low"]
            strategy._bar_close = tick["close"]

            if strategy.status == StrategyStatus.RUNNING:
                _on_bar_close(strategy, session, closed_ohlc, tick_right, ts, loop)
        else:
            strategy._bar_high = max(strategy._bar_high, tick["high"])
            strategy._bar_low = min(strategy._bar_low, tick["low"])
            strategy._bar_close = tick["close"]

        # ── Per-tick evaluation (BreakEven + TargetProfit + LockProfit) ──
        if strategy.strategy_type == "BreakEven" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_breakeven(strategy, session, current_price, tick_right, ts, loop)
        elif strategy.strategy_type == "TargetProfit" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_target_profit(strategy, session, current_price, tick_right, ts, loop)
        elif strategy.strategy_type == "UnderlyingTargetProfit" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_underlying_target_profit(strategy, session, current_price, tick_right, ts, loop)
        elif strategy.strategy_type == "UnderlyingStoploss" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_underlying_stoploss(strategy, session, current_price, tick_right, ts, loop)
        elif strategy.strategy_type == "LockProfit" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_lock_profit(strategy, session, current_price, tick_right, loop, ts)
        elif strategy.strategy_type == "RiskFreeTarget" and strategy.status == StrategyStatus.RUNNING:
            _on_tick_risk_free_target(strategy, session, current_price, tick_right, ts, loop)

    # Prune completed/cancelled entries
    _registry[session.session_id] = [
        s for s in strategies if s.status == StrategyStatus.RUNNING
    ]


# ── Bar-close evaluators ──────────────────────────────────────────────────────

def _on_bar_close(
    strategy: StrategyInstance,
    session,
    closed_ohlc: dict,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    if strategy.strategy_type == "AutoStop":
        _on_bar_close_autostop(strategy, session, closed_ohlc, tick_right, current_ts)
    elif strategy.strategy_type == "AggressiveStoploss":
        _on_bar_close_aggressive_sl(strategy, session, closed_ohlc, tick_right, current_ts, loop)


@strategy_context
def _on_bar_close_autostop(
    strategy: StrategyInstance,
    session,
    closed_ohlc: dict,
    tick_right: str | None,
    current_ts: int,
) -> None:
    meta = strategy.metadata
    trigger_type = meta.get("autostop_trigger_type", "bar")
    direction = meta.get("direction", "BUY")

    from app.models.schemas import OrderType
    order_type = OrderType(meta.get("autostop_order_type", "TARGET"))

    # Compute trigger price from closed bar
    if trigger_type == "bar":
        trigger_price = closed_ohlc["high"] if direction == "BUY" else closed_ohlc["low"]
    else:
        dev_pct = float(meta.get("autostop_deviation_pct", 1.0))
        if direction == "BUY":
            trigger_price = closed_ohlc["close"] * (1 + dev_pct / 100)
        else:
            trigger_price = closed_ohlc["close"] * (1 - dev_pct / 100)
    if order_type == OrderType.LIMIT:
        trigger_price = 2 * closed_ohlc["close"] - trigger_price
    if not math.isfinite(trigger_price) or trigger_price <= 0:
        logger.warning("AutoStop %s: invalid entry price %s", strategy.strategy_id, trigger_price)
        return
    trigger_price = round(trigger_price, 2)
    if trigger_price <= 0:
        logger.warning("AutoStop %s: entry price rounds to zero", strategy.strategy_id)
        return

    sizing_stop = meta.get("entry_sl_price")
    # Resolve quantity
    quantity = meta.get("quantity")
    if quantity is None:
        risk_ratio_pct = meta.get("risk_ratio_pct")
        funds_ratio_pct = meta.get("funds_ratio_pct")
        if risk_ratio_pct is not None:
            try:
                from app.services.order_service import compute_risk_ratio_quantity
                from app.config import LOT_SIZES
                lot_size = LOT_SIZES.get(session.symbol, 1) if tick_right else 1
                current_wallet = _wallet_balance_for_quantity(session)
                # Determine stoploss price for risk calculation
                entry_sl_price = meta.get("entry_sl_price")
                if entry_sl_price is None:
                    from app.services.user_settings_service import get_settings
                    settings = get_settings(session.user_id)
                    default_sl_pct = settings.get("default_sl_pct", 0.20)
                    if direction == "BUY":
                        entry_sl_price = trigger_price * (1 - default_sl_pct)
                    else:
                        entry_sl_price = trigger_price * (1 + default_sl_pct)
                sizing_stop = entry_sl_price
                quantity = compute_risk_ratio_quantity(
                    session.symbol, trigger_price, entry_sl_price,
                    session.session_capital, risk_ratio_pct, current_wallet,
                    lot_size=lot_size,
                    margin_rate=_margin_rate_for_quantity(session, tick_right),
                    allow_minimum_share_over_risk=session.session_type in ("paper", "sim", "stepwise"),
                )
            except ValueError as exc:
                logger.warning("AutoStop %s: risk ratio quantity calc failed: %s", strategy.strategy_id, exc)
                return
            except Exception as exc:
                logger.warning("AutoStop %s: risk ratio quantity calc failed: %s", strategy.strategy_id, exc)
                return
        elif funds_ratio_pct is not None:
            try:
                from app.services.order_service import compute_funds_ratio_quantity
                from app.config import LOT_SIZES
                lot_size = LOT_SIZES.get(session.symbol, 1) if tick_right else 1
                current_wallet = _wallet_balance_for_quantity(session)
                quantity = compute_funds_ratio_quantity(
                    session.symbol, trigger_price, session.session_capital,
                    funds_ratio_pct, current_wallet, lot_size=lot_size,
                    margin_rate=_margin_rate_for_quantity(session, tick_right),
                )
            except Exception as exc:
                logger.warning("AutoStop %s: quantity calc failed: %s", strategy.strategy_id, exc)
                return
        else:
            logger.warning("AutoStop %s: no quantity, risk_ratio_pct, or funds_ratio_pct in metadata", strategy.strategy_id)
            return

    # Resolve per-right strike so trade markers appear on the correct options pane
    order_strike = _session_strike(session, tick_right, strategy) if tick_right else None

    from app.services.guardrail_service import check_guardrails
    blocked, reason = check_guardrails(session)
    if blocked:
        logger.info("AutoStop %s skipped — guardrail active: %s", strategy.strategy_id, reason)
        return

    # Per-entry cap reduces the size; the minimum gap refuses an entry that is too soon.
    from app.services.guardrail_service import cap_entry_quantity, check_min_gap
    from app.config import LOT_SIZES as _LOT_SIZES
    entry_expiry = _strategy_expiry(strategy, session, tick_right)
    try:
        quantity, entry_cap_requested = cap_entry_quantity(
            session, trigger_price, quantity, direction, right=tick_right, strike=order_strike,
            expiry=entry_expiry, lot_size=_LOT_SIZES.get(session.symbol, 1) if tick_right else 1)
    except ValueError as exc:
        logger.info("AutoStop %s skipped — %s", strategy.strategy_id, exc)
        return
    blocked, reason = check_min_gap(session, direction, quantity, right=tick_right, strike=order_strike, expiry=entry_expiry)
    if blocked:
        logger.info("AutoStop %s skipped — %s", strategy.strategy_id, reason)
        return
    from app.services.guardrail_service import check_chart_guardrails
    quantity, chart_requested, chart_reason = check_chart_guardrails(session, direction, quantity, right=tick_right, strike=order_strike, expiry=entry_expiry)
    if chart_reason:
        logger.info("AutoStop %s skipped — %s", strategy.strategy_id, chart_reason)
        return
    if chart_requested is not None and entry_cap_requested is None:
        entry_cap_requested = chart_requested

    from app.services.order_service import place_order
    from app.models.schemas import TradeSide, OrderType
    import uuid as _uuid
    side = TradeSide.BUY if direction == "BUY" else TradeSide.SELL
    entry_sl_price = meta.get("entry_sl_price")
    group_id = None
    if entry_sl_price is not None:
        group_id = str(_uuid.uuid4())
    from app.services.execution_analytics import snapshot
    analytics = snapshot(session, quantity=quantity, price=trigger_price, side=side.value,
        capital_fraction=meta.get('funds_ratio_pct') if meta.get('risk_ratio_pct') is None else None,
        risk_fraction=meta.get('risk_ratio_pct'), stop=sizing_stop,
        margin_rate=_margin_rate_for_quantity(session, tick_right),
        entry_method='AUTOSTOP_LIMIT' if order_type == OrderType.LIMIT else 'AUTOSTOP',
        action_id=strategy.strategy_id, strategy_id=strategy.strategy_id)
    analytics['stop_source'] = 'explicit' if meta.get('entry_sl_price') is not None else 'sizing_default' if sizing_stop is not None else None
    if entry_cap_requested is not None:
        analytics['entry_cap_requested_qty'] = entry_cap_requested
    try:
        if entry_sl_price is not None and (entry_sl_price <= 0 or
            (side == TradeSide.BUY and entry_sl_price >= trigger_price) or
            (side == TradeSide.SELL and entry_sl_price <= trigger_price)):
            raise ValueError("Long stop must be below entry; short stop must be above entry")
        if tick_right:
            from app.config import LOT_SIZES
            lot_size = LOT_SIZES.get(session.symbol, 1)
            if quantity < lot_size or quantity % lot_size:
                raise ValueError("Option quantity must use complete lots")
        desktop_source = None
        if getattr(session, "session_type", None) == "stepwise":
            desktop_source = "desktop_stepwise"
        elif getattr(session, "desktop_origin", None) == "desktop_replay":
            desktop_source = "desktop_replay"
        place_order(
            session_id=session.session_id,
            symbol=session.symbol,
            side=side,
            order_type=order_type,
            quantity=quantity,
            created_at=current_ts,
            trading_date=session.date,
            **({"limit_price": trigger_price} if order_type == OrderType.LIMIT else {"trigger_price": trigger_price}),
            right=tick_right,
            strike=order_strike,
            expiry=_strategy_expiry(strategy, session, tick_right),
            user_id=session.user_id,
            entry_sl_price=entry_sl_price,
            group_id=group_id,
            source=desktop_source,
            is_autostop=True,
            analytics=analytics,
            margin_rate=_margin_rate_for_quantity(session, tick_right),
            **_wallet_ledger_kwargs(session),
        )
        logger.info(
            "AutoStop %s placed %s %s at %.2f for %s right=%s sl=%.2f",
            strategy.strategy_id, direction, order_type.value, trigger_price, session.symbol, tick_right,
            entry_sl_price if entry_sl_price else 0,
        )
    except Exception as exc:
        logger.warning("AutoStop %s: place_order failed: %s", strategy.strategy_id, exc)
        return

    # One-shot: mark COMPLETED so AutoStop doesn't fire again on the next bar
    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)


def _find_open_exit_orders(session_id: str, exit_side, tick_right: str | None, strategy=None) -> list:
    """Return all pending orders that could close a position: matching side and right."""
    from app.services.order_service import get_open_orders
    return [
        o for o in get_open_orders(session_id)
        if o.side == exit_side and o.right == tick_right
        and (not strategy or strategy.metadata.get("desktop_strike") is None or (o.strike == strike_number(strategy.metadata["desktop_strike"]) and o.expiry == strategy.metadata.get("desktop_expiry")))
    ]


def _update_exit_order_price(session, order, new_price: float) -> None:
    """
    Move trigger/limit price of a pending exit order to new_price.
    For real sessions: also modifies the order on Kotak if it was placed there.
    """
    from app.services.order_service import update_order
    from app.models.schemas import OrderType

    effective_gap = None
    if getattr(session, "session_type", "sim") == "real":
        from app.services.broker_order_service import sync_order_edit
        candidate = order.model_copy(deep=True)
        if order.order_type == OrderType.LIMIT:
            candidate.limit_price = new_price
        else:
            candidate.trigger_price = new_price
        sync_order_edit(session, candidate, candidate.order_type, reprice=True)
        order.broker_order_id = candidate.broker_order_id
        order.execution_role = candidate.execution_role
        effective_gap = candidate.execution_gap_pct

    if order.order_type in (OrderType.TARGET, OrderType.STOPLOSS):
        update_order(session_id=session.session_id, order_id=order.order_id,
                     trading_date=session.date, trigger_price=new_price, execution_gap_pct=effective_gap)
    else:  # LIMIT
        update_order(session_id=session.session_id, order_id=order.order_id,
                     trading_date=session.date, limit_price=new_price)


@strategy_context
def _on_bar_close_aggressive_sl(
    strategy: StrategyInstance,
    session,
    closed_ohlc: dict,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    from app.services.trading import get_position
    from app.models.schemas import TradeSide, OrderType
    from app.services.order_service import place_order

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity
    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return

    close_price = closed_ohlc["close"]

    meta = strategy.metadata
    if meta.get("only_in_profit", False):
        if position.side == "LONG" and close_price <= position.avg_entry_price:
            return  # bar closed at a loss — skip SL update, keep running
        if position.side == "SHORT" and close_price >= position.avg_entry_price:
            return

    if position.side == "LONG":
        sl_price = round(close_price * 0.99, 2)
        sl_side = TradeSide.SELL
    else:  # SHORT
        sl_price = round(close_price * 1.01, 2)
        sl_side = TradeSide.BUY

    # Find all open exit orders matching side and right (handles multiple SL orders)
    exit_orders = _find_open_exit_orders(session.session_id, sl_side, tick_right, strategy)

    if exit_orders:
        for order in exit_orders:
            _update_exit_order_price(session, order, sl_price)
        logger.info(
            "AggressiveStoploss %s updated %d exit order(s) to SL=%.2f for %s right=%s",
            strategy.strategy_id, len(exit_orders), sl_price, session.symbol, tick_right,
        )
    else:
        # Place a STOPLOSS order for all session types — locks profit by exiting
        # if the market reverses through this level.
        order_type = OrderType.STOPLOSS
        is_real = getattr(session, "session_type", "sim") == "real" and loop is not None
        try:
            new_order = place_order(
                session_id=session.session_id,
                symbol=session.symbol,
                side=sl_side,
                order_type=order_type,
                quantity=position.quantity,
                created_at=current_ts,
                trading_date=session.date,
                trigger_price=sl_price,
                right=tick_right,
                strike=_session_strike(session, tick_right, strategy) if tick_right else None,
                    expiry=_strategy_expiry(strategy, session, tick_right),
                user_id=session.user_id,
            )
            if is_real:
                try:
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, new_order, loop)
                except Exception as k_exc:
                    logger.warning(
                        "AggressiveStoploss %s: Kotak SL registration failed: %s",
                        strategy.strategy_id, k_exc,
                    )
            logger.info(
                "AggressiveStoploss %s created %s SL at %.2f for %s right=%s",
                strategy.strategy_id, order_type.value, sl_price, session.symbol, tick_right,
            )
        except Exception as exc:
            logger.warning("AggressiveStoploss %s: place_order failed: %s", strategy.strategy_id, exc)
            return  # keep running so it retries on next bar close

    # One-shot: mark COMPLETED after first successful execution
    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
    logger.info(
        "AggressiveStoploss %s completed: SL=%.2f for %s right=%s",
        strategy.strategy_id, sl_price, session.symbol, tick_right,
    )


# ── Per-tick evaluators ───────────────────────────────────────────────────────

def _cancel_exit_and_place_limit(
    strategy: StrategyInstance,
    session,
    exit_orders: list,
    exit_side,
    limit_price: float,
    quantity: int,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    """Replace exits with limits; broker rejection preserves existing protection."""
    from app.services import order_service as orders
    from app.models.schemas import OrderType
    is_real = getattr(session, "session_type", "sim") == "real"
    if is_real and exit_orders:
        from app.services.broker_order_service import convert_order as _convert_with_broker
        for order in exit_orders:
            _convert_with_broker(session, order, OrderType.LIMIT, limit_price)
        return
    for order in exit_orders:
        orders.cancel_order(session.session_id, order.order_id, session.date)
    order = orders.place_order(session_id=session.session_id, symbol=session.symbol,
        side=exit_side, order_type=OrderType.LIMIT, quantity=quantity,
        created_at=current_ts, trading_date=session.date, limit_price=limit_price,
        right=tick_right, strike=_session_strike(session, tick_right, strategy),
        expiry=_strategy_expiry(strategy, session, tick_right), user_id=session.user_id,
        **_wallet_ledger_kwargs(session))
    if is_real:
        from app.services.simulation import _register_kotak_sl_for_order
        try:
            _register_kotak_sl_for_order(session, order, loop)
        except Exception:
            if not order.broker_order_id and order.recovery_state not in ("submitting", "unknown"):
                orders.cancel_order(session.session_id, order.order_id, session.date)
            raise
    logger.info("strategy_exit_limit_placed strategy=%s order=%s", strategy.strategy_id, order.order_id)


@strategy_context
def _on_tick_breakeven(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    from app.services.trading import get_position, compute_commission
    from app.models.schemas import TradeSide, OrderType
    from app.services.order_service import place_order

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity

    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return

    avg_entry = position.avg_entry_price
    brokerage = getattr(session, "brokerage_per_order", 0.0)
    if position.quantity > 0:
        commission_per_share = (
            compute_commission(TradeSide.BUY, avg_entry, position.quantity, brokerage)
            + compute_commission(TradeSide.SELL, avg_entry, position.quantity, brokerage)
        ) / position.quantity
    else:
        commission_per_share = 0.0

    # True breakeven includes round-trip commissions
    if position.side == "LONG":
        true_breakeven = avg_entry + commission_per_share
    else:
        true_breakeven = avg_entry - commission_per_share

    # New SL price: true_breakeven + execution buffer (ceiled to tick)
    new_sl_price = _ceil_tick(true_breakeven + _main_buffer(true_breakeven))

    breakeven_mode = strategy.metadata.get("breakeven_mode", "shift_sl")

    if breakeven_mode == "limit_order":
        # Trigger when price reaches new_sl_price (LONG) or true_breakeven (SHORT)
        if position.side == "LONG":
            should_protect = current_price >= new_sl_price
        else:
            should_protect = current_price <= true_breakeven
    else:  # shift_sl
        # Extra trigger_buffer ensures LTP is safely past new_sl_price for real trading
        t_buf = _trigger_buffer(true_breakeven)
        if position.side == "LONG":
            should_protect = current_price >= new_sl_price + t_buf
        else:
            should_protect = current_price <= new_sl_price - t_buf

    if not should_protect:
        return

    exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
    exit_orders = _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)

    if breakeven_mode == "limit_order":
        # Cancel existing SL orders and place an immediate LIMIT order at new_sl_price
        _cancel_exit_and_place_limit(
            strategy, session, exit_orders, exit_side,
            new_sl_price, position.quantity, tick_right, current_ts, loop,
        )
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        logger.info(
            "BreakEven %s (limit_order mode) placed LIMIT at %.2f for %s right=%s",
            strategy.strategy_id, new_sl_price, session.symbol, tick_right,
        )
    else:
        # shift_sl mode: move existing exit orders to new_sl_price
        if exit_orders:
            for order in exit_orders:
                _update_exit_order_price(session, order, new_sl_price)
            strategy.status = StrategyStatus.COMPLETED
            _write_strategy_to_db(strategy)
            logger.info(
                "BreakEven %s (shift_sl mode) moved %d exit order(s) to %.2f for %s right=%s",
                strategy.strategy_id, len(exit_orders), new_sl_price, session.symbol, tick_right,
            )
        else:
            # No existing exit order — place a new SL/TARGET at new_sl_price
            is_real = getattr(session, "session_type", "sim") == "real" and loop is not None
            order_type = OrderType.STOPLOSS if is_real else OrderType.TARGET
            try:
                new_order = place_order(
                    session_id=session.session_id,
                    symbol=session.symbol,
                    side=exit_side,
                    order_type=order_type,
                    quantity=position.quantity,
                    created_at=current_ts,
                    trading_date=session.date,
                    trigger_price=new_sl_price,
                    right=tick_right,
                    strike=_session_strike(session, tick_right, strategy),
                    expiry=_strategy_expiry(strategy, session, tick_right),
                    user_id=session.user_id,
                )
                if is_real:
                    try:
                        from app.services.simulation import _register_kotak_sl_for_order
                        _register_kotak_sl_for_order(session, new_order, loop)
                    except Exception as k_exc:
                        logger.warning(
                            "BreakEven %s: Kotak SL registration failed: %s",
                            strategy.strategy_id, k_exc,
                        )
                strategy.status = StrategyStatus.COMPLETED
                _write_strategy_to_db(strategy)
                logger.info(
                    "BreakEven %s (shift_sl mode) placed new %s at %.2f for %s right=%s",
                    strategy.strategy_id, order_type.value, new_sl_price, session.symbol, tick_right,
                )
            except Exception as exc:
                logger.warning("BreakEven %s: place_order failed: %s", strategy.strategy_id, exc)


@strategy_context
def _on_tick_target_profit(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    from app.services.trading import get_position
    from app.models.schemas import TradeSide, OrderType
    from app.services.order_service import place_order

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity

    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return

    meta = strategy.metadata
    raw_value = float(meta.get("target_profit_value", 0))
    is_pct = bool(meta.get("target_profit_is_pct", False))
    buffer_ticks = int(meta.get("target_profit_buffer_ticks", 3))

    avg_entry = position.avg_entry_price

    if is_pct:
        session_capital = float(getattr(session, "session_capital", 0))
        target_pnl = (raw_value / 100.0) * session_capital
        if position.quantity <= 0:
            return
        if position.side == "LONG":
            target_price = _ceil_tick(avg_entry + target_pnl / position.quantity)
        else:
            target_price = _ceil_tick(avg_entry - target_pnl / position.quantity)
    else:
        target_price = _ceil_tick(raw_value)

    tick_buffer = buffer_ticks * _TICK_SIZE
    if position.side == "LONG":
        triggered = current_price >= target_price + tick_buffer
    else:
        triggered = current_price <= target_price - tick_buffer

    if not triggered:
        return

    if meta.get("target_profit_size", "full") in PARTIAL_SIZES:
        _apply_half_exit(strategy, session, position, target_price, tick_right, current_ts, loop=loop)
        return
    exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
    exit_orders = _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)

    _cancel_exit_and_place_limit(strategy, session, exit_orders, exit_side,
        target_price, position.quantity, tick_right, current_ts, loop)

    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
    logger.info(
        "TargetProfit %s completed: target=%.2f trigger=%.2f for %s right=%s",
        strategy.strategy_id, target_price, current_price, session.symbol, tick_right,
    )


@strategy_context
def _on_tick_lock_profit(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    loop=None,
    current_ts: int = 0,
) -> None:
    """
    One-time move: when current_price reaches the lock price, shift ALL open SL orders
    for this symbol/right to (lock_price - buffer) for LONG or (lock_price + buffer) for SHORT.
    If no SL orders exist, creates new ones.  Strategy stays RUNNING so the price can be
    updated via update_strategy_price() to re-arm.
    """
    if strategy.metadata.get("triggered", False):
        return

    from app.services.trading import get_position
    from app.models.schemas import TradeSide

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity
    if position.side == "FLAT":
        return

    lock_price = float(strategy.metadata.get("lock_profit_price", 0))
    if lock_price <= 0:
        return

    if position.side == "LONG":
        if current_price < lock_price:
            return
        new_sl_price = _ceil_tick(lock_price - _main_buffer(lock_price))
        exit_side = TradeSide.SELL
    else:  # SHORT
        if current_price > lock_price:
            return
        new_sl_price = _ceil_tick(lock_price + _main_buffer(lock_price))
        exit_side = TradeSide.BUY

    exit_orders = _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)

    if exit_orders:
        for order in exit_orders:
            _update_exit_order_price(session, order, new_sl_price)
        logger.info(
            "LockProfit %s: moved %d SL order(s) to %.2f (lock=%.2f) for %s right=%s",
            strategy.strategy_id, len(exit_orders), new_sl_price, lock_price, session.symbol, tick_right,
        )
    else:
        # No existing exit order — place a new STOPLOSS
        from app.models.schemas import OrderType
        from app.services.order_service import place_order
        is_real = getattr(session, "session_type", "sim") == "real" and loop is not None
        order_type = OrderType.STOPLOSS
        try:
            new_order = place_order(
                session_id=session.session_id,
                symbol=session.symbol,
                side=exit_side,
                order_type=order_type,
                quantity=position.quantity,
                created_at=current_ts,
                trading_date=session.date,
                trigger_price=new_sl_price,
                right=tick_right,
                strike=_session_strike(session, tick_right, strategy),
                expiry=_strategy_expiry(strategy, session, tick_right),
                user_id=session.user_id,
            )
            if is_real:
                try:
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, new_order, loop)
                except Exception as k_exc:
                    logger.warning(
                        "LockProfit %s: Kotak SL registration failed: %s",
                        strategy.strategy_id, k_exc,
                    )
            logger.info(
                "LockProfit %s: created %s at %.2f (lock=%.2f) for %s right=%s",
                strategy.strategy_id, order_type.value, new_sl_price,
                lock_price, session.symbol, tick_right,
            )
        except Exception as exc:
            logger.warning("LockProfit %s: place_order failed: %s", strategy.strategy_id, exc)

    strategy.metadata["triggered"] = True
    _write_strategy_to_db(strategy)


@strategy_context
def _on_tick_risk_free_target(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    """
    When the last price reaches the target (long at or above, short at or below) put a stoploss at breakeven + charges + buffer, so the
    trade cannot end in a loss if the price comes back. The position stays open. A stoploss that is already placed is only ever moved
    the safe way (up for a long, down for a short), never loosened; a limit target or other exit order is left alone. A new STOPLOSS is
    placed only when there is none. The strategy completes once the protection is in place; if the broker or the price (the stop would
    be on the wrong side of the last price) does not allow it yet, it stays armed and tries again on the next tick.
    """
    if strategy.metadata.get("triggered", False):
        return
    from app.models.schemas import TradeSide, OrderType

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity
    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return
    target = float(strategy.metadata.get("risk_free_target_price") or 0)
    if target <= 0:
        return
    long = position.side == "LONG"
    if current_price < target if long else current_price > target:
        return

    buffer_ticks = int(strategy.metadata.get("risk_free_buffer_ticks", 4))
    new_sl = risk_free_stop_price(position, getattr(session, "brokerage_per_order", 0.0), buffer_ticks)
    # A stop on the wrong side of the last price would fill at once (and for a long below breakeven there is nothing safe to place).
    if (new_sl >= current_price) if long else (new_sl <= current_price):
        _risk_free_wait(strategy, f"stop {new_sl:.2f} is not beyond the last price {current_price:.2f}")
        return
    exit_side = TradeSide.SELL if long else TradeSide.BUY
    stops = [o for o in _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)
             if o.is_stoploss or o.order_type == OrderType.STOPLOSS]
    try:
        if stops:
            for order in stops:
                current = order.trigger_price
                if current is not None and ((current >= new_sl) if long else (current <= new_sl)):
                    continue  # already as safe or safer
                _update_exit_order_price(session, order, new_sl)
        else:
            from app.services.order_service import place_order
            new_order = place_order(
                session_id=session.session_id,
                symbol=session.symbol,
                side=exit_side,
                order_type=OrderType.STOPLOSS,
                quantity=position.quantity,
                created_at=current_ts,
                trading_date=session.date,
                trigger_price=new_sl,
                right=tick_right,
                strike=_session_strike(session, tick_right, strategy),
                expiry=_strategy_expiry(strategy, session, tick_right),
                user_id=session.user_id,
            )
            if getattr(session, "session_type", "sim") == "real" and loop is not None:
                try:
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, new_order, loop)
                except Exception as k_exc:
                    logger.warning("RiskFreeTarget %s: Kotak SL registration failed: %s", strategy.strategy_id, k_exc)
    except Exception as exc:
        _risk_free_wait(strategy, f"could not place or move the stop: {exc}")
        return
    strategy.metadata["triggered"] = True
    strategy.metadata["risk_free_stop_price"] = new_sl
    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
    logger.info(
        "RiskFreeTarget %s: target %.2f reached at %.2f; %s stop at %.2f (%d ticks buffer) for %s right=%s",
        strategy.strategy_id, target, current_price, "moved" if stops else "placed", new_sl, buffer_ticks, session.symbol, tick_right,
    )


def _risk_free_wait(strategy: StrategyInstance, reason: str) -> None:
    """The strategy stays armed; say why at most once a minute (it is evaluated on every tick)."""
    import time
    now = time.monotonic()
    if now - getattr(strategy, "_last_risk_free_log", 0.0) >= 60:
        strategy._last_risk_free_log = now
        logger.warning("RiskFreeTarget %s: waiting, %s", strategy.strategy_id, reason)


@strategy_context
def _on_tick_underlying_target_profit(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    """
    Options-only strategy: monitors the *underlying* price (session.last_price).
    When the underlying reaches the target, shifts existing SL orders to
    option_LTP ± buffer_ticks.  If no SL orders exist, creates new ones.

    Trigger direction depends on position side and option right:
      LONG CE  → underlying >= target (bullish)
      LONG PE  → underlying <= target (bearish)
      SHORT CE → underlying <= target (bearish)
      SHORT PE → underlying >= target (bullish)
    """
    from app.services.trading import get_position
    from app.models.schemas import TradeSide, OrderType
    from app.services.order_service import place_order

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity
    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return

    meta = strategy.metadata
    target_underlying_price = float(meta.get("target_profit_value", 0))
    if target_underlying_price <= 0:
        return
    buffer_ticks = int(meta.get("target_profit_buffer_ticks", 3))

    underlying_price = getattr(session, "last_price", 0.0)
    if underlying_price <= 0:
        return  # no underlying data yet

    # ── Check if underlying has reached the target ──────────────────────────
    if position.side == "LONG":
        if tick_right == "CE":
            triggered = underlying_price >= target_underlying_price
        else:  # PE
            triggered = underlying_price <= target_underlying_price
    else:  # SHORT
        if tick_right == "CE":
            triggered = underlying_price <= target_underlying_price
        else:  # PE
            triggered = underlying_price >= target_underlying_price

    if not triggered and not meta.get("underlying_force_trigger"):
        return

    # ── Compute new SL from option LTP ± buffer ─────────────────────────────
    tick_buffer = buffer_ticks * _TICK_SIZE
    if position.side == "LONG":
        new_sl = _ceil_tick(current_price - tick_buffer)
        exit_side = TradeSide.SELL
    else:
        new_sl = _ceil_tick(current_price + tick_buffer)
        exit_side = TradeSide.BUY

    if meta.get("target_profit_size", "full") in PARTIAL_SIZES:
        _apply_half_exit(strategy, session, position, new_sl, tick_right, current_ts, underlying=True, loop=loop)
        return
    exit_orders = _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)

    if exit_orders:
        for order in exit_orders:
            _update_exit_order_price(session, order, new_sl)
        logger.info(
            "UnderlyingTargetProfit %s: shifted %d exit order(s) to %.2f "
            "(underlying=%.2f target=%.2f right=%s)",
            strategy.strategy_id, len(exit_orders), new_sl,
            underlying_price, target_underlying_price, tick_right,
        )
    else:
        # No existing exit order — place a new SL/TARGET
        is_real = getattr(session, "session_type", "sim") == "real" and loop is not None
        order_type = OrderType.STOPLOSS if is_real else OrderType.TARGET
        try:
            new_order = place_order(
                session_id=session.session_id,
                symbol=session.symbol,
                side=exit_side,
                order_type=order_type,
                quantity=position.quantity,
                created_at=current_ts,
                trading_date=session.date,
                trigger_price=new_sl,
                right=tick_right,
                strike=_session_strike(session, tick_right, strategy),
                expiry=_strategy_expiry(strategy, session, tick_right),
                user_id=session.user_id,
            )
            if is_real:
                try:
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, new_order, loop)
                except Exception as k_exc:
                    logger.warning(
                        "UnderlyingTargetProfit %s: Kotak SL registration failed: %s",
                        strategy.strategy_id, k_exc,
                    )
            logger.info(
                "UnderlyingTargetProfit %s: created %s at %.2f "
                "(underlying=%.2f target=%.2f right=%s)",
                strategy.strategy_id, order_type.value, new_sl,
                underlying_price, target_underlying_price, tick_right,
            )
        except Exception as exc:
            logger.warning(
                "UnderlyingTargetProfit %s: place_order failed: %s",
                strategy.strategy_id, exc,
            )
            return

    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
    logger.info(
        "UnderlyingTargetProfit %s completed: underlying=%.2f target=%.2f "
        "new_sl=%.2f right=%s",
        strategy.strategy_id, underlying_price, target_underlying_price,
        new_sl, tick_right,
    )


@strategy_context
def _on_tick_underlying_stoploss(
    strategy: StrategyInstance,
    session,
    current_price: float,
    tick_right: str | None,
    current_ts: int,
    loop=None,
) -> None:
    """
    Options-only strategy: monitors the *underlying* price (session.last_price).
    When the underlying moves against the position (hits stoploss), shifts
    existing SL orders to option_LTP ± buffer_ticks.  If no SL orders exist,
    creates new ones.

    Trigger direction (inverse of target profit):
      LONG CE  → underlying <= sl_price (bearish move against CE long)
      LONG PE  → underlying >= sl_price (bullish move against PE long)
      SHORT CE → underlying >= sl_price (bullish move against CE short)
      SHORT PE → underlying <= sl_price (bearish move against PE short)
    """
    from app.services.trading import get_position
    from app.models.schemas import TradeSide, OrderType
    from app.services.order_service import place_order

    position = _strategy_position(strategy, session, tick_right)
    strategy.metadata["_analytics_position_quantity"] = position.quantity
    if position.side == "FLAT":
        strategy.status = StrategyStatus.COMPLETED
        _write_strategy_to_db(strategy)
        return

    meta = strategy.metadata
    sl_price = float(meta.get("underlying_sl_price", 0))
    if sl_price <= 0:
        return
    buffer_ticks = int(meta.get("target_profit_buffer_ticks", 3))

    underlying_price = getattr(session, "last_price", 0.0)
    if underlying_price <= 0:
        return

    if position.side == "LONG":
        if tick_right == "CE":
            triggered = underlying_price <= sl_price
        else:
            triggered = underlying_price >= sl_price
    else:
        if tick_right == "CE":
            triggered = underlying_price >= sl_price
        else:
            triggered = underlying_price <= sl_price

    if not triggered and not meta.get("underlying_force_trigger"):
        return

    tick_buffer = buffer_ticks * _TICK_SIZE
    if position.side == "LONG":
        new_sl = _ceil_tick(current_price - tick_buffer)
        exit_side = TradeSide.SELL
    else:
        new_sl = _ceil_tick(current_price + tick_buffer)
        exit_side = TradeSide.BUY

    if meta.get("underlying_stoploss_size", "full") in PARTIAL_SIZES:
        if _apply_half_exit(strategy, session, position, new_sl, tick_right, current_ts, underlying=True, loop=loop):
            strategy.status = StrategyStatus.COMPLETED
            _write_strategy_to_db(strategy, strict=True)
        return

    exit_orders = _find_open_exit_orders(session.session_id, exit_side, tick_right, strategy)

    if exit_orders:
        for order in exit_orders:
            _update_exit_order_price(session, order, new_sl)
        logger.info(
            "UnderlyingStoploss %s: shifted %d exit order(s) to %.2f "
            "(underlying=%.2f sl=%.2f right=%s)",
            strategy.strategy_id, len(exit_orders), new_sl,
            underlying_price, sl_price, tick_right,
        )
    else:
        is_real = getattr(session, "session_type", "sim") == "real" and loop is not None
        order_type = OrderType.STOPLOSS if is_real else OrderType.TARGET
        try:
            new_order = place_order(
                session_id=session.session_id,
                symbol=session.symbol,
                side=exit_side,
                order_type=order_type,
                quantity=position.quantity,
                created_at=current_ts,
                trading_date=session.date,
                trigger_price=new_sl,
                right=tick_right,
                strike=_session_strike(session, tick_right, strategy),
                expiry=_strategy_expiry(strategy, session, tick_right),
                user_id=session.user_id,
            )
            if is_real:
                try:
                    from app.services.simulation import _register_kotak_sl_for_order
                    _register_kotak_sl_for_order(session, new_order, loop)
                except Exception as k_exc:
                    logger.warning(
                        "UnderlyingStoploss %s: Kotak SL registration failed: %s",
                        strategy.strategy_id, k_exc,
                    )
            logger.info(
                "UnderlyingStoploss %s: created %s at %.2f "
                "(underlying=%.2f sl=%.2f right=%s)",
                strategy.strategy_id, order_type.value, new_sl,
                underlying_price, sl_price, tick_right,
            )
        except Exception as exc:
            logger.warning(
                "UnderlyingStoploss %s: place_order failed: %s",
                strategy.strategy_id, exc,
            )
            return

    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
    logger.info(
        "UnderlyingStoploss %s completed: underlying=%.2f sl=%.2f "
        "new_sl=%.2f right=%s",
        strategy.strategy_id, underlying_price, sl_price,
        new_sl, tick_right,
    )


def _sync_broker_quantity(session, order, quantity):
    from app.services.broker_order_service import sync_order_edit
    candidate = order.model_copy(deep=True)
    candidate.quantity = quantity
    sync_order_edit(session, candidate, candidate.order_type)
    order.broker_order_id = candidate.broker_order_id
    order.execution_role = candidate.execution_role


_SHRINK_CONFIRM_ATTEMPTS = 4
_SHRINK_CONFIRM_DELAY = 0.25


def _confirm_broker_quantity(session, order, expected: int) -> None:
    """Verify the broker's order book shows `expected` quantity for `order`.

    A Kotak modify can be ack'd over HTTP yet silently "not modified" over the
    WS feed. Half take-profit frees the remainder's quantity before placing
    the action order, so an unconfirmed shrink must abort the split rather
    than let the two orders together exceed the position. Strategies run
    synchronously on the event loop, so a WS-observer wait would deadlock;
    this polls the order book (the same get_order_history idiom as
    broker_order_service.resolve_broker_order_status) a few times instead.
    Raises RuntimeError when the shrink cannot be confirmed; the caller's
    existing rollback restores the original quantity.
    """
    import time
    from app.services.execution_broker import get_service
    broker = get_service(session)
    seen = None
    for attempt in range(_SHRINK_CONFIRM_ATTEMPTS):
        if attempt:
            time.sleep(_SHRINK_CONFIRM_DELAY)
        try:
            rows = broker.get_order_history()
        except Exception:
            continue
        row = next((r for r in rows if r.get("broker_order_id") == order.broker_order_id), None)
        if row is None:
            continue
        seen = row.get("quantity")
        if seen == expected:
            return
    raise RuntimeError(
        f"Broker did not confirm reduced quantity {expected} for exit order {order.broker_order_id} "
        f"(last seen: {seen}); half take-profit split aborted and protection left intact")


def _expand_underlying_exit(strategy, session, price, timestamp):
    """Freeze an all-right action at trigger, then use ordinary exact-contract exits."""
    import copy
    from app.services import trading
    meta = strategy.metadata
    contracts = meta.get('underlying_trigger_contracts')
    if contracts is None:
        level = float(meta.get('underlying_sl_price' if strategy.strategy_type == 'UnderlyingStoploss' else 'target_profit_value') or 0)
        bullish = (strategy.right == 'CE') == (meta.get('underlying_reference_side', 'LONG') == 'LONG')
        above = not bullish if strategy.strategy_type == 'UnderlyingStoploss' else bullish
        if level <= 0 or not (price >= level if above else price <= level):
            return
        contracts = [c for c in trading.get_open_option_contracts(session.session_id, session.symbol) if c['right'] == strategy.right]
        meta['underlying_trigger_contracts'] = contracts
        _write_strategy_to_db(strategy)
    registry = _registry.setdefault(session.session_id, [])
    for contract in contracts:
        key = f"{session.symbol}:{contract['expiry']}:{contract['strike']}:{contract['right']}"
        identifier = str(uuid.uuid5(uuid.NAMESPACE_URL, strategy.strategy_id + ':' + key))
        if any(s.strategy_id == identifier for s in registry):
            continue
        child = copy.copy(strategy)
        child.strategy_id = identifier
        child.status = StrategyStatus.RUNNING
        child.metadata = {**meta, 'contract_scope': 'exact', 'desktop_contract_key': key,
            'desktop_strike': contract['strike'], 'desktop_expiry': contract['expiry'],
            'underlying_force_trigger': True, 'underlying_parent_strategy': strategy.strategy_id}
        child.metadata.pop('underlying_trigger_contracts', None)
        _write_strategy_to_db(child)
        registry.append(child)
    strategy.status = StrategyStatus.COMPLETED
    _write_strategy_to_db(strategy)
