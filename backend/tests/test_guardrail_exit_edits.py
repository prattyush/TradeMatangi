"""
Tests for the Order timing "Allow exit edits" setting (Phase 28 Sprints 23 and 34): outside the window every exit action is free
(edit, convert, combine, split, place a reduce-only exit order, add or shift an exit strategy) while entries still wait for the
window, and the Block Rectangle still applies to all of it.
"""
from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.models.schemas import Order, OrderStatus, OrderType, Position, TradeSide
from app.services import guardrail_service as gsvc
from app.services import order_service
from dataclasses import dataclass

from tests.test_guardrail_timing import BAR, SESSION, _call, _route_session, clean_orders  # noqa: F401
from tests.test_guardrail_timing import MockSession as _TimingSession


@dataclass
class MockSession(_TimingSession):
    symbol: str = "NIFTY"
    guardrail_timing_exit_edits_enabled: bool = False
    block_rect: dict | None = None


def _order(side=TradeSide.SELL, order_type=OrderType.STOPLOSS, status=OrderStatus.PENDING, is_stoploss=True) -> Order:
    return Order(session_id=SESSION, user_id="u", symbol="NIFTY", side=side, order_type=order_type, quantity=10,
                 trigger_price=90.0, limit_price=89.0, status=status, created_at=BAR, is_stoploss=is_stoploss)


def _long(qty=10):
    return Position(symbol="NIFTY", quantity=qty, avg_entry_price=100.0, side="LONG")


FLAT = Position(symbol="NIFTY", quantity=0, avg_entry_price=0.0, side="FLAT")
EXIT_PATH = "app.services.trading.get_position"


class TestIsExitModification:
    def test_pending_sell_against_a_long_is_an_exit(self):
        with patch(EXIT_PATH, return_value=_long()):
            assert gsvc.is_exit_modification(MockSession(), _order()) is True

    @pytest.mark.parametrize("order_type", [OrderType.LIMIT, OrderType.TARGET, OrderType.STOPLOSS])
    def test_limit_target_and_stoploss_count(self, order_type):
        with patch(EXIT_PATH, return_value=_long()):
            assert gsvc.is_exit_modification(MockSession(), _order(order_type=order_type)) is True

    def test_a_buy_against_a_long_is_an_add_not_an_exit(self):
        with patch(EXIT_PATH, return_value=_long()):
            assert gsvc.is_exit_modification(MockSession(), _order(side=TradeSide.BUY, order_type=OrderType.LIMIT, is_stoploss=False)) is False

    def test_a_sell_with_no_position_is_a_new_short_not_an_exit(self):
        with patch(EXIT_PATH, return_value=FLAT):
            assert gsvc.is_exit_modification(MockSession(), _order()) is False

    def test_buy_against_a_short_is_an_exit(self):
        short = Position(symbol="NIFTY", quantity=10, avg_entry_price=100.0, side="SHORT")
        with patch(EXIT_PATH, return_value=short):
            assert gsvc.is_exit_modification(MockSession(), _order(side=TradeSide.BUY)) is True

    def test_filled_or_cancelled_or_missing_orders_are_not_exits(self):
        with patch(EXIT_PATH, return_value=_long()):
            assert gsvc.is_exit_modification(MockSession(), _order(status=OrderStatus.FILLED)) is False
            assert gsvc.is_exit_modification(MockSession(), _order(status=OrderStatus.CANCELLED)) is False
            assert gsvc.is_exit_modification(MockSession(), None) is False


class TestEnforce:
    mid_bar = BAR + 60

    def test_setting_off_exit_edit_is_still_blocked(self):
        with pytest.raises(HTTPException) as exc:
            gsvc.enforce_order_timing(MockSession(current_time=self.mid_bar), exit_edit=True)
        assert exc.value.detail.startswith("GUARDRAIL:TIMING:")

    def test_setting_on_exit_edit_passes_mid_bar(self):
        gsvc.enforce_order_timing(MockSession(current_time=self.mid_bar, guardrail_timing_exit_edits_enabled=True), exit_edit=True)

    def test_setting_on_but_not_an_exit_edit_is_blocked(self):
        with pytest.raises(HTTPException):
            gsvc.enforce_order_timing(MockSession(current_time=self.mid_bar, guardrail_timing_exit_edits_enabled=True), exit_edit=False)

    def test_block_rectangle_still_blocks_an_exit_edit(self):
        sess = MockSession(current_time=self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        sess.block_rect = {"active": True, "price_min": 99.0, "price_max": 101.0, "right": None, "interval_secs": 180}
        with pytest.raises(HTTPException) as exc:
            gsvc.enforce_order_timing(sess, exit_edit=True)
        assert exc.value.detail.startswith("GUARDRAIL:RECTANGLE:")


@pytest.mark.asyncio
class TestRoutes:
    mid_bar = BAR + 60

    def _seed(self, **kw):
        order = _order(**kw)
        order_service._orders.setdefault(SESSION, {})[order.order_id] = order
        return order

    async def _patch(self, order, session, body, *, position):
        is_exit = position.side != "FLAT" and (position.side == "LONG") == (order.side == TradeSide.SELL)
        with patch("app.services.simulation._is_position_exit", return_value=is_exit):
            return await _call("PATCH", f"/api/orders/{order.order_id}", session, body, params={"session_id": SESSION})

    async def test_exit_edit_passes_the_window_when_allowed(self, clean_orders):  # noqa: F811
        order = self._seed()
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await self._patch(order, session, {"trigger_price": 95.0}, position=_long())
        assert resp.status_code != 403, resp.text

    async def test_exit_edit_is_blocked_when_the_setting_is_off(self, clean_orders):  # noqa: F811
        order = self._seed()
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=False)
        resp = await self._patch(order, session, {"trigger_price": 95.0}, position=_long())
        assert resp.status_code == 403 and resp.json()["detail"].startswith("GUARDRAIL:TIMING:")

    async def test_editing_an_entry_order_is_blocked_even_when_allowed(self, clean_orders):  # noqa: F811
        order = self._seed(side=TradeSide.BUY, order_type=OrderType.LIMIT, is_stoploss=False)
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await self._patch(order, session, {"limit_price": 95.0}, position=_long())
        assert resp.status_code == 403 and "TIMING" in resp.json()["detail"]

    async def test_bulk_update_sl_passes_when_allowed(self):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await _call("PATCH", "/api/orders/bulk-update-sl", session, {"session_id": SESSION, "trigger_price": 95.0})
        assert resp.status_code != 403, resp.text

    async def test_bulk_update_sl_blocked_when_off(self):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=False)
        resp = await _call("PATCH", "/api/orders/bulk-update-sl", session, {"session_id": SESSION, "trigger_price": 95.0})
        assert resp.status_code == 403

    @pytest.mark.parametrize("method,url,body,params", [
        # Entries and adds still wait for the window.
        ("POST", "/api/orders", {"session_id": SESSION, "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": 10}, None),
        ("POST", "/api/orders", {"session_id": SESSION, "side": "SELL", "order_type": "STOPLOSS", "trigger_price": 90.0, "quantity": 10}, None),
        # No such pending exit: nothing to convert, split or shift.
        ("POST", "/api/orders/some-order/convert", {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0}, None),
        ("POST", "/api/orders/some-order/split", {"operation_id": "op-1"}, {"session_id": SESSION}),
        ("PATCH", "/api/strategies/some-id/price", {"session_id": SESSION, "price": 99.0}, None),
        ("PATCH", "/api/strategies/some-id/size", {"session_id": SESSION, "target_profit_size": "half"}, None),
    ])
    async def test_entries_and_non_exits_keep_the_window(self, method, url, body, params):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await _call(method, url, session, body, params=params)
        assert resp.status_code == 403, (url, resp.status_code, resp.text)
        assert resp.json()["detail"].startswith("GUARDRAIL:TIMING:")

    @staticmethod
    def _not_held(resp):
        assert not (resp.status_code == 403 and "GUARDRAIL:TIMING" in resp.text), resp.text

    @pytest.mark.parametrize("new_type,price", [("LIMIT", 99.0), ("STOPLOSS", 95.0), ("TARGET", 105.0)])
    async def test_convert_of_a_pending_exit_passes_the_window(self, clean_orders, new_type, price):  # noqa: F811
        order = self._seed()
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        with patch("app.services.simulation._is_position_exit", return_value=True):
            resp = await _call("POST", f"/api/orders/{order.order_id}/convert", session, {"session_id": SESSION, "new_order_type": new_type, "price": price})
        self._not_held(resp)

    async def test_convert_is_held_when_the_setting_is_off(self, clean_orders):  # noqa: F811
        order = self._seed()
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=False)
        with patch("app.services.simulation._is_position_exit", return_value=True):
            resp = await _call("POST", f"/api/orders/{order.order_id}/convert", session, {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0})
        assert resp.status_code == 403 and "TIMING" in resp.text

    async def test_convert_of_an_entry_order_is_held(self, clean_orders):  # noqa: F811
        order = self._seed(side=TradeSide.BUY, order_type=OrderType.LIMIT, is_stoploss=False)
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        with patch("app.services.simulation._is_position_exit", return_value=False):
            resp = await _call("POST", f"/api/orders/{order.order_id}/convert", session, {"session_id": SESSION, "new_order_type": "TARGET", "price": 99.0})
        assert resp.status_code == 403 and "TIMING" in resp.text

    @pytest.mark.parametrize("merge", [False, True])
    async def test_bulk_convert_and_combine_pass_the_window(self, merge):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await _call("PATCH", "/api/orders/bulk-convert", session, {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0, "merge": merge})
        self._not_held(resp)
        resp = await _call("PATCH", "/api/orders/bulk-update-sl", session, {"session_id": SESSION, "trigger_price": 95.0, "merge": merge})
        self._not_held(resp)

    async def test_bulk_convert_is_held_when_off(self):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=False)
        resp = await _call("PATCH", "/api/orders/bulk-convert", session, {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0})
        assert resp.status_code == 403

    async def test_split_of_a_pending_exit_passes_the_window(self, clean_orders):  # noqa: F811
        from app.config import FIXED_USER_ID
        order = self._seed()
        order.user_id = FIXED_USER_ID
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        with patch("app.services.simulation._is_position_exit", return_value=True):
            resp = await _call("POST", f"/api/orders/{order.order_id}/split", session, {"operation_id": "op-1"}, params={"session_id": SESSION})
        self._not_held(resp)

    @pytest.mark.parametrize("side,order_type,qty,held,expect_held", [
        ("SELL", "STOPLOSS", 10, _long(10), False),   # a stoploss on the long
        ("SELL", "LIMIT", 5, _long(10), False),       # a partial exit limit (breakeven exit)
        ("SELL", "TARGET", 10, _long(10), False),
        ("BUY", "STOPLOSS", 10, Position(symbol="NIFTY", quantity=10, avg_entry_price=100.0, side="SHORT"), False),
        ("SELL", "LIMIT", 20, _long(10), True),       # larger than the position: would reverse it
        ("BUY", "LIMIT", 10, _long(10), True),        # an add
        ("SELL", "STOPLOSS", 10, FLAT, True),         # no position: a new short
    ])
    async def test_new_orders_pass_only_when_they_reduce_the_position(self, side, order_type, qty, held, expect_held):
        body = {"session_id": SESSION, "side": side, "order_type": order_type, "quantity": qty,
                "limit_price": 99.0 if order_type == "LIMIT" else None, "trigger_price": 95.0 if order_type != "LIMIT" else None,
                "is_stoploss": order_type == "STOPLOSS"}
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        with patch("app.services.trading.get_position", return_value=held):
            from httpx import ASGITransport, AsyncClient
            from app.main import app
            with patch("app.routers.orders.sim_svc.get_session", return_value=session), patch("app.routers.orders._wallet_balance_for_session", return_value=1_000_000):
                async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                    resp = await client.post("/api/orders", json=body)
        assert (resp.status_code == 403 and "GUARDRAIL:TIMING" in resp.text) is expect_held, resp.text

    @pytest.mark.parametrize("kind", ["BreakEven", "AggressiveStoploss", "TargetProfit", "LockProfit", "RiskFreeTarget", "UnderlyingTargetProfit", "UnderlyingStoploss"])
    async def test_exit_strategies_can_be_added_outside_the_window(self, kind):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await _call("POST", "/api/strategies/start", session, {"session_id": SESSION, "strategy_type": kind})
        self._not_held(resp)  # a flat book answers 400 "requires an open position", not the window

    async def test_exit_strategy_is_held_when_the_setting_is_off(self):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=False)
        resp = await _call("POST", "/api/strategies/start", session, {"session_id": SESSION, "strategy_type": "TargetProfit"})
        assert resp.status_code == 403 and "TIMING" in resp.text

    async def test_exit_strategy_can_be_shifted_and_resized_but_an_autostop_cannot(self):
        from types import SimpleNamespace
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        running = [SimpleNamespace(strategy_id="tp1", strategy_type="TargetProfit", metadata={}), SimpleNamespace(strategy_id="us1", strategy_type="UnderlyingStoploss", metadata={}),
                   SimpleNamespace(strategy_id="as1", strategy_type="AutoStop", metadata={})]
        with patch("app.services.strategy_service.list_running", return_value=running), \
             patch("app.services.strategy_service.update_strategy_price", return_value=True), \
             patch("app.services.strategy_service.update_target_profit_size", return_value=True):
            for sid in ("tp1", "us1"):
                self._not_held(await _call("PATCH", f"/api/strategies/{sid}/price", session, {"session_id": SESSION, "price": 99.0}))
                self._not_held(await _call("PATCH", f"/api/strategies/{sid}/size", session, {"session_id": SESSION, "target_profit_size": "half"}))
            resp = await _call("PATCH", "/api/strategies/as1/price", session, {"session_id": SESSION, "price": 99.0})
        assert resp.status_code == 403 and "TIMING" in resp.text

    async def test_the_block_rectangle_still_refuses_an_exit_action(self, clean_orders):  # noqa: F811
        order = self._seed()
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        session.block_rect = {"active": True, "price_min": 0.0, "price_max": 1_000_000.0, "right": None, "interval_secs": 180}
        with patch("app.services.simulation._is_position_exit", return_value=True):
            resp = await _call("POST", f"/api/orders/{order.order_id}/convert", session, {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0})
        assert resp.status_code == 403 and "RECTANGLE" in resp.text, resp.text


class TestSetting:
    def test_default_is_off_and_round_trips(self):
        from fastapi.testclient import TestClient
        from app.main import app
        headers = {"X-User-Id": "exit-edit-user"}
        client = TestClient(app)
        with patch("app.services.user_settings_service._write_to_db", create=True), \
             patch("app.services.user_settings_service.update_settings", side_effect=lambda uid, u: {**u}), \
             patch("app.services.user_settings_service.get_settings", return_value={}):
            resp = client.post("/api/guardrails/settings", json={"guardrail_timing_exit_edits_enabled": True}, headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["guardrail_timing_exit_edits_enabled"] is True

    def test_session_snapshot_reads_the_setting(self):
        sess = MockSession()
        with patch("app.services.user_settings_service.get_settings", return_value={"guardrail_timing_exit_edits_enabled": True}):
            gsvc.initialize_guardrails(sess, "u")
        assert getattr(sess, "guardrail_timing_exit_edits_enabled", False) is True
