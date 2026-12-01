"""Broker-authoritative day snapshots, staged in existing DynamoDB tables.

A manifest points to a complete revision; old local rows remain archived. Live
sessions reference one day projection rather than duplicating the broker day.
"""
from __future__ import annotations

from app.services import performance_diagnostics as diagnostics
from app.services.broker_reports import order_id as broker_report_id
import asyncio
import hashlib
import json
import logging
import time
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from collections import defaultdict
from boto3.dynamodb.conditions import Key
from app.models.schemas import Trade, TradeSide, Order, OrderType, OrderStatus, Position
from app.services import broker_reports as reports

logger = logging.getLogger(__name__)
_locks: dict[str, asyncio.Lock] = {}
_links: dict[str, dict] = {}
STATE_GENERATION = str(uuid.uuid4())
class SnapshotPersistenceError(RuntimeError):
    pass


OPEN = {"open", "trigger pending", "amo", "pending", "validation pending", "put order req received", "modify pending", "partially filled", "partial fill",
        "open pending", "modify validation pending", "modified", "not modified", "after market order req received"}


def encode(value):
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, dict):
        from app.services.execution_analytics import normalize_metadata
        return {key: encode(normalize_metadata(item) if key == "analytics" else item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [encode(item) for item in value]
    return value


def query_all(table, **params):
    result = []
    while True:
        page = table.query(**params)
        result.extend(page.get("Items", []))
        if not page.get("LastEvaluatedKey"):
            return result
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def projection_id(session, account_id):
    date = "swing" if getattr(session, "trading_style", "intraday") == "swing" else session.date
    scope = f"{session.user_id}:{account_id}:{date}:{session.symbol}:{session.instrument_type}"
    if isinstance(getattr(session, "real_funding_period", None), str) and session.real_funding_period:
        scope += ":" + session.session_id  # Distinct funded books never reuse a previous user's/day-book projection.
    from app.services.execution_broker import name
    if name(session) == "kite":
        scope = "kite:" + scope
    return "broker-day:" + hashlib.sha256(scope.encode()).hexdigest()[:32]


def link_for(session_id):
    if session_id in _links:
        return _links[session_id]
    from app.services.db import get_dynamodb_resource
    row = get_dynamodb_resource().Table("Sessions").get_item(Key={"session_id": session_id}, ConsistentRead=True).get("Item", {})
    if isinstance(row, dict) and row.get("broker_projection_id"):
        return {"projection_id": row["broker_projection_id"]}
    return None


def read_projection(session_id):
    from app.services.db import get_dynamodb_resource
    link = link_for(session_id)
    if not link:
        return None
    db = get_dynamodb_resource()
    manifest = db.Table("Sessions").get_item(Key={"session_id": link["projection_id"]}, ConsistentRead=True).get("Item", {})
    partition = manifest.get("active_partition")
    if not partition:
        return None
    _links[session_id] = {"projection_id": link["projection_id"], **manifest}
    rows = query_all(db.Table("Trades"), KeyConditionExpression=Key("session_id").eq(partition), ConsistentRead=True)
    return sorted([{**row, "session_id": session_id} for row in rows], key=lambda row: (int(row["timestamp"]), row["trade_id"]))


def aggregate(session, executions, account_id, master=None, strict=True, unresolved=None):
    """`strict=False` (used only by refresh()'s own resilient pass) skips a
    single execution whose contract can't be resolved instead of raising --
    every other caller (direct protection/recovery callers) keeps the
    original raise-on-unknown-contract behavior they already handle
    themselves. `unresolved`, if given, collects the skipped rows so the
    caller can decide whether to fetch the instrument master and retry.
    """
    from app.services.trading import compute_commission
    groups, seen = {}, set()
    for execution in executions:
        if not reports.in_book(session, execution):
            continue
        if getattr(session, "trading_style", "intraday") != "swing" and datetime.fromtimestamp(execution["timestamp"], timezone.utc).date().isoformat() != session.date:
            continue
        identity = (execution.get("exchange", ""), broker_report_id(execution), execution["execution_id"])
        if identity in seen:
            continue
        seen.add(identity)
        try:
            contract = reports.contract(session, execution, master)
        except reports.UnknownContractError as exc:
            if strict:
                raise
            # One execution whose contract can't be resolved must not drop
            # every other trade in this refresh -- skip just this one; it
            # can resolve on a later refresh (a fresh instrument master, a
            # session.expiry that now matches).
            logger.warning("real_broker_execution_unresolved_contract session=%s execution_id=%s symbol=%s: %s",
                            session.session_id, execution.get("execution_id"), execution.get("symbol", ""), exc)
            if unresolved is not None:
                unresolved.append(execution)
            continue
        key = (execution.get("exchange", ""), broker_report_id(execution))
        group = groups.setdefault(key, {"row": execution, "contract": contract, "quantity": 0, "value": 0., "first": execution["timestamp"], "ids": []})
        if group["contract"] != contract or group["row"]["side"] != execution["side"]:
            raise ValueError("Broker order contains inconsistent execution identities")
        group["quantity"] += execution["quantity"]
        group["value"] += execution["quantity"] * execution["price"]
        group["first"] = min(group["first"], execution["timestamp"])
        group["ids"].append(execution["execution_id"])
    trades = []
    for (exchange, order_id), group in groups.items():
        side = TradeSide(group["row"]["side"])
        price, qty = group["value"] / group["quantity"], group["quantity"]
        trades.append(Trade(trade_id=f"{'kite' if getattr(session, 'execution_broker', 'KotakNeo') in ('Kite', 'kite') else 'kotak'}:{account_id}:{exchange}:{order_id}",
            session_id=session.session_id, user_id=session.user_id, symbol=session.symbol,
            side=side, quantity=qty, price=price, timestamp=group["first"],
            instrument_type=session.instrument_type, session_type="real", source="broker",
            trading_style=getattr(session, "trading_style", "intraday"), portfolio_id=getattr(session, "portfolio_id", None),
            commission=compute_commission(side, price, qty, session.brokerage_per_order),
            broker_order_id=order_id, execution_broker=getattr(session, "execution_broker", "KotakNeo"), broker_account_id=account_id, broker_exchange=exchange,
            broker_execution_ids=sorted(group["ids"]), **group["contract"]))
    return sorted(trades, key=lambda t: (t.timestamp, t.trade_id))


def book_reports(session, raw_orders, executions):
    """A replacement funded Day book must not count earlier closed-book fills again."""
    from app.services import order_service
    orders = [r for r in raw_orders if reports.in_book(session, r)]
    fills = [r for r in executions if reports.in_book(session, r)]
    if not isinstance(getattr(session, "real_funding_period", None), str) or not session.real_funding_period or not (getattr(session, "opening_inventory_captured_at", None) or session.created_at):
        return orders, fills
    # Broker timestamps encode IST wall clock as UTC; created_at is actual UTC ms.
    cutoff = int(getattr(session, "opening_inventory_captured_at", None) or session.created_at) // 1000 + 19800
    tracked = order_service.get_all_orders(session.session_id)
    own_ids = {o.broker_order_id for o in tracked if o.broker_order_id}
    own_tags = {(o.analytics or {}).get('broker_tag') for o in tracked} - {None, ''}
    own_ids.update(reports.order_id(r) for r in orders if r.get('tag') in own_tags)
    fills = [r for r in fills if reports.order_id(r) in own_ids or int(r['timestamp']) > cutoff]
    eligible = own_ids | {reports.order_id(r) for r in fills}
    def current_order(row):
        if reports.order_id(row) in eligible or row.get('status') in OPEN:
            return True
        try:
            return reports.wall_time(row.get('order_time', '')) > cutoff
        except ValueError:
            return False
    return [r for r in orders if current_order(r)], fills


def normalize_positions(session, raw_positions, master=None, strict=True, unresolved=None):
    """See aggregate() for the `strict`/`unresolved` contract."""
    positions = []
    for raw in raw_positions:
        row = reports.normalize_order(raw)
        if not reports.in_book(session, row):
            continue
        try:
            contract = reports.contract(session, row, master)
        except reports.UnknownContractError as exc:
            if strict:
                raise
            # Same principle as aggregate()/build_orders(): one position
            # whose contract can't be resolved must not drop every other
            # contract's position from this refresh.
            logger.warning("real_broker_position_unresolved_contract session=%s symbol=%s: %s",
                            session.session_id, row.get("symbol", ""), exc)
            if unresolved is not None:
                unresolved.append(raw)
            continue
        buy = reports.number(raw.get("cfBuyQty")) + reports.number(raw.get("flBuyQty"))
        sell = reports.number(raw.get("cfSellQty")) + reports.number(raw.get("flSellQty"))
        net = int(reports.number(raw.get("netQty", raw.get("net_quantity", raw.get("quantity", buy - sell)))))
        avg = reports.number(raw.get("buyAvgPrc" if net > 0 else "sellAvgPrc") or raw.get("avgPrc") or raw.get("avg_entry_price"))
        if not avg and net:
            prefix = "Buy" if net > 0 else "Sell"
            quantity = buy if net > 0 else sell
            amount = reports.number(raw.get("cf" + prefix + "Amt")) + reports.number(raw.get("fl" + prefix + "Amt"))
            factor = reports.number(raw.get("prcFctr"), 1) or 1
            avg = amount / quantity / factor if quantity else 0
        positions.append({**Position(symbol=session.symbol, side="LONG" if net > 0 else "SHORT" if net < 0 else "FLAT", quantity=abs(net), avg_entry_price=avg).model_dump(), **contract, "product": row["product"], "broker_exchange": row["exchange"]})
    return positions


def carry_newer_local(orders, current, started):
    """Keep local broker-backed orders whose place/modify/cancel was acknowledged
    after the report started; the report cannot be trusted for them."""
    from app.services import kotak_reports
    touched = kotak_reports.touched_since(started)
    if not touched:
        return
    by_broker = {o.broker_order_id: key for key, o in orders.items() if o.broker_order_id}
    for key, local in current.items():
        if not local.broker_order_id or local.broker_order_id not in touched:
            continue
        twin = by_broker.get(local.broker_order_id)
        if twin is not None and twin != key:
            orders.pop(twin, None)
        orders[key] = local
        logger.info("broker_refresh_kept_newer_local order=%s broker_order_id=%s", key, local.broker_order_id)


def build_orders(session, broker_orders, master=None, strict=True, unresolved=None, absent=None):
    """See aggregate() for the `strict`/`unresolved` contract.

    `absent`, if given, collects the order_id of every locally-ambiguous
    order (recovery_state 'submitting'/'unknown', no broker_order_id) this
    call resolves to 'failed' because its submission tag is genuinely not in
    this complete report -- proof the broker never accepted it. The caller
    (`refresh()`) uses this to release the order's wallet reservation after
    the resolution is actually committed, since this function only ever
    mutates copies destined for `stage()`/`commit()`, never the live order.
    """
    from app.services import order_service
    original = order_service.get_all_orders(session.session_id)
    tracked = {o.broker_order_id: o for o in original if o.broker_order_id}
    # A split placement may succeed while its HTTP acknowledgement is lost.
    # Adopt its unique, persisted tag rather than importing a duplicate exit.
    split_children = {o.split_operation.get('tag'): o for o in original
        if o.split_operation and o.split_operation.get('child_id') == o.order_id
        and o.split_operation.get('tag') and not o.broker_order_id}
    uncertain = {o.analytics.get('broker_tag'): o for o in original if o.analytics and o.analytics.get('broker_tag')
                 and not o.broker_order_id and o.recovery_state in ('submitting', 'unknown')}
    result = {o.order_id: o.model_copy(deep=True) for o in original if not o.broker_order_id}
    for row in broker_orders:
        status = row["status"]
        kind = OrderType.STOPLOSS if row["order_type"] in ("SL", "SL-M", "STOPLOSS") else OrderType.LIMIT
        previous = tracked.get(broker_report_id(row))
        tagged = split_children.get(row.get('tag')) or uncertain.get(row.get('tag'))
        if previous is None:
            # An unresolvable contract must only drop this one broker row,
            # never abort the whole refresh -- every other order in this
            # batch (and every other refresh caller: aggregate/
            # normalize_positions) still needs to publish.
            try:
                contract = reports.contract(session, row, master)
            except reports.UnknownContractError as exc:
                if strict:
                    raise
                logger.warning("real_broker_order_unresolved_contract session=%s broker_order_id=%s symbol=%s: %s",
                                session.session_id, broker_report_id(row), row.get("symbol", ""), exc)
                if unresolved is not None:
                    unresolved.append(row)
                continue
            if (tagged is not None and row['quantity'] == tagged.quantity and row['side'] == tagged.side.value
                    and (kind == tagged.order_type or (tagged.order_type == OrderType.TARGET and kind == OrderType.LIMIT))
                    and (contract.get('right'), contract.get('strike'), contract.get('expiry')) == (tagged.right, tagged.strike, tagged.expiry)):
                previous = tagged
        if previous is None and row["order_type"] == "MARKET" and status in OPEN:
            continue
        order = previous.model_copy(deep=True) if previous else Order(order_id="external_" + broker_report_id(row), session_id=session.session_id,
            user_id=session.user_id, symbol=session.symbol, side=TradeSide(row["side"]), order_type=kind,
            quantity=row["quantity"], trigger_price=row["trigger_price"], limit_price=row["limit_price"],
            created_at=reports.wall_time(row["order_time"]) if row.get("order_time") else 0,
            source="broker_external", broker_order_id=broker_report_id(row), execution_broker=getattr(session, "execution_broker", "KotakNeo"), **contract)
        order.execution_broker = getattr(session, "execution_broker", "KotakNeo")
        order.broker_account_id = getattr(session, "broker_account_id", None)
        order.broker_order_id = broker_report_id(row)
        if previous and not previous.broker_order_id and previous.recovery_state in ("submitting", "unknown"):
            order.recovery_state = None
        if previous and previous.broker_order_id and (previous.analytics or {}).get('swing_amendment_pending'):
            # A complete report supplies the authoritative result of an uncertain
            # amendment, including a fill/cancel racing its acknowledgement.
            order.recovery_state = None
            order.analytics.pop('swing_amendment_pending', None)
        order.order_type = kind
        order.is_stoploss = kind == OrderType.STOPLOSS
        order.trigger_price, order.limit_price = row["trigger_price"], row["limit_price"]
        order.quantity = row["quantity"]
        order.broker_product, order.broker_exchange = row["product"], row["exchange"]
        order.broker_filled_quantity = row["filled_quantity"]
        order.broker_filled_value = row["filled_quantity"] * row["filled_price"]
        # Open-first: anything NOT in the known-open set is terminal. Within
        # terminal, FILLED is explicit; every other string (including a
        # Kotak status this mapping has never seen, e.g. "cancel pending")
        # is CANCELLED rather than silently defaulting to PENDING forever.
        if status in ("complete", "filled"):
            order.status = OrderStatus.FILLED
        elif status in OPEN:
            order.status = OrderStatus.PENDING
        else:
            order.status = OrderStatus.CANCELLED
            if status not in ("cancelled", "canceled", "rejected", "expired"):
                logger.warning(
                    "real_broker_unmapped_terminal_status session=%s broker_order_id=%s status=%r",
                    session.session_id, order.broker_order_id, status,
                )
        order.kotak_fill_confirmed = order.status == OrderStatus.FILLED
        if order.broker_filled_quantity:
            order.filled_price = row["filled_price"]
        result[order.order_id] = order
    from app.services.order_split import reconcile_projection
    reconcile_projection(result, broker_orders)
    # Broker-backed locals absent from a complete report are not live orders.
    # Gated on `absent` being passed: resolving to CANCELLED here requires the
    # caller to also release any wallet reservation once committed (only the
    # intraday real refresh() does that today). swing_real.refresh() doesn't
    # pass `absent`, so swing orders are left for their existing handling
    # instead of risking an unreleased swing_cash reservation.
    if absent is not None:
        now_ms = int(time.time() * 1000)
        for tag, stale in uncertain.items():
            candidate = result.get(stale.order_id)
            if candidate is None or candidate.broker_order_id or candidate.recovery_state not in ('submitting', 'unknown'):
                continue  # already resolved above via a positive tag match
            outcome, _ = _resolve_tag(candidate, broker_orders, now_ms=now_ms)
            if outcome == 'absent':
                candidate.recovery_state = 'failed'
                candidate.status = OrderStatus.CANCELLED
                absent.append(candidate.order_id)
                logger.info("real_broker_order_tag_absent_resolved_as_failed session=%s order=%s tag=%s",
                            session.session_id, stale.order_id, tag)
    return result



def rebuild_reservations(session, orders, positions):
    """Reservations cover remaining opening quantity, never already confirmed fills."""
    from app.config import EQUITY_MIS_MARGIN_RATE
    if not isinstance(getattr(session, "real_funding_period", None), str) or not session.real_funding_period:
        return
    for order in orders.values():
        if not order.broker_order_id:
            continue
        if order.status != OrderStatus.PENDING or order.is_stoploss:
            order.reserved_amount = 0
            continue
        held = next((p for p in positions if (p.get("right"), p.get("strike"), p.get("expiry")) == (order.right, order.strike, order.expiry)), {})
        remaining = max(0, order.quantity - order.broker_filled_quantity)
        opposite = "SHORT" if order.side == TradeSide.BUY else "LONG"
        closing = held.get("quantity", 0) if held.get("side") == opposite else 0
        opening = max(0, remaining - closing)
        rate = EQUITY_MIS_MARGIN_RATE if session.trading_style == "intraday" and session.instrument_type == "equity" else 1
        if session.instrument_type == "futures":
            info=(order.analytics or {}).get("futures",{})
            required=float(info.get("reserved_requirement",info.get("margin",0)))
            rate=required/(order.quantity*order.limit_price) if order.quantity*order.limit_price else 0
        order.reservation_margin_rate = rate
        order.wallet_ledger_kind = "real"
        order.wallet_ledger_id = session.wallet_ledger_id
        order.reserved_amount = round(opening * order.limit_price * rate, 2)


def stage(session, account_id, trades, broker_orders, positions, executions, orders):
    from app.services.db import get_dynamodb_resource
    db = get_dynamodb_resource()
    root = projection_id(session, account_id)
    revision = str(uuid.uuid4())
    partition = root + ":" + revision
    sessions = db.Table("Sessions")
    old = sessions.get_item(Key={"session_id": root}, ConsistentRead=True).get("Item", {})
    # Archive before replacement, leaving original partitions available for audit.
    members = [] if getattr(session, "trading_style", "intraday") == "swing" or (isinstance(getattr(session, "real_funding_period", None), str) and session.real_funding_period) else query_all(sessions, IndexName="UserIdIndex", KeyConditionExpression=Key("user_id").eq(session.user_id))
    members = [r for r in members if r.get("session_type") == "real" and r.get("date") == session.date and r.get("symbol") == session.symbol and r.get("instrument_type", "equity") == session.instrument_type and r.get("broker_projection_id") in (None, root)]
    mapped_labels = []
    if old.get("active_partition"):
        previous_rows = query_all(db.Table("Trades"), KeyConditionExpression=Key("session_id").eq(old["active_partition"]), ConsistentRead=True)
        previous_labels = [r["mapped_label"] for r in query_all(db.Table("Orders"), KeyConditionExpression=Key("session_id").eq(old["active_partition"]), ConsistentRead=True) if "mapped_label" in r]
        mapped_labels.extend(remap_labels(previous_rows, previous_labels, trades))
    if not old.get("archived"):
        for member in members:
            sid = member["session_id"]
            rows = query_all(db.Table("Trades"), KeyConditionExpression=Key("session_id").eq(sid), ConsistentRead=True)
            for row in rows:
                db.Table("Trades").put_item(Item={**row, "session_id": root + ":archive:" + sid})
            labels = read_labels(db, sid)
            mapped_labels.extend(remap_labels(rows, labels, trades))
            for label in labels:
                db.Table("Orders").put_item(Item=encode({"session_id": root + ":archive:" + sid, "order_id": "label:" + str(label["round_trip_index"]), "archived_label": label}))
    # Include labels added since the last revision only when they refer to it.
    if old.get("revision"):
        for member in members:
            sid = member["session_id"]
            labels = read_labels(db, sid)
            labels = [r for r in labels if r.get("broker_snapshot_revision") == old["revision"]]
            mapped_labels.extend(remap_labels(previous_rows, labels, trades))
    grouped_labels = defaultdict(list)
    for label in mapped_labels:
        grouped_labels[int(label["round_trip_index"])].append(label)
    for index, candidates in grouped_labels.items():
        edited = [r for r in candidates if old.get("revision") and r.get("broker_snapshot_revision") == old["revision"]]
        if edited:
            candidates = edited
        # Conflicting historical labels remain archived rather than guessing.
        choices = {json.dumps(encode_label_fields(r), sort_keys=True) for r in candidates}
        if len(choices) == 1:
            db.Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": f"label:{index}", "mapped_label": candidates[-1]}))
    for trade in trades:
        db.Table("Trades").put_item(Item=encode({**trade.model_dump(mode="json"), "session_id": partition}))
    for order in orders.values():
        db.Table("Orders").put_item(Item=encode({**order.model_dump(mode="json"), "session_id": partition}))
    for execution in executions:
        db.Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": "execution:" + execution.get("exchange", "") + ":" + broker_report_id(execution) + ":" + execution["execution_id"], "broker_execution": execution}))
    # Full broker order/position facts are separate from editable application orders.
    for index, row in enumerate(broker_orders):
        db.Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": f"report:{index}", "broker_order": row}))
    for index, row in enumerate(positions):
        db.Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": f"position:{index}", "broker_position": row}))
    return {"session_id": root, "active_partition": partition, "revision": revision, "owner_session_id": session.session_id,
            "synced_at": int(datetime.now(timezone.utc).timestamp()), "archived": True}, members


def commit(session, manifest, members):
    from app.services.db import get_dynamodb_resource
    table = get_dynamodb_resource().Table("Sessions")
    # Link only after staging is complete. Readers see either whole revision.
    identities = {session.session_id, *(m["session_id"] for m in members)}
    for sid in identities:
        table.update_item(Key={"session_id": sid}, UpdateExpression="SET broker_projection_id = :root, broker_projection_owner = :owner",
                          ExpressionAttributeValues={":root": manifest["session_id"], ":owner": session.session_id})
    # Publish once all aliases are durable. Existing aliases still read the old
    # complete revision if linking fails; first-time aliases have no active revision.
    table.put_item(Item=manifest)
    for sid in identities:
        _links[sid] = {"projection_id": manifest["session_id"], **manifest}
    session.broker_projection_id = manifest["session_id"]
    session.broker_projection_owner = manifest["owner_session_id"]


def fill_deferred(session, callback, *args):
    events = getattr(session, "broker_refresh_events", None)
    if events is not None:
        events.append((callback, args))
        return True
    return False


def _resolve_tag(order, rows, *, min_age_ms=3000, now_ms=None):
    """Decide what a just-fetched, complete broker order report says about
    one locally-ambiguous order's own submission tag: found at the broker
    ('matched', with the row), proven never accepted ('absent' -- the report
    is complete and the tag simply isn't in it at all), or too recent/too
    ambiguous to trust either way ('too_soon' -- either guards a race where
    the broker only just accepted it moments before this exact report
    snapshot was taken, or the tag IS present but on a row whose quantity/
    side/contract don't match -- never auto-cancel in that case, since that's
    a genuinely confusing state to resolve by guessing, not proof of absence).
    Shared by `resolve_pending_tag` (bounded, on-demand, single-order) and
    `build_orders` (the regular whole-book refresh) so both agree on what
    "resolved" means.
    """
    tag = (order.analytics or {}).get('broker_tag')
    tag_rows = [row for row in rows if row.get('tag') == tag]
    match = next((row for row in tag_rows
                  if row.get('quantity') == order.quantity
                  and row.get('side') == order.side.value
                  and (row.get('right'), row.get('strike'), row.get('expiry')) == (order.right, order.strike, order.expiry)),
                 None)
    if match is not None:
        return 'matched', match
    if tag_rows:
        return 'too_soon', None
    now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
    if now_ms - (order.broker_submission_at or now_ms) < min_age_ms:
        return 'too_soon', None
    return 'absent', None


async def resolve_pending_tag(session, order, broker, *, timeout=3.0):
    """Single-order, bounded, on-demand reconciliation for an order stuck in
    'prepared'/'submitting'/'unknown' with no broker_order_id yet.

    Deliberately lighter than `refresh()`: no session-wide lock or commit
    barrier, no whole-book rebuild -- just one report fetch, used at the
    moment a user is actively trying to act on this exact order (e.g.
    cancel) and shouldn't have to wait for the next background cycle or for
    a flaky broker connection to recover enough for a full refresh to
    succeed. Returns True if the ambiguity was resolved (either way --
    matched at the broker, or proven never placed), False if it's still
    genuinely unresolved (the fetch itself failed/timed out, or the order is
    too fresh to trust an absence yet).
    """
    from app.services import order_service, kotak_reports
    tag = (order.analytics or {}).get('broker_tag')
    if not tag:
        return False
    try:
        bundle = await asyncio.wait_for(
            kotak_reports.fetch(broker, background=False, force=True, user_id=session.user_id),
            timeout=timeout,
        )
    except Exception:
        return False
    if bundle.orders is None:
        return False
    rows = [row for row in bundle.orders if reports.in_book(session, row)]
    outcome, match = _resolve_tag(order, rows)
    if outcome == 'too_soon':
        return False
    if outcome == 'matched':
        order.broker_order_id = match['broker_order_id']
        order.recovery_state = None
        order.broker_filled_quantity = match.get('filled_quantity', 0)
        await asyncio.to_thread(order_service._write_order_to_db, order, strict=True)
        from app.services.broker_order_service import register_callbacks
        register_callbacks(session, order, broker, asyncio.get_running_loop())
        return True
    # outcome == 'absent': a complete report proves this order was never
    # accepted by the broker -- release it exactly like a local cancel
    # (wallet credit-back included); no broker call is needed since nothing
    # was ever placed there.
    order.recovery_state = 'failed'
    await asyncio.to_thread(order_service.cancel_order, session.session_id, order.order_id, session.date)
    return True


async def await_refresh_barrier(session, timeout=3.0, poll=0.05):
    """Wait for an in-flight refresh's commit barrier to close.

    The barrier is normally open only for a brief, local commit window
    (a single DynamoDB write, no broker calls happen while it's open), so
    a short bounded wait lets a manually-requested broker action through
    once that window passes, instead of rejecting it outright for a race
    it will usually win if given a moment. Returns False only if the
    barrier is still open after `timeout` -- a genuinely abnormal condition.
    """
    deadline = time.monotonic() + timeout
    while getattr(session, "broker_refresh_events", None) is not None:
        if time.monotonic() >= deadline:
            return False
        await asyncio.sleep(poll)
    return True


@diagnostics.timed("broker_refresh")
async def refresh(session, broker, *, protection=False, bundle=None):
    if getattr(session, "trading_style", "intraday") == "swing":
        from app.services.swing_real import refresh as refresh_swing
        return await refresh_swing(session, protection=protection)
    from app.services import trading, order_service, wallet_service, simulation
    from app.services import kotak_reports
    from app.services.protection_recovery import Deferred
    from app.services import kotak_automation_policy as policy
    from app.services.execution_broker import name
    if not protection and name(session) == "kotak":
        await policy.check(session.user_id, force=True)
    account = await asyncio.to_thread(broker.account_identity)
    expected_account = getattr(session, "broker_account_id", None)
    if expected_account and expected_account != account:
        raise ValueError("Broker account changed; reconnect the original account before refreshing this session")
    root = projection_id(session, account)
    prefetched = bundle
    if protection:
        if not policy.enabled(session.user_id):
            raise Deferred('Automatic Kotak protection disabled')
        # Background reads must not set the foreground "refresh busy" barrier.
        version = getattr(session, '_protection_revision', 0)
        prefetched = prefetched or await kotak_reports.fetch(broker, background=True)
        if (version != getattr(session, '_protection_revision', 0)
                or prefetched.revision != kotak_reports.state(broker).revision
                or kotak_reports.state(broker).foreground):
            from app.services.protection_recovery import Deferred
            raise Deferred('Foreground operation or fill changed the broker snapshot')
    async with _locks.setdefault(root, asyncio.Lock()):
        if getattr(session, 'order_split_in_progress', None):
            raise ValueError('Order split is in progress; retry broker refresh shortly')
        if getattr(session, "broker_refresh_events", None) is not None:
            raise ValueError("A broker refresh is already running")
        try:
            bundle = prefetched or await kotak_reports.fetch(broker, background=protection)
            if prefetched is None and not protection:
                # A place/modify/cancel acknowledged after this report began may
                # be missing from it (or a joined in-flight fetch predates it).
                # Refetch so Refresh History reflects the broker, not a snapshot
                # from before the user's last action.
                for _ in range(3):
                    if not kotak_reports.touched_since(bundle.started):
                        break
                    bundle = await kotak_reports.fetch(broker, background=False, force=True)
            raw_orders, executions, raw_positions = bundle.orders, bundle.executions, bundle.positions
            scoped_orders, scoped_executions = book_reports(session, raw_orders, executions)
            master = None
            # strict=False: an unresolvable contract drops only that one
            # row (logged) instead of aborting every other order/trade/
            # position in this refresh -- see aggregate()'s docstring. If
            # anything was dropped on the cheap (no-master) pass, fetch the
            # instrument master once and retry the whole batch with it,
            # same as the original try/retry shape; whatever is still
            # unresolved after that genuinely can't be identified right now.
            unresolved = []
            absent_order_ids = []
            trades = aggregate(session, scoped_executions, account, master, strict=False, unresolved=unresolved)
            positions = normalize_positions(session, raw_positions, master, strict=False, unresolved=unresolved)
            orders = build_orders(session, scoped_orders, master, strict=False, unresolved=unresolved, absent=absent_order_ids)
            if unresolved:
                from app.services.kotak_service import _get_kotak_instruments
                master = await asyncio.to_thread(_get_kotak_instruments)
                unresolved = []
                absent_order_ids = []
                trades = aggregate(session, scoped_executions, account, master, strict=False, unresolved=unresolved)
                positions = normalize_positions(session, raw_positions, master, strict=False, unresolved=unresolved)
                orders = build_orders(session, scoped_orders, master, strict=False, unresolved=unresolved, absent=absent_order_ids)
                if unresolved:
                    logger.warning("real_broker_contracts_remain_unresolved session=%s count=%d",
                                    session.session_id, len(unresolved))
            # Independent broker endpoints can straddle a fill. Retry once
            # before publishing a revision whose reported fills disagree.
            def quantities_agree():
                quantities = {(t.broker_exchange, t.broker_order_id): t.quantity for t in trades}
                if any(r["filled_quantity"] != quantities.get((r["exchange"], broker_report_id(r)), 0) for r in scoped_orders):
                    return False
                expected = defaultdict(int)
                for trade in trades:
                    expected[(trade.right, trade.strike, trade.expiry, trade.side.value)] += trade.quantity
                actual = defaultdict(int)
                checked = set()
                for raw in raw_positions:
                    row = reports.normalize_order(raw)
                    if not reports.in_book(session, row) or not all(k in raw for k in ("flBuyQty", "flSellQty")):
                        continue
                    try:
                        contract = reports.contract(session, row, master)
                    except reports.UnknownContractError:
                        # Same principle as aggregate()/build_orders()/
                        # normalize_positions(): leave this one contract out
                        # of the agreement check rather than raising and
                        # aborting the whole refresh. It's already logged by
                        # normalize_positions()'s own pass over this row.
                        continue
                    key = (contract["right"], contract["strike"], contract["expiry"])
                    checked.add(key)
                    actual[(*key, "BUY")] += int(reports.number(raw["flBuyQty"]))
                    actual[(*key, "SELL")] += int(reports.number(raw["flSellQty"]))
                return all(actual[(*key, side)] == expected[(*key, side)] for key in checked for side in ("BUY", "SELL"))
            from app.services.fifo_positions import verified_positions
            def fifo_agrees():
                if not quantities_agree():
                    return False
                try:
                    verified_positions(session, scoped_executions, positions, master)
                    return True
                except ValueError:
                    return False
            if not fifo_agrees():
                if protection:
                    if not policy.enabled(session.user_id):
                        raise Deferred('Automatic Kotak protection disabled during background staging')
                    from app.services.protection_recovery import Deferred
                    kotak_reports.disagree(broker, root)
                    raise Deferred('Broker reports are updating; retry entry protection after backoff')
                bundle = await kotak_reports.fetch(broker, background=True, force=True)
                raw_orders, executions, raw_positions = bundle.orders, bundle.executions, bundle.positions
                scoped_orders, scoped_executions = book_reports(session, raw_orders, executions)
                trades = aggregate(session, scoped_executions, account, master, strict=False)
                positions = normalize_positions(session, raw_positions, master, strict=False)
                absent_order_ids = []
                orders = build_orders(session, scoped_orders, master, strict=False, absent=absent_order_ids)
                if not fifo_agrees():
                    raise ValueError("Kotak execution history/positions are incomplete or still updating; FIFO refresh was not applied")
            positions = verified_positions(session, scoped_executions, positions, master)
            rebuild_reservations(session, orders, positions)
            kotak_reports.consistent(broker, root)
            # Persist resolved monthly expiry so restart/live FIFO needs no instrument download.
            scoped_executions = [{**row, **reports.contract(session, row, master)} for row in scoped_executions]
            by_broker_id = {t.broker_order_id: t for t in trades}
            for order in orders.values():
                if order.broker_order_id and order.execution_role is None:
                    held = [p for p in positions if (p.get("right"), p.get("strike"), p.get("expiry")) == (order.right, order.strike, order.expiry)]
                    net = sum(p["quantity"] * (1 if p["side"] == "LONG" else -1 if p["side"] == "SHORT" else 0) for p in held)
                    order.execution_role = "exit" if (net > 0 and order.side == TradeSide.SELL) or (net < 0 and order.side == TradeSide.BUY) else "entry"
                if order.broker_order_id in by_broker_id:
                    order.filled_at = by_broker_id[order.broker_order_id].timestamp
            # New live facts are handled after publication; they cannot append duplicates.
            try:
                manifest, members = await asyncio.to_thread(stage, session, account, trades, scoped_orders, positions, scoped_executions, orders)
                if protection and (version != getattr(session, '_protection_revision', 0)
                        or bundle.revision != kotak_reports.state(broker).revision
                        or kotak_reports.state(broker).foreground):
                    from app.services.protection_recovery import Deferred
                    raise Deferred('Trading changed during background staging; the existing revision remains active')
                # Publish under a short callback barrier -- everything above
                # (fetch, build, FIFO verify, including its possible forced
                # re-fetch on disagreement) runs with no barrier at all, for
                # both the manual and background refresh paths, so a slow
                # Kotak report fetch never blocks new order submission/edit/
                # cancel. Only this brief stage+commit window (a handful of
                # sequential DynamoDB writes, no further broker calls) does.
                # A fill/cancel/reject callback that fires before this point
                # runs immediately against still-current state (nothing
                # authoritative has been republished yet, so there's no
                # race); one that fires during this window is deferred and
                # replayed right after commit below.
                session.broker_refresh_events = []
                await asyncio.to_thread(commit, session, manifest, members)
            except Deferred:
                raise
            except Exception as exc:
                logger.warning("broker_snapshot_persistence_failed session=%s: %s", session.session_id, exc)
                raise SnapshotPersistenceError("Could not persist broker refresh; the previous revision remains active") from exc
            trading._trades[session.session_id] = trades
            # No await between this carry-over and the swap: orders the user
            # placed/edited/cancelled after the report began stay as the local
            # (newer) version instead of being dropped or re-imported as an
            # `external_` twin; the next refresh reconciles them.
            carry_newer_local(orders, order_service._orders.get(session.session_id, {}), bundle.started)
            order_service._orders[session.session_id] = orders
            # build_orders() only ever resolved these on a copy destined for
            # this commit; now that it's live, release any BUY reservation
            # exactly like a local cancel would -- a confirmed-never-placed
            # order holds no broker-side funds to begin with.
            for order_id in absent_order_ids:
                resolved_order = orders.get(order_id)
                if resolved_order is None or resolved_order.reserved_amount <= 0 or resolved_order.is_stoploss:
                    continue
                resolved_order.reservation_revision += 1
                try:
                    await asyncio.to_thread(order_service._credit_reservation, resolved_order, resolved_order.reserved_amount, session.date,
                        resolved_order.model_copy(update={"status": OrderStatus.CANCELLED, "reserved_amount": 0.0}))
                except Exception:
                    resolved_order.reservation_revision -= 1
                    raise
                resolved_order.reserved_amount = 0.0
            session.kotak_order_map = {o.order_id: o.broker_order_id for o in orders.values() if o.broker_order_id}
            session.broker_positions = positions
            from app.services.fifo_positions import unique_executions
            session._fifo_executions = unique_executions(session, scoped_executions, master)
            session._fifo_account = account
            session._broker_state_version = getattr(session, "_broker_state_version", 0) + 1
            session._broker_snapshot_revision = manifest["revision"]
            session._protection_revision = getattr(session, "_protection_revision", 0) + 1
            session._kotak_report_bundle = bundle
            events, session.broker_refresh_events = session.broker_refresh_events, None
            for callback, args in events:
                callback(*args)
            for order in order_service.get_open_orders(session.session_id):
                if order.broker_order_id:
                    simulation._register_kotak_sl_for_order(session, order, asyncio.get_running_loop(), attach_only=True)
            if not protection:
                from app.services.execution_broker import name
                if name(session) == 'kite':
                    from app.services.entry_sl_watcher import on_entry_filled
                    for entry in order_service.get_all_orders(session.session_id):
                        if entry.execution_role != 'exit' and entry.broker_filled_quantity and (entry.entry_sl_price is not None or entry.is_autostop):
                            on_entry_filled(entry, session, asyncio.get_running_loop())
                if not policy.enabled(session.user_id) and any(o.recovery_state in ('prepared', 'submitting', 'unknown')
                        for o in order_service.get_all_orders(session.session_id)):
                    from app.services.kotak_protection import reconcile_sent_orders
                    await reconcile_sent_orders(session, broker, scoped_orders)
                from app.services.kotak_protection import request
                request(session, reason='refresh', delay=0, invalidate=False)
                from app.services.protection_recovery import resume
                await resume(session)
            from app.services.broker_conversion import reconcile_refresh
            await reconcile_refresh(session, scoped_orders, started=getattr(bundle, 'started', None))
            wallet_balance, wallet_error, wallet_display_balance = None, None, None
            try:
                from app.services import real_accounting
                account_wallet = (await real_accounting.refresh(session.user_id, session.date, broker,
                    reason="reconcile", executions=executions, positions=raw_positions)) if not protection else None
                if account_wallet is None:
                    account_wallet = {"session_capital": session.session_capital, "balance": None, "display_balance": None}
                broker_name = getattr(broker, 'execution_broker', None)
                if isinstance(broker_name, str):
                    session.broker_account_id = account
                    session.wallet_ledger_id = f"real:{broker_name}:{account}:{session.date}"
                real_accounting.apply_session_capital(session, account_wallet["session_capital"])
                wallet_balance = account_wallet["balance"]
                wallet_display_balance = account_wallet["display_balance"]
                if getattr(session, "real_funding_period", None) and wallet_balance is not None:
                    from app.services.real_funding import reconcile as reconcile_funding
                    await asyncio.to_thread(reconcile_funding, session, wallet_balance, coherent=not any(o.recovery_state in ("submitting", "unknown") for o in order_service.get_all_orders(session.session_id)))
            except Exception as exc:
                wallet_balance, wallet_error = None, f"Could not refresh Kotak wallet: {exc}"
                logger.warning("broker_snapshot_wallet_failed session=%s: %s", session.session_id, exc)
            current = trading.get_trades(session.session_id)
            result = {"reconciled": len(current), "updated": len(scoped_orders), "imported": 0,
                      "orders": scoped_orders, "open_orders": [r for r in scoped_orders if r["status"] not in ("complete", "filled", "cancelled", "canceled", "rejected", "expired")],
                      "trades": [t.model_dump(mode="json") for t in current],
                      "positions": getattr(session, "broker_positions", positions),
                      "local_entry_orders": [o.model_dump(mode="json") for o in order_service.get_open_orders(session.session_id) if not o.broker_order_id],
                      "application_orders": [o.model_dump(mode="json") for o in order_service.get_open_orders(session.session_id)],
                      "snapshot_revision": manifest["revision"], "synced_at": manifest["synced_at"],
                      "state_version": getattr(session, "_broker_state_version", 0), "state_generation": STATE_GENERATION,
                      "wallet_balance": wallet_balance, "wallet_display_balance": wallet_display_balance,
                      "session_capital": session.session_capital if wallet_error is None else None, "wallet_error": wallet_error}
            session.queue.put_nowait(json.dumps({"type": "broker_snapshot", "session_id": session.session_id, **result}))
            logger.info("broker_snapshot_published session=%s revision=%s orders=%d trades=%d deferred=%d wallet_ok=%s",
                        session.session_id, manifest["revision"], len(scoped_orders), len(current), len(events), wallet_error is None)
            return result
        finally:
            events = getattr(session, "broker_refresh_events", None)
            session.broker_refresh_events = None
            if events:
                for callback, args in events:
                    callback(*args)


def active_partition(session_id):
    """In-memory committed pointer for hot-path writes; restored before resuming."""
    return _links.get(session_id, {}).get("active_partition")


def restore_orders(session):
    from app.services import order_service
    from app.services.db import get_dynamodb_resource
    link = link_for(session.session_id)
    db = get_dynamodb_resource()
    manifest = db.Table("Sessions").get_item(Key={"session_id": link["projection_id"]}, ConsistentRead=True).get("Item", {}) if link else {}
    if manifest:
        _links[session.session_id] = {"projection_id": manifest["session_id"], **manifest}
        session.broker_projection_id = manifest["session_id"]
    rows = query_all(db.Table("Orders"), KeyConditionExpression=Key("session_id").eq(manifest.get("active_partition", session.session_id)), ConsistentRead=True)
    orders = {}
    for row in rows:
        if "order_type" in row:
            order = Order.model_validate({**row, "session_id": session.session_id})
            orders[order.order_id] = order
    order_service._orders[session.session_id] = orders
    session.kotak_order_map = {o.order_id: o.broker_order_id for o in orders.values() if o.broker_order_id}
    if manifest:
        session.broker_positions = [row["broker_position"] for row in rows if "broker_position" in row]
        executions = [dict(row["broker_execution"]) for row in rows if "broker_execution" in row]
        if executions or not any(p["quantity"] for p in session.broker_positions):
            from app.services.fifo_positions import unique_executions, verified_positions
            try:
                ledger = unique_executions(session, executions)
                restored = verified_positions(session, ledger, session.broker_positions)
            except ValueError:
                session._fifo_executions = None
                logger.exception("restored_fifo_incomplete session=%s; broker refresh required", session.session_id)
            else:
                session._fifo_executions = ledger
                session.broker_positions = restored
        session._broker_state_version = getattr(session, "_broker_state_version", 0) + 1


def apply_position_fill(session, order, quantity, price):
    from app.services.fifo_positions import live_delta, positions as fifo_positions
    execution = live_delta(session, order, quantity, price)
    if execution is not None:
        session.broker_positions = fifo_positions(session, session._fifo_executions)
        session._broker_state_version = getattr(session, "_broker_state_version", 0) + 1
        partition = active_partition(session.session_id)
        if partition:
            from app.services.db import get_dynamodb_resource
            db = get_dynamodb_resource()
            try:
                item = encode({"session_id": partition,
                    "order_id": "execution:" + execution["exchange"] + ":" + order.broker_order_id + ":" + execution["execution_id"], "broker_execution": execution})
                if getattr(session, "trading_style", "intraday") == "swing":
                    from app.services.real_session_slots import fenced_put
                    fenced_put(session, "Orders", item)
                else:
                    db.Table("Orders").put_item(Item=item)
                for index, row in enumerate(session.broker_positions):
                    db.Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": f"position:{index}", "broker_position": row}))
            except Exception:
                if getattr(session, "trading_style", "intraday") == "swing":
                    session.real_recovery_pending = True
                    session.real_history_warning = "Live execution persistence failed; broker reconciliation required"
                logger.exception("live_fifo_persistence_failed session=%s; refresh before reattachment", session.session_id)
        return
    # Legacy/unrefreshed open books keep broker basis until verified history is available.
    positions = session.broker_positions
    position = next((p for p in positions if (p.get("right"), p.get("strike"), p.get("expiry")) == (order.right, order.strike, order.expiry)), None)
    if position is None:
        position = {**Position(symbol=session.symbol, side="FLAT", quantity=0, avg_entry_price=0).model_dump(), "right": order.right, "strike": order.strike, "expiry": order.expiry}
        positions.append(position)
    signed = position["quantity"] * (1 if position["side"] == "LONG" else -1 if position["side"] == "SHORT" else 0)
    change = quantity * (1 if order.side == TradeSide.BUY else -1)
    net = signed + change
    avg = float(position["avg_entry_price"])
    if not signed or signed * change > 0:
        avg = (abs(signed) * avg + quantity * price) / abs(net)
    elif signed * net < 0:
        avg = price
    position.update(quantity=abs(net), side="LONG" if net > 0 else "SHORT" if net < 0 else "FLAT", avg_entry_price=avg if net else 0)
    partition = active_partition(session.session_id)
    if partition:
        from app.services.db import get_dynamodb_resource
        index = positions.index(position)
        get_dynamodb_resource().Table("Orders").put_item(Item=encode({"session_id": partition, "order_id": f"position:{index}", "broker_position": position}))


def remap_labels(old_rows, labels, new_trades):
    """Only carry labels whose entry/exit executions map uniquely to broker rows."""
    from app.services.trade_label_service import compute_round_trip_state
    new_rows = [t.model_dump(mode="json") for t in new_trades]
    def identity(row):
        return (row.get("side"), row.get("right"), row.get("strike"), row.get("expiry"),
                int(row.get("timestamp", 0)), int(row.get("quantity", 0)), round(float(row.get("price", 0)), 6))
    by_identity = defaultdict(list)
    for row in new_rows:
        by_identity[identity(row)].append(row["trade_id"])
    mapping = {}
    for row in old_rows:
        candidates = [r["trade_id"] for r in new_rows if broker_report_id(row) and broker_report_id(r) == broker_report_id(row)]
        if not candidates:
            candidates = by_identity[identity(row)]
        if len(candidates) == 1:
            mapping[row["trade_id"]] = candidates[0]
    old_completed, old_open = compute_round_trip_state(old_rows)
    completed, opened = compute_round_trip_state(new_rows)
    def fingerprint(rt, ids):
        entries = [ids.get(r["trade_id"]) for r in rt["entry_trades"]]
        exits = [ids.get(r["trade_id"]) for r in rt["exit_trades"]]
        return (tuple(entries), tuple(exits)) if entries and all(entries) and all(exits) else None
    targets = defaultdict(list)
    for rt in completed + opened:
        targets[fingerprint(rt, {r["trade_id"]: r["trade_id"] for r in new_rows})].append(rt["index"])
    old_by_index = {rt["index"]: rt for rt in old_completed + old_open}
    result = []
    for label in labels:
        rt = old_by_index.get(int(label["round_trip_index"]))
        key = fingerprint(rt, mapping) if rt else None
        if key and len(targets[key]) == 1:
            result.append({**label, "round_trip_index": targets[key][0]})
    return result


def projected_labels(session_id):
    from app.services.db import get_dynamodb_resource
    partition = active_partition(session_id)
    if not partition:
        link = link_for(session_id)
        if not link:
            return None
        manifest = get_dynamodb_resource().Table("Sessions").get_item(Key={"session_id": link["projection_id"]}, ConsistentRead=True).get("Item", {})
        partition = manifest.get("active_partition")
        if partition:
            _links[session_id] = {"projection_id": link["projection_id"], **manifest}
    if not partition:
        return None
    rows = query_all(get_dynamodb_resource().Table("Orders"), KeyConditionExpression=Key("session_id").eq(partition), ConsistentRead=True)
    return [{**row["mapped_label"], "session_id": session_id} for row in rows if "mapped_label" in row]


def encode_label_fields(row):
    return {k: str(row.get(k, "")) for k in ("expected_category", "expected_strategy", "actual_category", "actual_strategy", "entry_tag", "exit_tag")}


def read_labels(db, session_id):
    from botocore.exceptions import ClientError
    try:
        return query_all(db.Table("TradeLabels"), KeyConditionExpression=Key("session_id").eq(session_id), ConsistentRead=True)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ResourceNotFoundException":
            return []
        raise
