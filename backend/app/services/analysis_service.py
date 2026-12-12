"""
Trade analysis service: queries Sessions and Trades from DynamoDB to produce
per-session P&L summaries for the Trade Analysis screen.
"""
from __future__ import annotations

from app.services.instrument_identity import strike_number
import logging
from decimal import Decimal

logger = logging.getLogger(__name__)


def _safe_float(val) -> float:
    if isinstance(val, Decimal):
        return float(val)
    return float(val) if val is not None else 0.0


def get_sessions_for_user(
    user_id: str,
    symbol: str | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    instrument_type: str | None = None,
    session_type: str | None = None,
    trading_style: str | None = None,
    portfolio_id:str|None=None,
    created_from: str | None = None,
    created_to: str | None = None,
) -> list[dict]:
    """
    Return sessions for a user, optionally filtered by symbol, date range,
    and instrument type. Results are sorted newest-first.

    `created_from` / `created_to` (inclusive, IST day) select sessions by the day they were run, which differs from the market
    date for replay and stepwise. A session without `created_at` is left out whenever either is set; swing is never filtered.
    """
    try:
        from app.services.db import get_dynamodb_resource
        from boto3.dynamodb.conditions import Key
        table = get_dynamodb_resource().Table("Sessions")
        resp = table.query(
            IndexName="UserIdIndex",
            KeyConditionExpression=Key("user_id").eq(user_id),
        )
        items = resp.get("Items", [])
        while resp.get("LastEvaluatedKey"):
            resp = table.query(IndexName="UserIdIndex", KeyConditionExpression=Key("user_id").eq(user_id), ExclusiveStartKey=resp["LastEvaluatedKey"])
            items.extend(resp.get("Items", []))

        raw_items = [s for s in items if s.get('user_id') == user_id]
        items = [s for s in raw_items if s.get("record_type")!="swing_portfolio"]
        items = [s for s in items if not s.get("broker_projection_owner") or s["broker_projection_owner"] == s["session_id"]]
        items = [{**s,'snapshot_session_ids':sorted({s['session_id'],*[alias['session_id'] for alias in raw_items if alias.get('broker_projection_owner') == s['session_id'] and alias.get('date') == s.get('date') and alias.get('symbol') == s.get('symbol') and alias.get('instrument_type','equity') == s.get('instrument_type','equity')]})} for s in items]
        if symbol:
            items = [s for s in items if s.get("symbol") == symbol]
        if trading_style:items=[s for s in items if s.get("trading_style","intraday")==trading_style]
        if portfolio_id:items=[s for s in items if s.get("portfolio_id")==portfolio_id]
        if start_date:
            items = [s for s in items if s.get("trading_style")=="swing" or s.get("date", "") >= start_date]
        if end_date:
            items = [s for s in items if s.get("trading_style")=="swing" or s.get("date", "") <= end_date]
        if created_from or created_to:
            from app.services.performance_service import created_date_ist
            def ran_in_range(s):
                if s.get("trading_style") == "swing":
                    return True
                day = created_date_ist(s.get("created_at"))
                return day is not None and (not created_from or day >= created_from) and (not created_to or day <= created_to)
            items = [s for s in items if ran_in_range(s)]
        if instrument_type:
            items = [s for s in items if s.get("instrument_type") == instrument_type]
        if session_type:
            items = [s for s in items if s.get("session_type", "sim") == session_type]

        return sorted(items, key=lambda s: (s.get("date", ""), s.get("session_id", "")), reverse=True)
    except Exception:
        logger.exception("Failed to query sessions for user %s", user_id)
        raise RuntimeError("Session history could not be read")


def get_trades_for_session(session_id: str) -> list[dict]:
    """Return all trades for a session, resolving committed broker revisions."""
    try:
        from app.services.real_broker_state import read_projection
        projected = read_projection(session_id)
        if projected is not None:
            return projected
        from app.services.db import get_dynamodb_resource
        from boto3.dynamodb.conditions import Key
        table = get_dynamodb_resource().Table("Trades")
        resp = table.query(
            KeyConditionExpression=Key("session_id").eq(session_id),
        )
        items = resp.get("Items", [])
        while resp.get("LastEvaluatedKey"):
            resp = table.query(KeyConditionExpression=Key("session_id").eq(session_id), ExclusiveStartKey=resp["LastEvaluatedKey"])
            items.extend(resp.get("Items", []))
        return sorted(items, key=lambda t: int(t.get("execution_sort_time") or int(t.get("timestamp", 0)) * 1_000_000))
    except Exception:
        logger.exception("Failed to query trades for session %s", session_id)
        raise RuntimeError("Execution history could not be read")


def _practice_flag(session: dict) -> dict | None:
    """A practice run's strategy for the session list. Never its recorded side or marks (those appear in the review once it has ended)."""
    from app.services.simulation import load_practice
    marker = load_practice(session)
    return {"category": marker["category"], "strategy": marker["strategy"]} if marker else None


def compute_session_summary(session: dict, trades: list[dict], cycles: list[dict] | None = None) -> dict:
    """
    Given a session record and its trades, compute P&L metrics.

    Net realized P&L = FIFO matched portions after allocated entry/exit fees
    P&L % = net P&L / session_capital * 100  (if session_capital > 0)
    """
    session_capital = _safe_float(session.get("session_capital", 0))

    from app.services.performance_service import build_cycles,created_date_ist,load_session_cycles
    if cycles is None:
        cycles=load_session_cycles(session,include_labels=False) if session.get("trading_style")=="swing" else build_cycles(session,trades)
    net_pnl = sum(c["net_pnl"] for c in cycles)
    total_commission = sum(_safe_float(t.get("commission", 0)) for t in trades)
    if session.get("session_type") == "real":
        total_commission = sum(_safe_float(row.get("commission", 0)) for cycle in cycles for row in cycle["executions"])
    open_entry_fees = sum(c["open_entry_fees"] for c in cycles)
    pnl_pct = (net_pnl / session_capital * 100) if session_capital > 0 else 0.0

    buy_count = sum(1 for t in trades if t.get("side") == "BUY")
    sell_count = sum(1 for t in trades if t.get("side") == "SELL")


    return {
        "trading_style":session.get("trading_style","intraday"),
        "portfolio_id":session.get("portfolio_id"),
        "entry_date": min((c.get("entry_date") for c in cycles if c.get("entry_date")),default=None),
        "exit_date": max((c.get("exit_date") for c in cycles if c.get("exit_date")),default=None),
        "session_id": session.get("session_id"),
        "user_id": session.get("user_id"),
        "symbol": session.get("symbol"),
        "date": session.get("date"),
        "start_time": session.get("start_time"),
        "instrument_type": session.get("instrument_type", "equity"),
        "session_type": session.get("session_type", "sim"),
        "strike": session.get("strike"),
        "strike_ce": strike_number(session.get("strike_ce")),
        "strike_pe": strike_number(session.get("strike_pe")),
        "expiry": session.get("expiry"),
        "session_capital": round(session_capital, 2),
        "net_pnl": round(net_pnl, 2),
        "pnl_pct": round(pnl_pct, 4),
        "realized_pnl": round(net_pnl, 4),
        "open_entry_fees": round(open_entry_fees, 4),
        "open_quantity": sum(c["open_quantity"] for c in cycles),
        "unrealized_pnl": None,
        "total_commission": round(total_commission, 4),
        "trade_count": len(trades),
        "round_trip_count": sum(c["state"] == "closed" for c in cycles),
        "winning_round_trip_count": sum(c["state"] == "closed" and c["net_pnl"] > 0 for c in cycles),
        "buy_count": buy_count,
        "sell_count": sell_count,
        "created_date": created_date_ist(session.get("created_at")),
        "practice": _practice_flag(session),
    }


def get_session_summary_with_trades(session_id: str) -> dict | None:
    """Return a full session summary including trades list."""
    try:
        from app.services.db import get_dynamodb_resource
        table = get_dynamodb_resource().Table("Sessions")
        resp = table.get_item(Key={"session_id": session_id})
        session = resp.get("Item")
        if not session:
            return None
        trades = get_trades_for_session(session_id)
        from app.services.performance_service import load_session_cycles, build_cycles
        cycles = (load_session_cycles(session, include_labels=False)
                  if session.get("session_type") == "real" or session.get("trading_style") == "swing"
                  else build_cycles(session, trades))
        from app.services.risk_reward_service import attach_risk
        attach_risk(session, cycles)
        summary = compute_session_summary(session, trades, cycles)
        if session.get("session_type") == "real":
            from app.services.real_analysis_fees import apply_rows
            trades = apply_rows(session, trades)
        summary["trades"] = [_serialize_trade(t) for t in trades]
        summary["orders"] = get_stored_orders(session)
        summary["cycles"] = cycles
        
        return summary
    except Exception:
        logger.exception("Failed to get session summary for %s", session_id)
        return None


def _serialize_trade(t: dict) -> dict:
    return {
        "trade_id": t.get("trade_id", ""),
        "session_id": t.get("session_id", ""),
        "user_id": t.get("user_id", ""),
        "symbol": t.get("symbol", ""),
        "side": t.get("side", ""),
        "quantity": int(t.get("quantity", 1)),
        "price": _safe_float(t.get("price")),
        "timestamp": int(t.get("timestamp", 0)),
        "instrument_type": t.get("instrument_type", "equity"),
        "right": t.get("right"),
        "strike": strike_number(t.get("strike")) if t.get("strike") is not None else None,
        "expiry": t.get("expiry"),
        "commission": _safe_float(t.get("commission", 0)),
        "fee_source": t.get("fee_source"),
        "underlying_price": _safe_float(t.get("underlying_price")) if t.get("underlying_price") is not None else None,
        "source": t.get("source"),
        "execution_id":t.get("execution_id"),
        "order_id":t.get("order_id"),
        "kotak_order_id":t.get("kotak_order_id"),
        "broker_order_id":t.get("broker_order_id") or t.get("kotak_order_id"),
        "execution_broker":t.get("execution_broker"),
        "exchange":t.get("broker_exchange") or t.get("exchange"),
        "product":t.get("broker_product") or t.get("product"),
        "analytics": t.get("analytics"),
        "execution_sort_time": t.get("execution_sort_time"),
    }


def get_stored_orders(session: dict) -> list[dict]:
    """Committed stored order evidence only; never query or reconcile a broker."""
    from app.services.db import get_dynamodb_resource
    from app.services.real_broker_state import link_for
    from app.services.performance_service import query_all
    from app.services.execution_analytics import normalize_metadata
    from app.models.schemas import Order
    from boto3.dynamodb.conditions import Key
    db = get_dynamodb_resource()
    sid = session['session_id']
    link = link_for(sid) if session.get('session_type') == 'real' else None
    manifest = db.Table('Sessions').get_item(Key={'session_id':link['projection_id']},ConsistentRead=True).get('Item',{}) if link else None
    partition = manifest.get('active_partition',sid) if manifest is not None else sid
    rows = query_all(db.Table('Orders'),KeyConditionExpression=Key('session_id').eq(partition),ConsistentRead=True)
    if manifest is not None:
        latest = db.Table('Sessions').get_item(Key={'session_id':link['projection_id']},ConsistentRead=True).get('Item',{})
        if latest.get('revision') != manifest.get('revision') or latest.get('active_partition') != manifest.get('active_partition'):
            raise RuntimeError('Broker order revision changed; retry')
    fields = set(Order.model_fields)
    result = []
    for row in rows:
        if 'order_type' not in row:
            continue
        # An allowlist excludes raw broker payloads or unrelated stored attributes.
        item = {key:value for key,value in row.items() if key in fields}
        if item.get('analytics'):
            item['analytics'] = normalize_metadata(item['analytics'])
        result.append(item)
    by_broker = {(str(item.get('broker_exchange') or ''),str(item.get('broker_order_id') or item.get('kotak_order_id') or '')):item for item in result if item.get('broker_order_id') or item.get('kotak_order_id')}
    report_fields = {'execution_broker','broker_order_id','kotak_order_id','status','side','side_known','symbol','underlying','exchange','quantity','filled_quantity','limit_price','trigger_price','filled_price','order_type','order_time','product','tag','reject_reason','right','strike','expiry','instrument_token'}
    for row in rows:
        if not isinstance(row.get('broker_order'),dict):
            continue
        report = {key:value for key,value in row['broker_order'].items() if key in report_fields}
        matched = by_broker.get((str(report.get('exchange') or ''),str(report.get('broker_order_id') or report.get('kotak_order_id') or '')))
        if matched is not None:
            matched['broker_report'] = report
        else:
            result.append({**report,'order_id':row['order_id'],'source':'broker_report','broker_exchange':report.get('exchange'),'broker_product':report.get('product'),'broker_report':report})
    return sorted(result,key=lambda row:(row.get('placement_time',0),row.get('order_id','')))
