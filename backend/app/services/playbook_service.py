"""
Playbook — the strategies a trader has researched and now practises (Phase 28, S43).

Table (created lazily, like DayNotes; also in scripts/setup-dynamodb-tables.py)
  PlaybookEntries  PK user_id, SK strategy_key (``category::strategy``, the Deep Dive key)

An entry only holds what the trader wrote and when the strategy joined the Playbook: four notes (when to enter, where the thesis
failed, where to add, where to trim) and a ``retired`` flag. Everything else is read from data that already exists:

  * the Deep Dive (``deep_dive_service``): examples, failed examples, strength, tag percentages, planned Risk : Reward;
  * the trades (``performance_service.load_cycles``): a trade belongs to a strategy when its EXPECTED or its ACTUAL category
    and strategy is that pair (the rule of the Pattern Library's "From your trades"); a run date is the IST day the session was
    run on, so Replay and Stepwise practice are read by when they were practised, not by the market day they replay.

Removing a strategy from the Playbook retires the entry (its notes are kept and come back when it is added again). It never
touches the Deep Dive, a label or a trade. Nothing here writes to a session, an order or the broker.
"""
from __future__ import annotations

import copy
import logging
import math
import threading
import time
from datetime import datetime, timezone
from typing import Optional

logger = logging.getLogger(__name__)

TABLE = "PlaybookEntries"
NOTE_FIELDS = ("notes_enter", "notes_thesis_failed", "notes_add", "notes_trim")
NOTE_MAX_CHARS = 4000
MIN_EXAMPLES = 20          # a strategy is "Ready" with at least this many examples that have an outcome ...
MIN_FAILED_PERCENT = 10    # ... and at least this share of them failed (the strategy is studied honestly, not only its wins)
SPARK_POINTS = 30
DRIFT_WINDOW = 10
OVERVIEW_TTL_SECONDS = 60.0
SESSION_TYPES = ("real", "stepwise", "paper", "sim")

_ENSURED = False
_cache: dict[tuple, tuple[float, object]] = {}
_cache_lock = threading.Lock()


# ── Readiness ────────────────────────────────────────────────────────────────

def readiness(with_outcome: int, failed: int) -> dict:
    """Whether a strategy has enough examples to trust: 20 with an outcome and at least 10% of them failed.

    ``needed_failed`` is the failed count the current number of examples calls for (rounded up, never less than the 20-example
    case), so the screen can say "2 more failed examples". One TypeScript twin in ``shared/playbook/model.ts`` does the same
    arithmetic; both are held to ``tests/fixtures/playbook_readiness.json``.
    """
    with_outcome, failed = max(int(with_outcome), 0), max(int(failed), 0)
    needed_failed = -(-max(with_outcome, MIN_EXAMPLES) * MIN_FAILED_PERCENT // 100)
    return {
        "ready": with_outcome >= MIN_EXAMPLES and failed >= needed_failed,
        "examples": with_outcome, "failed": failed,
        "needed_examples": MIN_EXAMPLES, "needed_failed": needed_failed,
        "more_examples": max(MIN_EXAMPLES - with_outcome, 0), "more_failed": max(needed_failed - failed, 0),
    }


# ── Table ────────────────────────────────────────────────────────────────────

def _resource():
    from app.services.db import get_dynamodb_resource
    return get_dynamodb_resource()


def _table():
    global _ENSURED
    if not _ENSURED:
        try:
            from app.services.db import get_dynamodb_client
            if TABLE not in set(_resource().meta.client.list_tables()["TableNames"]):
                client = get_dynamodb_client()
                client.create_table(
                    TableName=TABLE, BillingMode="PAY_PER_REQUEST",
                    KeySchema=[{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "strategy_key", "KeyType": "RANGE"}],
                    AttributeDefinitions=[{"AttributeName": "user_id", "AttributeType": "S"}, {"AttributeName": "strategy_key", "AttributeType": "S"}],
                )
                client.get_waiter("table_exists").wait(TableName=TABLE)
                logger.info("Created %s table", TABLE)
            _ENSURED = True
        except Exception:
            logger.exception("Failed to ensure %s table", TABLE)
    return _resource().Table(TABLE)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _key(category: str, strategy: str) -> str:
    from app.services.deep_dive_service import dive_key
    return dive_key(category, strategy)


def _text(value, label: str) -> str:
    text = str(value or "").strip()
    if len(text) > NOTE_MAX_CHARS:
        raise ValueError(f"{label} is too long (at most {NOTE_MAX_CHARS} characters)")
    return text


def _serialize(row: dict) -> dict:
    category, strategy = row["strategy_key"].split("::", 1)
    return {"category": category, "strategy": strategy, "added_at": row.get("added_at"), "updated_at": row.get("updated_at"),
            "retired": bool(row.get("retired")), **{field: row.get(field, "") for field in NOTE_FIELDS}}


def _rows(user_id: str, include_retired: bool = False) -> list[dict]:
    from boto3.dynamodb.conditions import Key
    items: list[dict] = []
    params: dict = {"KeyConditionExpression": Key("user_id").eq(user_id)}
    table = _table()
    while True:
        page = table.query(**params)
        items.extend(page.get("Items", []))
        if not page.get("LastEvaluatedKey"):
            break
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    return [_serialize(r) for r in items if include_retired or not r.get("retired")]


def _row(user_id: str, key: str) -> Optional[dict]:
    return _table().get_item(Key={"user_id": user_id, "strategy_key": key}).get("Item")


def _changed() -> None:
    with _cache_lock:
        _cache.clear()


# ── Entries ──────────────────────────────────────────────────────────────────

def add_entry(user_id: str, category: str, strategy: str) -> dict:
    """Puts a strategy into the Playbook (any time; there is no gate, the badge says how ready it is). Re-adding restores notes."""
    key = _key(category, strategy)
    now = _now()
    existing = _row(user_id, key)
    if existing:
        if existing.get("retired"):
            _table().update_item(Key={"user_id": user_id, "strategy_key": key}, UpdateExpression="SET retired = :f, updated_at = :t",
                                 ExpressionAttributeValues={":f": False, ":t": now})
    else:
        _table().put_item(Item={"user_id": user_id, "strategy_key": key, "added_at": now, "updated_at": now, "retired": False,
                                **{field: "" for field in NOTE_FIELDS}})
    _changed()
    return _serialize(_row(user_id, key))


def save_notes(user_id: str, category: str, strategy: str, notes: dict) -> dict:
    """Replaces the four notes of an entry; a field left out keeps its text. The strategy must already be in the Playbook."""
    key = _key(category, strategy)
    existing = _row(user_id, key)
    if not existing or existing.get("retired"):
        raise LookupError("Add the strategy to the Playbook first")
    values = {field: _text(notes[field], field.replace("notes_", "").replace("_", " ")) for field in NOTE_FIELDS if field in notes}
    values["updated_at"] = _now()
    names = {f"#{i}": name for i, name in enumerate(values)}
    _table().update_item(
        Key={"user_id": user_id, "strategy_key": key},
        UpdateExpression="SET " + ", ".join(f"#{i} = :{i}" for i in range(len(values))),
        ExpressionAttributeNames=names, ExpressionAttributeValues={f":{i}": v for i, v in enumerate(values.values())})
    _changed()
    return _serialize(_row(user_id, key))


def retire_entry(user_id: str, category: str, strategy: str) -> dict:
    key = _key(category, strategy)
    if not _row(user_id, key):
        raise LookupError("This strategy is not in the Playbook")
    _table().update_item(Key={"user_id": user_id, "strategy_key": key}, UpdateExpression="SET retired = :t, updated_at = :n",
                         ExpressionAttributeValues={":t": True, ":n": _now()})
    _changed()
    return {"category": category.strip(), "strategy": strategy.strip(), "retired": True}


# ── Trades of a strategy ─────────────────────────────────────────────────────

def run_date(cycle: dict) -> Optional[str]:
    from app.services.performance_service import created_date_ist
    return created_date_ist(cycle.get("created_at"))


def matched_as(cycle: dict, category: str, strategy: str) -> Optional[str]:
    """``both``, ``expected`` or ``actual``: how a round trip's label names this strategy; None when it does not."""
    label = cycle.get("label") or {}
    expected = (label.get("expected_category"), label.get("expected_strategy")) == (category, strategy)
    actual = (label.get("actual_category"), label.get("actual_strategy")) == (category, strategy)
    return "both" if expected and actual else "expected" if expected else "actual" if actual else None


def _r_of(cycle: dict) -> Optional[float]:
    """Realized R when the trade had a first stop, else the older R multiple from the entry sizing stop, else None."""
    risk = cycle.get("risk") or {}
    value = risk.get("realized_r") if risk.get("has_stop") else None
    if value is None:
        value = cycle.get("r_multiple")
    return None if value is None else float(value)


def _mean(values: list[float]) -> Optional[float]:
    return round(sum(values) / len(values), 3) if values else None


BUCKETS = ("matched", "misjudged", "unexpected", "unlabelled")


def bucket_of(how: str, expected: dict, actual: dict) -> str:
    """How a trade of this strategy relates to what the trader expected.

    matched      expected and actual are both this strategy: how well it is executed;
    misjudged    expected this strategy, it turned out another one: the thesis was called wrong;
    unexpected   it was this strategy, another one was expected: a setup not recognised or planned wrongly;
    unlabelled   the other side has no strategy yet (the trade is not fully labelled), so nothing can be said.
    """
    if how == "both":
        return "matched"
    other = actual if how == "expected" else expected
    if not other.get("strategy"):
        return "unlabelled"
    return "misjudged" if how == "expected" else "unexpected"


def trade_row(cycle: dict, how: str) -> dict:
    from app.services.traded_patterns_service import setup_side
    risk = cycle.get("risk") or {}
    label = cycle.get("label") or {}
    expected = {"category": label.get("expected_category"), "strategy": label.get("expected_strategy")}
    actual = {"category": label.get("actual_category"), "strategy": label.get("actual_strategy")}
    return {
        "cycle_id": cycle["cycle_id"], "session_id": cycle["session_id"], "round_trip_index": cycle.get("index"),
        "date": cycle["date"], "run_date": run_date(cycle), "mode": cycle["mode"], "practice": bool(cycle.get("practice")),
        "symbol": cycle["symbol"], "right": cycle.get("right"), "direction": cycle["direction"], "state": cycle["state"],
        "entry_time": cycle["entry_time"], "exit_time": cycle.get("exit_time"),
        "net_pnl": cycle["net_pnl"], "pnl_pct": cycle.get("pnl_pct"), "matched_as": how,
        "side": setup_side(cycle.get("right"), "BUY" if cycle["direction"] == "LONG" else "SELL"),
        "expected": expected, "actual": actual, "bucket": bucket_of(how, expected, actual),
        "r": _r_of(cycle), "risk": risk or None,
    }


def _drift(rows: list[dict]) -> dict:
    """Mean R of the last ``DRIFT_WINDOW`` closed trades against the ``DRIFT_WINDOW`` before them (oldest run date first)."""
    values = [r["r"] for r in rows if r["r"] is not None]
    last, prior = values[-DRIFT_WINDOW:], values[-2 * DRIFT_WINDOW:-DRIFT_WINDOW]
    if len(last) < DRIFT_WINDOW or len(prior) < DRIFT_WINDOW:
        return {"last": _mean(last), "prior": _mean(prior), "direction": None}
    a, b = _mean(last), _mean(prior)
    return {"last": a, "prior": b, "direction": "up" if a - b > 0.1 else "down" if b - a > 0.1 else "flat"}


def _trade_headline(rows: list[dict]) -> dict:
    closed = [r for r in rows if r["state"] == "closed"]
    wins = sum(1 for r in closed if r["net_pnl"] > 0)
    rs = [r["r"] for r in closed if r["r"] is not None]
    run_dates = sorted(r["run_date"] for r in rows if r["run_date"])
    ordered = sorted(closed, key=lambda r: (r["run_date"] or "", r["entry_time"]))
    return {
        "trades": len(closed), "wins": wins, "win_pct": round(100 * wins / len(closed), 1) if closed else None,
        "net_pnl": round(sum(r["net_pnl"] for r in closed), 2), "mean_r": _mean(rs), "r_measured": len(rs),
        "last_run_date": run_dates[-1] if run_dates else None,
        "spark": [round(r["r"], 2) if r["r"] is not None else None for r in ordered][-SPARK_POINTS:],
        "drift": _drift(ordered),
    }


def _clean_filters(filters: Optional[dict]) -> dict:
    filters = dict(filters or {})
    for name in ("created_from", "created_to"):
        value = filters.get(name)
        if value:
            if len(str(value)) != 10:
                raise ValueError("Dates must be YYYY-MM-DD")
            datetime.strptime(str(value), "%Y-%m-%d")
    if filters.get("created_from") and filters.get("created_to") and filters["created_from"] > filters["created_to"]:
        raise ValueError("Run-on start date must not follow its end date")
    if filters.get("side") not in (None, "", "buy", "sell"):
        raise ValueError("Side must be 'buy' or 'sell'")
    types = filters.get("session_types")
    if types:
        bad = [t for t in types if t not in SESSION_TYPES]
        if bad:
            raise ValueError("Unknown session type")
    return filters


def _load_all(user_id: str) -> list[dict]:
    """Every intraday cycle of the user, practice runs included: one slow read (every session's orders and stops) for any filters."""
    from app.services import performance_service as perf
    return perf.load_cycles(user_id, include_practice=True, trading_style="intraday")


def _keeps(cycle: dict, filters: dict) -> bool:
    """The session filters, applied to a loaded cycle: the same rules `load_cycles` applies to a session before it reads it."""
    from app.services.performance_service import created_date_ist
    if cycle.get("practice") and filters.get("include_practice", True) is False:
        return False
    types = filters.get("session_types")
    if types and (cycle.get("mode") or "sim") not in types:
        return False
    if filters.get("created_from") or filters.get("created_to"):
        run = created_date_ist(cycle.get("created_at"))
        if run is None or (filters.get("created_from") and run < filters["created_from"]) or (filters.get("created_to") and run > filters["created_to"]):
            return False
    return True


def _cycles_cached(user_id: str, filters: dict) -> list[dict]:
    """The cycles the filters keep. The slow read happens once per `OVERVIEW_TTL_SECONDS` whatever the filters, so changing the
    session types or the run dates in the screen is answered from memory after the first read."""
    key = (user_id, "all")
    with _cache_lock:
        hit = _cache.get(key)
        cycles = hit[1] if hit and hit[0] > time.monotonic() else None
    if cycles is None:
        cycles = _load_all(user_id)
        with _cache_lock:
            _cache[key] = (time.monotonic() + OVERVIEW_TTL_SECONDS, cycles)
    return [copy.deepcopy(c) for c in cycles if _keeps(c, filters)]


# ── Overview (the Quiver) ────────────────────────────────────────────────────

def overview(user_id: str, filters: Optional[dict] = None) -> dict:
    """Every Playbook strategy with its readiness and headline numbers, and the strategies that could still be added.

    One pass over the user's cycles is grouped by strategy in memory (not one report per strategy).
    """
    from app.services import deep_dive_service as dive
    filters = _clean_filters(filters)
    entries = _rows(user_id)
    dives = dive.own_dives(user_id)
    cycles = _cycles_cached(user_id, filters)
    by_strategy: dict[tuple[str, str], list[dict]] = {}
    for cycle in cycles:
        label = cycle.get("label") or {}
        pairs = {(label.get(f"{kind}_category"), label.get(f"{kind}_strategy")) for kind in ("expected", "actual")}
        for pair in pairs:
            if pair[0] and pair[1]:
                by_strategy.setdefault(pair, []).append(cycle)

    def card(category: str, strategy: str) -> dict:
        entry = dives.get(f"{category}::{strategy}", {"setups": [], "tags": []})
        stats = dive.compute_stats(dive.annotate_gaps(entry["setups"], entry["tags"]), entry["tags"])
        rows = [trade_row(c, matched_as(c, category, strategy)) for c in by_strategy.get((category, strategy), [])]
        sides = [s for s in ("buy", "sell") if any(x["side"] == s for x in entry["setups"])]
        return {
            "category": category, "strategy": strategy, "sides": sides,
            "readiness": readiness(stats["with_outcome"], stats["failed"]),
            "deep_dive": {"days": stats["days"], "setups": stats["setups"], "success": stats["success"], "failed": stats["failed"],
                          "with_outcome": stats["with_outcome"], "success_pct": stats["success_pct"], "strength": stats["strength"],
                          "planned_r": {"median": stats["risk_ratio"]["median"], "mean": stats["risk_ratio"]["mean"],
                                        "expected_r": stats["risk_ratio"]["expected_r"]}},
            "trades": _trade_headline(rows),
        }

    cards = []
    for entry in entries:
        cards.append({**entry, **card(entry["category"], entry["strategy"])})
    in_playbook = {(e["category"], e["strategy"]) for e in entries}
    addable = sorted(
        ({"category": key.split("::", 1)[0], "strategy": key.split("::", 1)[1],
          "readiness": readiness(*_outcome_counts(value))}
         for key, value in dives.items() if value["setups"] and tuple(key.split("::", 1)) not in in_playbook),
        key=lambda d: (d["category"].casefold(), d["strategy"].casefold()))
    cards.sort(key=lambda c: (not c["readiness"]["ready"], c["category"].casefold(), c["strategy"].casefold()))
    return {"entries": cards, "addable": addable,
            "totals": {"strategies": len(cards), "ready": sum(1 for c in cards if c["readiness"]["ready"]),
                       "developing": sum(1 for c in cards if not c["readiness"]["ready"])}}


def _outcome_counts(dive_entry: dict) -> tuple[int, int]:
    with_outcome = [s for s in dive_entry["setups"] if s.get("outcome")]
    return len(with_outcome), sum(1 for s in with_outcome if s["outcome"] != "success")


# ── One strategy ─────────────────────────────────────────────────────────────

def _series_by_run_date(rows: list[dict]) -> list[dict]:
    days: dict[str, list[dict]] = {}
    for row in rows:
        if row["state"] == "closed" and row["run_date"]:
            days.setdefault(row["run_date"], []).append(row)
    out = []
    for day in sorted(days):
        items = days[day]
        rs = [r["r"] for r in items if r["r"] is not None]
        out.append({"run_date": day, "trades": len(items), "wins": sum(1 for r in items if r["net_pnl"] > 0),
                    "net_pnl": round(sum(r["net_pnl"] for r in items), 2), "mean_r": _mean(rs),
                    "modes": sorted({r["mode"] for r in items})})
    return out


def _buckets(rows: list[dict]) -> dict:
    """Trades, wins, win %, net P&L and mean R per bucket (all four always present), so the cost of misjudging shows."""
    out = {}
    for name in BUCKETS:
        items = [r for r in rows if r["bucket"] == name and r["state"] == "closed"]
        wins = sum(1 for r in items if r["net_pnl"] > 0)
        rs = [r["r"] for r in items if r["r"] is not None]
        out[name] = {"trades": len(items), "wins": wins, "win_pct": round(100 * wins / len(items), 1) if items else None,
                     "net_pnl": round(sum(r["net_pnl"] for r in items), 2), "mean_r": _mean(rs), "r_measured": len(rs)}
    return out


def missed_setups(setups: list[dict], traded: set[tuple]) -> list[dict]:
    """Deep Dive examples that worked (a success of any grade) on a day, symbol and side where no trade of this strategy was taken."""
    rows = [{"date": s["date"], "symbol": s["symbol"], "side": s["side"], "setup_no": s.get("setup_no", 1), "outcome": s["outcome"],
             "strength": s.get("strength"), "risk_ratio": s.get("risk_ratio")}
            for s in setups if s.get("outcome") == "success" and (s["date"], s["symbol"], s["side"]) not in traded]
    return sorted(rows, key=lambda r: (r["date"], r["symbol"], r["side"], r["setup_no"]), reverse=True)


def strategy_detail(user_id: str, category: str, strategy: str, filters: Optional[dict] = None) -> dict:
    """The strategy page's data: the entry and its notes, Deep Dive stats and examples, every trade, the stats of those trades and R:R."""
    from app.services import deep_dive_service as dive
    from app.services.performance_service import cached_report
    from app.services.risk_reward_service import risk_summary
    filters = _clean_filters(filters)
    key = _key(category, strategy)
    category, strategy = category.strip(), strategy.strip()
    row = _row(user_id, key)
    entry = _serialize(row) if row else None
    deep = dive.get_dive(user_id, category, strategy)
    tags = deep["tags"]
    setups = deep["setups"]
    cycles = [c for c in _cycles_cached(user_id, filters) if matched_as(c, category, strategy)]
    if filters.get("side"):
        from app.services.traded_patterns_service import setup_side
        cycles = [c for c in cycles if setup_side(c.get("right"), "BUY" if c["direction"] == "LONG" else "SELL") == filters["side"]]
    rows = [trade_row(c, matched_as(c, category, strategy)) for c in cycles]
    rows.sort(key=lambda r: (r["run_date"] or "", r["entry_time"]), reverse=True)
    # "Missed" is read against every trade of the strategy (practice as chosen) whatever the run-date and session filters, since a day
    # marked in the Deep Dive has no run date: a trade taken any time on that day and symbol, on that side, means it was not missed.
    everything = _cycles_cached(user_id, {"include_practice": filters.get("include_practice", True)})
    traded = {(r["date"], r["symbol"], r["side"]) for r in (trade_row(c, "both") for c in everything if matched_as(c, category, strategy))}
    return {
        "category": category, "strategy": strategy, "entry": entry, "in_playbook": bool(entry and not entry["retired"]),
        "readiness": readiness(*_outcome_counts({"setups": setups})),
        "deep_dive": {
            "all": dive.compute_stats(setups, tags), "buy": dive.compute_stats(setups, tags, "buy"), "sell": dive.compute_stats(setups, tags, "sell"),
            "setups": [{k: s[k] for k in ("date", "symbol", "side", "setup_no", "outcome", "strength", "risk_ratio", "complete") if k in s}
                       for s in setups],
            "tags": [t for t in tags if t["status"] == "active"],
        },
        "trades": {"headline": _trade_headline(rows), "rows": rows, "buckets": _buckets(rows),
                   "by_run_date": _series_by_run_date(rows), "missed": missed_setups(setups, traded)},
        "report": cached_report(cycles) if cycles else None,
        "risk": risk_summary(cycles),
        "filters": {k: v for k, v in filters.items() if v not in (None, "")},
    }
