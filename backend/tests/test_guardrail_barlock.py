"""
Tests for the bull / bear bar lock (Phase 28 Sprint 25), a per-chart guardrail: new entries are refused until a bar of the chosen
colour (body at least 20% of the bar's high to low) closes on the locked chart. A lock on the underlying holds back every instrument.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from queue import Queue
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models.schemas import Position
from app.services import guardrail_service as gsvc

SID = "barlock-session"
HEADERS = {"X-User-Id": "00000000-0000-0000-0000-000000000001"}
BASE = (1_746_518_040 // 900) * 900     # aligned to 3, 5 and 15 minutes
POS = "app.services.trading.get_position"
FLAT = Position(symbol="NIFTY", quantity=0, avg_entry_price=0.0, side="FLAT")


class Q:
    def __init__(self):
        self.items = []

    def put_nowait(self, item):
        self.items.append(json.loads(item))


@dataclass
class S:
    session_id: str = SID
    user_id: str = "00000000-0000-0000-0000-000000000001"
    symbol: str = "NIFTY"
    instrument_type: str = "options"
    right: str | None = "CE"
    session_type: str = "sim"
    current_time: int = BASE
    stepwise: bool = False
    step_event: object = None
    strategy_interval_secs: int = 180
    chart_averaging: dict = field(default_factory=dict)
    chart_bar_locks: dict = field(default_factory=dict)
    queue: Q = field(default_factory=Q)
    _barlock_tracker: dict = field(default_factory=dict)


@pytest.fixture(autouse=True)
def no_db():
    with patch("app.services.simulation._upsert_session_to_db"):
        yield


def tick(time_, o, h, low, c, strike=None):
    return {"time": time_, "open": o, "high": h, "low": low, "close": c, **({"strike": strike} if strike is not None else {})}


def feed_bar(sess, slot, o, h, low, c, *, interval=180, right=None, strike=None):
    """One bar as four ticks: the open, the high, the low and the close (at the last second of the bar)."""
    for offset, price in ((0, o), (interval // 3, h), (2 * interval // 3, low), (interval - 1, c)):
        t = tick(slot + offset, price if offset == 0 else o, max(price, o), min(price, o), price if offset != interval - 1 else c, strike)
        # the ticks carry the running OHLC of their second; the guardrail builds the bar's own high / low from them
        t["high"], t["low"] = (h if offset == interval // 3 else max(o, price)), (low if offset == 2 * interval // 3 else min(o, price))
        sess.current_time = slot + offset
        gsvc.on_bar_lock_tick(sess, t, right)


def lock(sess, key="CE", want="bear", interval=180):
    sess.current_time = BASE
    return gsvc.arm_bar_lock(sess, key, want, interval)


class TestClassify:
    @pytest.mark.parametrize("o,h,low,c,expected", [
        (100, 110, 100, 110, "bull"),      # full-body bull
        (110, 110, 100, 100, "bear"),      # full-body bear
        (100, 110, 100, 102, "bull"),      # body exactly 20% of the range
        (100, 110, 100, 101.9, "doji"),    # just under 20%
        (110, 110, 100, 108.1, "doji"),    # a bear close with a body just under 20%
        (110, 110, 100, 108, "bear"),      # exactly 20%
        (100, 100, 100, 100, "doji"),      # no range at all
        (100, 120, 80, 101, "doji"),       # long wicks, tiny body
        (100, 105, 95, 100, "doji"),       # open equals close
    ])
    def test_body_must_be_a_fifth_of_the_range(self, o, h, low, c, expected):
        assert gsvc.classify_bar(o, h, low, c) == expected


class TestArming:
    def test_arm_and_state(self):
        sess = S()
        locks = lock(sess, "CE", "bear", 300)
        assert locks == {"CE": {"want": "bear", "interval_secs": 300, "armed_at": BASE}}
        assert gsvc.chart_guardrails_state(sess)["bar_locks"] == locks

    def test_a_lock_cannot_be_replaced_or_removed(self):
        sess = S()
        lock(sess)
        with pytest.raises(gsvc.GuardrailConflict):
            gsvc.arm_bar_lock(sess, "CE", "bull", 180)
        assert sess.chart_bar_locks["CE"]["want"] == "bear"

    @pytest.mark.parametrize("args", [("XX", "bear", 180), ("CE", "red", 180), ("CE", "bear", 600)])
    def test_bad_requests(self, args):
        with pytest.raises(ValueError):
            gsvc.arm_bar_lock(S(), *args)

    def test_an_equity_session_has_only_its_underlying(self):
        sess = S(instrument_type="equity", right=None)
        with pytest.raises(ValueError):
            gsvc.arm_bar_lock(sess, "CE", "bear", 180)
        assert "UL" in gsvc.arm_bar_lock(sess, "UL", "bear", 180)

    def test_charts_lock_independently(self):
        sess = S()
        lock(sess, "CE")
        assert "PE" in gsvc.arm_bar_lock(sess, "PE", "bull", 300)


class TestLifting:
    def test_a_bear_bar_lifts_a_bear_lock_when_the_next_bar_starts(self):
        sess = S()
        lock(sess)
        feed_bar(sess, BASE, 100, 101, 90, 100, right="CE", strike=24000)       # partial first bar: starts at arming, counts
        feed_bar(sess, BASE + 180, 100, 100, 90, 92, right="CE", strike=24000)   # bear body 8 of 10
        assert "CE" in sess.chart_bar_locks                                       # judged only once the next bar starts
        feed_bar(sess, BASE + 360, 92, 93, 91, 92, right="CE", strike=24000)
        assert sess.chart_bar_locks == {}
        assert sess.queue.items[-1]["type"] == "bar_lock_lifted" and sess.queue.items[-1]["chart"] == "CE"

    def test_a_bull_bar_does_not_lift_a_bear_lock(self):
        sess = S()
        lock(sess)
        for i, (o, h, low, c) in enumerate([(100, 110, 100, 110), (110, 120, 110, 120), (120, 130, 120, 130)]):
            feed_bar(sess, BASE + 180 * i, o, h, low, c, right="CE", strike=24000)
        assert "CE" in sess.chart_bar_locks

    def test_a_doji_does_not_lift(self):
        sess = S()
        lock(sess)
        for i in range(4):
            feed_bar(sess, BASE + 180 * i, 100, 110, 90, 99, right="CE", strike=24000)     # body 1 of 20: a doji
        assert "CE" in sess.chart_bar_locks

    def test_the_bar_forming_when_armed_is_not_judged(self):
        sess = S()
        sess.current_time = BASE + 100                                   # armed mid-bar
        gsvc.arm_bar_lock(sess, "CE", "bear", 180)
        feed_bar(sess, BASE, 110, 110, 100, 100, right="CE", strike=24000)             # a bear bar that started before arming
        feed_bar(sess, BASE + 180, 100, 101, 99, 100, right="CE", strike=24000)
        assert "CE" in sess.chart_bar_locks
        feed_bar(sess, BASE + 360, 100, 100, 90, 90, right="CE", strike=24000)         # a full bear bar after arming...
        feed_bar(sess, BASE + 540, 90, 91, 89, 90, right="CE", strike=24000)           # ...is judged when the next one starts
        assert sess.chart_bar_locks == {}

    def test_other_charts_ticks_are_ignored(self):
        sess = S()
        lock(sess, "CE")
        for i in range(3):
            feed_bar(sess, BASE + 180 * i, 110, 110, 100, 100, right="PE", strike=24000)
            feed_bar(sess, BASE + 180 * i, 110, 110, 100, 100, right=None)
        assert "CE" in sess.chart_bar_locks

    def test_the_underlying_lock_follows_underlying_ticks(self):
        sess = S()
        lock(sess, "UL", "bear")
        feed_bar(sess, BASE, 100, 100, 100, 100, right=None)
        feed_bar(sess, BASE + 180, 110, 110, 100, 100, right=None)
        feed_bar(sess, BASE + 360, 100, 100, 100, 100, right=None)
        assert sess.chart_bar_locks == {}

    @pytest.mark.parametrize("interval", [180, 300, 900])
    def test_each_interval_judges_whole_bars_of_its_own_length(self, interval):
        sess = S()
        lock(sess, "CE", "bull", interval)
        feed_bar(sess, BASE, 100, 100, 100, 100, interval=interval, right="CE", strike=24000)
        feed_bar(sess, BASE + interval, 100, 110, 100, 110, interval=interval, right="CE", strike=24000)
        assert "CE" in sess.chart_bar_locks
        feed_bar(sess, BASE + 2 * interval, 110, 110, 110, 110, interval=interval, right="CE", strike=24000)
        assert sess.chart_bar_locks == {}

    def test_a_three_minute_bear_does_not_lift_a_fifteen_minute_lock(self):
        """Fifteen-minute bars are built from the same ticks: five bear 3-minute bars are not yet one finished 15-minute bar."""
        sess = S()
        lock(sess, "CE", "bear", 900)
        feed_bar(sess, BASE, 100, 100, 100, 100, right="CE", strike=24000)
        for i in range(1, 5):
            feed_bar(sess, BASE + 180 * i, 110 - i, 110 - i, 100 - i, 100 - i, right="CE", strike=24000)
        assert "CE" in sess.chart_bar_locks

    def test_a_strike_change_restarts_the_bar(self):
        sess = S()
        lock(sess)
        feed_bar(sess, BASE, 100, 100, 100, 100, right="CE", strike=24000)
        feed_bar(sess, BASE + 180, 110, 110, 100, 100, right="CE", strike=24000)      # a bear bar...
        feed_bar(sess, BASE + 360, 100, 101, 99, 100, right="CE", strike=24100)       # ...but the strike changed: not judged
        assert "CE" in sess.chart_bar_locks

    def test_one_lift_removes_only_its_own_lock(self):
        sess = S()
        lock(sess, "CE", "bear")
        gsvc.arm_bar_lock(sess, "PE", "bull", 180)
        feed_bar(sess, BASE, 100, 100, 100, 100, right="CE", strike=24000)
        feed_bar(sess, BASE + 180, 110, 110, 100, 100, right="CE", strike=24000)
        feed_bar(sess, BASE + 360, 100, 100, 100, 100, right="CE", strike=24000)
        assert list(sess.chart_bar_locks) == ["PE"]

    def test_stepwise_judges_at_the_pause_that_ends_the_bar(self):
        sess = S(stepwise=True)
        lock(sess)
        feed_bar(sess, BASE, 100, 100, 100, 100, right="CE", strike=24000)
        gsvc.on_bar_lock_bar_paused(sess)
        feed_bar(sess, BASE + 180, 110, 110, 100, 100, right="CE", strike=24000)      # a bear bar, nothing follows it yet
        gsvc.on_bar_lock_bar_paused(sess)
        assert sess.chart_bar_locks == {}

    def test_stepwise_fifteen_minute_lock_waits_for_the_fifteen_minute_pause(self):
        sess = S(stepwise=True)
        lock(sess, "CE", "bear", 900)
        feed_bar(sess, BASE, 100, 100, 100, 100, interval=900, right="CE", strike=24000)
        gsvc.on_bar_lock_bar_paused(sess)
        # one 15-minute bar delivered as five 3-minute steps (110 down to 80, a full bear bar): a pause mid-bar does not judge it
        for i in range(5):
            feed_bar(sess, BASE + 900 + 180 * i, 110 - 6 * i, 110 - 6 * i, 104 - 6 * i, 104 - 6 * i, right="CE", strike=24000)
            gsvc.on_bar_lock_bar_paused(sess)
            assert ("CE" in sess.chart_bar_locks) == (i < 4), i      # lifted only by the pause that ends the 15-minute bar
        assert sess.chart_bar_locks == {}


class TestEnforcement:
    def check(self, sess, side="BUY", qty=10, right="CE", position=FLAT):
        with patch(POS, return_value=position):
            return gsvc.check_bar_lock(sess, side, qty, right, 24000, "2026-12-10")

    def test_no_lock_no_refusal(self):
        assert self.check(S()) == ""

    def test_entry_on_the_locked_chart_is_refused(self):
        sess = S()
        lock(sess, "CE", "bear", 300)
        reason = self.check(sess)
        assert reason.startswith("BARLOCK:") and "bear" in reason and "5-min CE" in reason

    def test_other_chart_is_free(self):
        sess = S()
        lock(sess, "CE")
        assert self.check(sess, right="PE") == ""

    def test_the_underlying_lock_holds_back_every_instrument(self):
        sess = S()
        lock(sess, "UL", "bull", 900)
        assert "Underlying" in self.check(sess, right="CE") and self.check(sess, right="PE")

    def test_an_exit_is_never_refused(self):
        sess = S()
        lock(sess, "UL")
        lock_ce = gsvc.arm_bar_lock(sess, "CE", "bear", 180)
        assert lock_ce
        long_ce = Position(symbol="NIFTY", quantity=50, avg_entry_price=100.0, side="LONG")
        assert self.check(sess, side="SELL", qty=50, position=long_ce) == ""

    def test_an_add_and_a_reversal_are_refused(self):
        sess = S()
        lock(sess)
        long_ce = Position(symbol="NIFTY", quantity=50, avg_entry_price=100.0, side="LONG")
        assert self.check(sess, side="BUY", qty=10, position=long_ce)
        assert self.check(sess, side="SELL", qty=80, position=long_ce)      # opens 30 on the other side

    def test_aihelper_is_exempt(self):
        from app.order_source import current_order_source
        sess = S()
        lock(sess)
        token = current_order_source.set("aihelper")
        try:
            assert self.check(sess) == ""
        finally:
            current_order_source.reset(token)

    def test_check_chart_guardrails_reports_the_lock_first(self):
        sess = S(chart_averaging={"CE": {"mode": "block"}})
        lock(sess)
        with patch(POS, return_value=FLAT):
            qty, requested, reason = gsvc.check_chart_guardrails(sess, "BUY", 10, "CE", 24000, "2026-12-10")
        assert (qty, requested) == (10, None) and reason.startswith("BARLOCK:")


class TestPersistence:
    def test_round_trip(self):
        sess = S()
        lock(sess, "CE", "bear", 300)
        gsvc.arm_bar_lock(sess, "UL", "bull", 900)
        fresh = S(current_time=BASE + 5)
        gsvc.restore_chart_guardrails(fresh, gsvc.chart_guardrails_record(sess))
        assert {k: (v["want"], v["interval_secs"]) for k, v in fresh.chart_bar_locks.items()} == {"CE": ("bear", 300), "UL": ("bull", 900)}
        assert all(v["armed_at"] == BASE + 5 for v in fresh.chart_bar_locks.values())   # the bar forming at the resume is not judged
        assert fresh._barlock_tracker == {}

    @pytest.mark.parametrize("saved", [None, {}, {"bar_locks": "x"}, {"bar_locks": {"XX": {"want": "bear", "interval_secs": 180}, "CE": {"want": "red", "interval_secs": 180}, "PE": {"want": "bear", "interval_secs": 7}}}])
    def test_unreadable_saved_state_restores_nothing(self, saved):
        fresh = S()
        gsvc.restore_chart_guardrails(fresh, saved)
        assert fresh.chart_bar_locks == {}


class TestRoutes:
    def _put(self, sess, **body):
        payload = {"session_id": SID, "right": "CE", "want": "bear", "interval_secs": 180, **body}
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=sess), \
             patch("app.routers.guardrails.sim_svc._upsert_session_to_db") as upsert:
            resp = TestClient(app).put("/api/guardrails/bar-lock", json=payload, headers=HEADERS)
        return resp, upsert

    def test_arm_saves_the_session(self):
        sess = S()
        resp, upsert = self._put(sess)
        assert resp.status_code == 200 and resp.json()["chart_guardrails"]["bar_locks"]["CE"]["want"] == "bear"
        assert "CE" in sess.chart_bar_locks and upsert.called

    def test_second_lock_on_the_same_chart_is_a_409(self):
        sess = S()
        self._put(sess)
        assert self._put(sess, want="bull")[0].status_code == 409

    def test_not_your_session_is_a_404(self):
        assert self._put(S(user_id="other"))[0].status_code == 404

    def test_equity_session_chart_is_a_400(self):
        assert self._put(S(instrument_type="equity", right=None), right="CE")[0].status_code == 400

    @pytest.mark.parametrize("body", [{"interval_secs": 600}, {"want": "red"}, {"right": "XX"}])
    def test_bad_body_is_a_422(self, body):
        assert self._put(S(), **body)[0].status_code == 422

    def test_there_is_no_way_to_remove_a_lock(self):
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=S()):
            for method in ("delete", "put"):
                resp = getattr(TestClient(app), method)("/api/guardrails/bar-lock?session_id=" + SID, headers=HEADERS)
                assert resp.status_code in (405, 422)


@pytest.mark.asyncio
@pytest.mark.usefixtures("clean_orders")
class TestOrderRoute:
    async def _place(self, **overrides):
        from tests.test_guardrail_timing import _call, _route_session
        session = _route_session(0, guardrail_timing_enabled=False, instrument_type="equity", right=None, **overrides)
        session.symbol = "NIFTY"
        body = {"session_id": "timing-guardrail-session", "side": "BUY", "order_type": "LIMIT", "limit_price": 100.0, "quantity": 10}
        return await _call("POST", "/api/orders", session, body)

    async def test_locked_underlying_refuses_an_entry(self):
        resp = await self._place(chart_bar_locks={"UL": {"want": "bear", "interval_secs": 180, "armed_at": 0}})
        assert resp.status_code == 403 and resp.json()["detail"].startswith("GUARDRAIL:BARLOCK:")

    async def test_no_lock_places(self):
        resp = await self._place(chart_bar_locks={})
        assert resp.status_code == 200, resp.text


from tests.test_guardrail_timing import clean_orders  # noqa: E402,F401  (stubs the order and wallet writes)
