"""Offline DynamoDB maintenance. Never imported by request/session flows."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
from datetime import datetime, timezone

from boto3.dynamodb.types import TypeDeserializer

SESSION_TABLES = ("Trades", "Orders", "Strategies", "TradeLabels", "BehaviorMarks", "VideoLinks", "WhatIfScenarios", "EventSnapshots", "AICommands", "AIDecisionLog", "BrokerProtectionRecovery")
CREATE_FIELDS = ("TableName", "KeySchema", "AttributeDefinitions", "GlobalSecondaryIndexes", "LocalSecondaryIndexes")


def pages(client, operation, **params):
    rows = []
    while True:
        page = getattr(client, operation)(**params)
        rows.extend(page.get("Items", []))
        if not page.get("LastEvaluatedKey"):
            return rows
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def tables(client):
    return [name for page in client.get_paginator("list_tables").paginate() for name in page["TableNames"]]


def native(item):
    return {k: TypeDeserializer().deserialize(v) for k, v in item.items()}


def query(client, table, field, value):
    # Offline admin tool: the backend is stopped, so eventually consistent reads
    # are safe and avoid DynamoDB Local's slow strongly-consistent scans.
    return pages(client, "query", TableName=table, ConsistentRead=False,
                 KeyConditionExpression="#k = :v", ExpressionAttributeNames={"#k": field},
                 ExpressionAttributeValues={":v": {"S": value}})


def scan_equal(client, table, field, value):
    return pages(client, "scan", TableName=table, ConsistentRead=False,
                 FilterExpression="#k = :v", ExpressionAttributeNames={"#k": field},
                 ExpressionAttributeValues={":v": {"S": value}})


# Session-scoped GSIs used to avoid full-table scans. Keys are table names and
# values are the GSI whose hash key is session_id.
SESSION_GSI = {"Strategies": "SessionIdIndex", "AICommands": "SessionCommandsIndex"}


def query_index(client, table, index, field, value, schema=None):
    """Query a GSI by attribute instead of scanning. Falls back to a consistent
    scan when the index is absent (test/local tables created without it)."""
    schema = schema or client.describe_table(TableName=table)["Table"]
    if index not in {i["IndexName"] for i in schema.get("GlobalSecondaryIndexes", [])}:
        return scan_equal(client, table, field, value)
    return pages(client, "query", TableName=table, IndexName=index,
                 KeyConditionExpression="#k = :v", ExpressionAttributeNames={"#k": field},
                 ExpressionAttributeValues={":v": {"S": value}})


def key_for(schema, item):
    return {k["AttributeName"]: item[k["AttributeName"]] for k in schema["KeySchema"]}


def get(client, table, schema, item):
    return client.get_item(TableName=table, Key=key_for(schema, item), ConsistentRead=True).get("Item")


def same_item(left, right):
    """Equal as DynamoDB items, comparing numbers by value: DynamoDB Local can hand back ``10500.0`` for a row it stored as
    ``10500`` after a rewrite (and the reverse), which is the same number."""
    from decimal import Decimal
    def norm(value):
        if isinstance(value, dict):
            if set(value) == {"N"}:
                return {"N": str(Decimal(value["N"]).normalize())}
            return {k: norm(v) for k, v in value.items()}
        if isinstance(value, list):
            return [norm(v) for v in value]
        return value
    return norm(left) == norm(right)


def _pack(value):
    if isinstance(value, bytes):
        return {"__bytes__": base64.b64encode(value).decode("ascii")}
    if isinstance(value, dict):
        return {k: _pack(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_pack(v) for v in value]
    return value


def _unpack(value):
    if isinstance(value, dict):
        if set(value) == {"__bytes__"}:
            return base64.b64decode(value["__bytes__"], validate=True)
        return {k: _unpack(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_unpack(v) for v in value]
    return value


def target(client):
    return {"endpoint": client.meta.endpoint_url, "region": client.meta.region_name}


def save_backup(client, changes, directory, label, table_names=()):
    """Write exclusively, flush to disk, re-read and verify before any mutation."""
    names = sorted({c["table"] for c in changes} | set(table_names))
    schemas = {n: client.describe_table(TableName=n)["Table"] for n in names}
    definitions = {n: {k: v for k, v in s.items() if k in CREATE_FIELDS} for n, s in schemas.items()}
    # Restore definitions contain only CreateTable fields, without runtime metadata.
    for definition in definitions.values():
        for field in ("GlobalSecondaryIndexes", "LocalSecondaryIndexes"):
            if not definition.get(field):
                definition.pop(field, None)
                continue
            if field in definition:
                definition[field] = [{k: index[k] for k in ("IndexName", "KeySchema", "Projection")}
                                     for index in definition[field]]
    payload = _pack({"version": 1, "created_at": datetime.now(timezone.utc).isoformat(),
                     "target": target(client), "schemas": definitions,
                     "table_arns": {n: s["TableArn"] for n, s in schemas.items()}, "changes": changes})
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    envelope = {"sha256": hashlib.sha256(encoded).hexdigest(), "payload": payload}
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ") + "-" + label + ".json")
    with open(path, "x", encoding="utf-8", opener=lambda p, flags: os.open(p, flags, 0o600)) as stream:
        json.dump(envelope, stream)
        stream.flush()
        os.fsync(stream.fileno())
    if load_backup(path) != _unpack(payload):
        raise RuntimeError("Backup verification failed; nothing deleted")
    return path


def load_backup(path):
    envelope = json.loads(Path(path).read_text())
    encoded = json.dumps(envelope["payload"], sort_keys=True, separators=(",", ":")).encode()
    if hashlib.sha256(encoded).hexdigest() != envelope["sha256"]:
        raise ValueError("Backup checksum mismatch")
    data = _unpack(envelope["payload"])
    if data["version"] != 1:
        raise ValueError("Unsupported backup version")
    return data


def check_target(client, backup):
    if target(client) != backup["target"]:
        raise ValueError("Backup targets a different endpoint/region")
    existing = set(tables(client))
    for name, arn in backup["table_arns"].items():
        if name in existing and client.describe_table(TableName=name)["Table"]["TableArn"] != arn:
            raise ValueError(f"Backup table/account differs: {name}")


def restore(client, backup):
    """Preflight every record before writing. Idempotent after partial restore."""
    check_target(client, backup)
    existing = set(tables(client))
    for change in backup["changes"]:
        name = change["table"]
        if change["before"] is None:
            continue  # a row the change created: restoring deletes it, whatever it holds now
        current = get(client, name, backup["schemas"][name], change["before"]) if name in existing else None
        if current is not None and not same_item(current, change["before"]) and not same_item(current, change.get("after")):
            raise ValueError(f"Restore conflict in {name}: {key_for(backup['schemas'][name], change['before'])}")
    for name, schema in backup["schemas"].items():
        if name not in existing:
            client.create_table(**schema, BillingMode="PAY_PER_REQUEST")
            client.get_waiter("table_exists").wait(TableName=name)
    # References first, Sessions last; the backend must remain stopped.
    for change in sorted(backup["changes"], key=lambda c: c["table"] == "Sessions"):
        if change["before"] is None:
            client.delete_item(TableName=change["table"], Key=key_for(backup["schemas"][change["table"]], change["after"]))
        else:
            client.put_item(TableName=change["table"], Item=change["before"])
    for change in backup["changes"]:
        schema = backup["schemas"][change["table"]]
        if change["before"] is None:
            if get(client, change["table"], schema, change["after"]) is not None:
                raise RuntimeError("Restore verification failed; keep backend stopped and retry restore")
        elif not same_item(get(client, change["table"], schema, change["before"]), change["before"]):
            raise RuntimeError("Restore verification failed; keep backend stopped and retry restore")


def full_backup(client, directory):
    changes = []
    names = tables(client)
    for name in names:
        print(f"Backing up {name} ...", flush=True)
        changes.extend({"table": name, "before": row, "after": None}
                       for row in pages(client, "scan", TableName=name, ConsistentRead=True))
    return save_backup(client, changes, directory, "entire-ddb", names)


def user_id_for_email(client, email):
    """Use the existing account email index; never guess a UUID or scan users."""
    email = email.strip().lower()
    if not email or "@" not in email:
        raise ValueError("Provide a valid account email with --email")
    rows = pages(client, "query", TableName="Users", IndexName="EmailIndex",
                 KeyConditionExpression="#e = :email", ExpressionAttributeNames={"#e": "email"},
                 ExpressionAttributeValues={":email": {"S": email}})
    ids = {native(row)["user_id"] for row in rows}
    if not ids:
        raise ValueError(f"No user found for email {email} in Users.EmailIndex")
    if len(ids) != 1:
        raise ValueError(f"Multiple users found for email {email}; refusing cleanup")
    user_id = ids.pop()
    # Validate the base record, since an index update can lag behind Users.
    current = client.get_item(TableName="Users", Key={"user_id": {"S": user_id}}, ConsistentRead=True).get("Item")
    if not current or native(current).get("email") != email:
        raise ValueError("User email mapping changed; retry after the index updates")
    return user_id


def list_sessions(client, user, date):
    # Query the Sessions.UserIdIndex GSI instead of scanning the whole table.
    rows = query_index(client, "Sessions", "UserIdIndex", "user_id", user)
    return sorted([r for r in rows if native(r).get("date") == date
                   and native(r).get("session_type") == "real"
                   and native(r).get("trading_style", "intraday") == "intraday"
                   and native(r).get("record_type") not in ("real_preparation", "swing_portfolio")
                   and not native(r)["session_id"].startswith("broker-day:")],
                  key=lambda r: (str(native(r).get("created_at", "")), native(r)["session_id"]))


def session_inventory(client, selected, progress=None):
    notify = progress or (lambda message: None)
    row = native(selected)
    sid, user = row["session_id"], row["user_id"]
    available = set(tables(client))
    changes = []
    def add(name, before, after=None):
        changes.append({"table": name, "before": before, "after": after})
    for name in SESSION_TABLES:
        if name not in available:
            continue
        schema = client.describe_table(TableName=name)["Table"]
        partition = next(k["AttributeName"] for k in schema["KeySchema"] if k["KeyType"] == "HASH")
        notify(f"Reading {name} for the session ...")
        if name in SESSION_GSI:
            rows = query_index(client, name, SESSION_GSI[name], "session_id", sid, schema)
        elif partition == "session_id":
            rows = query(client, name, "session_id", sid)
        else:
            rows = scan_equal(client, name, "session_id", sid)
        notify(f"  {name}: {len(rows)} record(s)")
        for item in rows:
            add(name, item)
    if "WalletLedgers" in available and row.get("session_type") == "real":  # the real-session slot rows only exist for Real
        notify("Reading WalletLedgers for the session (full scan) ...")
        for item in scan_equal(client, "WalletLedgers", "session_id", sid):
            data = native(item)
            if data.get("owner_user_id") == user and data.get("user_id") in ("real-session-slots", "real-observe:" + user):
                add("WalletLedgers", item)
    root = row.get("broker_projection_id")
    if root:
        if not root.startswith("broker-day:") or root == sid:
            raise ValueError("Unexpected broker projection identity; refusing cleanup")
        # All aliases must be considered, including other dates/users; never delete shared facts.
        notify("Scanning Sessions for broker projection aliases ...")
        aliases = [r for r in scan_equal(client, "Sessions", "broker_projection_id", root)
                   if native(r)["session_id"] not in (sid, root)]
        notify(f"  projection aliases: {len(aliases)}")
        manifest = client.get_item(TableName="Sessions", Key={"session_id": {"S": root}}, ConsistentRead=True).get("Item")
        if aliases:
            if (manifest and native(manifest).get("owner_session_id") == sid) or any(native(a).get("broker_projection_owner") == sid for a in aliases):
                owner = sorted(aliases, key=lambda r: (str(native(r).get("created_at", "")), native(r)["session_id"]))[-1]
                new_owner = owner["session_id"]
                if manifest:
                    add("Sessions", manifest, {**manifest, "owner_session_id": new_owner})
                for alias in aliases:
                    add("Sessions", alias, {**alias, "broker_projection_owner": new_owner})
            # Only this session's archived local facts are exclusive.
            for name in ("Trades", "Orders"):
                if name in available:
                    notify(f"Reading archived {name} for this session ...")
                    for item in query(client, name, "session_id", root + ":archive:" + sid):
                        add(name, item)
        else:
            for name in ("Trades", "Orders"):
                if name not in available:
                    continue
                # Revisions have partition keys root:<uuid>; no prefix query is possible
                # on a DynamoDB hash key. This offline scan includes old revisions.
                notify(f"FULL-SCANNING {name} for projection revisions (the slow step) ...")
                items = pages(client, "scan", TableName=name, ConsistentRead=True,
                              FilterExpression="begins_with(#s, :root)", ExpressionAttributeNames={"#s": "session_id"},
                              ExpressionAttributeValues={":root": {"S": root + ":"}})
                notify(f"  {name} revisions: {len(items)} record(s)")
                for item in items:
                    add(name, item)
            if manifest:
                add("Sessions", manifest)
    notify("Reading session root")
    add("Sessions", selected)  # Logical session root is always deleted last.
    notify(f"Inventory ready: {len(changes)} record(s) to delete/change")
    return changes


def delete_inventory(client, changes, backup=None, progress=None):
    """Apply a session inventory. With a backup it must match and can be restored;
    without one (admin fast path) there is no rollback."""
    notify = progress or (lambda message: None)
    if backup is not None:
        if changes != backup["changes"]:
            raise ValueError("Deletion inventory differs from backup")
        check_target(client, backup)
        schemas = backup["schemas"]
    else:
        schemas = {name: client.describe_table(TableName=name)["Table"] for name in {c["table"] for c in changes}}
    notify(f"Verifying {len(changes)} record(s) are unchanged ...")
    for c in changes:
        if get(client, c["table"], schemas[c["table"]], c["before"]) != c["before"]:
            raise RuntimeError("Records changed after inventory; stop backend and re-list sessions")
    # Individual writes avoid unprocessed batch items and make failures explicit.
    notify(f"Deleting/updating {len(changes)} record(s) ...")
    for c in changes:
        if c["after"] is None:
            client.delete_item(TableName=c["table"], Key=key_for(schemas[c["table"]], c["before"]))
        else:
            client.put_item(TableName=c["table"], Item=c["after"])
    notify("Verifying deletion ...")
    for c in changes:
        if get(client, c["table"], schemas[c["table"]], c["before"]) != c["after"]:
            raise RuntimeError("Cleanup verification failed"
                               + ("; restore the backup before restarting" if backup is not None
                                  else "; no backup exists to restore from"))
    notify("Deletion verified.")


# ── Restart (Phase 28, Sprint 5): delete a user's Replay / Stepwise / Paper sessions between two market dates ──

RESTART_TYPES = ("sim", "stepwise", "paper")
PRACTICE_WALLETS = ("sim", "stepwise")  # Replay and Stepwise each have their own dated ledger (sim:<date>, stepwise:<date>), Paper has paper:<date>


def session_ledger(row):
    """The dated ledger a session's cash flows hit. A Stepwise session saved before it had its own wallet has no ledger id and used
    the Replay one (``sim:<date>``)."""
    if not isinstance(row.get("session_id"), str):  # a DynamoDB-typed item; rows already read with native() pass through
        row = native(row)
    day = row["date"]
    if row.get("session_type", "sim") == "paper":
        return f"paper:{day}"
    saved = row.get("wallet_ledger_id") or ""
    return saved if saved.split(":", 1)[0] in PRACTICE_WALLETS else f"sim:{day}"


def ledger_kind(ledger):
    return ledger.split(":", 1)[0]


def list_sessions_between(client, user, types, start, end, skip_practice=False):
    """The user's own intraday sessions of ``types`` whose market date lies in [start, end] (ISO dates, inclusive), oldest first.
    Real, swing, real preparation records and broker projections are never listed."""
    if set(types) - set(RESTART_TYPES):
        raise ValueError("Only Replay (sim), Stepwise and Paper sessions can be restarted; Real is never touched")
    rows = query_index(client, "Sessions", "UserIdIndex", "user_id", user)
    keep = []
    for raw in rows:
        r = native(raw)
        if (r.get("session_type", "sim") in types and start <= str(r.get("date", "")) <= end
                and r.get("trading_style", "intraday") == "intraday"
                and r.get("record_type") not in ("real_preparation", "swing_portfolio")
                and not str(r["session_id"]).startswith("broker-day:")
                and not (skip_practice and r.get("practice"))):
            keep.append(raw)
    return sorted(keep, key=lambda r: (native(r).get("date", ""), str(native(r).get("created_at", "")), native(r)["session_id"]))


def query_prefix(client, table, hash_name, hash_value, sort_name, prefix):
    return pages(client, "query", TableName=table, ConsistentRead=True,
                 KeyConditionExpression="#h = :h AND begins_with(#s, :p)",
                 ExpressionAttributeNames={"#h": hash_name, "#s": sort_name},
                 ExpressionAttributeValues={":h": {"S": hash_value}, ":p": {"S": prefix}})


def restart_extras(client, user, selected, all_rows):
    """Wallet and day-score changes that go with deleting ``selected`` sessions, as inventory changes (so they are backed up and
    restored with the rest). Returns (changes, sim_dates): ``sim_dates`` are days whose shared Replay / Stepwise wallet still has
    other sessions and must be rebuilt from them after the deletion (``wallet_service.recalculate_sim_ledger_for_date``), as
    ``(kind, day)`` pairs with kind ``sim`` (Replay) or ``stepwise``.

    - Wallet: for each (ledger, day) with no session left on it, the balance goes back to the day's opening balance
      (``initial_balance``); a Paper day also loses its claim and fill-receipt rows (``paper:<day>:...``), which point at the deleted
      sessions. A day that still has other sessions on the same ledger is left for the rebuild.
    - Day scores: the stored rows of a (day, type) left with no session are removed (they would show a score for nothing).
    Notes, TODOs, drawings, Deep Dive marks and Patterns are the user's own and are not touched."""
    available = set(tables(client))
    gone = {native(r)["session_id"] for r in selected}
    kept = [native(r) for r in all_rows if native(r)["session_id"] not in gone
            and native(r).get("trading_style", "intraday") == "intraday" and native(r).get("session_type", "sim") in RESTART_TYPES]
    pairs = {(native(r).get("session_type", "sim"), native(r)["date"]) for r in selected}
    changes, sim_dates = [], set()
    if "WalletLedgers" in available:
        schema = client.describe_table(TableName="WalletLedgers")["Table"]
        for ledger in sorted({session_ledger(r) for r in selected}):
            kind, day = ledger.split(":", 1)
            remaining = any(session_ledger(r) == ledger for r in kept)
            item = get(client, "WalletLedgers", schema, {"user_id": {"S": user}, "ledger_id": {"S": ledger}})
            if remaining:
                if kind in PRACTICE_WALLETS:
                    sim_dates.add((kind, day))
                    if item:
                        changes.append({"table": "WalletLedgers", "before": item, "after": item})  # backed up; rebuilt after the delete
                continue
            if item and native(item).get("initial_balance") is not None:
                after = {**item, "current_balance": item["initial_balance"]}
                if after != item:
                    changes.append({"table": "WalletLedgers", "before": item, "after": after})
            if kind == "paper":
                for extra in query_prefix(client, "WalletLedgers", "user_id", user, "ledger_id", ledger + ":"):
                    changes.append({"table": "WalletLedgers", "before": extra, "after": None})
    if "DayScores" in available:
        for kind, day in sorted(pairs):
            if any(r.get("session_type", "sim") == kind and r["date"] == day for r in kept):
                continue
            for item in query_prefix(client, "DayScores", "user_id", user, "date", f"{day}#{kind}"):
                sort_key = native(item)["date"]
                if sort_key == f"{day}#{kind}" or sort_key.startswith(f"{day}#{kind}#"):
                    changes.append({"table": "DayScores", "before": item, "after": None})
    if "TradeReviewLinks" in available:
        # Review themes (Phase 28): the themes put on the deleted sessions' trades go with them. On a day card left with no session the
        # automatic and suppressed day themes go too (the day starts again); the trader's own day themes stay, like a day's Notes.
        cards = {(native(r).get("session_type", "sim"), native(r)["date"], str(native(r).get("symbol") or "").strip()) for r in selected}
        for item in query(client, "TradeReviewLinks", "user_id", user):
            row = native(item)
            if row.get("scope") == "T":
                if row.get("session_id") in gone:
                    changes.append({"table": "TradeReviewLinks", "before": item, "after": None})
            elif row.get("source") in ("auto", "suppressed") and (row.get("mode"), row.get("date"), row.get("symbol")) in cards:
                if not any(r.get("session_type", "sim") == row["mode"] and r["date"] == row["date"] and str(r.get("symbol") or "").strip() == row["symbol"] for r in kept):
                    changes.append({"table": "TradeReviewLinks", "before": item, "after": None})
    return changes, sim_dates


def restart_inventory(client, user, selected, all_rows, progress=None):
    """Everything to delete or change for the selected sessions: their records, the wallet and day-score effects, session roots last."""
    notify = progress or (lambda message: None)
    changes = []
    for number, row in enumerate(selected, 1):
        notify(f"Session {number} of {len(selected)}: {native(row)['session_id']}")
        changes.extend(session_inventory(client, row, progress=None))
    extras, sim_dates = restart_extras(client, user, selected, all_rows)
    changes.extend(extras)
    seen, unique = set(), []
    for change in changes:  # a record found twice is applied once
        schema_key = (change["table"], json.dumps(change["before"], sort_keys=True))
        if schema_key not in seen:
            seen.add(schema_key)
            unique.append(change)
    return sorted(unique, key=lambda c: c["table"] == "Sessions"), sim_dates


# ── Replay / Stepwise wallet chain (Phase 28, Sprint 5b) ──

def sim_chain_changes(client, user, start=None, end=None, drop=(), kind="sim"):
    """Re-chain a user's dated Replay (``kind="sim"``) or Stepwise (``kind="stepwise"``) ledgers so each day opens at the previous day's close.

    A new day is seeded once, from the previous day's balance at that moment (``practice_wallets.read``). Deleting or resetting
    sessions later leaves the days after it holding the old, larger or smaller balance. Walking the days in date order, a day that
    was not set by hand (no ``reset_at``) gets the previous day's current balance as its ``initial_balance``, and its
    ``current_balance`` moves by the same amount (the day's own trades are additive, so they are kept). A day set by hand keeps its
    own starting amount. ``start`` / ``end`` (market dates) limit which days change; earlier days only supply the carry.

    Returns (changes, rows): ``changes`` are WalletLedgers inventory changes (before / after, backed up and restorable) and ``rows``
    describes every day for printing: (date, initial_before, initial_after, current_before, current_after, by_hand).

    ``drop`` is a set of market dates whose ledger is removed instead (a fresh restart: the day is created again, seeded from the day
    before, when it is next opened); such a day is reported with ``None`` after-values and does not touch the carry."""
    from decimal import Decimal
    if "WalletLedgers" not in tables(client):
        return [], []
    ledgers = []
    prefix = f"{kind}:"
    for raw in query_prefix(client, "WalletLedgers", "user_id", user, "ledger_id", prefix):
        row = native(raw)
        day = row["ledger_id"][len(prefix):]
        if len(day) == 10 and row["ledger_id"].count(":") == 1 and "current_balance" in row:
            ledgers.append((day, raw, row))
    ledgers.sort(key=lambda entry: entry[0])
    changes, rows, carry = [], [], None
    cents = Decimal("0.01")
    for day, raw, row in ledgers:
        initial = Decimal(str(row.get("initial_balance", row["current_balance"])))
        current = Decimal(str(row["current_balance"]))
        by_hand = bool(row.get("reset_at"))
        if day in drop:
            changes.append({"table": "WalletLedgers", "before": raw, "after": None})
            rows.append((day, initial, None, current, None, by_hand))
            continue
        in_range = (start is None or day >= start) and (end is None or day <= end)
        new_initial = initial
        if in_range and not by_hand and carry is not None:
            new_initial = carry
        new_current = (current + new_initial - initial).quantize(cents)
        new_initial = new_initial.quantize(cents)
        if new_initial != initial or new_current != current:
            plain = lambda amount: format(amount.normalize(), "f")  # DynamoDB stores 12500, not 12500.00
            after = {**raw, "initial_balance": {"N": plain(new_initial)}, "current_balance": {"N": plain(new_current)}}
            changes.append({"table": "WalletLedgers", "before": raw, "after": after})
        rows.append((day, initial, new_initial, current, new_current, by_hand))
        carry = new_current
    return changes, rows


def sim_wallet_days(client, user, kind="sim"):
    """Market dates that have a Replay (``sim:<date>``) or Stepwise (``stepwise:<date>``) wallet for the user, ascending."""
    if "WalletLedgers" not in tables(client):
        return []
    days, prefix = [], f"{kind}:"
    for raw in query_prefix(client, "WalletLedgers", "user_id", user, "ledger_id", prefix):
        ledger_id = native(raw)["ledger_id"]
        if ledger_id.count(":") == 1 and len(ledger_id) == len(prefix) + 10:
            days.append(ledger_id[len(prefix):])
    return sorted(days)


def fresh_wallet_days(client, user, start, all_rows, selected, kind="sim", end=None):
    """Wallets a fresh restart removes: the user's Replay (or Stepwise) wallets after ``start`` and up to ``end`` (the script's --to;
    later days are left alone) on days that keep no session on that ledger once ``selected`` are deleted. The wallet on ``start``
    itself (where the new capital is set) is kept."""
    gone = {native(r)["session_id"] for r in selected}
    kept_days = {native(r)["date"] for r in all_rows if native(r)["session_id"] not in gone
                 and native(r).get("trading_style", "intraday") == "intraday" and native(r).get("session_type", "sim") in ("sim", "stepwise")
                 and ledger_kind(session_ledger(r)) == kind}
    return sorted(day for day in sim_wallet_days(client, user, kind)
                  if day > start and (end is None or day <= end) and day not in kept_days)

