"""
Tests for the Order timing "Allow exit edits" setting (Phase 28 Sprint 23): outside the window, the price or quantity of a
PENDING exit order (a LIMIT, TARGET or STOPLOSS that closes the held position) may still be edited, but no new position can be
taken and the Block Rectangle still applies. Convert, split, place and the strategy routes keep the window.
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
        ("POST", "/api/orders", {"session_id": SESSION, "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": 10}, None),
        ("POST", "/api/orders/some-order/convert", {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0}, None),
        ("POST", "/api/orders/some-order/split", {"operation_id": "op-1"}, {"session_id": SESSION}),
        ("PATCH", "/api/orders/bulk-convert", {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0}, None),
        ("POST", "/api/strategies/start", {"session_id": SESSION, "strategy_type": "BreakEven"}, None),
        ("PATCH", "/api/strategies/some-id/price", {"session_id": SESSION, "price": 99.0}, None),
        ("PATCH", "/api/strategies/some-id/size", {"session_id": SESSION, "target_profit_size": "half"}, None),
    ])
    async def test_everything_else_keeps_the_window(self, method, url, body, params):
        session = _route_session(self.mid_bar, guardrail_timing_exit_edits_enabled=True)
        resp = await _call(method, url, session, body, params=params)
        assert resp.status_code == 403, (url, resp.status_code, resp.text)
        assert resp.json()["detail"].startswith("GUARDRAIL:TIMING:")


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
