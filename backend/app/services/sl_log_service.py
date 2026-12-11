"""
Stoploss log — an append-only history of every stoploss a trader sets or moves (Phase 28, Sprint 39).

Why: an Order row keeps only its CURRENT trigger price, so the first stoploss of a position and any later widening cannot be
rebuilt afterwards. The Risk Reward Measurement (Sprints 40 to 42) is derived from this log when it is read.

Table (created lazily, like DayNotes; also in scripts/setup-dynamodb-tables.py)
  StopLossLog  PK session_id, SK event_id  (``<wall ms, 13 digits>#<counter, 6 digits>#<4 random hex>``: unique and in write order)

One row per event:
  kind          entry_sl   the stop attached to an ENTRY order ("Use as SL"); written when the entry order is placed
                placed      a STOPLOSS order was created (or an order was converted into one)
                moved       a pending stoploss order's trigger price changed
                cancelled   a stoploss order was cancelled or converted away from a stoploss
  order_id      the entry order (entry_sl) or the stoploss order
  ts            the SESSION clock (IST-as-UTC epoch seconds, like every other chart time); falls back to the order's created_at
  price         the trigger price after the event; prev_price the price before it (moved only)
  symbol/right/strike/expiry/side/qty/group_id/source/session_type   enough to match the event to a round trip later

HARD RULE: record() runs inside order placement, edit and cancel, which are latency-critical (and real-trading) paths. It only
builds a small dict and puts it on an in-process queue; one daemon thread does the DynamoDB writes. It never raises, never blocks
and a failed write is logged and dropped: the log must never slow down or fail an order. Orders that are created without going
through place_order (real broker-recovery stops, external broker orders) are not logged; the entry_sl event already holds the
trader's intent, and a stop edited in the broker's own app is only seen when the order is reconciled.
"""
from __future__ import annotations

import itertools
import logging
import os
import queue
import threading
import time
from decimal import Decimal

logger = logging.getLogger(__name__)

TABLE = "StopLossLog"
KINDS = ("entry_sl", "placed", "moved", "cancelled")
_QUEUE_MAX = 20000
_BATCH = 25

_queue: "queue.Queue[dict]" = queue.Queue(maxsize=_QUEUE_MAX)
_counter = itertools.count()
_worker: threading.Thread | None = None
_worker_lock = threading.Lock()
_ensured = False
#: Set False to switch the log off (tests that do not care, or an emergency off switch: SL_LOG_ENABLED=0).
enabled = os.getenv("SL_LOG_ENABLED", "1") != "0"


def _dec(value) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(round(float(value), 6)))
    except (TypeError, ValueError):
        return None


def _session_clock(session_id: str, fallback: int | None) -> int | None:
    """The session's own clock in IST-as-UTC seconds (a string on the session object), else the order's created_at."""
    try:
        from app.services.simulation import get_session
        session = get_session(session_id)
        raw = getattr(session, "current_time", None)
        if raw is not None:
            value = int(float(raw))
            if value > 0:
                return value
    except Exception:
        pass
    return int(fallback) if fallback else None


def _session_type(session_id: str) -> str | None:
    try:
        from app.services.simulation import get_session
        return getattr(get_session(session_id), "session_type", None)
    except Exception:
        return None


def build_item(order, kind: str, price, prev_price=None, ts: int | None = None, order_id: str | None = None) -> dict:
    """The row for one event. Pure apart from reading the session clock; no I/O."""
    now_ms = int(time.time() * 1000)
    item = {
        "session_id": order.session_id,
        "event_id": f"{now_ms:013d}#{next(_counter) % 1_000_000:06d}#{os.urandom(2).hex()}",
        "user_id": order.user_id,
        "kind": kind,
        "order_id": order_id or order.order_id,
        "ts": ts if ts is not None else _session_clock(order.session_id, getattr(order, "created_at", None)),
        "wall_ms": now_ms,
        "price": _dec(price),
        "prev_price": _dec(prev_price),
        "symbol": order.symbol,
        "right": order.right,
        "strike": str(order.strike) if order.strike is not None else None,
        "expiry": order.expiry,
        "side": getattr(order.side, "value", order.side),
        "qty": int(order.quantity) if order.quantity is not None else None,
        "group_id": order.group_id,
        "source": order.source,
        "session_type": _session_type(order.session_id),
    }
    return {k: v for k, v in item.items() if v is not None}


def record(order, kind: str, price, prev_price=None, ts: int | None = None, order_id: str | None = None) -> None:
    """Queue one event. Never raises, never blocks."""
    if not enabled:
        return
    try:
        if kind not in KINDS or price is None:
            return
        item = build_item(order, kind, price, prev_price, ts, order_id)
        _ensure_worker()
        _queue.put_nowait(item)
    except queue.Full:
        logger.warning("sl_log queue full; dropped %s for order %s", kind, getattr(order, "order_id", "?"))
    except Exception:
        logger.exception("sl_log record failed (ignored)")


def _ensure_worker() -> None:
    global _worker
    if _worker is not None and _worker.is_alive():
        return
    with _worker_lock:
        if _worker is not None and _worker.is_alive():
            return
        _worker = threading.Thread(target=_run, name="sl-log-writer", daemon=True)
        _worker.start()


def _ensure_table() -> None:
    global _ensured
    if _ensured:
        return
    from app.services.db import get_dynamodb_client, get_dynamodb_resource
    if TABLE not in set(get_dynamodb_resource().meta.client.list_tables()["TableNames"]):
        client = get_dynamodb_client()
        client.create_table(
            TableName=TABLE, BillingMode="PAY_PER_REQUEST",
            KeySchema=[{"AttributeName": "session_id", "KeyType": "HASH"}, {"AttributeName": "event_id", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": "session_id", "AttributeType": "S"}, {"AttributeName": "event_id", "AttributeType": "S"}],
        )
        client.get_waiter("table_exists").wait(TableName=TABLE)
        logger.info("Created %s table", TABLE)
    _ensured = True


def _write_batch(items: list[dict]) -> None:
    """The only place that touches DynamoDB. Tests replace it."""
    from app.services.db import get_dynamodb_resource
    _ensure_table()
    table = get_dynamodb_resource().Table(TABLE)
    with table.batch_writer() as batch:
        for item in items:
            batch.put_item(Item=item)


def _run() -> None:
    while True:
        first = _queue.get()
        batch = [first]
        try:
            while len(batch) < _BATCH:
                batch.append(_queue.get_nowait())
        except queue.Empty:
            pass
        try:
            _write_batch(batch)
        except Exception:
            logger.exception("sl_log write failed; dropped %d event(s)", len(batch))
        finally:
            for _ in batch:
                _queue.task_done()


def flush(timeout: float = 5.0) -> bool:
    """Wait until everything queued has been written (tests, shutdown). True when drained."""
    end = time.time() + timeout
    while time.time() < end:
        if _queue.unfinished_tasks == 0:
            return True
        time.sleep(0.01)
    return _queue.unfinished_tasks == 0


def events_for_session(session_id: str) -> list[dict]:
    """Every logged event of a session in write order (used by the R:R derivation, Sprint 40)."""
    from boto3.dynamodb.conditions import Key
    from app.services.db import get_dynamodb_resource
    try:
        _ensure_table()
        table = get_dynamodb_resource().Table(TABLE)
        rows, kwargs = [], {"KeyConditionExpression": Key("session_id").eq(session_id)}
        while True:
            page = table.query(**kwargs)
            rows.extend(page.get("Items", []))
            if not page.get("LastEvaluatedKey"):
                break
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
        return rows
    except Exception:
        logger.exception("sl_log read failed for %s", session_id)
        return []
