"""
Trade Review themes (Phase 28, Sprint 29).

A **theme** is a short label the trader puts on a day or on some trades to find them again and look at them together ("Overconfident after
wins", "Surprise bar", "A good day"). One vocabulary serves both: a theme on a day card means the whole day, a theme on trades means those
trades. A trade's themes when filtering are its own plus its day's, worked out when asked, never copied onto the trades.

Tables (created lazily, and listed in ``scripts/setup-dynamodb-tables.py``)
  TradeReviewThemes  PK user_id, SK theme_id        the trader's own vocabulary; never deleted, only archived (links survive)
  TradeReviewLinks   PK user_id, SK link_key        one row per theme on a day card or on a trade, an inverted index for search
                     GSI UserDateIndex (user_id, date_key)

  link_key  = ``<theme_id>#<date>#<mode>#<symbol>#<scope>``     a search for a theme is one Query on ``<theme_id>#`` (and a date range)
  date_key  = ``<date>#<mode>#<symbol>#<scope>``                 "which themes does this card or trade have" is one Query on the GSI
  scope     = ``D`` for the day card, ``T<session_id>#<round_trip_index>`` for one trade

The day card is identified like the Analysis card and the day score: date, session type (``sim``, ``stepwise``, ``paper``, ``real``) and symbol.

Four **system themes** (calculated from the day's trades, Sprint 30) are constants here, not rows of the themes table. A link to one has a
``source``: ``manual`` (the trader added it), ``auto`` (the system found it) or ``suppressed`` (the trader removed an automatic one, so a
later recalculation does not put it back). Recalculation never touches ``manual`` or ``suppressed`` rows. System themes are for days only.

Nothing here changes a session, a trade, an order or a label.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

THEMES_TABLE = "TradeReviewThemes"
LINKS_TABLE = "TradeReviewLinks"
INDEX = "UserDateIndex"

NAME_MAX = 60
MAX_ACTIVE_THEMES = 100
MAX_THEMES_PER_CALL = 20
MAX_TRADES_PER_CALL = 200
MAX_SEARCH_THEMES = 10
MAX_SEARCH_CARDS = 500

MANUAL, AUTO, SUPPRESSED = "manual", "auto", "suppressed"
MODES = ("sim", "stepwise", "paper", "real")

SYSTEM_THEMES = (
    {"theme_id": "sys:bad_trade_swing", "name": "One bad trade swing",
     "description": "The day was up at least 3% of capital, then one losing trade bigger than that peak took it to half of the BAN limit or worse."},
    {"theme_id": "sys:low_win_rate", "name": "Low win rate",
     "description": "At least 6 trades and fewer than 25% of them won."},
    {"theme_id": "sys:crossed_ban", "name": "Crossed the BAN limit",
     "description": "The day's P&L, closed plus open, reached the capital-loss limit the session was created with."},
    {"theme_id": "sys:crossed_max_win", "name": "Crossed Max Win",
     "description": "The day's highest P&L reached the Max Win percent of capital."},
)
SYSTEM_IDS = tuple(t["theme_id"] for t in SYSTEM_THEMES)
_SYSTEM_BY_ID = {t["theme_id"]: t for t in SYSTEM_THEMES}

_THEMES_ENSURED = False
_LINKS_ENSURED = False


# ── Tables ───────────────────────────────────────────────────────────────────

def _resource():
    from app.services.db import get_dynamodb_resource
    return get_dynamodb_resource()


def _create_if_missing(name: str, **definition) -> None:
    from app.services.db import get_dynamodb_client
    if name in set(_resource().meta.client.list_tables()["TableNames"]):
        return
    client = get_dynamodb_client()
    client.create_table(TableName=name, BillingMode="PAY_PER_REQUEST", **definition)
    client.get_waiter("table_exists").wait(TableName=name)
    logger.info("Created %s table", name)


def ensure_themes_table() -> None:
    global _THEMES_ENSURED
    if _THEMES_ENSURED:
        return
    try:
        _create_if_missing(
            THEMES_TABLE,
            KeySchema=[{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "theme_id", "KeyType": "RANGE"}],
            AttributeDefinitions=[{"AttributeName": "user_id", "AttributeType": "S"}, {"AttributeName": "theme_id", "AttributeType": "S"}],
        )
        _THEMES_ENSURED = True
    except Exception:
        logger.exception("Failed to ensure %s table", THEMES_TABLE)


def ensure_links_table() -> None:
    global _LINKS_ENSURED
    if _LINKS_ENSURED:
        return
    try:
        _create_if_missing(
            LINKS_TABLE,
            KeySchema=[{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "link_key", "KeyType": "RANGE"}],
            AttributeDefinitions=[
                {"AttributeName": "user_id", "AttributeType": "S"},
                {"AttributeName": "link_key", "AttributeType": "S"},
                {"AttributeName": "date_key", "AttributeType": "S"},
            ],
            GlobalSecondaryIndexes=[{
                "IndexName": INDEX,
                "KeySchema": [{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "date_key", "KeyType": "RANGE"}],
                "Projection": {"ProjectionType": "ALL"},
            }],
        )
        _LINKS_ENSURED = True
    except Exception:
        logger.exception("Failed to ensure %s table", LINKS_TABLE)


def _themes():
    ensure_themes_table()
    return _resource().Table(THEMES_TABLE)


def _links():
    ensure_links_table()
    return _resource().Table(LINKS_TABLE)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _query_all(table, **params) -> list[dict]:
    items: list[dict] = []
    while True:
        page = table.query(**params)
        items.extend(page.get("Items", []))
        if not page.get("LastEvaluatedKey"):
            return items
        params["ExclusiveStartKey"] = page["LastEvaluatedKey"]


# ── Validation and keys ──────────────────────────────────────────────────────

def _card(date, mode, symbol) -> tuple[str, str, str]:
    """The day card a theme is put on: a real date, a session type and a symbol."""
    from app.services.day_score_service import clean_date, clean_mode, clean_symbol
    cleaned = clean_symbol(symbol)
    if not cleaned:
        raise ValueError("The symbol is required")
    return clean_date(date), clean_mode(mode), cleaned


def _clean_name(value) -> str:
    name = " ".join(str(value or "").split())
    if not name:
        raise ValueError("The theme name must not be empty")
    if len(name) > NAME_MAX:
        raise ValueError(f"The theme name must be at most {NAME_MAX} characters")
    if "#" in name:
        raise ValueError("The theme name must not contain '#'")
    return name


def _scope_trade(session_id: str, index: int) -> str:
    return f"T{session_id}#{int(index)}"


def _link_key(theme_id: str, date: str, mode: str, symbol: str, scope: str) -> str:
    return f"{theme_id}#{date}#{mode}#{symbol}#{scope}"


def _date_key(date: str, mode: str, symbol: str, scope: str) -> str:
    return f"{date}#{mode}#{symbol}#{scope}"


def _split_link(row: dict) -> tuple[str, str, str, str, str]:
    """``(theme_id, date, mode, symbol, scope)`` of a link row; the scope may itself contain ``#``."""
    theme_id, date, mode, symbol, scope = str(row["link_key"]).split("#", 4)
    return theme_id, date, mode, symbol, scope


def _trade_of(scope: str) -> tuple[str, int] | None:
    if not scope.startswith("T"):
        return None
    session_id, _, index = scope[1:].rpartition("#")
    return (session_id, int(index)) if session_id and index.lstrip("-").isdigit() else None


def is_system(theme_id: str) -> bool:
    return theme_id in _SYSTEM_BY_ID


# ── Themes ───────────────────────────────────────────────────────────────────

def _serialize(row: dict) -> dict:
    return {"theme_id": row["theme_id"], "name": row["name"], "status": row.get("status", "active"), "system": False,
            "sort_order": int(row.get("sort_order", 0)), "created_at": row.get("created_at", ""), "archived_at": row.get("archived_at") or None}


def _system_row(theme: dict) -> dict:
    return {"theme_id": theme["theme_id"], "name": theme["name"], "description": theme["description"], "status": "active", "system": True,
            "sort_order": -len(SYSTEM_THEMES), "created_at": "", "archived_at": None}


def _user_theme_rows(user_id: str) -> list[dict]:
    from boto3.dynamodb.conditions import Key
    rows = _query_all(_themes(), KeyConditionExpression=Key("user_id").eq(user_id), ConsistentRead=True)
    return sorted((_serialize(r) for r in rows), key=lambda r: (r["sort_order"], r["created_at"]))


def _counts(user_id: str) -> dict[str, dict]:
    """How many days and trades carry each theme (suppressed links do not count). One read of the user's link keys."""
    from boto3.dynamodb.conditions import Key
    counts: dict[str, dict] = {}
    rows = _query_all(_links(), KeyConditionExpression=Key("user_id").eq(user_id), ProjectionExpression="link_key, #s",
                      ExpressionAttributeNames={"#s": "source"})
    for row in rows:
        if row.get("source") == SUPPRESSED:
            continue
        theme_id, *_rest, scope = _split_link(row)
        entry = counts.setdefault(theme_id, {"days": 0, "trades": 0})
        entry["days" if scope == "D" else "trades"] += 1
    return counts


def list_themes(user_id: str, include_archived: bool = True) -> list[dict]:
    """The four system themes, then the user's own, each with how many days and trades carry it."""
    counts = _counts(user_id)
    rows = [_system_row(t) for t in SYSTEM_THEMES] + _user_theme_rows(user_id)
    out = [{**r, **counts.get(r["theme_id"], {"days": 0, "trades": 0})} for r in rows]
    return out if include_archived else [r for r in out if r["status"] == "active"]


def _duplicate(rows: list[dict], name: str, exclude_id: str | None = None) -> bool:
    folded = name.casefold()
    if any(t["name"].casefold() == folded for t in SYSTEM_THEMES):
        return True
    return any(r["status"] == "active" and r["theme_id"] != exclude_id and r["name"].casefold() == folded for r in rows)


def create_theme(user_id: str, name: str) -> dict:
    cleaned = _clean_name(name)
    rows = _user_theme_rows(user_id)
    if len([r for r in rows if r["status"] == "active"]) >= MAX_ACTIVE_THEMES:
        raise ValueError(f"At most {MAX_ACTIVE_THEMES} active themes are allowed; archive one first")
    if _duplicate(rows, cleaned):
        raise ValueError("A theme with this name already exists")
    row = {"user_id": user_id, "theme_id": uuid.uuid4().hex, "name": cleaned, "status": "active", "sort_order": len(rows), "created_at": _now()}
    _themes().put_item(Item=row)
    return {**_serialize(row), "days": 0, "trades": 0}


def _get_theme(user_id: str, theme_id: str) -> dict:
    if is_system(theme_id):
        raise ValueError("A system theme cannot be changed")
    row = _themes().get_item(Key={"user_id": user_id, "theme_id": str(theme_id)}, ConsistentRead=True).get("Item")
    if not row:
        raise LookupError("Theme not found")
    return _serialize(row)


def rename_theme(user_id: str, theme_id: str, name: str) -> dict:
    current = _get_theme(user_id, theme_id)
    cleaned = _clean_name(name)
    if _duplicate(_user_theme_rows(user_id), cleaned, theme_id):
        raise ValueError("A theme with this name already exists")
    _themes().update_item(Key={"user_id": user_id, "theme_id": theme_id}, UpdateExpression="SET #n = :n",
                          ExpressionAttributeNames={"#n": "name"}, ExpressionAttributeValues={":n": cleaned})
    return {**current, "name": cleaned}


def archive_theme(user_id: str, theme_id: str) -> dict:
    """Hide a theme from the pickers. Its links stay (an archived theme still finds its days and trades)."""
    current = _get_theme(user_id, theme_id)
    if current["status"] == "archived":
        return current
    archived_at = _now()
    _themes().update_item(Key={"user_id": user_id, "theme_id": theme_id}, UpdateExpression="SET #s = :s, archived_at = :a",
                          ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={":s": "archived", ":a": archived_at})
    return {**current, "status": "archived", "archived_at": archived_at}


def restore_theme(user_id: str, theme_id: str) -> dict:
    current = _get_theme(user_id, theme_id)
    if current["status"] == "active":
        return current
    rows = _user_theme_rows(user_id)
    if len([r for r in rows if r["status"] == "active"]) >= MAX_ACTIVE_THEMES:
        raise ValueError(f"At most {MAX_ACTIVE_THEMES} active themes are allowed; archive one first")
    if _duplicate(rows, current["name"], theme_id):
        raise ValueError("A theme with this name already exists")
    _themes().update_item(Key={"user_id": user_id, "theme_id": theme_id}, UpdateExpression="SET #s = :s REMOVE archived_at",
                          ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={":s": "active"})
    return {**current, "status": "active", "archived_at": None}


def _known_theme_ids(user_id: str) -> dict[str, str]:
    """Every theme id the user can use, with its status: the system themes and the user's own."""
    known = {t["theme_id"]: "active" for t in SYSTEM_THEMES}
    known.update({r["theme_id"]: r["status"] for r in _user_theme_rows(user_id)})
    return known


def _clean_ids(values, known: dict[str, str], *, adding: bool, allow_system: bool) -> list[str]:
    ids = list(dict.fromkeys(str(v) for v in (values or [])))
    if len(ids) > MAX_THEMES_PER_CALL:
        raise ValueError(f"At most {MAX_THEMES_PER_CALL} themes at a time")
    for theme_id in ids:
        if theme_id not in known:
            raise ValueError("Unknown theme")
        if is_system(theme_id) and not allow_system:
            raise ValueError("A system theme belongs to a whole day, not to trades")
        if adding and known[theme_id] != "active":
            raise ValueError("An archived theme cannot be added; restore it first")
    return ids


# ── Putting themes on a day card or on trades ────────────────────────────────

def _put(user_id: str, theme_id: str, date: str, mode: str, symbol: str, scope: str, source: str, extra: dict | None = None) -> None:
    _links().put_item(Item={
        "user_id": user_id, "link_key": _link_key(theme_id, date, mode, symbol, scope), "date_key": _date_key(date, mode, symbol, scope),
        "theme_id": theme_id, "date": date, "mode": mode, "symbol": symbol, "scope": "D" if scope == "D" else "T", "source": source,
        "created_at": _now(), **(extra or {}),
    })


def _link(user_id: str, theme_id: str, date: str, mode: str, symbol: str, scope: str) -> dict | None:
    return _links().get_item(Key={"user_id": user_id, "link_key": _link_key(theme_id, date, mode, symbol, scope)}, ConsistentRead=True).get("Item")


def _delete(user_id: str, theme_id: str, date: str, mode: str, symbol: str, scope: str) -> None:
    _links().delete_item(Key={"user_id": user_id, "link_key": _link_key(theme_id, date, mode, symbol, scope)})


def change_day(user_id: str, date, mode, symbol, add=(), remove=()) -> dict:
    """Add and remove themes on a day card. Adding writes a ``manual`` link (replacing an automatic or suppressed one). Removing deletes
    the trader's own link; for a system theme it leaves a ``suppressed`` link instead, so recalculation does not bring it back."""
    date, mode, symbol = _card(date, mode, symbol)
    known = _known_theme_ids(user_id)
    to_add = _clean_ids(add, known, adding=True, allow_system=True)
    to_remove = [t for t in _clean_ids(remove, known, adding=False, allow_system=True) if t not in to_add]
    for theme_id in to_add:
        _put(user_id, theme_id, date, mode, symbol, "D", MANUAL)
    for theme_id in to_remove:
        if is_system(theme_id):
            _put(user_id, theme_id, date, mode, symbol, "D", SUPPRESSED)
        else:
            _delete(user_id, theme_id, date, mode, symbol, "D")
    return {"date": date, "mode": mode, "symbol": symbol, "added": to_add, "removed": to_remove}


def _own_session(user_id: str, session_id: str, date: str, mode: str) -> None:
    row = _resource().Table("Sessions").get_item(Key={"session_id": session_id}).get("Item")
    if not row or row.get("user_id") != user_id:
        raise LookupError("Session not found")
    if str(row.get("date")) != date or str(row.get("session_type") or "sim") != mode:
        raise ValueError("A trade is not on this day card")


def change_trades(user_id: str, date, mode, symbol, trades, add=(), remove=()) -> dict:
    """Add and remove themes on trades of one day card: every trade in ``trades`` (``{session_id, round_trip_index}``) gets every theme in
    ``add`` and loses every theme in ``remove``. Idempotent."""
    date, mode, symbol = _card(date, mode, symbol)
    pairs = list(dict.fromkeys((str(t["session_id"]), int(t["round_trip_index"])) for t in trades or []))
    if not pairs:
        raise ValueError("Pick at least one trade")
    if len(pairs) > MAX_TRADES_PER_CALL:
        raise ValueError(f"At most {MAX_TRADES_PER_CALL} trades at a time")
    known = _known_theme_ids(user_id)
    to_add = _clean_ids(add, known, adding=True, allow_system=False)
    to_remove = [t for t in _clean_ids(remove, known, adding=False, allow_system=False) if t not in to_add]
    for session_id in dict.fromkeys(s for s, _ in pairs):
        _own_session(user_id, session_id, date, mode)
    for session_id, index in pairs:
        scope = _scope_trade(session_id, index)
        extra = {"session_id": session_id, "rt_index": index}
        for theme_id in to_add:
            _put(user_id, theme_id, date, mode, symbol, scope, MANUAL, extra)
        for theme_id in to_remove:
            _delete(user_id, theme_id, date, mode, symbol, scope)
    return {"date": date, "mode": mode, "symbol": symbol, "trades": len(pairs), "added": to_add, "removed": to_remove}


def write_auto(user_id: str, date, mode, symbol, found) -> dict:
    """Bring the automatic system themes of a day card in line with what the calculation found (``found``: system theme ids, or a
    ``{theme_id: why}`` dict whose text is kept on the link and shown on the card).

    A theme found and not yet linked gets an ``auto`` link; an ``auto`` link keeps up with its text; an ``auto`` link no longer found is
    deleted. A ``manual`` or ``suppressed`` link is the trader's choice and is never touched."""
    date, mode, symbol = _card(date, mode, symbol)
    why = {t: str(v) for t, v in found.items()} if isinstance(found, dict) else {}
    wanted = {t for t in (found or []) if is_system(t)}
    added, removed = [], []
    for theme_id in SYSTEM_IDS:
        row = _link(user_id, theme_id, date, mode, symbol, "D")
        if theme_id in wanted and row is None:
            _put(user_id, theme_id, date, mode, symbol, "D", AUTO, {"detail": why.get(theme_id, "")})
            added.append(theme_id)
        elif theme_id in wanted and row.get("source") == AUTO and row.get("detail", "") != why.get(theme_id, ""):
            _put(user_id, theme_id, date, mode, symbol, "D", AUTO, {"detail": why.get(theme_id, "")})
        elif theme_id not in wanted and row is not None and row.get("source") == AUTO:
            _delete(user_id, theme_id, date, mode, symbol, "D")
            removed.append(theme_id)
    return {"added": added, "removed": removed}


# ── Reading what a card or a trade carries ───────────────────────────────────

def _group_card(rows: list[dict]) -> dict:
    day: list[str] = []
    auto: list[str] = []
    suppressed: list[str] = []
    details: dict[str, str] = {}
    trades: dict[str, list[str]] = {}
    for row in rows:
        theme_id, _date, _mode, _symbol, scope = _split_link(row)
        if scope == "D":
            if row.get("source") == SUPPRESSED:
                suppressed.append(theme_id)
            else:
                day.append(theme_id)
                if row.get("source") == AUTO:
                    auto.append(theme_id)
                    if row.get("detail"):
                        details[theme_id] = row["detail"]
        elif (trade := _trade_of(scope)):
            trades.setdefault(f"{trade[0]}#{trade[1]}", []).append(theme_id)
    return {"day": sorted(day), "auto": sorted(auto), "details": details, "suppressed": sorted(suppressed), "trades": {k: sorted(v) for k, v in trades.items()}}


def card_themes(user_id: str, date, mode, symbol) -> dict:
    """The themes of one day card: ``day`` (shown), ``auto`` (the automatic ones among them), ``suppressed`` and ``trades`` (``<session>#<index>`` to ids)."""
    from boto3.dynamodb.conditions import Key
    date, mode, symbol = _card(date, mode, symbol)
    rows = _query_all(_links(), IndexName=INDEX, KeyConditionExpression=Key("user_id").eq(user_id) & Key("date_key").begins_with(f"{date}#{mode}#{symbol}#"))
    return {"date": date, "mode": mode, "symbol": symbol, **_group_card(rows)}


def cards_in_range(user_id: str, start=None, end=None, mode=None, symbol=None) -> list[dict]:
    """Every day card with any theme in a date range, newest first, for the chips on the Analysis and Review cards."""
    from boto3.dynamodb.conditions import Key
    from app.services.day_score_service import clean_date, clean_mode, clean_symbol
    first, last = (clean_date(start) if start else "0000-00-00"), (clean_date(end) if end else "9999-99-99")
    wanted_mode, wanted_symbol = (clean_mode(mode) if mode else None), clean_symbol(symbol)
    rows = _query_all(_links(), IndexName=INDEX,
                      KeyConditionExpression=Key("user_id").eq(user_id) & Key("date_key").between(first, f"{last}~"))
    by_card: dict[tuple, list[dict]] = {}
    for row in rows:
        _t, date, row_mode, row_symbol, _scope = _split_link(row)
        if (wanted_mode and row_mode != wanted_mode) or (wanted_symbol and row_symbol != wanted_symbol):
            continue
        by_card.setdefault((date, row_mode, row_symbol), []).append(row)
    out = [{"date": d, "mode": m, "symbol": s, **_group_card(card_rows)} for (d, m, s), card_rows in by_card.items()]
    return sorted(out, key=lambda c: (c["date"], MODES.index(c["mode"]) if c["mode"] in MODES else 9, c["symbol"]), reverse=True)


# ── Search ───────────────────────────────────────────────────────────────────

def search(user_id: str, theme_ids, match: str = "any", start=None, end=None, mode=None, symbol=None) -> dict:
    """The day cards and trades that carry the chosen themes, newest first.

    ``match`` is ``any`` (at least one chosen theme) or ``all`` (every chosen theme). A day theme covers the whole day, so such a card is
    ``whole_day`` and all its trades count; otherwise only the trades that qualify are listed. A trade qualifies on its own themes plus
    its day's. One Query per chosen theme: nothing is scanned."""
    from boto3.dynamodb.conditions import Key
    from app.services.day_score_service import clean_date, clean_mode, clean_symbol
    if match not in ("any", "all"):
        raise ValueError("match must be 'any' or 'all'")
    chosen = list(dict.fromkeys(str(t) for t in (theme_ids or [])))
    if not chosen:
        raise ValueError("Pick at least one theme")
    if len(chosen) > MAX_SEARCH_THEMES:
        raise ValueError(f"At most {MAX_SEARCH_THEMES} themes at a time")
    known = _known_theme_ids(user_id)
    if any(t not in known for t in chosen):
        raise ValueError("Unknown theme")
    first, last = (clean_date(start) if start else None), (clean_date(end) if end else None)
    wanted_mode, wanted_symbol = (clean_mode(mode) if mode else None), clean_symbol(symbol)

    cards: dict[tuple, dict] = {}
    for theme_id in chosen:
        condition = Key("user_id").eq(user_id)
        if first or last:
            condition = condition & Key("link_key").between(f"{theme_id}#{first or '0000-00-00'}", f"{theme_id}#{last or '9999-99-99'}~")
        else:
            condition = condition & Key("link_key").begins_with(f"{theme_id}#")
        for row in _query_all(_links(), KeyConditionExpression=condition):
            if row.get("source") == SUPPRESSED:
                continue
            _t, date, row_mode, row_symbol, scope = _split_link(row)
            if (wanted_mode and row_mode != wanted_mode) or (wanted_symbol and row_symbol != wanted_symbol):
                continue
            card = cards.setdefault((date, row_mode, row_symbol), {"day": set(), "trades": {}})
            trade = _trade_of(scope)
            if scope == "D":
                card["day"].add(theme_id)
            elif trade:
                card["trades"].setdefault(trade, set()).add(theme_id)

    need = set(chosen)
    qualifies = (lambda have: bool(have & need)) if match == "any" else (lambda have: need <= have)
    out = []
    for (date, row_mode, row_symbol), card in cards.items():
        whole_day = qualifies(card["day"])
        trades = [{"session_id": s, "round_trip_index": i, "themes": sorted(own)} for (s, i), own in sorted(card["trades"].items())
                  if whole_day or qualifies(own | card["day"])]
        if whole_day or trades:
            out.append({"date": date, "mode": row_mode, "symbol": row_symbol, "day_themes": sorted(card["day"]), "whole_day": whole_day, "trades": trades})
    out.sort(key=lambda c: (c["date"], MODES.index(c["mode"]) if c["mode"] in MODES else 9, c["symbol"]), reverse=True)
    return {"themes": chosen, "match": match, "cards": out[:MAX_SEARCH_CARDS], "truncated": len(out) > MAX_SEARCH_CARDS}


# ── Clean-up ─────────────────────────────────────────────────────────────────

def delete_session_links(user_id: str, session_id: str, date: str) -> int:
    """Remove the trade links of a deleted session (the day links stay, like a day's Notes). Returns how many were removed."""
    from boto3.dynamodb.conditions import Key
    rows = _query_all(_links(), IndexName=INDEX, KeyConditionExpression=Key("user_id").eq(user_id) & Key("date_key").begins_with(f"{date}#"))
    removed = 0
    for row in rows:
        if row.get("scope") == "T" and row.get("session_id") == session_id:
            _links().delete_item(Key={"user_id": user_id, "link_key": row["link_key"]})
            removed += 1
    return removed
