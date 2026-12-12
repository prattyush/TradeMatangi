"""Phase 26 — Patterns Strategy Deep Dive: tags, marked days, tag marks, gaps, stats, sharing, API."""
import boto3
import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

from app.dependencies import get_request_user_id
from app.main import app
from app.services import deep_dive_service as svc
from app.services import pattern_logger_service as patterns

USER = "alice"
OTHER = "bob"
CAT, STRAT = "Breakout", "Opening range"
D1, D2, D3 = "2026-10-06", "2026-10-07", "2026-10-08"  # Tue, Wed, Thu trading days
WEEKEND = "2026-10-10"


@pytest.fixture
def database(monkeypatch):
    with mock_aws():
        db = boto3.resource("dynamodb", region_name="us-east-1", aws_access_key_id="fake", aws_secret_access_key="fake")
        client = boto3.client("dynamodb", region_name="us-east-1", aws_access_key_id="fake", aws_secret_access_key="fake")
        monkeypatch.setattr("app.services.db.get_dynamodb_resource", lambda: db)
        monkeypatch.setattr("app.services.db.get_dynamodb_client", lambda: client)
        monkeypatch.setattr(svc, "_SETUPS_ENSURED", False)
        monkeypatch.setattr(svc, "_TAGS_ENSURED", False)
        monkeypatch.setattr(patterns, "_names_table_ready", False, raising=False)
        monkeypatch.setattr(patterns, "get_accessible_owner_ids", lambda user_id: [user_id])
        monkeypatch.setattr(svc, "_stats_cache", {})
        yield db


def mark(day=D1, side="buy", user=USER, symbol="NIFTY", **fields):
    return svc.upsert_setup(user, CAT, STRAT, symbol, day, side, fields)


def ask(name, user=USER):
    return svc.add_tag(user, CAT, STRAT, name)


def annotation(id="a1", instrument="underlying"):
    return {"id": id, "time": 1_000, "price": 24_000.5, "type": "entry", "instrument": instrument,
            "strategy_name": "whatever", "category": "", "text": ""}


# ── Tags ────────────────────────────────────────────────────────────────

def test_add_list_and_isolate_per_user_and_per_dive(database):
    first = ask("  Second leg? ")
    svc.add_tag(USER, CAT, "Other strategy", "Not this dive")
    svc.add_tag(OTHER, CAT, STRAT, "Not mine")
    assert first["name"] == "Second leg?" and first["status"] == "active"
    assert [t["name"] for t in svc.list_tags(USER, CAT, STRAT)] == ["Second leg?"]
    assert [t["name"] for t in svc.list_tags(OTHER, CAT, STRAT)] == ["Not mine"]


@pytest.mark.parametrize("name", ["", "   ", "x" * 141])
def test_tag_name_validation(database, name):
    with pytest.raises(ValueError):
        ask(name)


@pytest.mark.parametrize("category,strategy", [("", "S"), ("C", ""), ("A::B", "S"), ("C", "S#1"), ("x" * 61, "S")])
def test_names_are_validated(database, category, strategy):
    with pytest.raises(ValueError):
        svc.add_tag(USER, category, strategy, "ok")


def test_duplicate_active_tag_rejected_case_insensitively_but_archived_can_repeat(database):
    first = ask("Second leg?")
    with pytest.raises(ValueError, match="already exists"):
        ask("second LEG?")
    svc.archive_tag(USER, CAT, STRAT, first["tag_id"])
    again = ask("second leg?")
    with pytest.raises(ValueError, match="already exists"):
        svc.restore_tag(USER, CAT, STRAT, first["tag_id"])
    assert again["status"] == "active"


def test_at_most_forty_active_tags(database):
    for index in range(svc.MAX_ACTIVE_TAGS):
        ask(f"Tag {index}")
    with pytest.raises(ValueError, match="At most"):
        ask("One too many")


def test_update_archive_restore_keep_the_tag(database):
    tag = ask("Old text")
    assert svc.update_tag(USER, CAT, STRAT, tag["tag_id"], "New text")["name"] == "New text"
    assert svc.archive_tag(USER, CAT, STRAT, tag["tag_id"])["status"] == "archived"
    assert svc.list_tags(USER, CAT, STRAT, include_archived=False) == []
    assert svc.restore_tag(USER, CAT, STRAT, tag["tag_id"])["status"] == "active"
    with pytest.raises(LookupError):
        svc.archive_tag(USER, CAT, STRAT, "missing")


# ── Marked days ──────────────────────────────────────────────────────────────

def test_upsert_creates_a_day_with_defaults_and_keeps_unsent_fields(database):
    first = mark(strike_ce=24_500, strike_mode="max_price")
    assert first["tag_values"] == {} and first["interval_minutes"] == 3 and first["outcome"] is None
    second = mark(outcome="success", notes="clean")
    assert (second["strike_ce"], second["strike_mode"], second["outcome"], second["notes"]) == (24_500, "max_price", "success", "clean")
    assert mark(outcome=None)["outcome"] is None
    assert mark(interval_minutes=5)["interval_minutes"] == 5
    assert mark(strike_ce=None)["strike_ce"] is None


def test_a_day_with_both_sides_is_two_items_buy_first(database):
    mark(D2, "sell")
    mark(D2, "buy")
    mark(D1, "sell")
    dive = svc.get_dive(USER, CAT, STRAT)
    assert [(s["date"], s["side"]) for s in dive["setups"]] == [(D1, "sell"), (D2, "buy"), (D2, "sell")]


@pytest.mark.parametrize("kwargs,message", [
    (dict(day=WEEKEND), "not a trading day"),
    (dict(day="2026-13-40"), "YYYY-MM-DD"),
    (dict(symbol="NOPE"), "Unsupported symbol"),
    (dict(side="both"), "Side"),
    (dict(outcome="maybe"), "Outcome"),
    (dict(interval_minutes=0), "Interval"),
    (dict(strike_ce=-5), "positive"),
    (dict(strike_mode="guess"), "strike mode"),
    (dict(notes="x" * 2001), "Notes"),
])
def test_setup_validation(database, kwargs, message):
    with pytest.raises(ValueError, match=message):
        mark(**kwargs)


def test_marks_are_normalised_to_the_dive_strategy(database):
    saved = mark(annotations=[annotation()])
    assert saved["annotations"][0]["strategy_name"] == STRAT and saved["annotations"][0]["category"] == CAT
    with pytest.raises(ValueError, match="At most"):
        mark(annotations=[annotation(str(i)) for i in range(svc.MAX_ANNOTATIONS + 1)])


def test_delete_setup_removes_one_side_and_its_tag_marks(database):
    tag = ask("Second leg?")
    mark(side="buy"); mark(side="sell")
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})
    assert svc.delete_setup(USER, CAT, STRAT, "NIFTY", D1, "buy") is True
    assert svc.delete_setup(USER, CAT, STRAT, "NIFTY", D1, "buy") is False
    assert [s["side"] for s in svc.get_dive(USER, CAT, STRAT)["setups"]] == ["sell"]


# ── Tag marks and gaps ─────────────────────────────────────────────────────────

def test_tag_marks_set_clear_and_stay_idempotent(database):
    one, two = ask("Second leg?"), ask("Exhaustion bar?")
    mark()
    ids = (one["tag_id"], two["tag_id"])
    result = svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {ids[0]: True, ids[1]: False})
    assert result["tag_values"] == {ids[0]: True, ids[1]: False}
    again = svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {ids[0]: True})
    assert again["tag_values"] == {ids[0]: True, ids[1]: False}
    cleared = svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {ids[0]: None})
    assert cleared["tag_values"] == {ids[1]: False}


def test_mark_validation(database):
    tag = ask("Second leg?")
    mark()
    with pytest.raises(ValueError, match="Unknown"):
        svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {"nope": True})
    with pytest.raises(LookupError):
        svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D2, "buy", {tag["tag_id"]: True})
    svc.archive_tag(USER, CAT, STRAT, tag["tag_id"])
    with pytest.raises(ValueError, match="Archived"):
        svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})


def test_archived_tag_keeps_its_old_mark_and_can_be_cleared(database):
    tag = ask("Second leg?")
    mark()
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})
    svc.archive_tag(USER, CAT, STRAT, tag["tag_id"])
    assert svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})["tag_values"]
    assert svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: None})["tag_values"] == {}


def test_a_tag_added_later_leaves_earlier_days_incomplete(database):
    first = ask("Second leg?")
    mark(D1); mark(D2)
    for day in (D1, D2):
        svc.set_tag_values(USER, CAT, STRAT, "NIFTY", day, "buy", {first["tag_id"]: True})
    assert svc.get_dive(USER, CAT, STRAT)["incomplete_days"] == 0
    second = ask("Double top?")
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D2, "buy", {second["tag_id"]: False})
    dive = svc.get_dive(USER, CAT, STRAT)
    assert [(s["date"], s["complete"], s["missing"]) for s in dive["setups"]] == [
        (D1, False, [second["tag_id"]]), (D2, True, [])]
    assert (dive["incomplete_days"], dive["unmarked_total"]) == (1, 1)
    svc.archive_tag(USER, CAT, STRAT, second["tag_id"])  # an archived tag stops counting
    assert svc.get_dive(USER, CAT, STRAT)["incomplete_days"] == 0


# ── Stats ────────────────────────────────────────────────────────────────────

def setup_row(side="buy", outcome=None, values=None, day=D1):
    return {"side": side, "outcome": outcome, "tag_values": values or {}, "date": day, "symbol": "NIFTY"}


def tag_row(tag_id, status="active"):
    return {"tag_id": tag_id, "name": tag_id, "status": status}


def test_stats_use_marked_days_per_tag_and_flag_thin_samples():
    setups = [setup_row(values={"q1": True, "q2": True}, outcome="success"),
              setup_row(values={"q1": True}, outcome="failed"),
              setup_row(values={"q1": False}),
              setup_row(values={"q1": True}, outcome="success")]
    stats = svc.compute_stats(setups, [tag_row("q1"), tag_row("q2"), tag_row("q3", "archived")])
    q1, q2 = stats["tags"]
    assert (q1["valid"], q1["not_valid"], q1["marked"], q1["pct"], q1["few_days"]) == (3, 1, 4, 75.0, True)
    assert (q2["marked"], q2["pct"]) == (1, 100.0)  # one day: shown, but flagged as thin
    assert (stats["success"], stats["failed"], stats["with_outcome"], stats["success_pct"]) == (2, 1, 3, 66.7)
    assert len(stats["tags"]) == 2  # the archived tag is not counted


def test_stats_without_tag_marks_have_no_percentage_and_enough_days_are_not_flagged():
    stats = svc.compute_stats([setup_row()], [tag_row("q1")])
    assert stats["tags"][0]["pct"] is None and stats["success_pct"] is None
    many = [setup_row(values={"q1": index % 2 == 0}, day=f"2026-10-{6 + index:02d}") for index in range(svc.FEW_DAYS)]
    assert svc.compute_stats(many, [tag_row("q1")])["tags"][0]["few_days"] is False


def test_stats_filter_by_side(database):
    tag = ask("Second leg?")
    mark(D1, "buy"); mark(D2, "buy"); mark(D1, "sell")
    for day, side, value in ((D1, "buy", True), (D2, "buy", True), (D1, "sell", False)):
        svc.set_tag_values(USER, CAT, STRAT, "NIFTY", day, side, {tag["tag_id"]: value})
    overall = svc.stats(USER, CAT, STRAT)
    assert (overall["days"], overall["buy_days"], overall["sell_days"]) == (3, 2, 1)
    assert overall["tags"][0]["pct"] == 66.7
    assert svc.stats(USER, CAT, STRAT, "buy")["tags"][0]["pct"] == 100.0
    assert svc.stats(USER, CAT, STRAT, "sell")["tags"][0]["pct"] == 0.0
    with pytest.raises(ValueError):
        svc.stats(USER, CAT, STRAT, "both")


def test_list_dives_counts_days_tags_and_gaps(database):
    ask("Second leg?")
    mark(D1, "buy"); mark(D1, "sell")
    svc.add_tag(USER, CAT, "Tags only", "Anything?")
    dives = {d["strategy"]: d for d in svc.list_dives(USER)}
    assert (dives[STRAT]["days"], dives[STRAT]["buy_days"], dives[STRAT]["sell_days"], dives[STRAT]["incomplete_days"]) == (2, 1, 1, 2)
    assert (dives["Tags only"]["days"], dives["Tags only"]["tags"]) == (0, 1)


# ── Sharing ──────────────────────────────────────────────────────────────────

def share(monkeypatch, viewer, owners):
    monkeypatch.setattr(patterns, "get_accessible_owner_ids", lambda user_id: [user_id] + (owners if user_id == viewer else []))


def test_a_shared_dive_is_readable_never_writable(database, monkeypatch):
    tag = ask("Second leg?")
    mark()
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})
    share(monkeypatch, OTHER, [USER])
    seen = svc.get_dive(OTHER, CAT, STRAT, owner_id=USER)
    assert seen["owner_id"] == USER and seen["can_edit"] is False and len(seen["setups"]) == 1
    assert svc.stats(OTHER, CAT, STRAT, owner_id=USER)["tags"][0]["pct"] == 100.0
    assert svc.get_dive(OTHER, CAT, STRAT)["setups"] == []  # without owner_id a viewer sees their own (empty) dive
    mark(D2, user=OTHER)  # a viewer's write lands in the viewer's own data
    assert len(svc.get_dive(USER, CAT, STRAT)["setups"]) == 1
    assert [s["date"] for s in svc.get_dive(OTHER, CAT, STRAT)["setups"]] == [D2]


def test_a_stranger_cannot_read_someone_elses_dive(database):
    mark()
    with pytest.raises(LookupError):
        svc.get_dive(OTHER, CAT, STRAT, owner_id=USER)
    with pytest.raises(LookupError):
        svc.stats(OTHER, CAT, STRAT, owner_id=USER)


def test_stats_all_prefers_own_dive_then_first_sharer(database, monkeypatch):
    tag = ask("Second leg?")
    mark()
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})
    share(monkeypatch, OTHER, [USER])
    shared = svc.stats_all(OTHER)
    assert len(shared) == 1 and shared[0]["shared"] is True and shared[0]["owner_id"] == USER
    assert shared[0]["all"]["tags"][0]["pct"] == 100.0 and shared[0]["sell"]["days"] == 0
    mark(D2, user=OTHER)
    own = svc.stats_all(OTHER)
    assert len(own) == 1 and own[0]["shared"] is False and own[0]["owner_id"] == OTHER
    assert svc.stats_all(USER)[0]["shared"] is False


def test_stats_all_carries_the_marked_days_for_the_group_view(database):
    first, second = ask("Second leg?"), ask("Exhaustive bar?")
    mark(D1); mark(D2, side="sell")
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {first["tag_id"]: True, second["tag_id"]: False})
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D2, "sell", {first["tag_id"]: False})
    days = svc.stats_all(USER)[0]["days"]
    # newest first; only the tags a day has marked appear in its tag_values
    assert [(d["date"], d["side"]) for d in days] == sorted([(D1, "buy"), (D2, "sell")], reverse=True)
    by_date = {d["date"]: d["tag_values"] for d in days}
    assert by_date[D1] == {first["tag_id"]: True, second["tag_id"]: False}
    assert by_date[D2] == {first["tag_id"]: False}


def test_group_days_are_capped_to_the_newest():
    setups = [{"date": f"2026-01-{n:02d}", "side": "buy", "tag_values": {"t": True}} for n in range(1, 11)]
    out = svc.group_days(setups, limit=3)
    assert [d["date"] for d in out] == ["2026-01-10", "2026-01-09", "2026-01-08"]


def test_stats_all_skips_dives_without_marked_days(database):
    ask("Anything?")
    assert svc.stats_all(USER) == []


# ── Save to the Pattern Library ──────────────────────────────────────────────

@pytest.fixture
def library(monkeypatch):
    charts = []
    monkeypatch.setattr(patterns, "register_annotation_names", lambda user_id, marks: None)

    def create_chart(**kwargs):
        chart = {**kwargs, "chart_id": f"c{len(charts)}", "can_delete": True}
        charts.append(chart)
        return chart

    def find(user_id, symbol, date, instrument_type, right=None):
        return next((c for c in charts if (c["symbol"], c["date"], c["instrument_type"]) == (symbol, date, instrument_type)), None)

    def update(chart_id, annotations, notes, **kwargs):
        next(c for c in charts if c["chart_id"] == chart_id)["annotations"] = annotations

    monkeypatch.setattr(patterns, "create_chart", create_chart)
    monkeypatch.setattr(patterns, "find_chart_by_date", find)
    monkeypatch.setattr(patterns, "update_chart", update)
    return charts


def test_save_creates_a_chart_then_merges_new_marks_by_id(database, library):
    mark(annotations=[annotation("a1"), annotation("a2", "CE")], strike_ce=24_500, strike_pe=24_300, notes="n")
    created = svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert created == {"chart_id": "c0", "merged": False, "added": 2}
    chart = library[0]
    assert (chart["instrument_type"], chart["right"], chart["strike"], chart["strike_pe"]) == ("options", "CE", 24_500, 24_300)
    mark(annotations=[annotation("a1"), annotation("a2", "CE"), annotation("a3")])
    merged = svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert merged == {"chart_id": "c0", "merged": True, "added": 1}
    assert [a["id"] for a in library[0]["annotations"]] == ["a1", "a2", "a3"]


def test_save_refuses_a_chart_on_other_strikes_and_empty_marks(database, library):
    mark(annotations=[annotation("a2", "CE")], strike_ce=24_500)
    svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy")
    mark(annotations=[annotation("a2", "CE"), annotation("a4", "CE")], strike_ce=24_600)
    with pytest.raises(ValueError, match="different CE strike"):
        svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy")
    mark(D2)
    with pytest.raises(ValueError, match="Mark the setup"):
        svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D2, "buy")
    with pytest.raises(LookupError):
        svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D3, "buy")


def test_underlying_only_marks_make_an_equity_chart(database, library):
    mark(annotations=[annotation("a1")])
    svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert library[0]["instrument_type"] == "equity" and library[0]["right"] is None


# ── HTTP ─────────────────────────────────────────────────────────────────────

@pytest.fixture
def client(database):
    app.dependency_overrides[get_request_user_id] = lambda: USER
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_request_user_id, None)


REF = {"category": CAT, "strategy": STRAT}


def test_api_walkthrough(client):
    tag = client.post("/api/deep-dive/tags", json={**REF, "name": "Second leg?"})
    assert tag.status_code == 200, tag.text
    qid = tag.json()["tag_id"]
    setup = {**REF, "symbol": "NIFTY", "date": D1, "side": "buy"}
    put = client.put("/api/deep-dive/setup", json={**setup, "outcome": "success", "risk_ratio": 1.0, "annotations": [annotation()]})
    assert put.status_code == 200, put.text
    assert put.json()["outcome"] == "success" and put.json()["annotations"][0]["category"] == CAT
    marked = client.put("/api/deep-dive/setup/tag-values", json={**setup, "tag_values": {qid: True}})
    assert marked.json()["tag_values"] == {qid: True}
    dive = client.get("/api/deep-dive/dive", params=REF).json()
    assert dive["can_edit"] is True and dive["incomplete_days"] == 0 and dive["tags"][0]["tag_id"] == qid
    assert client.get("/api/deep-dive/dives").json()["dives"][0]["days"] == 1
    stats = client.get("/api/deep-dive/stats", params={**REF, "side": "buy"}).json()
    assert stats["tags"][0]["pct"] == 100.0 and stats["success_pct"] == 100.0
    assert client.get("/api/deep-dive/stats/all").json()["dives"][0]["all"]["days"] == 1
    assert client.post(f"/api/deep-dive/tags/{qid}/archive", json=REF).json()["status"] == "archived"
    assert client.post(f"/api/deep-dive/tags/{qid}/restore", json=REF).json()["status"] == "active"
    assert client.post(f"/api/deep-dive/tags/{qid}/update", json={**REF, "name": "Second leg?!"}).json()["name"] == "Second leg?!"
    gone = client.delete("/api/deep-dive/setup", params={k: v for k, v in setup.items()})
    assert gone.json() == {"status": "deleted"}
    assert client.delete("/api/deep-dive/setup", params=setup).json() == {"status": "not_found"}


def test_api_errors_are_400_and_404(client):
    setup = {**REF, "symbol": "NIFTY", "date": WEEKEND, "side": "buy"}
    assert client.put("/api/deep-dive/setup", json=setup).status_code == 400
    assert client.put("/api/deep-dive/setup", json={**setup, "date": D1, "side": "both"}).status_code == 422
    missing = client.put("/api/deep-dive/setup/tag-values", json={**setup, "date": D1, "tag_values": {}})
    assert missing.status_code == 404
    assert client.get("/api/deep-dive/dive", params={**REF, "owner_id": "stranger"}).status_code == 404
    assert client.post("/api/deep-dive/tags/missing/archive", json=REF).status_code == 404


# ── Hardening (S11): the stats cache and the past-days rule ──────────────────

def test_stats_all_is_cached_briefly_and_every_write_drops_it(database, monkeypatch):
    first = ask("Second leg?")
    mark()
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {first["tag_id"]: True})
    reads = []
    original = svc._owner_dives
    monkeypatch.setattr(svc, "_owner_dives", lambda owner: reads.append(owner) or original(owner))
    assert svc.stats_all(USER)[0]["all"]["tags"][0]["valid"] == 1
    assert svc.stats_all(USER) == svc.stats_all(USER)
    assert reads == [USER], "a repeat call inside the TTL does not read the tables again"
    # every kind of write drops the cache, so the next call sees it at once
    writes = [
        lambda: svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {first["tag_id"]: False}),
        lambda: svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {"outcome": "success"}),
        lambda: svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D2, "buy", {}),
        lambda: ask("Double top?"),
        lambda: svc.update_tag(USER, CAT, STRAT, first["tag_id"], "Second leg follows?"),
        lambda: svc.archive_tag(USER, CAT, STRAT, first["tag_id"]),
        lambda: svc.restore_tag(USER, CAT, STRAT, first["tag_id"]),
        lambda: svc.delete_setup(USER, CAT, STRAT, "NIFTY", D2, "buy"),
    ]
    for write in writes:
        svc.stats_all(USER)
        before = len(reads)
        write()
        svc.stats_all(USER)
        assert len(reads) == before + 1, "the write did not drop the cached percentages"
    assert svc.stats_all(USER)[0]["all"]["success"] == 1


def test_stats_all_cache_expires_and_callers_cannot_corrupt_it(database, monkeypatch):
    tag = ask("Second leg?")
    mark()
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True})
    clock = [1000.0]
    monkeypatch.setattr(svc.time, "monotonic", lambda: clock[0])
    reads = []
    original = svc._owner_dives
    monkeypatch.setattr(svc, "_owner_dives", lambda owner: reads.append(owner) or original(owner))
    result = svc.stats_all(USER)
    result[0]["all"]["tags"][0]["valid"] = 99  # a caller changing what it got must not change the cache
    result.clear()
    assert svc.stats_all(USER)[0]["all"]["tags"][0]["valid"] == 1 and len(reads) == 1
    clock[0] += svc.STATS_ALL_TTL_SECONDS + 1
    svc.stats_all(USER)
    assert len(reads) == 2, "after the TTL the tables are read again"


def test_a_deep_dive_day_must_be_before_today_in_india(database):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from app.utils import is_trading_day
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    future = next(d for d in (today + timedelta(days=n) for n in range(1, 10)) if is_trading_day(d))
    with pytest.raises(ValueError, match="before today"):
        mark(future.isoformat())
    if is_trading_day(today):
        with pytest.raises(ValueError, match="before today"):
            mark(today.isoformat())
    assert mark(D1)["date"] == D1  # a completed day is fine


# ── Rename a tag (marks follow because they are kept by tag id) ──────────────

def test_renaming_a_tag_changes_it_on_every_older_day_and_in_the_stats(database):
    tag = ask("2nd leg")
    other = ask("Double top")
    for day in (D1, D2, D3):
        mark(day)
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {tag["tag_id"]: True, other["tag_id"]: False})
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D2, "buy", {tag["tag_id"]: False})
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D3, "buy", {tag["tag_id"]: True})
    complete_before = [s["complete"] for s in svc.get_dive(USER, CAT, STRAT)["setups"]]
    cached = svc.stats_all(USER)  # fills the label-form cache with the old name
    assert [t["name"] for t in cached[0]["all"]["tags"]] == ["2nd leg", "Double top"]

    renamed = svc.update_tag(USER, CAT, STRAT, tag["tag_id"], "  Second   leg follows ")
    assert renamed["name"] == "Second leg follows" and renamed["tag_id"] == tag["tag_id"]

    dive = svc.get_dive(USER, CAT, STRAT)
    assert [t["name"] for t in dive["tags"]] == ["Second leg follows", "Double top"]
    # the marks of the older days are untouched: same tag id, same values
    assert [s["tag_values"].get(tag["tag_id"]) for s in dive["setups"]] == [True, False, True]
    assert [s["complete"] for s in dive["setups"]] == complete_before == [True, False, False]  # no day became open or complete by a rename
    stats = svc.stats(USER, CAT, STRAT)["tags"][0]
    assert (stats["name"], stats["valid"], stats["not_valid"], stats["marked"]) == ("Second leg follows", 2, 1, 3)
    # the percentages the label forms read follow at once (the cache was dropped by the rename)
    assert [t["name"] for t in svc.stats_all(USER)[0]["all"]["tags"]] == ["Second leg follows", "Double top"]


def test_rename_rules_match_adding_a_tag(database):
    first = ask("Second leg?")
    second = ask("Double top")
    # only the case changes: the tag does not clash with itself
    assert svc.update_tag(USER, CAT, STRAT, first["tag_id"], "second LEG?")["name"] == "second LEG?"
    with pytest.raises(ValueError, match="already exists"):
        svc.update_tag(USER, CAT, STRAT, second["tag_id"], "SECOND leg?")
    for bad in ("", "   ", "x" * 141):
        with pytest.raises(ValueError):
            svc.update_tag(USER, CAT, STRAT, second["tag_id"], bad)
    assert [t["name"] for t in svc.list_tags(USER, CAT, STRAT)] == ["second LEG?", "Double top"]  # nothing changed


def test_an_archived_tag_can_be_renamed_and_its_name_can_be_reused(database):
    old = ask("Retired idea")
    svc.archive_tag(USER, CAT, STRAT, old["tag_id"])
    assert svc.update_tag(USER, CAT, STRAT, old["tag_id"], "Old idea")["name"] == "Old idea"
    ask("Retired idea")  # the archived tag no longer holds that name
    ask("Old idea")      # and an archived tag does not block a new tag's name


def test_only_the_owner_can_rename_a_tag(database, monkeypatch):
    tag = ask("Second leg?")
    share(monkeypatch, OTHER, [USER])  # bob can read alice's deep dive, never write it
    with pytest.raises(LookupError):
        svc.update_tag(OTHER, CAT, STRAT, tag["tag_id"], "Mine now")
    assert svc.list_tags(USER, CAT, STRAT)[0]["name"] == "Second leg?"


def test_api_renames_a_tag_and_reports_problems(client):
    qid = client.post("/api/deep-dive/tags", json={**REF, "name": "2nd leg"}).json()["tag_id"]
    client.post("/api/deep-dive/tags", json={**REF, "name": "Double top"})
    ok = client.post(f"/api/deep-dive/tags/{qid}/update", json={**REF, "name": "Second leg"})
    assert ok.status_code == 200 and ok.json()["name"] == "Second leg"
    assert client.post(f"/api/deep-dive/tags/{qid}/update", json={**REF, "name": "double TOP"}).status_code == 400
    assert client.post(f"/api/deep-dive/tags/{qid}/update", json={**REF, "name": " "}).status_code == 400
    assert client.post("/api/deep-dive/tags/missing/update", json={**REF, "name": "X"}).status_code == 404


# ── Strength of a successful day, and entry / exit times read from the marks ──

def _mark_at(kind, clock_seconds, instrument="underlying", price=100.0, idx=[0]):
    idx[0] += 1
    day_start = 1_791_244_800  # a multiple of 86400: midnight of a day in chart time (IST wall-clock as UTC)
    return {"id": f"m{idx[0]}", "time": day_start + clock_seconds, "price": price, "type": kind,
            "instrument": instrument, "strategy_name": STRAT, "category": CAT}


def test_strength_is_kept_with_a_success_and_cleared_with_anything_else(database):
    row = mark(D1, outcome="success", strength="ideal")
    assert (row["outcome"], row["strength"]) == ("success", "ideal")
    assert svc.get_dive(USER, CAT, STRAT)["setups"][0]["strength"] == "ideal"
    # another change of the day does not touch it
    assert mark(D1, notes="clean breakout")["strength"] == "ideal"
    # re-grading replaces it, Failed drops it, and a cleared outcome has none
    assert mark(D1, strength="poor")["strength"] == "poor"
    failed = mark(D1, outcome="failed")
    assert (failed["outcome"], failed["strength"]) == ("failed", None)
    assert svc.get_dive(USER, CAT, STRAT)["setups"][0]["strength"] is None
    mark(D1, outcome="success", strength="average")
    cleared = mark(D1, outcome=None)
    assert (cleared["outcome"], cleared["strength"]) == (None, None)


def test_grading_a_day_makes_it_a_success_and_a_failure_cannot_be_graded(database):
    graded = mark(D2, strength="average")  # no outcome sent: the grade is a success
    assert (graded["outcome"], graded["strength"]) == ("success", "average")
    with pytest.raises(ValueError, match="Only a successful"):
        mark(D3, outcome="failed", strength="poor")
    with pytest.raises(ValueError, match="Only a successful"):
        mark(D3, outcome=None, strength="poor")
    with pytest.raises(ValueError, match="Strength must be"):
        mark(D3, outcome="success", strength="great")
    # explicitly clearing the grade keeps the success
    ungraded = mark(D2, strength=None)
    assert (ungraded["outcome"], ungraded["strength"]) == ("success", None)


def test_an_old_success_without_a_grade_still_counts_and_is_listed_as_ungraded(database):
    mark(D1, outcome="success")  # marked before grades existed
    mark(D2, outcome="success", strength="ideal")
    mark(D3, outcome="success", strength="poor")
    mark(D3, "sell", outcome="failed")
    block = svc.stats(USER, CAT, STRAT)
    assert (block["success"], block["failed"], block["success_pct"]) == (3, 1, 75.0)
    assert block["strength"] == {"ideal": 1, "average": 0, "poor": 1, "ungraded": 1}
    assert svc.stats(USER, CAT, STRAT, "sell")["strength"] == {"ideal": 0, "average": 0, "poor": 0, "ungraded": 0}
    assert svc.stats_all(USER)[0]["buy"]["strength"]["ideal"] == 1


def test_entry_and_exit_times_come_from_the_marks(database):
    marks = [_mark_at("exit", 11 * 3600 + 30 * 60), _mark_at("entry", 9 * 3600 + 45 * 60),
             _mark_at("entry", 9 * 3600 + 51 * 60, "CE", 150.0), _mark_at("exit", 10 * 3600 + 6 * 60, "CE", 190.0),
             _mark_at("entry", 10 * 3600 + 15 * 60)]
    t = svc.entry_exit_times(marks)
    assert (t["entry"]["clock"], t["entry"]["instrument"]) == ("09:45", "underlying")  # the earliest underlying entry
    assert (t["exit"]["clock"], t["exit"]["price"]) == ("11:30", 100.0)               # the latest underlying exit
    assert [(m["type"], m["clock"]) for m in t["marks"]] == [
        ("entry", "09:45"), ("entry", "09:51"), ("exit", "10:06"), ("entry", "10:15"), ("exit", "11:30")]
    # with no underlying marks of a kind the option's are used; with no marks there are no times
    only_option = svc.entry_exit_times([_mark_at("entry", 9 * 3600 + 48 * 60, "PE"), _mark_at("exit", 10 * 3600, "PE")])
    assert (only_option["entry"]["instrument"], only_option["entry"]["clock"], only_option["exit"]["clock"]) == ("PE", "09:48", "10:00")
    assert svc.entry_exit_times([]) == {"entry": None, "exit": None, "marks": []}
    assert svc.entry_exit_times([{"type": "note", "time": 5}])["marks"] == []


def test_timings_are_part_of_the_day_and_listed_for_every_deep_dive(database):
    mark(D1, annotations=[_mark_at("entry", 9 * 3600 + 45 * 60), _mark_at("exit", 10 * 3600 + 30 * 60)], outcome="success", strength="ideal")
    mark(D2, "sell", annotations=[_mark_at("entry", 10 * 3600, "PE")])
    mark(D3)
    svc.upsert_setup(USER, "Reversal", "Double top", "NIFTY", D1, "sell", {"annotations": [_mark_at("entry", 12 * 3600)]})
    day = svc.get_dive(USER, CAT, STRAT)["setups"][0]
    assert day["timings"]["entry"]["clock"] == "09:45" and day["timings"]["exit"]["clock"] == "10:30"

    rows = svc.list_timings(USER)
    assert [(r["category"], r["strategy"], r["date"], r["side"], r["entry_time"], r["exit_time"]) for r in rows] == [
        (CAT, STRAT, D1, "buy", "09:45", "10:30"), (CAT, STRAT, D2, "sell", "10:00", None),
        (CAT, STRAT, D3, "buy", None, None), ("Reversal", "Double top", D1, "sell", "12:00", None)]
    assert rows[0]["strength"] == "ideal" and rows[0]["outcome"] == "success"
    # narrowed to one deep dive and one side
    assert [r["date"] for r in svc.list_timings(USER, CAT, STRAT)] == [D1, D2, D3]
    assert [r["date"] for r in svc.list_timings(USER, CAT, STRAT, "sell")] == [D2]
    assert svc.list_timings(USER, "Nothing", "Here") == []


def test_timings_of_a_shared_deep_dive_are_readable_but_nothing_else_leaks(database, monkeypatch):
    mark(D1, annotations=[_mark_at("entry", 9 * 3600 + 45 * 60)])
    share(monkeypatch, OTHER, [USER])
    seen = svc.list_timings(OTHER)
    assert [(r["owner_id"], r["entry_time"]) for r in seen] == [(USER, "09:45")]
    assert svc.list_timings(USER) == svc.list_timings(USER, owner_id=USER)


def test_api_sets_a_strength_and_lists_timings(client):
    base = {**REF, "symbol": "NIFTY", "date": D1, "side": "buy"}
    put = client.put("/api/deep-dive/setup", json={**base, "strength": "poor"})
    assert put.status_code == 200 and (put.json()["outcome"], put.json()["strength"]) == ("success", "poor")
    assert client.put("/api/deep-dive/setup", json={**base, "strength": "great"}).status_code == 422
    assert client.put("/api/deep-dive/setup", json={**base, "outcome": "failed", "strength": "poor"}).status_code == 400
    listing = client.get("/api/deep-dive/timings", params=REF)
    assert listing.status_code == 200 and listing.json()["days"][0]["strength"] == "poor"
    assert client.get("/api/deep-dive/timings", params={"side": "up"}).status_code == 422


def test_holidays_route_lists_builtin_and_operator_added_days(client, monkeypatch):
    import datetime as dt
    monkeypatch.setattr("app.utils.extra_holidays", lambda: {dt.date(2031, 3, 4): "closed"})
    days = client.get("/api/deep-dive/holidays").json()["holidays"]
    assert "2026-11-24" in days and "2031-03-04" in days  # a built-in one and an added one
    assert days == sorted(days)


# ── Risk : Reward (Phase 28 Sprint 37) ───────────────────────────────────────

def rr_row(outcome, ratio=None, side="buy"):
    return {**setup_row(side=side, outcome=outcome), "risk_ratio": None if outcome == "failed" else ratio}


def test_risk_ratio_is_kept_with_a_success_and_cleared_with_anything_else(database):
    assert mark(D1)["risk_ratio"] is None
    assert mark(D1, outcome="success", strength="ideal", risk_ratio=1.5)["risk_ratio"] == 1.5
    assert mark(D1, notes="x")["risk_ratio"] == 1.5  # unsent fields stay
    assert svc.get_dive(USER, CAT, STRAT)["setups"][0]["risk_ratio"] == 1.5
    failed = mark(D1, outcome="failed")
    assert (failed["outcome"], failed["risk_ratio"]) == ("failed", None)  # a failure has no ratio
    assert mark(D1, outcome="success", strength="poor")["risk_ratio"] is None  # the earlier choice went with the failure
    mark(D1, risk_ratio=0.25)
    assert mark(D1, outcome=None)["risk_ratio"] is None
    mark(D1, outcome="success", risk_ratio=2.5)
    assert mark(D1, risk_ratio=None)["risk_ratio"] is None


@pytest.mark.parametrize("value", [0, 0.1, 0.3, 2.75, 3, -1])
def test_only_the_listed_risk_ratios_are_accepted(database, value):
    with pytest.raises(ValueError, match="Risk : Reward"):
        mark(D1, outcome="success", risk_ratio=value)


def test_a_failure_and_a_ratio_cannot_be_sent_together(database):
    with pytest.raises(ValueError, match="no Risk : Reward"):
        mark(D1, outcome="failed", risk_ratio=1)
    with pytest.raises(ValueError):
        mark(D1, outcome=None, risk_ratio=1)


def test_risk_ratio_over_the_api_and_a_success_without_one_is_a_gap(database):
    app.dependency_overrides[get_request_user_id] = lambda: USER
    try:
        client = TestClient(app)
        body = {"category": CAT, "strategy": STRAT, "symbol": "NIFTY", "date": D1, "side": "buy", "outcome": "success", "risk_ratio": 1.25}
        assert client.put("/api/deep-dive/setup", json=body).json()["risk_ratio"] == 1.25
        assert client.put("/api/deep-dive/setup", json={**body, "risk_ratio": 3}).status_code == 400
        mark(D2, outcome="success")
        gaps = {s["date"]: (s["missing_risk_ratio"], s["complete"]) for s in svc.annotate_gaps(svc.get_dive(USER, CAT, STRAT)["setups"], [])}
        assert gaps == {D1: (False, True), D2: (True, False)}  # no ratio: the day is not complete, like an unmarked tag
        dive = svc.get_dive(USER, CAT, STRAT)
        assert (dive["incomplete_days"], dive["risk_ratio_open"]) == (1, 1)
        mark(D2, risk_ratio=0.75)
        assert svc.get_dive(USER, CAT, STRAT)["incomplete_days"] == 0
    finally:
        app.dependency_overrides.pop(get_request_user_id, None)


def test_risk_ratio_aggregates_cover_the_successes_and_count_the_failures_beside_them():
    days = [rr_row("success", 1.0), rr_row("success", 1.5), rr_row("success", 1.5), rr_row("success", 0.5),
            rr_row("failed"), rr_row("failed"), rr_row("success", None), setup_row()]
    block = svc.compute_stats(days, [])["risk_ratio"]
    # n is the successes that have a ratio; the success with none is `missing`; failures are counted, not averaged in.
    assert (block["n"], block["failed"], block["missing"], block["few_days"]) == (4, 2, 1, True)
    assert (block["median"], block["mean"]) == (1.25, 1.12)  # 4.5 / 4 = 1.125, ties to even
    assert (block["mode"], block["mode_pct"]) == (1.5, 50.0)
    assert (block["highest"], block["lowest"]) == (1.5, 0.5)
    assert block["expected_r"] == 0.42  # (4.5 - 2) / 6 decided setups
    assert block["break_even"] == 0.5  # two losses are paid back by four wins averaging 0.5
    by_value = {row["value"]: row for row in block["distribution"]}
    assert len(block["distribution"]) == 10 and 0 not in by_value
    assert by_value[1.5]["count"] == 2 and by_value[1.5]["pct"] == 50.0
    assert by_value[1.0]["at_least_pct"] == 75.0 and by_value[0.25]["at_least_pct"] == 100.0 and by_value[2.5]["at_least_pct"] == 0.0


def test_risk_ratio_ties_go_to_the_larger_value_and_empty_cases_are_none():
    tie = svc.compute_stats([rr_row("success", 0.5), rr_row("success", 2.0)], [])["risk_ratio"]
    assert tie["mode"] == 2.0 and tie["median"] == 1.25
    none = svc.compute_stats([setup_row()], [])["risk_ratio"]
    assert none["n"] == 0 and none["median"] is None and none["mode"] is None and none["expected_r"] is None and none["break_even"] is None
    failed = svc.compute_stats([rr_row("failed")], [])["risk_ratio"]
    assert (failed["n"], failed["failed"], failed["median"], failed["expected_r"], failed["break_even"]) == (0, 1, None, -1.0, None)


def test_risk_ratio_by_side(database):
    mark(D1, "buy", outcome="success", risk_ratio=1)
    mark(D1, "sell", outcome="failed")
    assert svc.stats(USER, CAT, STRAT, "buy")["risk_ratio"]["n"] == 1
    overall = svc.stats(USER, CAT, STRAT)["risk_ratio"]
    assert (overall["n"], overall["failed"], overall["median"], overall["expected_r"]) == (1, 1, 1.0, 0.0)
