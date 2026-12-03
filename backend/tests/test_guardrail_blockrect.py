"""Block Rectangle (Phase 28 Sprint 3): orders are refused until a bar on the drawn chart CLOSES outside the box."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.services import guardrail_service as gsvc

HEADERS = {"X-User-Id": "00000000-0000-0000-0000-000000000001"}
BAR = 1_746_518_040          # aligned to 3 and 5 min
SID = "rect-1"


class Q:
    def __init__(self):
        self.items = []

    def put_nowait(self, item):
        self.items.append(json.loads(item))


@dataclass
class S:
    session_id: str = SID
    user_id: str = "00000000-0000-0000-0000-000000000001"
    session_type: str = "sim"
    current_time: int = BAR + 30
    strategy_interval_secs: int = 180
    guardrail_timing_enabled: bool = False
    guardrail_ban_active: bool = False
    last_price: float = 100.0
    last_price_ce: float = 100.0
    last_price_pe: float = 90.0
    block_rect: dict | None = None
    _blockrect_tracker: dict = field(default_factory=dict)
    queue: Q = field(default_factory=Q)


def draw(s: S, **kw):
    args = dict(right=None, strike=None, expiry=None, price_min=95.0, price_max=105.0, interval_secs=180, current_price=100.0)
    args.update(kw)
    return gsvc.set_block_rect(s, **args)


def tick(t, close, right=None, strike=None):
    return {"time": t, "open": close, "high": close, "low": close, "close": close, "strike": strike}


def feed(s: S, points, right=None, strike=None):
    for t, c in points:
        gsvc.on_block_rect_tick(s, tick(t, c, strike=strike), right)


@pytest.fixture(autouse=True)
def no_db():
    with patch("app.services.simulation._upsert_session_to_db") as upsert:
        yield upsert


class TestDraw:
    def test_draw_blocks_orders(self):
        s = S()
        draw(s)
        blocked, reason = gsvc.check_block_rect(s)
        assert blocked and reason.startswith("RECTANGLE:") and "105.00" in reason and "95.00" in reason

    def test_price_must_be_inside_when_drawn(self):
        with pytest.raises(ValueError, match="inside the box"):
            draw(S(), current_price=110.0)

    def test_price_unknown_is_accepted(self):
        draw(S(), current_price=None)
        draw(S(), current_price=0.0)

    @pytest.mark.parametrize("kw", [dict(price_min=105.0, price_max=95.0), dict(price_min=0, price_max=5), dict(interval_secs=90), dict(right="XX")])
    def test_bad_boxes_are_refused(self, kw):
        with pytest.raises(ValueError):
            draw(S(), **kw)

    def test_new_box_replaces_the_old_and_clear_removes_it(self):
        s = S()
        draw(s)
        draw(s, price_min=98.0, price_max=102.0)
        assert s.block_rect["price_min"] == 98.0
        gsvc.clear_block_rect(s)
        assert gsvc.check_block_rect(s) == (False, "")

    def test_no_box_never_blocks_and_magic_mock_is_safe(self):
        assert gsvc.check_block_rect(S()) == (False, "")
        assert gsvc.check_block_rect(MagicMock()) == (False, "")

    def test_aihelper_is_exempt(self):
        from app.order_source import current_order_source
        s = S()
        draw(s)
        token = current_order_source.set("aihelper")
        try:
            assert gsvc.check_block_rect(s) == (False, "")
        finally:
            current_order_source.reset(token)


class TestBarClose:
    def test_high_outside_but_close_inside_stays_blocked(self):
        s = S()
        draw(s)
        # first bar: price spikes to 110 but closes at 101; next bar starts
        feed(s, [(BAR + 30, 100), (BAR + 60, 110), (BAR + 170, 101), (BAR + 180, 102)])
        assert s.block_rect["active"] is True
        assert gsvc.check_block_rect(s)[0] is True

    def test_close_above_lifts_at_the_bar_end(self):
        s = S()
        draw(s)
        feed(s, [(BAR + 30, 100), (BAR + 100, 104), (BAR + 170, 106)])
        assert s.block_rect["active"] is True            # the bar is still running
        feed(s, [(BAR + 180, 106)])                       # the next bar starts: the first has closed at 106
        assert s.block_rect["active"] is False and gsvc.check_block_rect(s) == (False, "")
        assert s.queue.items[-1]["type"] == "block_rect_lifted" and s.queue.items[-1]["close"] == 106

    def test_close_below_lifts(self):
        s = S()
        draw(s)
        feed(s, [(BAR + 30, 100), (BAR + 170, 94.9), (BAR + 180, 94.9)])
        assert s.block_rect["active"] is False

    def test_close_exactly_on_the_edge_stays_blocked(self):
        s = S()
        draw(s)
        feed(s, [(BAR + 30, 100), (BAR + 170, 105.0), (BAR + 180, 105.0)])
        assert s.block_rect["active"] is True

    def test_only_the_drawn_chart_counts(self):
        s = S()
        draw(s, right="CE", strike=24000)
        feed(s, [(BAR + 30, 100), (BAR + 170, 200), (BAR + 180, 200)], right=None)             # underlying ticks are ignored
        feed(s, [(BAR + 30, 100), (BAR + 170, 200), (BAR + 180, 200)], right="PE", strike=24000)
        feed(s, [(BAR + 30, 100), (BAR + 170, 200), (BAR + 180, 200)], right="CE", strike=24100)  # another strike is ignored
        assert s.block_rect["active"] is True
        feed(s, [(BAR + 30, 100), (BAR + 170, 200), (BAR + 180, 200)], right="CE", strike=24000)
        assert s.block_rect["active"] is False

    def test_interval_follows_the_chart_not_the_session(self):
        s = S()
        draw(s, interval_secs=300)
        feed(s, [(BAR + 30, 100), (BAR + 200, 120), (BAR + 290, 120)])   # 3-min boundary passed, 5-min not yet
        assert s.block_rect["active"] is True

    def test_stepwise_pause_judges_the_closed_bar(self):
        s = S()
        draw(s)
        feed(s, [(BAR + 30, 100), (BAR + 179, 106)])
        gsvc.on_block_rect_bar_paused(s)
        assert s.block_rect["active"] is False

    def test_stepwise_pause_ignores_a_different_chart_interval(self):
        s = S()
        draw(s, interval_secs=300)
        feed(s, [(BAR + 30, 100), (BAR + 179, 106)])
        gsvc.on_block_rect_bar_paused(s)
        assert s.block_rect["active"] is True

    def test_ticks_after_a_lift_do_nothing(self):
        s = S()
        draw(s)
        feed(s, [(BAR + 30, 100), (BAR + 170, 106), (BAR + 180, 106)])
        assert s.block_rect["active"] is False
        feed(s, [(BAR + 360, 100)])
        assert s.block_rect["active"] is False


class TestPersistence:
    def test_restore_active_box(self):
        s = S()
        gsvc.restore_block_rect(s, {"right": "CE", "strike": 24000, "expiry": "2026-12-10", "price_min": 95, "price_max": 105,
                                    "interval_secs": 180, "drawn_at": 5, "active": True})
        assert s.block_rect["active"] is True and s.block_rect["price_max"] == 105.0 and gsvc.check_block_rect(s)[0] is True

    def test_lifted_or_broken_box_is_not_restored(self):
        for saved in ({"active": False, "price_min": 1, "price_max": 2, "interval_secs": 180}, {"active": True}, None, "x"):
            s = S()
            gsvc.restore_block_rect(s, saved)
            assert s.block_rect is None


class TestRoutes:
    def _call(self, method, url, session, **kw):
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=session), \
             patch("app.routers.guardrails.sim_svc._upsert_session_to_db"):
            return getattr(TestClient(app), method)(url, headers=HEADERS, **kw)

    def body(self, **kw):
        return {"session_id": SID, "price_min": 95.0, "price_max": 105.0, "interval_secs": 180, **kw}

    def test_draw_and_clear(self):
        s = S()
        resp = self._call("put", "/api/guardrails/block-rect", s, json=self.body())
        assert resp.status_code == 200 and s.block_rect["active"] is True
        resp = self._call("delete", "/api/guardrails/block-rect", s, params={"session_id": SID})
        assert resp.status_code == 200 and s.block_rect is None

    def test_price_outside_is_a_400(self):
        s = S(last_price=120.0)
        resp = self._call("put", "/api/guardrails/block-rect", s, json=self.body())
        assert resp.status_code == 400 and s.block_rect is None

    def test_uses_the_drawn_charts_price(self):
        s = S(last_price=100.0, last_price_pe=300.0)
        assert self._call("put", "/api/guardrails/block-rect", s, json=self.body(right="PE")).status_code == 400
        assert self._call("put", "/api/guardrails/block-rect", s, json=self.body(right="CE")).status_code == 200

    def test_other_users_session_and_banned_session(self):
        assert self._call("put", "/api/guardrails/block-rect", S(user_id="other"), json=self.body()).status_code == 404
        assert self._call("put", "/api/guardrails/block-rect", S(guardrail_ban_active=True), json=self.body()).status_code == 409

    def test_status_carries_the_box(self):
        from types import SimpleNamespace
        s = SimpleNamespace(**vars(S()), guardrail_block_until_bar=0, guardrail_consecutive_losses=0, guardrail_block_bars=3,
                            guardrail_cooldown_losses=3, guardrail_ban_capital_pct=10.0, guardrail_ban_loss_trade_pct=60.0,
                            guardrail_maxsize_mode="percentage", guardrail_maxsize_pct=20.0, guardrail_maxsize_value=0.0)
        s.guardrail_cooldown_enabled = s.guardrail_ban_enabled = s.guardrail_maxsize_enabled = False
        draw(s)
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=s):
            data = TestClient(app).get("/api/guardrails/status", params={"session_id": SID}).json()
        assert data["block_rect"]["active"] is True and data["block_rect"]["price_max"] == 105.0


@pytest.mark.asyncio
class TestOrderRoutes:
    async def test_manual_routes_refuse_while_boxed_but_cancel_and_ai_pass(self):
        from tests.test_guardrail_timing import _route_session, _call
        s = _route_session(BAR + 60, guardrail_timing_enabled=False)
        s.block_rect = {"right": None, "strike": None, "expiry": None, "price_min": 95.0, "price_max": 105.0, "interval_secs": 180,
                        "drawn_at": 0, "active": True}
        limit = {"session_id": "timing-guardrail-session", "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": 10}
        resp = await _call("POST", "/api/orders", s, limit)
        assert resp.status_code == 403 and resp.json()["detail"].startswith("GUARDRAIL:RECTANGLE:")
        resp = await _call("PATCH", "/api/orders/bulk-update-sl", s, {"session_id": "timing-guardrail-session", "trigger_price": 95.0})
        assert resp.status_code == 403
        resp = await _call("DELETE", "/api/orders/some-order", s, params={"session_id": "timing-guardrail-session"})
        assert resp.status_code != 403
        resp = await _call("POST", "/api/orders", s, limit, headers={"X-Order-Source": "aihelper"})
        assert resp.status_code != 403

    async def test_autostop_is_still_blocked_by_the_box(self):
        from tests.test_guardrail_timing import _route_session, _call
        s = _route_session(BAR + 60, guardrail_timing_enabled=True)
        s.block_rect = {"right": None, "strike": None, "expiry": None, "price_min": 95.0, "price_max": 105.0, "interval_secs": 180,
                        "drawn_at": 0, "active": True}
        resp = await _call("POST", "/api/strategies/start", s, {"session_id": "timing-guardrail-session", "strategy_type": "AutoStop", "quantity": 1})
        assert resp.status_code == 403 and "RECTANGLE" in resp.json()["detail"]
