"""Trade Review screen (Phase 28, Sprint 32): the Summary cards of the day cards that carry chosen themes, and the route."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import day_notes_service, day_score_service, performance_service
from app.services import review_theme_service as themes
from app.services import review_view_service as view
from tests.test_behavior import add_session, database as behavior_database  # noqa: F401  (fixtures)
from tests.test_day_summary import day
from tests.test_day_score import trade
from tests.test_desktop_behavior import as_user  # noqa: F401  (fixture)

USER = "alice"
D1, D2, D3 = "2026-11-16", "2026-11-17", "2026-11-18"


@pytest.fixture
def database(behavior_database, monkeypatch):
    monkeypatch.setattr(themes, "_THEMES_ENSURED", False)
    monkeypatch.setattr(themes, "_LINKS_ENSURED", False)
    monkeypatch.setattr(day_notes_service, "_ENSURED", set())
    return behavior_database


@pytest.fixture
def world(database, monkeypatch):
    for sid, date, mode in [("s1", D1, "sim"), ("s2", D2, "sim"), ("s3", D3, "paper")]:
        add_session(database, sid, user=USER, date=date, session_type=mode)
    everything = day(D1, trade(1, 0, +5), trade(2, 300, -10), session_id="s1") + day(D2, trade(3, 0, +5), session_id="s2") + day(D3, trade(4, 0, -5), session_id="s3", mode="paper")
    for cycle in everything:
        cycle["user_id"] = USER
        cycle["mode"] = {"s1": "sim", "s2": "sim", "s3": "paper"}[cycle["session_id"]]
    seen = {}

    def load(user, **criteria):
        seen.update(criteria)
        return [c for c in everything if (not criteria.get("start_date") or c["date"] >= criteria["start_date"]) and (not criteria.get("end_date") or c["date"] <= criteria["end_date"])]

    monkeypatch.setattr(performance_service, "load_cycles", load)
    monkeypatch.setattr(day_score_service, "list_scores", lambda *a, **k: [])
    monkeypatch.setattr(day_notes_service, "notes_between", lambda *a: {})
    chased = themes.create_theme(USER, "Chased")["theme_id"]
    calm = themes.create_theme(USER, "Calm")["theme_id"]
    themes.change_day(USER, D1, "sim", "NIFTY", add=[calm])
    themes.change_trades(USER, D2, "sim", "NIFTY", [{"session_id": "s2", "round_trip_index": 0}], add=[chased])
    themes.change_trades(USER, D3, "paper", "NIFTY", [{"session_id": "s3", "round_trip_index": 0}], add=[chased, calm])
    themes.write_auto(USER, D3, "paper", "NIFTY", {"sys:crossed_ban": "Reached -13% of capital"})
    return {"chased": chased, "calm": calm, "seen": seen}


def keys(result):
    return [(d["date"], d["mode"], d["symbol"]) for d in result["days"]]


def test_the_matching_cards_come_back_newest_first_with_what_matched(world):
    result = view.review_days(USER, [world["chased"], world["calm"]])
    assert keys(result) == [(D3, "paper", "NIFTY"), (D2, "sim", "NIFTY"), (D1, "sim", "NIFTY")]
    assert result["total"] == 3 and result["truncated"] is False and result["missing"] == 0
    d1 = result["days"][2]
    assert d1["totals"]["trades"] == 2 and d1["review"]["whole_day"] is True and d1["review"]["day_themes"] == [world["calm"]] and d1["review"]["trades"] == []
    d2 = result["days"][1]
    assert d2["review"]["whole_day"] is False and d2["review"]["trades"] == [{"session_id": "s2", "round_trip_index": 0, "themes": [world["chased"]]}]


def test_all_needs_every_theme_and_an_automatic_theme_brings_its_reason(world):
    both = view.review_days(USER, [world["chased"], world["calm"]], "all")
    assert keys(both) == [(D3, "paper", "NIFTY")]
    assert view.review_days(USER, ["sys:crossed_ban"])["days"][0]["review"]["details"] == {"sys:crossed_ban": "Reached -13% of capital"}


def test_filters_reach_the_cycle_read_and_a_card_without_trades_is_counted_as_missing(world):
    view.review_days(USER, [world["chased"]], start=D2, end=D3, mode="paper", symbol="NIFTY")
    assert world["seen"] == {"start_date": D3, "end_date": D3, "session_type": "paper", "symbol": "NIFTY", "trading_style": "intraday", "include_shared": False, "include_practice": False}
    themes.change_day(USER, "2026-11-19", "sim", "NIFTY", add=[world["calm"]])  # a day card whose sessions are gone
    result = view.review_days(USER, [world["calm"]])
    assert keys(result) == [(D3, "paper", "NIFTY"), (D1, "sim", "NIFTY")] and result["missing"] == 1 and result["total"] == 3


def test_cards_are_capped_and_nothing_matching_is_empty(world):
    capped = view.review_days(USER, [world["chased"], world["calm"]], max_cards=2)
    assert keys(capped) == [(D3, "paper", "NIFTY"), (D2, "sim", "NIFTY")] and capped["truncated"] is True and capped["total"] == 3
    themes.archive_theme(USER, world["chased"])
    assert view.review_days(USER, [themes.create_theme(USER, "Unused")["theme_id"]]) == {"days": [], "total": 0, "truncated": False, "missing": 0}


def test_the_route(world):
    client = TestClient(app)
    ok = client.get(f"/api/review/days?themes={world['chased']},{world['calm']}&match=all", headers={"X-User-Id": USER})
    assert ok.status_code == 200 and [d["date"] for d in ok.json()["days"]] == [D3]
    assert client.get("/api/review/days?themes=nope", headers={"X-User-Id": USER}).status_code == 400
    assert client.get(f"/api/review/days?themes={world['calm']}&match=bad", headers={"X-User-Id": USER}).status_code == 422
    assert client.get(f"/api/review/days?themes={world['calm']}", headers={"X-User-Id": "bob"}).status_code == 400  # not bob's theme


def test_the_desktop_mirror_has_exactly_the_review_routes(world, as_user):
    client = TestClient(app)
    base = "/api/desktop/v1/analysis/review"
    assert [t["theme_id"] for t in client.get(f"{base}/themes").json()["themes"][:4]] == list(themes.SYSTEM_IDS)
    created = client.post(f"{base}/themes", json={"name": "Revenge"}).json()
    assert client.post(f"{base}/themes/rename", json={"theme_id": created["theme_id"], "name": "Revenge trade"}).json()["name"] == "Revenge trade"
    assert client.post(f"{base}/themes/archive", json={"theme_id": created["theme_id"]}).json()["status"] == "archived"
    assert client.post(f"{base}/themes/restore", json={"theme_id": created["theme_id"]}).json()["status"] == "active"
    day = client.post(f"{base}/day", json={"date": D1, "mode": "sim", "symbol": "NIFTY", "add": [created["theme_id"]]}).json()
    assert created["theme_id"] in day["day"]
    trades = client.post(f"{base}/trades", json={"date": D1, "mode": "sim", "symbol": "NIFTY", "trades": [{"session_id": "s1", "round_trip_index": 0}], "add": [created["theme_id"]]}).json()
    assert trades["trades"] == {"s1#0": [created["theme_id"]]}
    assert client.get(f"{base}/card?date={D1}&mode=sim&symbol=NIFTY").json()["day"].count(created["theme_id"]) == 1
    assert len(client.get(f"{base}/cards").json()["cards"]) >= 3
    assert client.get(f"{base}/items?themes={created['theme_id']}").json()["cards"][0]["date"] == D1
    assert [d["date"] for d in client.get(f"{base}/days?themes={created['theme_id']}").json()["days"]] == [D1]
    for path in ("themes", "day", "trades", "themes/rename", "card", "days"):
        assert client.delete(f"{base}/{path}").status_code in (404, 405), path
        assert client.put(f"{base}/{path}", json={}).status_code in (404, 405), path
    assert client.get(f"{base}/day").status_code in (404, 405) and client.post(f"{base}/days", json={}).status_code in (404, 405)
    as_user["user"] = "bob"
    assert client.post(f"{base}/day", json={"date": D1, "mode": "sim", "symbol": "NIFTY", "add": [created["theme_id"]]}).status_code == 400  # not bob's theme
    assert client.get(f"{base}/days?themes={created['theme_id']}").status_code == 400
