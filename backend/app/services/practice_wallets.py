"""Separate dated Paper and Replay/Stepwise funds; no legacy/Real seeding."""
from datetime import date as calendar_date, datetime
from decimal import Decimal
from math import isfinite
import logging
import time
from zoneinfo import ZoneInfo

from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError
from fastapi import HTTPException
from app.request_logging import current_request_id

logger = logging.getLogger(__name__)


def kind_for(date, mode=None):
    calendar_date.fromisoformat(date)
    if mode is not None and not isinstance(mode, str):
        mode = None  # FastAPI Query defaults on internal/direct calls.
    if mode is None:
        return "paper" if date == datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat() else "sim"
    if mode not in ("paper", "sim", "replay", "stepwise"):
        raise ValueError("Practice wallet mode must be paper, replay or stepwise")
    # Replay, Stepwise and Paper each have their own dated wallet (sim:<date>, stepwise:<date>, paper:<date>).
    return {"paper": "paper", "stepwise": "stepwise"}.get(mode, "sim")


def kind_for_session_type(session_type):
    """Wallet kind a new session of this type uses: Paper, Stepwise and Replay (``sim``) each have their own."""
    return {"paper": "paper", "stepwise": "stepwise"}.get(session_type, "sim")


def ledger_kind_of(ledger_id, default="sim"):
    """``sim`` / ``stepwise`` / ``paper`` from a ledger id such as ``stepwise:2026-11-10``."""
    prefix = (ledger_id or "").split(":", 1)[0]
    return prefix if prefix in ("sim", "stepwise", "paper") else default


def table():
    from app.services.paper_wallet import _table
    return _table()


def storage_error(exc):
    logger.error("Dated practice wallet storage failed", exc_info=(type(exc), exc, exc.__traceback__))
    raise HTTPException(503, "Practice wallet storage unavailable; no balance update confirmed") from exc


def pages(source, method, **params):
    rows = []
    while True:
        started = time.monotonic()
        logger.debug("wallet_storage_start request_id=%s operation=%s table=%s", current_request_id.get(), method, getattr(source, "name", "unknown"))
        response = getattr(source, method)(**params)
        duration_ms = (time.monotonic() - started) * 1000
        logger.log(logging.WARNING if duration_ms >= 1000 else logging.DEBUG,
            "wallet_storage_complete request_id=%s operation=%s table=%s duration_ms=%.1f scanned=%s returned=%s more_pages=%s",
            current_request_id.get(), method, getattr(source, "name", "unknown"), duration_ms, response.get("ScannedCount"), response.get("Count"), bool(response.get("LastEvaluatedKey")))
        rows.extend(response.get("Items", []))
        if not response.get("LastEvaluatedKey"):
            return rows
        params["ExclusiveStartKey"] = response["LastEvaluatedKey"]


def previous_balance(db, user, date, kind):
    from app.services import wallet_service
    amount = Decimal(str(wallet_service.DEFAULT_BALANCE))
    params = dict(KeyConditionExpression=Key("user_id").eq(user) & Key("ledger_id").between(f"{kind}:0000", f"{kind}:{date}"),
        ConsistentRead=True, ScanIndexForward=False, Limit=50)
    while True:
        response = db.query(**params)
        prior = next((row for row in response.get("Items", [])
            if row.get("date", "") < date and row.get("ledger_id") == f"{kind}:{row.get('date')}"
            and "current_balance" in row), None)
        if prior:
            return prior["current_balance"]
        if not response.get("LastEvaluatedKey"):
            return amount
        params["ExclusiveStartKey"] = response["LastEvaluatedKey"]


def read(user, date, kind):
    """Existing date wins. Only an earlier wallet of the same kind can seed it."""
    logger.debug("wallet_balance_read request_id=%s kind=%s date=%s", current_request_id.get(), kind, date)
    try:
        db = table()
        key = {"user_id": user, "ledger_id": f"{kind}:{date}"}
        item = db.get_item(Key=key, ConsistentRead=True).get("Item")
        if item is None:
            amount = previous_balance(db, user, date, kind)
            try:
                db.put_item(Item={**key, "date": date, "ledger_kind": kind, "current_balance": amount,
                    "initial_balance": amount, "activity_revision": 0}, ConditionExpression="attribute_not_exists(user_id)")
            except ClientError as exc:
                if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                    raise
            item = db.get_item(Key=key, ConsistentRead=True)["Item"]
        # A viewer read may finish after a debit; never replace live funds here.
        return item
    except HTTPException:
        raise
    except Exception as exc:
        storage_error(exc)


def claims(user, date):
    return pages(table(), "query", KeyConditionExpression=Key("user_id").eq(user) & Key("ledger_id").begins_with(f"paper:{date}:session:"), ConsistentRead=True)


def blocked(user, date, kind):
    """Only an active Day run using this dated practice ledger blocks reset."""
    from app.services import simulation

    target = f"{kind}:{date}"
    for session in list(simulation._sessions.values()):
        if (
            session.user_id != user
            or session.state == simulation.SimulationState.ENDED
            or session.session_type == "real"
            or getattr(session, "trading_style", "intraday") == "swing"
        ):
            continue
        ledger = getattr(session, "wallet_ledger_id", None)
        if not ledger:
            # A session saved before Stepwise had its own wallet has no ledger id and used the Replay one.
            session_kind = "paper" if session.session_type == "paper" else "sim"
            ledger = f"{session_kind}:{session.date}"
        if ledger == target:
            return "Wallet cannot be changed while a session is on; stop it first"
    return None


def begin_start(user, date, kind="sim"):
    """Revision handoff makes a Replay / Stepwise start and reset mutually exclusive."""
    read(user, date, kind)
    try:
        record = table().update_item(Key={"user_id": user, "ledger_id": f"{kind}:{date}"},
            UpdateExpression="ADD activity_revision :one", ExpressionAttributeValues={":one": 1},
            ReturnValues="ALL_NEW")["Attributes"]
        # A reset can complete between initialization and this revision claim.
        from app.services import wallet_service
        wallet_service._ledgers[(user, f"{kind}:{date}")] = float(record["current_balance"])
        return int(record["activity_revision"])
    except Exception as exc:
        storage_error(exc)


def confirm_start(user, date, revision, kind="sim"):
    # The provisional session must already be durably visible before this CAS.
    try:
        table().update_item(Key={"user_id": user, "ledger_id": f"{kind}:{date}"},
            UpdateExpression="ADD activity_revision :one", ConditionExpression="activity_revision = :revision",
            ExpressionAttributeValues={":one": 1, ":revision": revision})
    except ClientError as exc:
        if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
            raise HTTPException(409, "Wallet changed during startup; retry with the latest dated balance") from exc
        storage_error(exc)
    except Exception as exc:
        storage_error(exc)


def reset(user, date, kind, amount):
    from app.services import wallet_service
    if not isfinite(amount) or amount <= 0:
        raise HTTPException(422, "Wallet amount must be positive and finite")
    record = read(user, date, kind)
    reason = blocked(user, date, kind)
    if reason:
        raise HTTPException(409, reason)
    try:
        from app.services.db import get_dynamodb_client
        from boto3.dynamodb.types import TypeSerializer
        encode = lambda row: {key: TypeSerializer().serialize(value) for key, value in row.items()}
        revision = int(record.get("activity_revision") or 0)
        value = Decimal(str(round(amount, 2)))
        tx = [{"Update": {"TableName": "WalletLedgers", "Key": encode({"user_id": user, "ledger_id": f"{kind}:{date}"}),
            "UpdateExpression": "SET current_balance = :amount, initial_balance = :amount, reset_at = :now, activity_revision = :next",
            "ConditionExpression": "activity_revision = :old OR (attribute_not_exists(activity_revision) AND :old = :zero)",
            "ExpressionAttributeValues": encode({":amount": value, ":now": int(time.time() * 1000), ":old": revision, ":zero": 0, ":next": revision + 1})}}]
        if kind == "paper":
            now = int(time.time())
            for claim in claims(user, date):
                if int(claim.get('claim_until') or 0) >= now or int(claim.get('engine_until') or 0) >= now:
                    raise HTTPException(409, "Paper session is starting or running; stop it before resetting")
                if claim.get('claim_token'):
                    # Only actual expired preparations need cleanup. Clearing a
                    # token fences its late owner before the wallet CAS; a new
                    # claimant changes activity_revision and makes reset fail.
                    table().update_item(Key={'user_id':user,'ledger_id':claim['ledger_id']},
                        UpdateExpression='REMOVE claim_token, claim_until',
                        ConditionExpression='claim_token = :token AND claim_until < :now',
                        ExpressionAttributeValues={':token':claim['claim_token'],':now':now})
        get_dynamodb_client().transact_write_items(TransactItems=tx)
        wallet_service._ledgers[(user, f"{kind}:{date}")] = float(value)
        return float(value)
    except ClientError as exc:
        if exc.response["Error"]["Code"] in ("TransactionCanceledException", "ConditionalCheckFailedException"):
            raise HTTPException(409, "Wallet/session changed during reset; refresh and retry after stopping any session") from exc
        storage_error(exc)
    except HTTPException:
        raise
    except Exception as exc:
        storage_error(exc)
