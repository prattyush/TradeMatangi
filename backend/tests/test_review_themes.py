"""Trade Review themes (Phase 28, Sprint 29): themes, links on day cards and trades, search with Any / All, clean-up."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import review_theme_service as svc
from tests.test_behavior import OTHER, USER, add_session, database as behavior_database  # noqa: F401  (fixtures)

D1, D2, D3 = "2026-12-01", "2026-12-02", "2026-12-03"


@pytest.fixture
def database(behavior_database, monkeypatch):
    monkeypatch.setattr(svc, "_THEMES_ENSURED", False)
    monkeypatch.setattr(svc, "_LINKS_ENSURED", False)
    return behavior_database


def headers(user=USER):
    return {"X-User-Id": user}


def theme(name, user=USER):
    return svc.create_theme(user, name)["theme_id"]


def trade(session_id, index):
    return {"session_id": session_id, "round_trip_index": index}


# ── Themes ───────────────────────────────────────────────────────────────────

def test_the_four_system_themes_come_first_and_the_users_own_follow(database):
    first = theme("  Overconfident   after wins ")
    rows = svc.list_themes(USER)
    assert [r["theme_id"] for r in rows[:4]] == list(svc.SYSTEM_IDS)
    assert all(r["system"] for r in rows[:4]) and rows[4]["name"] == "Overconfident after wins" and rows[4]["theme_id"] == first
    assert svc.list_themes(OTHER)[4:] == []


@pytest.mark.parametrize("name", ["", "   ", "x" * 61, "a#b", "low win rate", "Crossed the BAN limit"])
def test_theme_names_are_validated_and_must_not_repeat_a_system_name(database, name):
    with pytest.raises(ValueError):
        svc.create_theme(USER, name)


def test_a_duplicate_name_is_refused_but_an_archived_name_can_be_used_again(database):
    first = theme("Surprise bar")
    with pytest.raises(ValueError):
        svc.create_theme(USER, "surprise BAR")
    svc.archive_theme(USER, first)
    assert theme("Surprise bar") != first
    with pytest.raises(ValueError):  # restoring would now repeat the name
        svc.restore_theme(USER, first)


def test_rename_archive_restore_and_system_themes_are_fixed(database):
    tid = theme("Revenge")
    assert svc.rename_theme(USER, tid, "Revenge trade")["name"] == "Revenge trade"
    assert svc.archive_theme(USER, tid)["status"] == "archived"
    assert [r["theme_id"] for r in svc.list_themes(USER, include_archived=False)] == list(svc.SYSTEM_IDS)
    assert svc.restore_theme(USER, tid)["status"] == "active"
    with pytest.raises(ValueError):
        svc.rename_theme(USER, "sys:low_win_rate", "x")
    with pytest.raises(ValueError):
        svc.archive_theme(USER, "sys:crossed_ban")
    with pytest.raises(LookupError):
        svc.rename_theme(USER, "nope", "x")
    with pytest.raises(LookupError):
        svc.rename_theme(OTHER, tid, "x")


# ── Putting themes on a day card ─────────────────────────────────────────────

def test_a_day_theme_is_added_removed_and_read_back_per_card(database):
    a, b = theme("A"), theme("B")
    svc.change_day(USER, D1, "paper", "NIFTY", add=[a, b])
    svc.change_day(USER, D1, "real", "NIFTY", add=[a])
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["day"] == sorted([a, b])
    assert svc.card_themes(USER, D1, "real", "NIFTY")["day"] == [a]
    assert svc.card_themes(USER, D1, "paper", "SENSEX")["day"] == []
    svc.change_day(USER, D1, "paper", "NIFTY", remove=[a])
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["day"] == [b]
    svc.change_day(USER, D1, "paper", "NIFTY", add=[b])  # idempotent
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["day"] == [b]


def test_day_changes_are_validated(database):
    a = theme("A")
    svc.archive_theme(USER, a)
    for args in [("2026-13-01", "paper", "NIFTY"), (D1, "bogus", "NIFTY"), (D1, "paper", ""), (D1, "paper", "A#B")]:
        with pytest.raises(ValueError):
            svc.change_day(USER, *args, add=[])
    with pytest.raises(ValueError):
        svc.change_day(USER, D1, "paper", "NIFTY", add=[a])  # archived
    with pytest.raises(ValueError):
        svc.change_day(USER, D1, "paper", "NIFTY", add=["unknown"])
    with pytest.raises(ValueError):
        svc.change_day(USER, D1, "paper", "NIFTY", add=[theme("X", OTHER)])  # another user's theme


def test_removing_a_system_theme_suppresses_it_and_adding_it_back_makes_it_manual(database):
    sid = "sys:crossed_ban"
    svc.write_auto(USER, D1, "paper", "NIFTY", [sid])
    card = svc.card_themes(USER, D1, "paper", "NIFTY")
    assert card["day"] == [sid] and card["auto"] == [sid]
    svc.change_day(USER, D1, "paper", "NIFTY", remove=[sid])
    card = svc.card_themes(USER, D1, "paper", "NIFTY")
    assert card["day"] == [] and card["suppressed"] == [sid]
    assert svc.write_auto(USER, D1, "paper", "NIFTY", [sid]) == {"added": [], "removed": []}  # a recalculation does not bring it back
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["day"] == []
    svc.change_day(USER, D1, "paper", "NIFTY", add=[sid])
    card = svc.card_themes(USER, D1, "paper", "NIFTY")
    assert card["day"] == [sid] and card["auto"] == [] and card["suppressed"] == []


def test_recalculation_adds_and_drops_only_automatic_themes(database):
    ban, win, low = "sys:crossed_ban", "sys:crossed_max_win", "sys:low_win_rate"
    assert svc.write_auto(USER, D1, "sim", "NIFTY", [ban, win]) == {"added": [ban, win], "removed": []}
    svc.change_day(USER, D1, "sim", "NIFTY", add=[low])  # the trader's own pick of a system theme
    out = svc.write_auto(USER, D1, "sim", "NIFTY", [win])  # the day no longer crosses BAN, and low win rate was never found
    assert out == {"added": [], "removed": [ban]}
    assert svc.card_themes(USER, D1, "sim", "NIFTY")["day"] == sorted([win, low])
    assert svc.write_auto(USER, D1, "sim", "NIFTY", [])["removed"] == [win]
    assert svc.card_themes(USER, D1, "sim", "NIFTY")["day"] == [low]  # the manual one stays


# ── Putting themes on trades ─────────────────────────────────────────────────

def test_trade_themes_need_a_session_of_that_card_and_a_user_theme(database):
    add_session(database, "s1", date=D1, session_type="paper")
    add_session(database, "s2", user=OTHER, date=D1, session_type="paper")
    a = theme("A")
    out = svc.change_trades(USER, D1, "paper", "NIFTY", [trade("s1", 0), trade("s1", 2), trade("s1", 2)], add=[a])
    assert out["trades"] == 2
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["trades"] == {"s1#0": [a], "s1#2": [a]}
    with pytest.raises(ValueError):
        svc.change_trades(USER, D1, "paper", "NIFTY", [], add=[a])
    with pytest.raises(ValueError):
        svc.change_trades(USER, D1, "paper", "NIFTY", [trade("s1", 0)], add=["sys:low_win_rate"])  # system themes are for days
    with pytest.raises(LookupError):
        svc.change_trades(USER, D1, "paper", "NIFTY", [trade("s2", 0)], add=[a])  # someone else's session
    with pytest.raises(LookupError):
        svc.change_trades(USER, D1, "paper", "NIFTY", [trade("missing", 0)], add=[a])
    with pytest.raises(ValueError):
        svc.change_trades(USER, D2, "paper", "NIFTY", [trade("s1", 0)], add=[a])  # the session is of another date
    with pytest.raises(ValueError):
        svc.change_trades(USER, D1, "real", "NIFTY", [trade("s1", 0)], add=[a])  # and of another type


def test_trade_themes_are_removed_one_by_one(database):
    add_session(database, "s1", date=D1, session_type="paper")
    a, b = theme("A"), theme("B")
    svc.change_trades(USER, D1, "paper", "NIFTY", [trade("s1", 0), trade("s1", 1)], add=[a, b])
    svc.change_trades(USER, D1, "paper", "NIFTY", [trade("s1", 1)], remove=[a])
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["trades"] == {"s1#0": sorted([a, b]), "s1#1": [b]}


# ── Search ───────────────────────────────────────────────────────────────────

@pytest.fixture
def world(database):
    for sid, date, mode in [("p1", D1, "paper"), ("p2", D2, "paper"), ("r1", D1, "real")]:
        add_session(database, sid, date=date, session_type=mode)
    a, b, c = theme("A"), theme("B"), theme("C")
    svc.change_day(USER, D1, "paper", "NIFTY", add=[a])
    svc.change_trades(USER, D1, "paper", "NIFTY", [trade("p1", 1)], add=[b])
    svc.change_trades(USER, D2, "paper", "NIFTY", [trade("p2", 0), trade("p2", 3)], add=[b])
    svc.change_trades(USER, D2, "paper", "NIFTY", [trade("p2", 3)], add=[c])
    svc.change_trades(USER, D1, "real", "NIFTY", [trade("r1", 0)], add=[c])
    return a, b, c


def cards(result):
    return [(c["date"], c["mode"], c["whole_day"], [t["round_trip_index"] for t in c["trades"]]) for c in result["cards"]]


def test_a_day_theme_finds_the_whole_day(world):
    a, _b, _c = world
    assert cards(svc.search(USER, [a])) == [(D1, "paper", True, [])]  # the whole day: no trade is listed, all of them count


def test_a_trade_theme_finds_only_those_trades_newest_first(world):
    _a, b, _c = world
    assert cards(svc.search(USER, [b])) == [(D2, "paper", False, [0, 3]), (D1, "paper", False, [1])]


def test_any_is_a_union_and_all_counts_the_days_themes_for_its_trades(world):
    a, b, c = world
    assert cards(svc.search(USER, [b, c])) == [(D2, "paper", False, [0, 3]), (D1, "real", False, [0]), (D1, "paper", False, [1])]
    # all: trade 3 of D2 has B and C; trade 1 of D1 has B and, from its day, A
    assert cards(svc.search(USER, [b, c], "all")) == [(D2, "paper", False, [3])]
    assert cards(svc.search(USER, [a, b], "all")) == [(D1, "paper", False, [1])]  # the day has A and trade 1 has B: only that trade has both


def test_filters_by_dates_type_and_symbol(world):
    _a, b, c = world
    assert cards(svc.search(USER, [b, c], start=D2)) == [(D2, "paper", False, [0, 3])]
    assert cards(svc.search(USER, [b, c], end=D1)) == [(D1, "real", False, [0]), (D1, "paper", False, [1])]
    assert cards(svc.search(USER, [b, c], mode="real")) == [(D1, "real", False, [0])]
    assert svc.search(USER, [b, c], symbol="SENSEX")["cards"] == []


def test_suppressed_links_and_other_users_never_match(world):
    sid = "sys:crossed_ban"
    svc.write_auto(USER, D3, "paper", "NIFTY", [sid])
    assert cards(svc.search(USER, [sid])) == [(D3, "paper", True, [])]
    svc.change_day(USER, D3, "paper", "NIFTY", remove=[sid])
    assert svc.search(USER, [sid])["cards"] == []
    assert svc.search(OTHER, [sid])["cards"] == []


@pytest.mark.parametrize("themes,match", [([], "any"), (["nope"], "any"), (["sys:low_win_rate"], "some"), ([f"t{i}" for i in range(11)], "any")])
def test_search_validation(database, themes, match):
    with pytest.raises(ValueError):
        svc.search(USER, themes, match)


def test_theme_counts_and_cards_in_range(world):
    a, b, c = world
    counts = {r["theme_id"]: (r["days"], r["trades"]) for r in svc.list_themes(USER)}
    assert counts[a] == (1, 0) and counts[b] == (0, 3) and counts[c] == (0, 2)
    listed = svc.cards_in_range(USER, start=D1, end=D1)
    assert [(c["mode"], c["day"], sorted(c["trades"])) for c in listed] == [("real", [], ["r1#0"]), ("paper", [a], ["p1#1"])]
    assert svc.cards_in_range(USER, mode="paper", symbol="NIFTY")[0]["date"] == D2


# ── Clean-up ─────────────────────────────────────────────────────────────────

def test_deleting_a_session_removes_its_trade_themes_and_keeps_the_day_themes(world):
    a, b, c = world
    assert svc.delete_session_links(USER, "p2", D2) == 3
    assert cards(svc.search(USER, [b, c])) == [(D1, "real", False, [0]), (D1, "paper", False, [1])]
    assert svc.delete_session_links(USER, "p1", D1) == 1
    assert svc.card_themes(USER, D1, "paper", "NIFTY")["day"] == [a]
    assert svc.card_themes(USER, D1, "real", "NIFTY")["trades"] == {"r1#0": [c]}


# ── Routes ───────────────────────────────────────────────────────────────────

@pytest.fixture
def client(database):
    return TestClient(app)


def test_api_theme_lifecycle_day_and_trades(client, database):
    add_session(database, "s1", date=D1, session_type="paper")
    created = client.post("/api/review/themes", json={"name": "Chased"}, headers=headers())
    assert created.status_code == 200
    tid = created.json()["theme_id"]
    assert client.post("/api/review/themes", json={"name": "chased"}, headers=headers()).status_code == 400
    assert client.post("/api/review/themes/rename", json={"theme_id": tid, "name": "Chased bar"}, headers=headers()).json()["name"] == "Chased bar"
    assert client.post("/api/review/themes/rename", json={"theme_id": "nope", "name": "x"}, headers=headers()).status_code == 404
    day = client.post("/api/review/day", json={"date": D1, "mode": "paper", "symbol": "NIFTY", "add": [tid]}, headers=headers())
    assert day.status_code == 200 and day.json()["day"] == [tid]
    trades = client.post("/api/review/trades", json={"date": D1, "mode": "paper", "symbol": "NIFTY", "trades": [{"session_id": "s1", "round_trip_index": 0}],
                                                     "add": [tid]}, headers=headers())
    assert trades.json()["trades"] == {"s1#0": [tid]}
    card = client.get(f"/api/review/card?date={D1}&mode=paper&symbol=NIFTY", headers=headers()).json()
    assert card["day"] == [tid]
    found = client.get(f"/api/review/items?themes={tid}&match=any", headers=headers()).json()
    assert [(c["date"], c["whole_day"]) for c in found["cards"]] == [(D1, True)]
    assert client.get(f"/api/review/items?themes={tid}&match=bad", headers=headers()).status_code == 422
    assert client.get("/api/review/items?themes=nope", headers=headers()).status_code == 400
    assert len(client.get("/api/review/cards", headers=headers()).json()["cards"]) == 1
    listed = client.get("/api/review/themes", headers=headers()).json()["themes"]
    assert [t["theme_id"] for t in listed[:4]] == list(svc.SYSTEM_IDS) and listed[4]["days"] == 1 and listed[4]["trades"] == 1
    assert client.post("/api/review/themes/archive", json={"theme_id": tid}, headers=headers()).json()["status"] == "archived"
    assert client.post("/api/review/themes/restore", json={"theme_id": tid}, headers=headers()).json()["status"] == "active"
    assert client.post("/api/review/day", json={"date": D1, "mode": "bogus", "symbol": "NIFTY"}, headers=headers()).status_code == 422
    assert client.post("/api/review/day", json={"date": "2026-02-31", "mode": "paper", "symbol": "NIFTY"}, headers=headers()).status_code == 400
