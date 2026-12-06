"""
Unit tests for strategy_service.
DynamoDB writes and wallet operations are patched out.
Order placement calls are real (against the in-memory order store), but wallet is mocked.
"""
import pytest
from unittest.mock import patch, MagicMock
from dataclasses import dataclass, field
import asyncio

from app.services import strategy_service as svc
from app.services import order_service
from app.services.strategy_service import StrategyStatus
from app.models.schemas import OrderType, TradeSide, OrderStatus, Position

# ── Constants ─────────────────────────────────────────────────────────────────

SESSION = "strat-test-session"
USER_ID = "test-user-001"
SYMBOL = "NIFTY"
DATE = "2026-05-14"


@pytest.mark.parametrize("mode", [None, "LIMIT"])
def test_reload_running_strategies_preserves_metadata_and_filters_owner(mode):
    from decimal import Decimal
    table = MagicMock()
    item = {"strategy_id": "restored", "session_id": SESSION, "user_id": USER_ID,
            "strategy_type": "LockProfit", "symbol": SYMBOL, "right": "CE", "status": "RUNNING",
            "metadata": {"triggered": True, "price": Decimal("120.5"), "progress": [Decimal("2")]}}
    if mode is not None:
        item["metadata"]["autostop_order_type"] = mode
    table.query.side_effect = [
        {"Items": [item, {**item, "user_id": "other-user"}], "LastEvaluatedKey": {"strategy_id": "restored"}},
        {"Items": [{**item, "strategy_id": "cancelled", "status": "CANCELLED"}]},
    ]
    resource = MagicMock()
    resource.Table.return_value = table
    with patch("app.services.db.get_dynamodb_resource", return_value=resource):
        svc.reload_running_strategies(SESSION, USER_ID)
    restored = svc.list_running(SESSION)
    assert len(restored) == 1
    expected = {"triggered": True, "price": 120.5, "progress": [2]}
    if mode is not None:
        expected["autostop_order_type"] = mode
    assert restored[0].metadata == expected
    assert table.query.call_args_list[1].kwargs["ExclusiveStartKey"] == {"strategy_id": "restored"}


def test_failed_strategy_reload_does_not_replace_existing_registry():
    table = MagicMock()
    table.query.side_effect = RuntimeError("storage unavailable")
    resource = MagicMock()
    resource.Table.return_value = table
    previous = svc._registry[SESSION] = [object()]
    with patch("app.services.db.get_dynamodb_resource", return_value=resource), pytest.raises(RuntimeError):
        svc.reload_running_strategies(SESSION, USER_ID)
    assert svc._registry[SESSION] is previous
INTERVAL = 180  # 3-minute bars

# Base timestamp aligned to a 3-min slot boundary: 09:15:00 IST-as-UTC
# 09:15:00 = 9*3600 + 15*60 = 33300; align: (33300 // 180)*180 = 33300
T0 = 33300   # slot start of bar-1
T1 = T0 + 180  # start of bar-2 (triggers bar-1 close)
T2 = T1 + 180  # start of bar-3


# ── Mock session ──────────────────────────────────────────────────────────────

@dataclass
class MockSession:
    session_id: str = SESSION
    user_id: str = USER_ID
    symbol: str = SYMBOL
    date: str = DATE
    instrument_type: str = "equity"
    session_capital: float = 150_000.0
    strategy_interval_secs: int = INTERVAL
    brokerage_per_order: float = 0.0
    current_time: int = T0
    # Guardrail defaults — no guardrails active
    guardrail_ban_active: bool = False
    guardrail_block_until_bar: int = 0
    guardrail_block_bars: int = 3


def _session():
    return MockSession()


def _tick(ts: int, o=100.0, h=110.0, l=95.0, c=105.0, right=None):
    t = {"type": "tick", "time": ts, "open": o, "high": h, "low": l, "close": c}
    if right:
        t["right"] = right
    return t


# ── Fixtures ──────────────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def clean_registry():
    """Clear strategy registry, order store, and trade store before each test."""
    from app.services import trading
    svc._registry.pop(SESSION, None)
    order_service.clear_session(SESSION)
    trading.clear_session(SESSION)
    yield
    svc._registry.pop(SESSION, None)
    order_service.clear_session(SESSION)
    trading.clear_session(SESSION)


@pytest.fixture(autouse=True)
def no_db():
    """Patch DynamoDB writes and wallet operations."""
    with patch("app.services.strategy_service._write_strategy_to_db"), \
         patch("app.services.order_service._write_order_to_db"), \
         patch("app.services.wallet_service.debit"), \
         patch("app.services.wallet_service.credit"):
        yield


# ── AutoStop — bar mode ───────────────────────────────────────────────────────

class TestAutoStopBarMode:
    def test_buy_places_target_at_bar_high(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        # Feed bar-1 ticks
        svc.on_tick(session, _tick(T0, h=120.0, c=108.0), None)
        svc.on_tick(session, _tick(T0 + 60, h=125.0, c=110.0), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        # Bar-2 first tick → bar-1 closes
        svc.on_tick(session, _tick(T1, h=115.0, c=112.0), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        o = orders[0]
        assert o.order_type == OrderType.TARGET
        assert o.side == TradeSide.BUY
        assert o.trigger_price == pytest.approx(125.0)  # bar-1 high

    def test_sell_places_target_at_bar_low(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "SELL", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        svc.on_tick(session, _tick(T0, l=90.0, c=105.0), None)
        svc.on_tick(session, _tick(T1, c=106.0), None)  # bar-1 closes

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].trigger_price == pytest.approx(90.0)  # bar-1 low

    def test_autostop_is_one_shot_fires_only_on_first_bar_close(self):
        """AutoStop must mark itself COMPLETED after placing the order — it must not fire again."""
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        svc.on_tick(session, _tick(T0, h=120.0, c=110.0), None)
        # Bar-1 closes → places order
        svc.on_tick(session, _tick(T1, h=115.0, c=112.0), None)
        assert len(order_service.get_open_orders(SESSION)) == 1

        # Bar-2 closes → strategy should NOT fire again
        svc.on_tick(session, _tick(T2, h=130.0, c=125.0), None)
        assert len(order_service.get_open_orders(SESSION)) == 1  # still only 1 order

    def test_autostop_completed_after_firing(self):
        """Strategy instance status must be COMPLETED once the order is placed."""
        session = _session()
        strat = svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        svc.on_tick(session, _tick(T0, h=120.0, c=110.0), None)
        assert strat.status == StrategyStatus.RUNNING
        svc.on_tick(session, _tick(T1, h=115.0, c=112.0), None)
        assert strat.status == StrategyStatus.COMPLETED


    def test_autostop_skipped_when_guardrail_blocked(self):
        """AutoStop must not place an order when the BLOCK guardrail is active."""
        session = _session()
        # Simulate a BLOCK guardrail: block_until_bar set to a bar that covers the close event
        session.guardrail_block_until_bar = T1  # current_slot at T1 <= until_bar → blocked
        session.guardrail_ban_active = False
        session.guardrail_block_bars = 3
        session.current_time = T1  # used by _current_bar_slot inside check_guardrails

        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        svc.on_tick(session, _tick(T0, h=120.0, c=108.0), None)
        # Bar-1 closes at T1 — guardrail should prevent order placement
        svc.on_tick(session, _tick(T1, h=115.0, c=112.0), None)

        assert len(order_service.get_open_orders(SESSION)) == 0


class TestAutoStopEntryGuardrails:
    def _autostop(self, session, **extra):
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0, **extra,
        })
        svc.on_tick(session, _tick(T0, h=125.0, c=110.0), None)
        svc.on_tick(session, _tick(T1, h=115.0, c=112.0), None)

    def test_entry_is_reduced_to_the_per_entry_cap(self):
        session = _session()
        session.guardrail_maxentry_enabled = True
        session.guardrail_maxentry_mode = "percentage"
        session.guardrail_maxentry_pct = 12.0
        with patch("app.services.guardrail_service._capital_margin_rate", return_value=1.0), \
             patch("app.services.trading.get_position", return_value=Position(symbol=SYMBOL, quantity=0, avg_entry_price=0.0, side="FLAT")):
            self._autostop(session, quantity=1000)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        # 12% of 150,000 = 18,000 at the 125 trigger = 144 shares
        assert orders[0].quantity == 144

    def test_entry_inside_the_minimum_gap_is_skipped_and_stays_armed(self):
        from app.models.schemas import Trade
        session = _session()
        session.guardrail_mingap_enabled = True
        session.guardrail_mingap_minutes = 5
        session.current_time = T1
        recent = [Trade(user_id=USER_ID, symbol=SYMBOL, side=TradeSide.BUY, quantity=1, price=100.0,
                        timestamp=T1 - 60, session_id=SESSION)]
        with patch("app.services.trading.get_trades", return_value=recent), \
             patch("app.services.trading.get_position", return_value=Position(symbol=SYMBOL, quantity=1, avg_entry_price=100.0, side="LONG")):
            self._autostop(session, quantity=1)
        assert len(order_service.get_open_orders(SESSION)) == 0

    def test_disabled_guardrails_leave_the_quantity_alone(self):
        session = _session()
        self._autostop(session, quantity=1000)
        assert order_service.get_open_orders(SESSION)[0].quantity == 1000


class TestAutoStopDeviationMode:
    def test_buy_places_target_at_close_plus_deviation(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "deviation", "autostop_deviation_pct": 2.0,
        })

        svc.on_tick(session, _tick(T0, c=100.0), None)
        svc.on_tick(session, _tick(T1, c=105.0), None)  # bar closes; close was 100.0

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        # trigger = close * (1 + 2/100) = 102.0
        assert orders[0].trigger_price == pytest.approx(102.0)

    def test_sell_places_target_at_close_minus_deviation(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "SELL", "quantity": 1,
            "autostop_trigger_type": "deviation", "autostop_deviation_pct": 2.0,
        })

        svc.on_tick(session, _tick(T0, c=100.0), None)
        svc.on_tick(session, _tick(T1, c=95.0), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].trigger_price == pytest.approx(98.0)  # 100 * (1 - 2/100)


# ── BreakEven ─────────────────────────────────────────────────────────────────

class TestBreakEven:
    def _add_long_position(self):
        """Simulate a LONG position by placing and filling a BUY order."""
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.BUY, price=100.0,
            timestamp=T0, quantity=10, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_long_places_target_sl_at_breakeven_plus_buffer_when_no_exit_order(self):
        """shift_sl mode: places TARGET at breakeven + buffer once price passes trigger threshold."""
        session = _session()
        self._add_long_position()  # avg_entry = 100.0, qty = 10
        # expected: round-trip charges at 100.0 = 2.3708 → 0.23708 per share
        # true_breakeven = 100.23708; main_buffer(100.23708) = 0.30
        # new_sl_price = 100.55; trigger_buffer(100.23708) = 0.35
        # shift_sl trigger threshold: 100.55 + 0.35 = 100.90

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})

        # Price below trigger threshold — no order
        svc.on_tick(session, _tick(T0, c=100.0), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        # Price at trigger threshold → place SELL TARGET at new_sl_price
        svc.on_tick(session, _tick(T0 + 1, c=100.90), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].order_type == OrderType.TARGET
        assert orders[0].trigger_price == pytest.approx(100.55)

    def test_long_moves_existing_exit_order_to_breakeven_plus_buffer(self):
        """shift_sl mode: moves existing SL to avg_entry + buffer when threshold is reached."""
        session = _session()
        self._add_long_position()  # avg_entry = 100.0, qty = 10

        existing_sl = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})

        # Price at trigger threshold — should move existing SL to new_sl_price=100.55
        svc.on_tick(session, _tick(T0 + 1, c=100.95), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].order_id == existing_sl.order_id
        assert orders[0].trigger_price == pytest.approx(100.55)

    def test_strategy_marked_completed_after_exit(self):
        session = _session()
        self._add_long_position()

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})
        svc.on_tick(session, _tick(T0, c=101.0), None)  # above trigger threshold → exits

        # Strategy should have been pruned from registry
        assert svc.list_running(SESSION) == []

    def _add_short_position(self):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.SELL, price=100.0,
            timestamp=T0, quantity=10, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_breakeven_shift_sl_with_commission_long(self):
        """Commission inflates true_breakeven, raising new_sl_price and trigger threshold."""
        session = MockSession(brokerage_per_order=10.0)  # round-trip = 25.9708 → 2.59708 per share
        self._add_long_position()  # avg_entry=100.0, qty=10
        # true_breakeven = 102.59708
        # main_buffer(102.59708) = ceil(max(0.15, 0.2564927)) = 0.30
        # new_sl_price = ceil_tick(102.89708) = 102.90
        # trigger_buffer(102.59708) = ceil(0.30779124) = 0.35
        # shift_sl threshold = 102.90 + 0.35 = 103.25

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})

        svc.on_tick(session, _tick(T0, c=103.24), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=103.25), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].order_type == OrderType.TARGET
        assert orders[0].trigger_price == pytest.approx(102.90)

    def test_breakeven_shift_sl_short(self):
        """shift_sl SHORT: trigger when price falls to new_sl_price - trigger_buffer."""
        session = _session()
        self._add_short_position()  # avg_entry=100.0, qty=10 SHORT
        # true_breakeven=99.76292; new_sl_price=100.05; trigger_buffer=0.30
        # threshold: price <= 100.05 - 0.30 = 99.75

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})

        svc.on_tick(session, _tick(T0, c=99.76), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=99.75), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.BUY
        assert orders[0].order_type == OrderType.TARGET
        assert orders[0].trigger_price == pytest.approx(100.05)

    def test_breakeven_limit_order_mode_long(self):
        """limit_order mode LONG: triggers at new_sl_price, places LIMIT (not TARGET)."""
        session = _session()
        self._add_long_position()  # avg_entry=100.0, qty=10
        # new_sl_price=100.55 is the trigger threshold in limit_order mode

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "limit_order"})

        svc.on_tick(session, _tick(T0, c=100.54), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=100.55), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(100.55)
        assert svc.list_running(SESSION) == []

    def test_breakeven_limit_order_mode_short(self):
        """limit_order mode SHORT: triggers at true_breakeven, places BUY LIMIT at new_sl_price."""
        session = _session()
        self._add_short_position()  # avg_entry=100.0, qty=10 SHORT
        # true_breakeven=99.76292 is trigger; limit placed at new_sl_price=100.05

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "limit_order"})

        svc.on_tick(session, _tick(T0, c=99.77), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=99.76), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.BUY
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(100.05)
        assert svc.list_running(SESSION) == []

    def test_flat_position_completes_strategy(self):
        session = _session()
        # No trades — position is FLAT
        svc.start_strategy(session, "BreakEven", None, {})
        svc.on_tick(session, _tick(T0, c=100.0), None)

        # Strategy completed, no orders placed
        assert svc.list_running(SESSION) == []
        assert order_service.get_open_orders(SESSION) == []


# ── TargetProfit ──────────────────────────────────────────────────────────────

class TestTargetProfit:
    def _add_long_position(self, qty=10, avg_price=100.0):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.BUY, price=avg_price,
            timestamp=T0, quantity=qty, symbol=SYMBOL, user_id=USER_ID,
        )

    def _add_short_position(self, qty=10, avg_price=100.0):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.SELL, price=avg_price,
            timestamp=T0, quantity=qty, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_long_absolute_price(self):
        """LONG: triggers at target+buffer_ticks, places SELL LIMIT at target_price."""
        session = _session()
        self._add_long_position(qty=10, avg_price=100.0)
        # target_price=105.0; tick_buffer=3×0.05=0.15; threshold=105.15

        svc.start_strategy(session, "TargetProfit", None, {
            "target_profit_value": 105.0,
            "target_profit_is_pct": False,
            "target_profit_buffer_ticks": 3,
        })

        svc.on_tick(session, _tick(T0, c=105.14), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=105.15), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(105.0)
        assert svc.list_running(SESSION) == []

    def test_long_pct_of_capital(self):
        """% mode: target_price computed from session_capital."""
        session = _session()  # session_capital=150_000
        self._add_long_position(qty=100, avg_price=100.0)
        # target_pnl = (2.0/100)*150_000 = 3000; target_price = ceil(100+30) = 130.0
        # threshold = 130.0 + 3×0.05 = 130.15

        svc.start_strategy(session, "TargetProfit", None, {
            "target_profit_value": 2.0,
            "target_profit_is_pct": True,
            "target_profit_buffer_ticks": 3,
        })

        svc.on_tick(session, _tick(T0, c=130.14), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=130.15), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.SELL
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(130.0)

    def test_short_absolute_price(self):
        """SHORT: triggers at target-buffer_ticks, places BUY LIMIT at target_price."""
        session = _session()
        self._add_short_position(qty=10, avg_price=100.0)
        # target_price=95.0; tick_buffer=0.15; threshold=95.0-0.15=94.85

        svc.start_strategy(session, "TargetProfit", None, {
            "target_profit_value": 95.0,
            "target_profit_is_pct": False,
            "target_profit_buffer_ticks": 3,
        })

        svc.on_tick(session, _tick(T0, c=94.86), None)
        assert len(order_service.get_open_orders(SESSION)) == 0

        svc.on_tick(session, _tick(T0 + 1, c=94.85), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].side == TradeSide.BUY
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(95.0)
        assert svc.list_running(SESSION) == []

    def test_no_existing_sl_creates_limit_directly(self):
        """No prior exit order — places new LIMIT order immediately when target is hit."""
        session = _session()
        self._add_long_position(qty=10, avg_price=100.0)

        svc.start_strategy(session, "TargetProfit", None, {
            "target_profit_value": 110.0,
            "target_profit_is_pct": False,
            "target_profit_buffer_ticks": 3,
        })

        svc.on_tick(session, _tick(T0, c=110.15), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(110.0)
        assert svc.list_running(SESSION) == []

    def test_converts_existing_sl_to_limit(self):
        """Existing TARGET exit order is cancelled and replaced by LIMIT at target_price."""
        session = _session()
        self._add_long_position(qty=10, avg_price=100.0)

        existing_sl = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.TARGET, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=90.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "TargetProfit", None, {
            "target_profit_value": 110.0,
            "target_profit_is_pct": False,
            "target_profit_buffer_ticks": 3,
        })

        svc.on_tick(session, _tick(T0, c=110.15), None)
        open_orders = order_service.get_open_orders(SESSION)
        assert len(open_orders) == 1
        assert open_orders[0].order_type == OrderType.LIMIT
        assert open_orders[0].limit_price == pytest.approx(110.0)

        all_orders = order_service.get_all_orders(SESSION)
        old = next(o for o in all_orders if o.order_id == existing_sl.order_id)
        assert old.status == OrderStatus.CANCELLED
        assert svc.list_running(SESSION) == []


def test_ceil_tick():
    """_ceil_tick always rounds UP to the nearest ₹0.05 tick."""
    from app.services.strategy_service import _ceil_tick
    assert _ceil_tick(100.0) == 100.0
    assert _ceil_tick(100.01) == pytest.approx(100.05)
    assert _ceil_tick(100.049) == pytest.approx(100.05)
    assert _ceil_tick(100.05) == pytest.approx(100.05)
    assert _ceil_tick(100.051) == pytest.approx(100.10)
    assert _ceil_tick(0.0) == 0.0
    assert _ceil_tick(0.001) == pytest.approx(0.05)


# ── AggressiveStoploss ────────────────────────────────────────────────────────

class TestAggressiveStoploss:
    def _add_long_position(self):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.BUY, price=100.0,
            timestamp=T0, quantity=10, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_creates_target_sl_order_when_none_exists(self):
        session = _session()
        self._add_long_position()  # qty=10

        svc.start_strategy(session, "AggressiveStoploss", None, {})

        # Feed bar-1, then trigger bar close
        svc.on_tick(session, _tick(T0, c=110.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)  # bar closes at c=110.0

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        sl = orders[0]
        assert sl.order_type == OrderType.STOPLOSS
        assert sl.is_stoploss is True
        assert sl.side == TradeSide.SELL  # exit LONG
        assert sl.trigger_price == pytest.approx(110.0 * 0.99)

    def test_updates_existing_sl_order(self):
        session = _session()
        self._add_long_position()  # qty=10

        # Existing SELL STOPLOSS with matching quantity
        existing_sl = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=90.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "AggressiveStoploss", None, {})

        svc.on_tick(session, _tick(T0, c=110.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)  # bar closes

        # Existing order updated; no new order created
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].order_id == existing_sl.order_id
        assert orders[0].trigger_price == pytest.approx(110.0 * 0.99)

    def test_updates_non_stoploss_exit_order(self):
        """AggressiveStoploss updates any exit-direction order, not just is_stoploss ones."""
        session = _session()
        self._add_long_position()  # qty=10

        # Existing SELL TARGET (not flagged as stoploss) with matching quantity
        existing_tgt = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.TARGET, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=85.0, user_id=USER_ID,
        )

        svc.start_strategy(session, "AggressiveStoploss", None, {})

        svc.on_tick(session, _tick(T0, c=110.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].order_id == existing_tgt.order_id
        assert orders[0].trigger_price == pytest.approx(110.0 * 0.99)

    def test_only_in_profit_skips_when_close_below_entry(self):
        """SL must NOT be placed when bar closes below avg_entry with only_in_profit=True."""
        session = _session()
        self._add_long_position()  # avg_entry = 100.0

        svc.start_strategy(session, "AggressiveStoploss", None, {"only_in_profit": True})

        # Bar closes at 95 (below entry 100) → should skip
        svc.on_tick(session, _tick(T0, c=95.0), None)
        svc.on_tick(session, _tick(T1, c=97.0), None)

        assert len(order_service.get_open_orders(SESSION)) == 0

    def test_only_in_profit_places_sl_when_close_above_entry(self):
        """SL must be placed when bar closes above avg_entry with only_in_profit=True."""
        session = _session()
        self._add_long_position()  # avg_entry = 100.0

        svc.start_strategy(session, "AggressiveStoploss", None, {"only_in_profit": True})

        # Bar closes at 110 (above entry 100) → should place SL
        svc.on_tick(session, _tick(T0, c=110.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].trigger_price == pytest.approx(110.0 * 0.99)

    def test_updates_all_multiple_sl_orders(self):
        """AggressiveStoploss must update ALL open SL orders regardless of their quantity."""
        session = _session()
        self._add_long_position()  # qty=10

        # Two SL orders with different quantities (e.g. position was built up in 2 lots)
        sl1 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=4, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )
        sl2 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=6, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "AggressiveStoploss", None, {})

        svc.on_tick(session, _tick(T0, c=110.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)  # bar closes at c=110.0

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 2
        ids = {o.order_id for o in orders}
        assert sl1.order_id in ids
        assert sl2.order_id in ids
        for o in orders:
            assert o.trigger_price == pytest.approx(110.0 * 0.99)


class TestBreakEvenMultiSL:
    """BreakEven strategy updates ALL open SL orders when multiple exist."""

    def _add_long_position(self):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.BUY, price=100.0,
            timestamp=T0, quantity=10, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_shift_sl_updates_all_multiple_sl_orders(self):
        """shift_sl mode moves ALL open SL orders to breakeven price."""
        session = _session()
        self._add_long_position()  # qty=10

        sl1 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=4, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )
        sl2 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=6, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "shift_sl"})

        # Trigger: price >= new_sl_price(100.55) + trigger_buffer(0.35) = 100.90
        svc.on_tick(session, _tick(T0 + 1, c=100.95), None)

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 2
        ids = {o.order_id for o in orders}
        assert sl1.order_id in ids
        assert sl2.order_id in ids
        for o in orders:
            assert o.trigger_price == pytest.approx(100.55)

    def test_limit_order_mode_cancels_all_sl_orders(self):
        """limit_order mode cancels ALL open SL orders before placing exit LIMIT."""
        session = _session()
        self._add_long_position()  # qty=10

        sl1 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=4, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )
        sl2 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=6, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "BreakEven", None, {"breakeven_mode": "limit_order"})

        # Trigger: price >= new_sl_price in limit_order mode
        svc.on_tick(session, _tick(T0 + 1, c=100.55), None)

        open_orders = order_service.get_open_orders(SESSION)
        # The 2 SL orders should be cancelled; one LIMIT order remains
        assert len(open_orders) == 1
        assert open_orders[0].order_type == OrderType.LIMIT
        assert open_orders[0].limit_price == pytest.approx(100.55)


# ── Cancel All ────────────────────────────────────────────────────────────────

class TestCancelAll:
    def test_cancel_all_stops_autostop_from_firing(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        # Cancel before bar close
        svc.cancel_all(SESSION)
        assert svc.list_running(SESSION) == []

        # Even if a bar closes now, no order should be placed
        svc.on_tick(session, _tick(T0, h=120.0, c=108.0), None)
        svc.on_tick(session, _tick(T1, c=112.0), None)  # would trigger bar close

        assert order_service.get_open_orders(SESSION) == []

    def test_cancel_all_returns_count(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "SELL", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })
        count = svc.cancel_all(SESSION)
        assert count == 2

    def test_cancel_all_writes_cancelled_status_to_db(self):
        session = _session()
        svc.start_strategy(session, "AutoStop", None, {
            "direction": "BUY", "quantity": 1,
            "autostop_trigger_type": "bar", "autostop_deviation_pct": 1.0,
        })

        with patch("app.services.strategy_service._write_strategy_to_db") as mock_write:
            svc.cancel_all(SESSION)
            assert mock_write.called
            call_args = mock_write.call_args[0][0]
            assert call_args.status == StrategyStatus.CANCELLED


# ── LockProfit ────────────────────────────────────────────────────────────────

class TestLockProfit:
    def _add_long_position(self, qty=10):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.BUY, price=100.0,
            timestamp=T0, quantity=qty, symbol=SYMBOL, user_id=USER_ID,
        )

    def _add_short_position(self, qty=10):
        from app.services.trading import record_trade
        record_trade(
            session_id=SESSION, side=TradeSide.SELL, price=100.0,
            timestamp=T0, quantity=qty, symbol=SYMBOL, user_id=USER_ID,
        )

    def test_long_triggers_at_lock_price_and_moves_sl(self):
        session = _session()
        self._add_long_position()

        sl = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 130.0, "triggered": False,
        })

        svc.on_tick(session, _tick(T0, c=129.0), None)  # below lock — no change
        assert order_service.get_open_orders(SESSION)[0].trigger_price == pytest.approx(80.0)

        svc.on_tick(session, _tick(T0 + 1, c=130.0), None)  # hits lock price
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        # New SL price = 130.0 - buffer; buffer = ceil(max(0.15, 0.325)) = 0.35
        assert orders[0].trigger_price == pytest.approx(130.0 - 0.35)

    def test_short_triggers_at_lock_price_and_moves_sl(self):
        session = _session()
        self._add_short_position()

        sl = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.BUY,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=120.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 70.0, "triggered": False,
        })

        svc.on_tick(session, _tick(T0, c=71.0), None)  # above lock — no change
        assert order_service.get_open_orders(SESSION)[0].trigger_price == pytest.approx(120.0)

        svc.on_tick(session, _tick(T0 + 1, c=70.0), None)  # hits lock price
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        # New SL price = 70.0 + buffer; buffer = ceil(max(0.15, 0.175)) = 0.20
        assert orders[0].trigger_price == pytest.approx(70.0 + 0.20)

    def test_does_not_re_trigger_after_first_fire(self):
        session = _session()
        self._add_long_position()

        order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 110.0, "triggered": False,
        })

        svc.on_tick(session, _tick(T0, c=115.0), None)  # triggers
        price_after_first = order_service.get_open_orders(SESSION)[0].trigger_price

        # Manually update the SL back (as if price moved)
        sl = order_service.get_open_orders(SESSION)[0]
        order_service.update_order(SESSION, sl.order_id, DATE, trigger_price=95.0)

        svc.on_tick(session, _tick(T0 + 1, c=120.0), None)  # should NOT re-trigger
        assert order_service.get_open_orders(SESSION)[0].trigger_price == pytest.approx(95.0)

    def test_updates_all_multiple_sl_orders(self):
        """LockProfit must update ALL open SL orders regardless of their quantity."""
        session = _session()
        self._add_long_position(qty=20)

        sl1 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )
        sl2 = order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 130.0, "triggered": False,
        })

        svc.on_tick(session, _tick(T0, c=130.0), None)  # triggers

        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 2
        for o in orders:
            assert o.trigger_price == pytest.approx(130.0 - 0.35)

    def test_update_strategy_price_rearms(self):
        session = _session()
        self._add_long_position()

        order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL,
            order_type=OrderType.STOPLOSS, quantity=10, created_at=T0,
            trading_date=DATE, trigger_price=80.0, is_stoploss=True, user_id=USER_ID,
        )

        instance = svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 110.0, "triggered": False,
        })

        svc.on_tick(session, _tick(T0, c=115.0), None)  # triggers
        assert instance.metadata.get("triggered") is True

        # Re-arm with new price
        svc.update_strategy_price(SESSION, instance.strategy_id, 140.0)
        assert instance.metadata.get("triggered") is False
        assert float(instance.metadata.get("lock_profit_price")) == pytest.approx(140.0)

    def test_cancel_individual_strategy(self):
        session = _session()
        self._add_long_position()

        inst = svc.start_strategy(session, "LockProfit", None, {
            "lock_profit_price": 110.0, "triggered": False,
        })
        svc.start_strategy(session, "AggressiveStoploss", None, {})

        assert len(svc.list_running(SESSION)) == 2

        found = svc.cancel_strategy(SESSION, inst.strategy_id)
        assert found is True
        running = svc.list_running(SESSION)
        assert len(running) == 1
        assert running[0].strategy_type == "AggressiveStoploss"


class TestAutoStopLimit:
    @pytest.mark.parametrize('direction,mode,expected', [
        ('BUY', 'bar', 90), ('SELL', 'bar', 110),
        ('BUY', 'deviation', 98), ('SELL', 'deviation', 102),
    ])
    def test_reflects_closed_bar_target_and_fires_once(self, direction, mode, expected):
        session = _session()
        strategy = svc.start_strategy(session, 'AutoStop', None, {
            'direction': direction, 'quantity': 1, 'autostop_order_type': 'LIMIT',
            'autostop_trigger_type': mode, 'autostop_deviation_pct': 2,
        })
        svc.on_tick(session, _tick(T0, h=110, l=90, c=100), None)
        assert not order_service.get_open_orders(SESSION)
        svc.on_tick(session, _tick(T1, h=150, l=70, c=130), None)
        svc.on_tick(session, _tick(T2), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1
        assert orders[0].order_type == OrderType.LIMIT
        assert orders[0].limit_price == pytest.approx(expected)
        assert orders[0].side == TradeSide(direction)
        assert orders[0].is_autostop
        assert strategy.status == StrategyStatus.COMPLETED

    @pytest.mark.parametrize('high', [100, 200, 210, float('nan'), float('inf')])
    def test_zero_gap_and_invalid_reflection(self, high):
        session = _session()
        strategy = svc.start_strategy(session, 'AutoStop', None, {'quantity': 1, 'autostop_order_type': 'LIMIT'})
        svc._on_bar_close_autostop(strategy, session, {'high': high, 'low': 90, 'close': 100}, None, T1)
        orders = order_service.get_open_orders(SESSION)
        if high == 100:
            assert orders[0].limit_price == 100
        else:
            assert not orders
            assert strategy.status == StrategyStatus.RUNNING

    def test_stoploss_must_be_valid_at_reflected_entry(self):
        session = _session()
        strategy = svc.start_strategy(session, 'AutoStop', None, {
            'quantity': 1, 'autostop_order_type': 'LIMIT', 'entry_sl_price': 95,
        })
        svc._on_bar_close_autostop(strategy, session, {'high': 110, 'low': 90, 'close': 100}, None, T1)
        assert not order_service.get_open_orders(SESSION)
        assert strategy.status == StrategyStatus.RUNNING

    @pytest.mark.parametrize('sizing', ['funds_ratio_pct', 'risk_ratio_pct'])
    def test_sizing_uses_reflected_entry(self, sizing):
        session = _session()
        session.session_type = 'sim'
        strategy = svc.start_strategy(session, 'AutoStop', None, {
            sizing: 0.01, 'autostop_order_type': 'LIMIT', 'entry_sl_price': 80,
        })
        function = 'compute_risk_ratio_quantity' if sizing == 'risk_ratio_pct' else 'compute_funds_ratio_quantity'
        with patch('app.services.order_service.' + function, return_value=5) as compute, \
             patch('app.services.strategy_service._wallet_balance_for_quantity', return_value=10000):
            svc._on_bar_close_autostop(strategy, session, {'high': 110, 'low': 90, 'close': 100}, None, T1)
        assert compute.call_args.args[1] == 90
        order = order_service.get_open_orders(SESSION)[0]
        assert order.quantity == 5
        assert order.entry_sl_price == 80
        assert order.group_id

    def test_guardrail_and_cancel_prevent_limit_entry(self):
        session = _session()
        strategy = svc.start_strategy(session, 'AutoStop', None, {'quantity': 1, 'autostop_order_type': 'LIMIT'})
        with patch('app.services.guardrail_service.check_guardrails', return_value=(True, 'blocked')):
            svc._on_bar_close_autostop(strategy, session, {'high': 110, 'low': 90, 'close': 100}, None, T1)
        assert not order_service.get_open_orders(SESSION)
        svc.cancel_all(SESSION)
        svc.on_tick(session, _tick(T0), None)
        svc.on_tick(session, _tick(T1), None)
        assert not order_service.get_open_orders(SESSION)

    @pytest.mark.parametrize('mode', ['TARGET', 'LIMIT'])
    def test_web_start_persists_mode(self, mode):
        from app.models.schemas import StartStrategyRequest
        from app.routers.strategies import start_strategy
        request = StartStrategyRequest(session_id=SESSION, strategy_type='AutoStop', quantity=1, autostop_order_type=mode)
        with patch('app.routers.strategies.sim_svc.get_session', return_value=_session()):
            start_strategy(request, user_id=USER_ID)
        assert svc.list_running(SESSION)[0].metadata['autostop_order_type'] == mode

    def test_request_defaults_and_rejects_unknown_mode(self):
        from app.models.schemas import StartStrategyRequest
        from pydantic import ValidationError
        assert StartStrategyRequest(session_id=SESSION, strategy_type='AutoStop').autostop_order_type == 'TARGET'
        with pytest.raises(ValidationError):
            StartStrategyRequest(session_id=SESSION, strategy_type='AutoStop', autostop_order_type='MARKET')


# ── AutoStop: one waiting AutoStop per contract, direction and entry type ───

class TestAutoStopReplacement:
    # Slot = contract + direction + entry type (AS = TARGET, ASL = LIMIT).
    def _start(self, session=None, *, mode='TARGET', right=None, strike=None, expiry=None, direction='BUY', quantity=1):
        from app.models.schemas import StartStrategyRequest
        from app.routers.strategies import start_strategy
        session = session or _session()
        kwargs = dict(session_id=SESSION, strategy_type='AutoStop', quantity=quantity, autostop_order_type=mode, direction=direction)
        if right:
            kwargs.update(right=right, strike=strike, expiry=expiry)
        with patch('app.routers.strategies.sim_svc.get_session', return_value=session):
            return start_strategy(StartStrategyRequest(**kwargs), user_id=USER_ID)

    def _opts(self):
        session = _session()
        session.instrument_type = 'options'
        session.session_type = 'sim'
        session.strike_ce = 24000
        session.strike_pe = 24000
        session.expiry = '2026-11-24'
        return session

    def test_second_equity_autostop_replaces_the_first(self):
        first = self._start()
        second = self._start(quantity=2)
        assert second.replaced_strategy_ids == [first.strategy_id]
        running = svc.list_running(SESSION)
        assert [s.strategy_id for s in running] == [second.strategy_id]
        assert running[0].metadata['quantity'] == 2
        assert first.replaced_strategy_ids == []

    def test_only_one_entry_order_is_placed_after_two_starts(self):
        session = _session()
        self._start(session)
        self._start(session)
        svc.on_tick(session, _tick(T0, h=120.0, c=108.0), None)
        svc.on_tick(session, _tick(T1), None)
        orders = [o for o in order_service.get_open_orders(SESSION) if o.order_type == OrderType.TARGET]
        assert len(orders) == 1

    def test_same_contract_replaces_and_other_strike_right_expiry_do_not(self):
        session = self._opts()
        base = self._start(session, right='CE', strike=24000, expiry='2026-11-24')
        other_strike = self._start(session, right='CE', strike=24100, expiry='2026-11-24')
        other_right = self._start(session, right='PE', strike=24000, expiry='2026-11-24')
        other_expiry = self._start(session, right='CE', strike=24000, expiry='2026-12-01')
        assert other_strike.replaced_strategy_ids == [] and other_right.replaced_strategy_ids == [] and other_expiry.replaced_strategy_ids == []
        assert len(svc.list_running(SESSION)) == 4
        again = self._start(session, right='CE', strike=24000, expiry='2026-11-24')
        assert again.replaced_strategy_ids == [base.strategy_id]
        assert len(svc.list_running(SESSION)) == 4

    def test_numeric_strike_forms_match(self):
        session = self._opts()
        first = self._start(session, right='CE', strike=24000, expiry='2026-11-24')
        second = self._start(session, right='CE', strike=24000.0, expiry='2026-11-24')
        assert second.replaced_strategy_ids == [first.strategy_id]

    def test_auto_stop_and_auto_stop_limit_coexist_on_the_same_contract(self):
        session = self._opts()
        stop = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='TARGET')
        limit = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='LIMIT')
        assert stop.replaced_strategy_ids == [] and limit.replaced_strategy_ids == []
        assert {s.strategy_id for s in svc.list_running(SESSION)} == {stop.strategy_id, limit.strategy_id}

    def test_each_entry_type_replaces_only_its_own_kind(self):
        session = self._opts()
        stop = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='TARGET')
        limit = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='LIMIT')
        stop2 = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='TARGET', quantity=2)
        limit2 = self._start(session, right='PE', strike=24000, expiry='2026-11-24', mode='LIMIT', quantity=3)
        assert stop2.replaced_strategy_ids == [stop.strategy_id]
        assert limit2.replaced_strategy_ids == [limit.strategy_id]
        assert {s.strategy_id for s in svc.list_running(SESSION)} == {stop2.strategy_id, limit2.strategy_id}

    def test_equity_buy_and_sell_autostops_coexist(self):
        buy = self._start(direction='BUY')
        sell = self._start(direction='SELL')
        assert sell.replaced_strategy_ids == []
        assert {s.strategy_id for s in svc.list_running(SESSION)} == {buy.strategy_id, sell.strategy_id}

    def test_a_fired_autostop_is_not_touched_and_the_new_one_still_starts(self):
        session = _session()
        first = self._start(session)
        svc.on_tick(session, _tick(T0, h=120.0, c=108.0), None)
        svc.on_tick(session, _tick(T1), None)
        assert first.strategy_id not in [s.strategy_id for s in svc.list_running(SESSION)]
        assert [o for o in order_service.get_open_orders(SESSION) if o.order_type == OrderType.TARGET]
        second = self._start(session)
        assert second.replaced_strategy_ids == []
        assert [s.strategy_id for s in svc.list_running(SESSION)] == [second.strategy_id]

    def test_other_strategy_types_are_never_replaced(self):
        session = _session()
        a = svc.start_strategy(session, 'BreakEven', None, {'direction': 'BUY'})
        b = svc.start_strategy(session, 'BreakEven', None, {'direction': 'BUY'})
        assert svc.cancel_replaced_autostops(SESSION, b) == []
        assert len(svc.list_running(SESSION)) == 2 and a.status == StrategyStatus.RUNNING
        auto = self._start(session)
        assert auto.replaced_strategy_ids == []
        assert len(svc.list_running(SESSION)) == 3

    def test_another_session_is_unaffected(self):
        other = MockSession(session_id='other-session')
        try:
            svc.start_strategy(other, 'AutoStop', None, {'direction': 'BUY', 'quantity': 1})
            mine = self._start()
            assert mine.replaced_strategy_ids == []
            assert len(svc.list_running('other-session')) == 1
        finally:
            svc._registry.pop('other-session', None)


# ── RiskFreeTarget (Phase 28 Sprint 18) ───────────────────────────────────────

class TestRiskFreeTarget:
    def _position(self, side, qty=75, price=100.0):
        from app.services.trading import record_trade
        record_trade(session_id=SESSION, side=TradeSide.BUY if side == "LONG" else TradeSide.SELL, price=price,
                     timestamp=T0, quantity=qty, symbol=SYMBOL, user_id=USER_ID)

    def _stop(self, side, trigger, qty=75):
        return order_service.place_order(
            session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL if side == "LONG" else TradeSide.BUY,
            order_type=OrderType.STOPLOSS, quantity=qty, created_at=T0, trading_date=DATE,
            trigger_price=trigger, is_stoploss=True, user_id=USER_ID)

    def _start(self, target, ticks=4):
        return svc.start_strategy(_session(), "RiskFreeTarget", None, {"risk_free_target_price": target, "risk_free_buffer_ticks": ticks, "triggered": False})

    @pytest.mark.parametrize("side", ["LONG", "SHORT"])
    @pytest.mark.parametrize("avg,qty,brokerage", [(100.0, 75, 20.0), (23.5, 150, 20.0), (310.0, 25, 0.0), (8.0, 300, 20.0)])
    def test_a_trade_closed_at_the_stop_never_loses_money(self, side, avg, qty, brokerage):
        from app.services.trading import compute_commission
        position = Position(symbol=SYMBOL, side=side, quantity=qty, avg_entry_price=avg)
        stop = svc.risk_free_stop_price(position, brokerage, 4)
        long = side == "LONG"
        entry = compute_commission(TradeSide.BUY if long else TradeSide.SELL, avg, qty, brokerage)
        exit_ = compute_commission(TradeSide.SELL if long else TradeSide.BUY, stop, qty, brokerage)
        gross = (stop - avg) * qty if long else (avg - stop) * qty
        assert gross - entry - exit_ >= 0
        assert round(stop / 0.05, 6) == round(stop / 0.05), "a multiple of the 0.05 tick"
        assert (stop > avg) if long else (stop < avg)

    def test_the_buffer_is_in_ticks_and_the_entry_commission_is_used_when_known(self):
        base = Position(symbol=SYMBOL, side="LONG", quantity=100, avg_entry_price=100.0, entry_commission=40.0)
        four = svc.risk_free_stop_price(base, 0.0, 4)
        six = svc.risk_free_stop_price(base, 0.0, 6)
        assert six - four == pytest.approx(0.10)
        richer = svc.risk_free_stop_price(base.model_copy(update={"entry_commission": 140.0}), 0.0, 4)
        assert richer - four == pytest.approx(1.0, abs=0.06)  # 100 more of entry charges over 100 shares
        with pytest.raises(ValueError):
            svc.risk_free_stop_price(Position(symbol=SYMBOL, side="FLAT", quantity=0, avg_entry_price=0.0), 0.0)

    def test_long_places_a_stoploss_at_the_target_when_none_exists(self):
        session = _session()
        self._position("LONG")
        strategy = self._start(120.0)
        position = svc._strategy_position(strategy, session, None)
        stop = svc.risk_free_stop_price(position, 0.0, 4)
        svc.on_tick(session, _tick(T0, c=119.9), None)
        assert order_service.get_open_orders(SESSION) == [] and strategy.status == StrategyStatus.RUNNING
        svc.on_tick(session, _tick(T0 + 1, c=120.0), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1 and orders[0].order_type == OrderType.STOPLOSS and orders[0].side == TradeSide.SELL
        assert orders[0].trigger_price == pytest.approx(stop) and orders[0].quantity == 75
        assert stop > 100.2 and strategy.status == StrategyStatus.COMPLETED and strategy.metadata["risk_free_stop_price"] == pytest.approx(stop)

    def test_short_places_a_buy_stop_below_the_entry(self):
        session = _session()
        self._position("SHORT")
        strategy = self._start(80.0)
        stop = svc.risk_free_stop_price(svc._strategy_position(strategy, session, None), 0.0, 4)
        svc.on_tick(session, _tick(T0, c=80.1), None)
        assert order_service.get_open_orders(SESSION) == []
        svc.on_tick(session, _tick(T0 + 1, c=80.0), None)
        orders = order_service.get_open_orders(SESSION)
        assert len(orders) == 1 and orders[0].side == TradeSide.BUY and orders[0].trigger_price == pytest.approx(stop)
        assert stop < 99.8 and strategy.status == StrategyStatus.COMPLETED

    def test_an_existing_lower_stoploss_is_moved_up_and_a_higher_one_is_left_alone(self):
        session = _session()
        self._position("LONG")
        low = self._stop("LONG", 90.0)
        strategy = self._start(120.0)
        stop = svc.risk_free_stop_price(svc._strategy_position(strategy, session, None), 0.0, 4)
        svc.on_tick(session, _tick(T0, c=121.0), None)
        assert [o.trigger_price for o in order_service.get_open_orders(SESSION)] == [pytest.approx(stop)]
        assert low.trigger_price == pytest.approx(stop)

        order_service.clear_session(SESSION)
        svc._registry.pop(SESSION, None)
        high = self._stop("LONG", 110.0)
        other = self._start(120.0)
        svc.on_tick(session, _tick(T0 + 2, c=121.0), None)
        assert high.trigger_price == pytest.approx(110.0), "never loosened"
        assert other.status == StrategyStatus.COMPLETED and len(order_service.get_open_orders(SESSION)) == 1

    def test_a_limit_target_order_is_left_alone(self):
        session = _session()
        self._position("LONG")
        limit = order_service.place_order(session_id=SESSION, symbol=SYMBOL, side=TradeSide.SELL, order_type=OrderType.LIMIT,
            quantity=75, created_at=T0, trading_date=DATE, limit_price=130.0, user_id=USER_ID)
        strategy = self._start(120.0)
        svc.on_tick(session, _tick(T0, c=121.0), None)
        orders = {o.order_id: o for o in order_service.get_open_orders(SESSION)}
        assert orders[limit.order_id].limit_price == pytest.approx(130.0) and orders[limit.order_id].order_type == OrderType.LIMIT
        assert len(orders) == 2 and strategy.status == StrategyStatus.COMPLETED

    def test_it_waits_when_the_stop_would_not_be_beyond_the_last_price(self):
        session = _session()
        self._position("LONG")
        strategy = self._start(100.05)  # reached, but breakeven + charges + buffer is above the last price
        svc.on_tick(session, _tick(T0, c=100.05), None)
        assert order_service.get_open_orders(SESSION) == [] and strategy.status == StrategyStatus.RUNNING
        assert not strategy.metadata.get("triggered")

    def test_a_closed_position_completes_it_and_a_price_edit_rearms_the_target(self):
        session = _session()
        strategy = self._start(120.0)
        svc.on_tick(session, _tick(T0, c=121.0), None)  # no position
        assert strategy.status == StrategyStatus.COMPLETED
        self._position("LONG")
        again = self._start(120.0)
        assert svc.update_strategy_price(SESSION, again.strategy_id, 125.0)
        assert again.metadata["risk_free_target_price"] == 125.0 and again.metadata["triggered"] is False
        svc.on_tick(session, _tick(T0 + 1, c=121.0), None)
        assert order_service.get_open_orders(SESSION) == [], "moved target not reached yet"

    def test_the_line_price_is_the_target(self):
        from app.services.strategy_presentation import strategy_line_price
        assert strategy_line_price(self._start(120.0)) == 120.0

    def test_start_route_refuses_a_target_that_does_not_beat_the_risk_free_stop(self):
        from fastapi import HTTPException
        from app.models.schemas import StartStrategyRequest
        from app.routers import strategies as route
        self._position("LONG")
        session = _session()
        with patch.object(route, "_session_or_404", return_value=session), patch("app.services.guardrail_service.enforce_order_timing"):
            with pytest.raises(HTTPException) as refused:
                route.start_strategy(StartStrategyRequest(session_id=SESSION, strategy_type="RiskFreeTarget", risk_free_target_price=100.1), user_id=USER_ID)
            assert refused.value.status_code == 400 and "above the risk-free stop" in refused.value.detail
            with pytest.raises(HTTPException):
                route.start_strategy(StartStrategyRequest(session_id=SESSION, strategy_type="RiskFreeTarget"), user_id=USER_ID)
            response = route.start_strategy(StartStrategyRequest(session_id=SESSION, strategy_type="RiskFreeTarget", risk_free_target_price=120.0), user_id=USER_ID)
        assert response.strategy_type == "RiskFreeTarget" and response.price == 120.0
        running = svc.list_running(SESSION)
        assert len(running) == 1 and running[0].metadata["risk_free_buffer_ticks"] == 4
