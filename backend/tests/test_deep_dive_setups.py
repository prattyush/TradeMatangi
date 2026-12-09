"""Phase 28 Sprint 26 — several setups of one strategy on one day: numbering, per-setup tag marks and percentages."""
import pytest
from fastapi.testclient import TestClient

from app.dependencies import get_request_user_id
from app.main import app
from app.services import deep_dive_service as svc
from app.services import strategy_practice_service as practice
from tests.test_deep_dive import (CAT, D1, D2, REF, STRAT, USER, annotation, ask, database, mark)  # noqa: F401


def entry_at(time, id="e1"):
    return {**annotation(id), "time": time, "type": "entry"}


def test_setup_one_keeps_the_original_key_and_later_ones_get_a_suffix(database):
    first = mark()
    second = svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    third = svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert (first["setup_no"], second["setup_no"], third["setup_no"]) == (1, 2, 3)
    keys = sorted(r["setup_key"] for r in database.Table("DeepDiveSetups").scan()["Items"])
    base = f"{CAT}::{STRAT}#{D1}#NIFTY#buy"
    assert keys == [base, base + "#2", base + "#3"]


def test_an_older_row_without_setup_no_reads_as_setup_one(database):
    mark()
    table = database.Table("DeepDiveSetups")
    item = table.scan()["Items"][0]
    item.pop("setup_no")
    table.put_item(Item=item)
    assert svc.get_dive(USER, CAT, STRAT)["setups"][0]["setup_no"] == 1


def test_a_new_setup_takes_the_days_strikes_and_interval_and_starts_empty(database):
    mark(strike_ce=24_000, strike_pe=24_100, strike_mode="max_price", interval_minutes=5, annotations=[annotation()],
         outcome="success", strength="ideal")
    added = svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert (added["strike_ce"], added["strike_pe"], added["strike_mode"], added["interval_minutes"]) == (24_000, 24_100, "max_price", 5)
    assert added["annotations"] == [] and added["tag_values"] == {} and added["outcome"] is None


def test_numbers_are_never_reused_or_renumbered(database):
    mark()
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    assert svc.delete_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", 1) is True
    remaining = svc.get_dive(USER, CAT, STRAT)["setups"]
    assert [s["setup_no"] for s in remaining] == [2]
    assert svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")["setup_no"] == 3
    svc.delete_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", 3)
    assert svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")["setup_no"] == 3  # the highest left is 2, so 3 is free again


def test_add_needs_a_marked_day_and_the_other_side_is_separate(database):
    with pytest.raises(LookupError):
        svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    mark(side="buy")
    mark(side="sell")
    assert svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "sell")["setup_no"] == 2
    setups = svc.get_dive(USER, CAT, STRAT)["setups"]
    assert [(s["side"], s["setup_no"]) for s in setups] == [("buy", 1), ("sell", 1), ("sell", 2)]


def test_a_day_holds_at_most_ten_setups(database):
    mark()
    for _ in range(9):
        svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    with pytest.raises(ValueError):
        svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    with pytest.raises(ValueError):
        svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {}, setup_no=11)


def test_a_number_taken_by_another_request_is_skipped(database, monkeypatch):
    mark()
    real = svc._day_rows
    calls = {"n": 0}

    def stale(*args, **kwargs):  # the first read misses a setup 2 that a parallel request has just written
        calls["n"] += 1
        rows = real(*args, **kwargs)
        if calls["n"] == 1:
            svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {}, setup_no=2)
        return rows

    monkeypatch.setattr(svc, "_day_rows", stale)
    assert svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")["setup_no"] == 3


def test_tag_marks_and_percentages_are_per_setup(database):
    qid = ask("Second leg?")["tag_id"]
    mark()  # setup 1 of D1
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")  # setup 2 of D1
    mark(day=D2)
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {qid: True}, setup_no=1)
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {qid: False}, setup_no=2)
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D2, "buy", {qid: True})
    stats = svc.stats(USER, CAT, STRAT)
    row = stats["tags"][0]
    assert (row["valid"], row["not_valid"], row["marked"], row["pct"]) == (2, 1, 3, 66.7)
    assert (stats["days"], stats["setups"], stats["buy_days"]) == (2, 3, 2)  # two marked days, three setups
    gaps = {(s["date"], s["setup_no"]): s["complete"] for s in svc.get_dive(USER, CAT, STRAT)["setups"]}
    assert gaps == {(D1, 1): True, (D1, 2): True, (D2, 1): True}


def test_an_unmarked_setup_is_a_gap_of_its_own(database):
    ask("Second leg?")
    mark()
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    dive = svc.get_dive(USER, CAT, STRAT)
    assert dive["incomplete_days"] == 2 and [s["setup_no"] for s in dive["setups"]] == [1, 2]


def test_list_dives_counts_distinct_days_and_setups(database):
    mark()
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    mark(day=D2, side="sell")
    entry = svc.list_dives(USER)[0]
    assert (entry["days"], entry["setups"], entry["buy_days"], entry["sell_days"]) == (2, 3, 1, 1)  # D1 buy x2, D2 sell


def test_group_days_and_timings_carry_the_setup_number(database):
    qid = ask("Second leg?")["tag_id"]
    mark(annotations=[entry_at(34_000)])
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {"annotations": [entry_at(36_000, "e2")]}, setup_no=2)
    svc.set_tag_values(USER, CAT, STRAT, "NIFTY", D1, "buy", {qid: True}, setup_no=2)
    group = svc.stats_all(USER)[0]["days"]
    assert [(d["date"], d["setup_no"]) for d in group] == [(D1, 2), (D1, 1)]
    timings = svc.list_timings(USER)
    assert [(t["setup_no"], t["entry_time"]) for t in timings] == [(1, "09:26"), (2, "10:00")]


def test_save_to_patterns_uses_the_chosen_setup(database, monkeypatch):
    from app.services import pattern_logger_service as patterns
    saved = []
    monkeypatch.setattr(patterns, "save_marks_to_chart", lambda user, symbol, date, marks, **kw: saved.append(marks) or {"ok": True})
    mark(annotations=[annotation("one")])
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {"annotations": [annotation("two")]}, setup_no=2)
    svc.save_to_patterns(USER, CAT, STRAT, "NIFTY", D1, "buy", 2)
    assert [m["id"] for m in saved[0]] == ["two"]


# ── API ──────────────────────────────────────────────────────────────────────

@pytest.fixture
def client(database):
    app.dependency_overrides[get_request_user_id] = lambda: USER
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_request_user_id, None)


def test_api_adds_edits_and_deletes_a_second_setup(client):
    qid = client.post("/api/deep-dive/tags", json={**REF, "name": "Second leg?"}).json()["tag_id"]
    day = {**REF, "symbol": "NIFTY", "date": D1, "side": "buy"}
    assert client.post("/api/deep-dive/setup/add", json=day).status_code == 404  # not marked yet
    assert client.put("/api/deep-dive/setup", json=day).json()["setup_no"] == 1  # an older client sends no setup_no
    added = client.post("/api/deep-dive/setup/add", json=day)
    assert added.status_code == 200 and added.json()["setup_no"] == 2
    second = {**day, "setup_no": 2}
    assert client.put("/api/deep-dive/setup/tag-values", json={**second, "tag_values": {qid: False}}).json()["tag_values"] == {qid: False}
    first = client.get("/api/deep-dive/dive", params=REF).json()["setups"][0]
    assert first["setup_no"] == 1 and first["tag_values"] == {}
    assert client.put("/api/deep-dive/setup", json={**second, "outcome": "failed"}).json()["outcome"] == "failed"
    assert client.delete("/api/deep-dive/setup", params={**day, "setup_no": 2}).json() == {"status": "deleted"}
    assert [s["setup_no"] for s in client.get("/api/deep-dive/dive", params=REF).json()["setups"]] == [1]
    assert client.put("/api/deep-dive/setup", json={**day, "setup_no": 11}).status_code == 422


# ── Practice: trades go to the nearest setup of their side ───────────────────

def test_practice_assigns_each_trade_to_the_nearest_setup_of_its_side():
    recorded = [{"side": "buy", "annotations": [entry_at(34_000)]}, {"side": "sell", "annotations": [entry_at(34_000)]},
                {"side": "buy", "annotations": [entry_at(40_000)]}, {"side": "buy", "annotations": []}]
    trips = [{"side": "buy", "entry": {"time": 34_300}}, {"side": "buy", "entry": {"time": 39_000}},
             {"side": "sell", "entry": {"time": 39_000}}]
    mine = practice.assign_trips(recorded, trips)
    assert [[t["entry"]["time"] for t in group] for group in mine] == [[34_300], [39_000], [39_000], []]


def test_practice_marker_keeps_the_setup_number(database):
    mark(annotations=[entry_at(34_000)])
    svc.add_setup(USER, CAT, STRAT, "NIFTY", D1, "buy")
    svc.upsert_setup(USER, CAT, STRAT, "NIFTY", D1, "buy", {"annotations": [entry_at(36_000, "e2")]}, setup_no=2)
    marker = practice.build_marker(USER, {"category": CAT, "strategy": STRAT}, "NIFTY", D1, "09:00:00")
    assert [r["setup_no"] for r in marker["recorded"]] == [1, 2]
