"""
Tests for BAN Averaging (Phase 28 Sprint 24), a per-chart guardrail: no adding to a position that is in loss (mode "block"), or an
add in loss trimmed to the first entry's size (mode "cap"). It cannot be switched off, or change mode, while a position is open on
that chart.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models.schemas import Position, Trade, TradeSide
from app.services import guardrail_service as gsvc

POS = "app.services.trading.get_position"
TRADES = "app.services.trading.get_trades"
PRICE = "app.services.guardrail_service._market_price"
SID = "averaging-session"
HEADERS = {"X-User-Id": "00000000-0000-0000-0000-000000000001"}
EXPIRY, STRIKE = "2026-12-10", 24000


@dataclass
class S:
    session_id: str = SID
    user_id: str = "00000000-0000-0000-0000-000000000001"
    symbol: str = "NIFTY"
    instrument_type: str = "options"
    right: str | None = "CE"
    session_type: str = "sim"
    chart_averaging: dict = field(default_factory=dict)
    queue: object = field(default_factory=lambda: MagicMock())


def pos(side="LONG", qty=100, avg=100.0):
    return Position(symbol="NIFTY", quantity=qty, avg_entry_price=avg, side=side)


FLAT = Position(symbol="NIFTY", quantity=0, avg_entry_price=0.0, side="FLAT")


def trade(side, qty, ts, right="CE", strike=STRIKE, expiry=EXPIRY):
    return Trade(user_id="u", symbol="NIFTY", side=side, quantity=qty, price=100.0, timestamp=ts, session_id=SID,
                 right=right, strike=strike, expiry=expiry)


def run(sess, side="BUY", qty=50, right="CE", position=None, price=90.0):
    with patch(POS, return_value=position or pos()), patch(PRICE, return_value=price):
        return gsvc.check_averaging(sess, side, qty, right, STRIKE, EXPIRY)


class TestChartKey:
    def test_options_use_the_right(self):
        assert gsvc.chart_key(S(), "PE") == "PE" and gsvc.chart_key(S(), "CE") == "CE"

    def test_options_order_without_a_right_follows_the_session(self):
        assert gsvc.chart_key(S(right="PE"), None) == "PE"

    def test_equity_is_the_underlying_chart(self):
        assert gsvc.chart_key(S(instrument_type="equity", right=None), None) == "UL"


class TestBlockMode:
    def test_off_by_default(self):
        assert run(S()) == (50, None, "")

    def test_add_to_a_losing_long_is_refused(self):
        qty, requested, reason = run(S(chart_averaging={"CE": {"mode": "block"}}))
        assert qty == 50 and requested is None and reason.startswith("AVERAGING:")

    def test_add_to_a_losing_short_is_refused(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        assert run(sess, side="SELL", position=pos("SHORT"), price=110.0)[2].startswith("AVERAGING:")

    def test_add_while_in_profit_is_free(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        assert run(sess, price=120.0) == (50, None, "")
        assert run(sess, side="SELL", position=pos("SHORT"), price=90.0) == (50, None, "")

    def test_add_at_breakeven_is_free(self):
        assert run(S(chart_averaging={"CE": {"mode": "block"}}), price=100.0) == (50, None, "")

    def test_entry_on_a_flat_book_is_free(self):
        assert run(S(chart_averaging={"CE": {"mode": "block"}}), position=FLAT) == (50, None, "")

    def test_an_exit_is_never_refused(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        assert run(sess, side="SELL", position=pos("LONG"), price=90.0) == (50, None, "")
        assert run(sess, side="BUY", position=pos("SHORT"), price=110.0) == (50, None, "")

    def test_only_the_switched_on_chart_is_guarded(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        assert run(sess, right="PE") == (50, None, "")

    def test_a_missing_price_lets_the_order_through(self):
        assert run(S(chart_averaging={"CE": {"mode": "block"}}), price=0.0) == (50, None, "")

    def test_aihelper_is_exempt(self):
        from app.order_source import current_order_source
        token = current_order_source.set("aihelper")
        try:
            assert run(S(chart_averaging={"CE": {"mode": "block"}})) == (50, None, "")
        finally:
            current_order_source.reset(token)


class TestCapMode:
    def sess(self):
        return S(chart_averaging={"CE": {"mode": "cap"}})

    def test_add_in_loss_is_trimmed_to_the_first_entry(self):
        first = [trade(TradeSide.BUY, 40, 100)]
        with patch(TRADES, return_value=first):
            assert run(self.sess(), qty=150, position=pos(qty=40)) == (40, 150, "")

    def test_add_in_loss_not_larger_than_the_first_entry_is_unchanged(self):
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            assert run(self.sess(), qty=40, position=pos(qty=40)) == (40, None, "")
            assert run(self.sess(), qty=25, position=pos(qty=40)) == (25, None, "")

    def test_add_in_profit_is_not_trimmed(self):
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            assert run(self.sess(), qty=150, position=pos(qty=40), price=120.0) == (150, None, "")


class TestFirstEntry:
    def test_first_trade_of_the_cycle(self):
        trades = [trade(TradeSide.BUY, 40, 100), trade(TradeSide.BUY, 80, 200)]
        with patch(TRADES, return_value=trades):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 40

    def test_chunks_filled_together_count_as_one_entry(self):
        trades = [trade(TradeSide.BUY, 60, 100), trade(TradeSide.BUY, 40, 100), trade(TradeSide.BUY, 25, 300)]
        with patch(TRADES, return_value=trades):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 100

    def test_a_new_cycle_after_flat_starts_over(self):
        trades = [trade(TradeSide.BUY, 40, 100), trade(TradeSide.SELL, 40, 150), trade(TradeSide.BUY, 25, 200)]
        with patch(TRADES, return_value=trades):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 25

    def test_partial_exits_do_not_change_the_first_entry(self):
        trades = [trade(TradeSide.BUY, 40, 100), trade(TradeSide.SELL, 10, 150)]
        with patch(TRADES, return_value=trades):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 40

    def test_other_contracts_are_ignored(self):
        trades = [trade(TradeSide.BUY, 99, 100, right="PE"), trade(TradeSide.BUY, 40, 110)]
        with patch(TRADES, return_value=trades):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 40

    def test_flat_book_has_no_first_entry(self):
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100), trade(TradeSide.SELL, 40, 150)]):
            assert gsvc.first_entry_quantity(SID, "CE", STRIKE, EXPIRY) == 0


class TestSwitching:
    def test_switch_on_and_off_when_flat(self):
        sess = S()
        with patch(TRADES, return_value=[]):
            assert gsvc.set_averaging(sess, "CE", True, "cap") == {"CE": {"mode": "cap"}}
            assert gsvc.set_averaging(sess, "CE", False) == {}

    def test_cannot_switch_off_while_a_position_is_open(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            with pytest.raises(gsvc.GuardrailConflict):
                gsvc.set_averaging(sess, "CE", False)
        assert sess.chart_averaging == {"CE": {"mode": "block"}}

    def test_the_other_chart_does_not_hold_it_open(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100, right="PE")]):
            assert gsvc.set_averaging(sess, "CE", False) == {}

    def test_cannot_change_mode_while_a_position_is_open(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            with pytest.raises(gsvc.GuardrailConflict):
                gsvc.set_averaging(sess, "CE", True, "cap")

    def test_switching_on_with_a_position_open_is_allowed(self):
        sess = S()
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            assert gsvc.set_averaging(sess, "CE", True) == {"CE": {"mode": "block"}}

    def test_underlying_of_an_options_session_is_refused(self):
        with pytest.raises(ValueError):
            gsvc.set_averaging(S(), "UL", True)

    def test_underlying_of_an_equity_session_is_allowed(self):
        sess = S(instrument_type="equity", right=None)
        with patch(TRADES, return_value=[]):
            assert gsvc.set_averaging(sess, "UL", True) == {"UL": {"mode": "block"}}

    def test_unknown_chart_or_mode(self):
        with pytest.raises(ValueError):
            gsvc.set_averaging(S(), "XX", True)
        with pytest.raises(ValueError):
            gsvc.set_averaging(S(), "CE", True, "nope")


class TestPersistence:
    def test_round_trip(self):
        sess = S(chart_averaging={"CE": {"mode": "cap"}, "PE": {"mode": "block"}})
        fresh = S()
        gsvc.restore_chart_guardrails(fresh, gsvc.chart_guardrails_record(sess))
        assert fresh.chart_averaging == {"CE": {"mode": "cap"}, "PE": {"mode": "block"}}

    @pytest.mark.parametrize("saved", [None, {}, {"averaging": "x"}, {"averaging": {"XX": {"mode": "block"}, "CE": {"mode": "bad"}}}])
    def test_unreadable_saved_state_restores_nothing(self, saved):
        fresh = S(chart_averaging={"CE": {"mode": "block"}})
        gsvc.restore_chart_guardrails(fresh, saved)
        assert fresh.chart_averaging == {}


class TestRoutes:
    def _put(self, sess, **body):
        payload = {"session_id": SID, "right": "CE", "enabled": True, **body}
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=sess), \
             patch("app.routers.guardrails.sim_svc._upsert_session_to_db") as upsert, patch(TRADES, return_value=[]):
            resp = TestClient(app).put("/api/guardrails/averaging", json=payload, headers=HEADERS)
        return resp, upsert

    def test_switch_on_saves_the_session(self):
        sess = S()
        resp, upsert = self._put(sess, mode="cap")
        assert resp.status_code == 200 and resp.json()["chart_guardrails"]["averaging"] == {"CE": {"mode": "cap"}}
        assert sess.chart_averaging == {"CE": {"mode": "cap"}} and upsert.called

    def test_not_your_session_is_a_404(self):
        assert self._put(S(user_id="someone-else"))[0].status_code == 404

    def test_underlying_of_options_is_a_400(self):
        assert self._put(S(), right="UL")[0].status_code == 400

    def test_switch_off_with_a_position_is_a_409(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        payload = {"session_id": SID, "right": "CE", "enabled": False}
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=sess), \
             patch("app.routers.guardrails.sim_svc._upsert_session_to_db"), patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            resp = TestClient(app).put("/api/guardrails/averaging", json=payload, headers=HEADERS)
        assert resp.status_code == 409 and sess.chart_averaging == {"CE": {"mode": "block"}}

    def test_bad_chart_is_a_422(self):
        assert self._put(S(), right="XX")[0].status_code == 422


from tests.test_guardrail_timing import clean_orders  # noqa: E402,F401  (stubs the order and wallet writes)


@pytest.mark.asyncio
@pytest.mark.usefixtures("clean_orders")
class TestOrderRoutes:
    """The place-order route refuses an add in loss with the GUARDRAIL:AVERAGING reason."""

    async def _place(self, sess_overrides, *, position, price, qty=10):
        from tests.test_guardrail_timing import _call, _route_session
        session = _route_session(0, guardrail_timing_enabled=False, instrument_type="equity", right=None, **sess_overrides)
        session.symbol = "NIFTY"
        body = {"session_id": "timing-guardrail-session", "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": qty}
        with patch("app.services.guardrail_service._market_price", return_value=price), \
             patch("app.services.guardrail_service.first_entry_quantity", return_value=4):
            return await _positioned_call(_call, session, body, position)

    async def test_blocked_add_in_loss(self):
        resp = await self._place({"chart_averaging": {"UL": {"mode": "block"}}}, position=pos(), price=90.0)
        assert resp.status_code == 403 and resp.json()["detail"].startswith("GUARDRAIL:AVERAGING:")

    async def test_add_in_profit_is_placed(self):
        resp = await self._place({"chart_averaging": {"UL": {"mode": "block"}}}, position=pos(), price=120.0)
        assert resp.status_code == 200, resp.text

    async def test_no_guardrail_no_block(self):
        resp = await self._place({"chart_averaging": {}}, position=pos(), price=90.0)
        assert resp.status_code == 200, resp.text


async def _positioned_call(_call, session, body, position):
    """`_call` pins the position to FLAT, so patch it afterwards for the guardrail's own lookup only."""
    real = gsvc.check_averaging

    def with_position(sess, side, quantity, right=None, strike=None, expiry=None):
        with patch(POS, return_value=position):
            return real(sess, side, quantity, right, strike, expiry)

    with patch("app.services.guardrail_service.check_averaging", side_effect=with_position):
        return await _call("POST", "/api/orders", session, body)
