"""
Tests for the Order timing guardrail (Phase 28): manual orders, modifications and strategy changes are allowed only from
10 s before to 10 s after a bar close. Cancels, Flatten / Exit All and AIHelper requests are never blocked.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.models.schemas import Position, SimulationState
from app.services import guardrail_service as gsvc
from app.services import order_service

SESSION = "timing-guardrail-session"
BAR = 1_746_518_040          # a 3-min and 5-min aligned boundary? 1_746_518_040 % 180 == 0
BAR5 = 1_746_518_100 - (1_746_518_100 % 300)


@dataclass
class MockSession:
    session_id: str = SESSION
    session_type: str = "sim"
    current_time: int = BAR + 60
    stepwise: bool = False
    guardrail_timing_enabled: bool = True
    guardrail_timing_interval_min: int = 3
    guardrail_timing_window_secs: int = 10
    step_event: object = None
    queue: object = field(default_factory=lambda: MagicMock())


def blocked_at(offset: int, **kw) -> bool:
    return gsvc.check_order_timing(MockSession(current_time=BAR + offset, **kw))[0]


class TestWindow:
    def test_fixtures_are_aligned(self):
        assert BAR % 180 == 0 and BAR5 % 300 == 0

    @pytest.mark.parametrize("offset,expected_blocked", [
        (0, False), (9, False), (10, True), (60, True), (169, True),
        (170, False), (175, False), (179, False), (180, False), (189, False), (190, True),
    ])
    def test_three_minute_boundaries(self, offset, expected_blocked):
        assert blocked_at(offset) is expected_blocked

    @pytest.mark.parametrize("offset,expected_blocked", [(0, False), (9, False), (10, True), (289, True), (290, False), (299, False)])
    def test_five_minute_boundaries(self, offset, expected_blocked):
        sess = MockSession(current_time=BAR5 + offset, guardrail_timing_interval_min=5)
        assert gsvc.check_order_timing(sess)[0] is expected_blocked

    @pytest.mark.parametrize("window", [10, 15, 20, 25, 30])
    def test_window_setting_widens_both_sides(self, window):
        """N seconds before and N seconds after the bar close, for every option the dropdown offers."""
        def blocked(offset):
            return blocked_at(offset, guardrail_timing_window_secs=window)
        assert blocked(window - 1) is False and blocked(window) is True            # after the close
        assert blocked(180 - window - 1) is True and blocked(180 - window) is False  # before the next close

    def test_one_minute_total_with_the_widest_window(self):
        open_seconds = sum(not blocked_at(o, guardrail_timing_window_secs=30) for o in range(180))
        assert open_seconds == 60
        assert sum(not blocked_at(o) for o in range(180)) == 20   # the default is still 20 s

    def test_five_minute_bar_with_a_wider_window(self):
        sess = MockSession(current_time=BAR5 + 29, guardrail_timing_interval_min=5, guardrail_timing_window_secs=30)
        assert gsvc.check_order_timing(sess)[0] is False
        sess.current_time = BAR5 + 30
        assert gsvc.check_order_timing(sess)[0] is True
        sess.current_time = BAR5 + 270
        assert gsvc.check_order_timing(sess)[0] is False

    def test_reason_and_wait_use_the_window(self):
        blocked, reason = gsvc.check_order_timing(MockSession(current_time=BAR + 100, guardrail_timing_window_secs=30))
        assert blocked and "30s before to 30s after" in reason and "opens in 50s" in reason
        assert gsvc.timing_window_status(MockSession(guardrail_timing_window_secs=20), BAR + 100) == (False, 60)

    def test_unreadable_window_falls_back_to_ten(self):
        assert gsvc.timing_window_secs(MockSession(guardrail_timing_window_secs="x")) == 10
        assert gsvc.timing_window_secs(MagicMock()) == 10
        assert gsvc.timing_window_secs(MockSession(guardrail_timing_window_secs=99)) == 30
        assert gsvc.timing_window_secs(MockSession(guardrail_timing_window_secs=1)) == 10

    def test_reason_reports_seconds_until_open(self):
        blocked, reason = gsvc.check_order_timing(MockSession(current_time=BAR + 100))
        assert blocked and reason.startswith("TIMING:") and "opens in 70s" in reason

    def test_disabled_never_blocks(self):
        assert gsvc.check_order_timing(MockSession(current_time=BAR + 60, guardrail_timing_enabled=False)) == (False, "")

    def test_no_clock_yet_never_blocks(self):
        assert gsvc.check_order_timing(MockSession(current_time=None)) == (False, "")

    def test_magic_mock_session_is_not_blocked(self):
        assert gsvc.check_order_timing(MagicMock()) == (False, "")


class TestClocks:
    def test_paper_and_real_use_the_wall_clock(self):
        # session clock says mid-bar, the wall clock says the bar has just closed
        for kind in ("paper", "real"):
            sess = MockSession(session_type=kind, current_time=BAR + 60)
            with patch("app.services.guardrail_service.time.time", return_value=BAR + 3 - 19800):
                assert gsvc.check_order_timing(sess)[0] is False
            with patch("app.services.guardrail_service.time.time", return_value=BAR + 90 - 19800):
                assert gsvc.check_order_timing(sess)[0] is True

    def test_replay_uses_the_session_clock_not_the_wall_clock(self):
        sess = MockSession(session_type="sim", current_time=BAR + 90)
        with patch("app.services.guardrail_service.time.time", return_value=BAR + 3 - 19800):
            assert gsvc.check_order_timing(sess)[0] is True

    def test_stepwise_parked_at_a_bar_end_is_allowed(self):
        import asyncio
        event = asyncio.Event()
        sess = MockSession(session_type="stepwise", stepwise=True, step_event=event, current_time=BAR + 60)
        assert gsvc.check_order_timing(sess)[0] is False       # parked (event clear)
        event.set()
        assert gsvc.check_order_timing(sess)[0] is True         # a bar is running, mid-bar

    def test_aihelper_requests_are_exempt(self):
        from app.order_source import current_order_source
        token = current_order_source.set("aihelper")
        try:
            assert gsvc.check_order_timing(MockSession(current_time=BAR + 60)) == (False, "")
        finally:
            current_order_source.reset(token)

    def test_enforce_raises_a_guardrail_403(self):
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as exc:
            gsvc.enforce_order_timing(MockSession(current_time=BAR + 60))
        assert exc.value.status_code == 403 and exc.value.detail.startswith("GUARDRAIL:TIMING:")

    def test_window_status_seconds(self):
        assert gsvc.timing_window_status(MockSession(), BAR + 60) == (False, 110)
        assert gsvc.timing_window_status(MockSession(), BAR + 172) == (True, 0)


class TestSettings:
    def test_initialize_copies_settings(self):
        sess = MockSession(guardrail_timing_enabled=False)
        with patch("app.services.user_settings_service.get_settings", return_value={"guardrail_timing_enabled": True, "guardrail_timing_interval_min": 5}):
            gsvc.initialize_guardrails(sess, "u")
        assert sess.guardrail_timing_enabled is True and sess.guardrail_timing_interval_min == 5

    def test_initialize_copies_the_window_and_clamps_it(self):
        for stored, expected in ((30, 30), (15, 15), (99, 30), ("junk", 10)):
            sess = MockSession()
            with patch("app.services.user_settings_service.get_settings", return_value={"guardrail_timing_window_secs": stored}):
                gsvc.initialize_guardrails(sess, "u")
            assert sess.guardrail_timing_window_secs == expected

    def test_defaults_are_off_three_minutes(self):
        sess = MockSession()
        with patch("app.services.user_settings_service.get_settings", return_value={}):
            gsvc.initialize_guardrails(sess, "u")
        assert sess.guardrail_timing_enabled is False and sess.guardrail_timing_interval_min == 3
        assert sess.guardrail_timing_window_secs == 10

    def test_settings_api_round_trip_and_validation(self):
        from fastapi.testclient import TestClient
        headers = {"X-User-Id": "00000000-0000-0000-0000-000000000001"}
        client = TestClient(app)
        stored = {"guardrail_timing_enabled": True, "guardrail_timing_interval_min": 5, "guardrail_timing_window_secs": 30}
        with patch("app.routers.guardrails.settings_svc.update_settings", return_value=stored):
            data = client.post("/api/guardrails/settings", json=stored, headers=headers).json()
        assert data["guardrail_timing_enabled"] is True and data["guardrail_timing_interval_min"] == 5
        assert data["guardrail_timing_window_secs"] == 30
        assert client.post("/api/guardrails/settings", json={"guardrail_timing_window_secs": 12}, headers=headers).status_code == 422
        assert client.post("/api/guardrails/settings", json={"guardrail_timing_window_secs": 35}, headers=headers).status_code == 422
        assert client.post("/api/guardrails/settings", json={"guardrail_timing_interval_min": 4}, headers=headers).status_code == 422


# ── Routes ────────────────────────────────────────────────────────────────────

@pytest.fixture
def clean_orders():
    order_service.clear_session(SESSION)
    with patch("app.services.order_service._write_order_to_db"), \
         patch("app.services.wallet_service.debit"), patch("app.services.wallet_service.credit"):
        yield
    order_service.clear_session(SESSION)


def _route_session(current_time: int, **overrides):
    from app.config import FIXED_USER_ID
    session = MagicMock()
    session.session_id = SESSION
    session.symbol = "NIFTY"
    session.date = "2026-05-06"
    session.current_time = current_time
    session.state = SimulationState.RUNNING
    session.user_id = FIXED_USER_ID
    session.session_type = "sim"
    session.stepwise = False
    session.wallet_ledger_id = ""
    session.expiry = "2026-05-07"
    session.strike = session.strike_ce = session.strike_pe = 24000
    session.right = None
    session.instrument_type = "equity"
    session.guardrail_ban_active = False
    session.guardrail_block_until_bar = 0
    session.guardrail_maxsize_enabled = False
    session.guardrail_maxentry_enabled = False
    session.guardrail_mingap_enabled = False
    session.session_capital = 100_000.0
    session.interval = 180
    session.guardrail_timing_enabled = True
    session.guardrail_timing_interval_min = 3
    for key, value in overrides.items():
        setattr(session, key, value)
    return session


async def _call(method: str, url: str, session, json=None, headers=None, params=None):
    with patch("app.routers.orders.sim_svc.get_session", return_value=session), \
         patch("app.routers.strategies.sim_svc.get_session", return_value=session), \
         patch("app.routers.trading.sim_svc.get_session", return_value=session), \
         patch("app.routers.orders._wallet_balance_for_session", return_value=1_000_000), \
         patch("app.services.trading.get_position", return_value=Position(symbol="NIFTY", quantity=0, avg_entry_price=0.0, side="FLAT")), \
         patch("app.services.trading.get_trades", return_value=[]):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            return await client.request(method, url, json=json, headers=headers, params=params)


LIMIT = {"session_id": SESSION, "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": 10}


@pytest.mark.asyncio
class TestRoutes:
    async def test_place_order_blocked_mid_bar(self, clean_orders):
        resp = await _call("POST", "/api/orders", _route_session(BAR + 60), LIMIT)
        assert resp.status_code == 403 and resp.json()["detail"].startswith("GUARDRAIL:TIMING:")

    async def test_place_order_allowed_in_the_window(self, clean_orders):
        for offset in (172, 3):
            resp = await _call("POST", "/api/orders", _route_session(BAR + offset), LIMIT)
            assert resp.status_code == 200, resp.text

    async def test_closing_order_is_blocked_too(self, clean_orders):
        resp = await _call("POST", "/api/orders", _route_session(BAR + 60), {**LIMIT, "side": "SELL"})
        assert resp.status_code == 403 and "TIMING" in resp.json()["detail"]

    async def test_stoploss_placement_is_blocked(self, clean_orders):
        body = {"session_id": SESSION, "side": "SELL", "order_type": "STOPLOSS", "trigger_price": 90.0, "quantity": 10, "is_stoploss": True}
        resp = await _call("POST", "/api/orders", _route_session(BAR + 60), body)
        assert resp.status_code == 403 and "TIMING" in resp.json()["detail"]

    async def test_aihelper_header_is_exempt(self, clean_orders):
        resp = await _call("POST", "/api/orders", _route_session(BAR + 60), LIMIT, headers={"X-Order-Source": "aihelper"})
        assert resp.status_code == 200, resp.text

    async def test_disabled_places_mid_bar(self, clean_orders):
        resp = await _call("POST", "/api/orders", _route_session(BAR + 60, guardrail_timing_enabled=False), LIMIT)
        assert resp.status_code == 200, resp.text

    @pytest.mark.parametrize("method,url,body,params", [
        ("PATCH", "/api/orders/some-order", {"trigger_price": 95.0}, {"session_id": SESSION}),
        ("POST", "/api/orders/some-order/convert", {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0}, None),
        ("PATCH", "/api/orders/bulk-update-sl", {"session_id": SESSION, "trigger_price": 95.0}, None),
        ("PATCH", "/api/orders/bulk-convert", {"session_id": SESSION, "new_order_type": "LIMIT", "price": 99.0}, None),
        ("POST", "/api/strategies/start", {"session_id": SESSION, "strategy_type": "BreakEven"}, None),
        ("PATCH", "/api/strategies/some-id/price", {"session_id": SESSION, "price": 99.0}, None),
        ("PATCH", "/api/strategies/some-id/size", {"session_id": SESSION, "target_profit_size": "half"}, None),
    ])
    async def test_modify_routes_are_blocked_mid_bar(self, method, url, body, params):
        resp = await _call(method, url, _route_session(BAR + 60), body, params=params)
        assert resp.status_code == 403, (url, resp.status_code, resp.text)
        assert resp.json()["detail"].startswith("GUARDRAIL:TIMING:")

    async def test_cancel_order_is_never_blocked(self):
        resp = await _call("DELETE", "/api/orders/some-order", _route_session(BAR + 60), params={"session_id": SESSION})
        assert resp.status_code != 403, resp.text

    async def test_cancel_all_strategies_is_never_blocked(self):
        resp = await _call("POST", "/api/strategies/cancel-all", _route_session(BAR + 60), {"session_id": SESSION})
        assert resp.status_code != 403, resp.text

    async def test_autostop_can_be_armed_mid_bar(self):
        # An AutoStop only fires at a bar boundary, so arming it is never held to the window.
        resp = await _call("POST", "/api/strategies/start", _route_session(BAR + 60), {"session_id": SESSION, "strategy_type": "AutoStop", "quantity": 1})
        assert resp.status_code != 403, resp.text

    async def test_other_strategies_are_still_held_to_the_window(self):
        for kind in ("BreakEven", "TargetProfit", "AggressiveStoploss"):
            resp = await _call("POST", "/api/strategies/start", _route_session(BAR + 60), {"session_id": SESSION, "strategy_type": kind})
            assert resp.status_code == 403 and "TIMING" in resp.json()["detail"], kind

    def test_enforce_skip_timing_only_skips_the_window(self):
        from fastapi import HTTPException
        gsvc.enforce_order_timing(MockSession(current_time=BAR + 60), skip_timing=True)   # no error
        with pytest.raises(HTTPException):
            gsvc.enforce_order_timing(MockSession(current_time=BAR + 60))
