"""Label before restart (Phase 28, Sprint 4).

A user can tick Replay, Stepwise and Paper in the guardrail settings. While a ticked type is on, a *new* session of that type is
refused when an earlier finished session of the same type still has a closed round trip without a label, so the previous run is
reviewed before the next one begins. Real trading is never gated and never counted.

Only sessions created after the box was ticked count (``guardrail_labels_<type>_since``, written by the server), so old history can
never lock the user out. Nothing here touches an order, a fill or a label. It runs at session start only; a read failure lets the
start through (logged), because a storage outage must not lock trading.
"""
from __future__ import annotations

import logging
import time

from fastapi import HTTPException

logger = logging.getLogger(__name__)

GATED_TYPES = ("sim", "stepwise", "paper")
TYPE_LABELS = {"sim": "Replay", "stepwise": "Stepwise", "paper": "Paper"}
MAX_NAMED = 3

# Sessions already found finished and fully labelled: they cannot gain an unlabelled trade, so they are not read again.
_complete: set[str] = set()


def stamp_label_baselines(updates: dict, current: dict, now_ms: int | None = None) -> None:
    """In-place on a settings update: a type switched off to on gets the time stamp, a type switched off clears it. The client never
    sends the stamps; anything it did send is dropped."""
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    for kind in GATED_TYPES:
        flag, since = f"guardrail_labels_{kind}", f"guardrail_labels_{kind}_since"
        updates.pop(since, None)
        if flag not in updates:
            continue
        was_on = current.get(flag) is True and int(current.get(since) or 0) > 0
        if updates[flag] is True:
            updates[since] = int(current.get(since) or 0) if was_on else now_ms
        else:
            updates[since] = 0


def _is_running(session_id: str) -> bool:
    from app.services import simulation as sim_svc
    live = sim_svc.get_session(session_id)
    return live is not None and live.state != sim_svc.SimulationState.ENDED


def _own_sessions(user_id: str) -> list[dict]:
    from app.services.db import get_dynamodb_resource
    from boto3.dynamodb.conditions import Key
    table = get_dynamodb_resource().Table("Sessions")
    params = {"IndexName": "UserIdIndex", "KeyConditionExpression": Key("user_id").eq(user_id)}
    items: list[dict] = []
    while True:
        page = table.query(**params)
        items.extend(page.get("Items", []))
        if not page.get("LastEvaluatedKey"):
            return [s for s in items if s.get("user_id") == user_id]
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def unlabelled_sessions(user_id: str, session_type: str, since_ms: int) -> list[dict]:
    """Finished sessions of ``session_type`` created at or after ``since_ms`` with closed round trips that have no label, newest first:
    ``[{session_id, date, symbol, session_type, unlabelled}]``."""
    from app.services.performance_service import load_session_cycles
    rows = []
    for s in _own_sessions(user_id):
        if (s.get("session_type", "sim") != session_type or s.get("trading_style", "intraday") == "swing" or s.get("practice")
                or s.get("record_type") or str(s.get("session_id", "")).startswith("broker-day:")
                or int(s.get("created_at") or 0) < since_ms or s["session_id"] in _complete or _is_running(s["session_id"])):
            continue
        cycles = load_session_cycles(s, include_labels=True)
        missing = sum(1 for c in cycles if c.get("state") == "closed" and not c.get("label"))
        if missing:
            rows.append({"session_id": s["session_id"], "date": s.get("date", ""), "symbol": s.get("symbol", ""), "session_type": session_type, "unlabelled": missing})
        else:
            _complete.add(s["session_id"])
    return sorted(rows, key=lambda r: (r["date"], r["session_id"]), reverse=True)


def reason(rows: list[dict], session_type: str) -> str:
    named = ", ".join(f"{r['date']} {r['symbol']} ({r['unlabelled']} unlabelled)" for r in rows[:MAX_NAMED])
    more = f" and {len(rows) - MAX_NAMED} more" if len(rows) > MAX_NAMED else ""
    return (f"LABELS: label every trade of your earlier {TYPE_LABELS[session_type]} sessions before starting another: "
            f"{named}{more}. Open Analysis > Label Trades, then start again.")


def enforce_labels_before_start(user_id: str, session_type: str, settings: dict | None = None) -> None:
    """Raise the 403 the UI shows when a new session of ``session_type`` must wait for labels. No-op for Real and for a type that is
    not ticked."""
    if session_type not in GATED_TYPES:
        return
    if settings is None:
        from app.services import user_settings_service
        settings = user_settings_service.get_settings(user_id)
    if settings.get(f"guardrail_labels_{session_type}") is not True:
        return
    since = int(settings.get(f"guardrail_labels_{session_type}_since") or 0)
    if since <= 0:
        return  # ticked before the baseline existed: nothing counts until it is saved again
    try:
        rows = unlabelled_sessions(user_id, session_type, since)
    except Exception:
        logger.exception("Label guardrail could not read sessions for %s; letting the start through", user_id)
        return
    if rows:
        raise HTTPException(status_code=403, detail=f"GUARDRAIL:{reason(rows, session_type)}")
