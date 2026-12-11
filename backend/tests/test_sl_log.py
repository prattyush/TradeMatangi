"""Phase 28 S39 — the stoploss log: every stoploss set or moved is recorded in the background and never slows an order."""
import time
from unittest.mock import patch

import boto3
import pytest
from moto import mock_aws

from app.models.schemas import OrderType, TradeSide
from app.services import order_service as svc
from app.services import sl_log_service as log

SESSION = "sl-log-session"
DATE = "2026-12-11"


@pytest.fixture(autouse=True)
def clean():
    svc.clear_session(SESSION)
    yield
    svc.clear_session(SESSION)


@pytest.fixture(autouse=True)
def no_db():
    with patch("app.services.order_service._write_order_to_db"), \
         patch("app.services.wallet_service.debit"), \
         patch("app.services.wallet_service.credit"):
        yield


@pytest.fixture
def events(monkeypatch):
    got = []
    monkeypatch.setattr(log, "_write_batch", lambda items: got.extend(items))
    return got


def drain(events):
    assert log.flush(3.0)
    return events


def stop(price=100.0, qty=10, ts=1000, side=TradeSide.SELL, **kw):
    return svc.place_order(SESSION, "NIFTY", side, OrderType.STOPLOSS, qty, ts, DATE, trigger_price=price, right="CE", strike=24000, **kw)


def entry(limit=110.0, sl=100.0, ts=1000):
    return svc.place_order(SESSION, "NIFTY", TradeSide.BUY, OrderType.LIMIT, 10, ts, DATE, limit_price=limit, right="CE", strike=24000, entry_sl_price=sl)


def test_a_stoploss_order_is_logged_as_placed(events):
    order = stop(95.5)
    rows = drain(events)
    assert len(rows) == 1
    row = rows[0]
    assert row["kind"] == "placed" and row["order_id"] == order.order_id and float(row["price"]) == 95.5
    assert row["session_id"] == SESSION and row["right"] == "CE" and row["strike"] == "24000" and row["side"] == "SELL" and row["qty"] == 10
    assert row["ts"] == 1000   # no live session, so the order's own created_at stands in for the session clock


def test_an_entry_with_use_as_sl_logs_the_entry_stop(events):
    order = entry(sl=101.0)
    rows = drain(events)
    assert [r["kind"] for r in rows] == ["entry_sl"] and float(rows[0]["price"]) == 101.0 and rows[0]["order_id"] == order.order_id


def test_a_plain_entry_and_a_target_log_nothing(events):
    svc.place_order(SESSION, "NIFTY", TradeSide.BUY, OrderType.LIMIT, 1, 1, DATE, limit_price=100.0)
    svc.place_order(SESSION, "NIFTY", TradeSide.SELL, OrderType.TARGET, 1, 1, DATE, trigger_price=130.0)
    assert drain(events) == []


def test_moving_a_stop_logs_the_old_and_new_price_and_a_no_op_logs_nothing(events):
    order = stop(95.0)
    svc.update_order(SESSION, order.order_id, DATE, trigger_price=90.0)
    svc.update_order(SESSION, order.order_id, DATE, trigger_price=90.0)      # same price: nothing new
    svc.update_order(SESSION, order.order_id, DATE, quantity=5)               # size only: nothing new
    rows = drain(events)
    assert [r["kind"] for r in rows] == ["placed", "moved"]
    assert float(rows[1]["price"]) == 90.0 and float(rows[1]["prev_price"]) == 95.0
    assert rows[0]["event_id"] < rows[1]["event_id"]


def test_a_target_edit_is_not_a_stop_move(events):
    target = svc.place_order(SESSION, "NIFTY", TradeSide.SELL, OrderType.TARGET, 1, 1, DATE, trigger_price=130.0)
    svc.update_order(SESSION, target.order_id, DATE, trigger_price=140.0)
    assert drain(events) == []


def test_converting_to_and_from_a_stoploss(events):
    limit = svc.place_order(SESSION, "NIFTY", TradeSide.SELL, OrderType.LIMIT, 1, 1, DATE, limit_price=98.0)
    svc.convert_order(SESSION, limit.order_id, OrderType.STOPLOSS, DATE)
    svc.convert_order(SESSION, limit.order_id, OrderType.TARGET, DATE, price=140.0)
    rows = drain(events)
    assert [r["kind"] for r in rows] == ["placed", "cancelled"]
    assert float(rows[0]["price"]) == 98.0 and float(rows[1]["price"]) == 98.0


def test_cancelling_a_stop_is_logged_and_cancelling_another_order_is_not(events):
    order = stop(95.0)
    other = svc.place_order(SESSION, "NIFTY", TradeSide.BUY, OrderType.LIMIT, 1, 1, DATE, limit_price=100.0)
    svc.cancel_order(SESSION, order.order_id, DATE)
    svc.cancel_order(SESSION, other.order_id, DATE)
    assert [r["kind"] for r in drain(events)] == ["placed", "cancelled"]


def test_the_session_clock_is_used_when_the_session_is_live(events, monkeypatch):
    class Live:
        current_time = "1765000123"
        session_type = "paper"
    monkeypatch.setattr("app.services.simulation.get_session", lambda sid: Live() if sid == SESSION else None)
    stop(95.0, ts=5)
    row = drain(events)[0]
    assert row["ts"] == 1765000123 and row["session_type"] == "paper"


def test_a_slow_database_does_not_slow_the_order(monkeypatch):
    monkeypatch.setattr(log, "_write_batch", lambda items: time.sleep(0.6))
    started = time.perf_counter()
    stop(95.0)
    assert time.perf_counter() - started < 0.3
    log.flush(3.0)


def test_a_failed_write_never_fails_an_order_and_the_log_recovers(monkeypatch):
    got = []
    state = {"fail": True}

    def write(items):
        if state["fail"]:
            raise RuntimeError("database down")
        got.extend(items)
    monkeypatch.setattr(log, "_write_batch", write)
    order = stop(95.0)
    assert order.trigger_price == 95.0
    assert log.flush(3.0)
    state["fail"] = False
    stop(94.0)
    assert log.flush(3.0) and [float(r["price"]) for r in got] == [94.0]


def test_a_full_queue_drops_the_event_instead_of_blocking(monkeypatch):
    import queue
    full = queue.Queue(maxsize=1)
    full.put({"x": 1})
    monkeypatch.setattr(log, "_queue", full)
    monkeypatch.setattr(log, "_ensure_worker", lambda: None)
    started = time.perf_counter()
    stop(95.0)                      # must neither raise nor wait
    assert time.perf_counter() - started < 0.2


def test_the_log_can_be_switched_off(events, monkeypatch):
    monkeypatch.setattr(log, "enabled", False)
    stop(95.0)
    assert drain(events) == []


def test_rows_are_stored_and_read_back_from_the_table(monkeypatch):
    with mock_aws():
        db = boto3.resource("dynamodb", region_name="us-east-1", aws_access_key_id="fake", aws_secret_access_key="fake")
        client = boto3.client("dynamodb", region_name="us-east-1", aws_access_key_id="fake", aws_secret_access_key="fake")
        monkeypatch.setattr("app.services.db.get_dynamodb_resource", lambda: db)
        monkeypatch.setattr("app.services.db.get_dynamodb_client", lambda: client)
        monkeypatch.setattr(log, "_ensured", False)
        monkeypatch.setattr(log, "_write_batch", _real_write)
        monkeypatch.setattr(log, "events_for_session", _real_read)
        order = stop(95.0)
        svc.update_order(SESSION, order.order_id, DATE, trigger_price=90.0)
        assert log.flush(3.0)
        rows = log.events_for_session(SESSION)
        assert [r["kind"] for r in rows] == ["placed", "moved"]
        assert float(rows[1]["price"]) == 90.0 and rows[0]["session_id"] == SESSION
        assert log.events_for_session("another-session") == []


_real_write = log._write_batch
_real_read = log.events_for_session


def test_a_strategy_moving_the_stop_is_logged(events):
    """BreakEven, RiskFreeTarget, AggressiveStoploss and the underlying stop all move a stop through _update_exit_order_price."""
    from types import SimpleNamespace
    from app.services import strategy_service
    order = stop(95.0)
    session = SimpleNamespace(session_id=SESSION, date=DATE, session_type="sim")
    strategy_service._update_exit_order_price(session, order, 101.5)
    rows = drain(events)
    assert [r["kind"] for r in rows] == ["placed", "moved"] and float(rows[1]["price"]) == 101.5
