"""Phase 28 Sprint 43 — Playbook: entries and notes, readiness, strategy trades and stats, API and the desktop transport."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.dependencies import get_request_user_id
from app.main import app
from app.services import deep_dive_service as dive
from app.services import performance_service as perf
from app.services import playbook_service as svc
from tests.test_deep_dive import CAT, D1, D2, STRAT, USER, ask, database, mark  # noqa: F401  (fixtures and helpers)
from tests.test_desktop_behavior import as_user  # noqa: F401  (fixture)

FIXTURE = Path(__file__).resolve().parents[2] / "shared" / "playbook" / "readinessFixture.json"
WEB = "/api/playbook"
DESKTOP = "/api/desktop/v1/analysis/playbook"
MS = 1_784_000_000_000  # a wall-clock creation time (UTC ms); its IST day is RUN below
RUN = perf.created_date_ist(MS)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(svc, "_ENSURED", False)
    monkeypatch.setattr(svc, "_cache", {})


def cycle(n, pnl, expected=(CAT, STRAT), actual=(CAT, STRAT), mode="sim", created=MS, practice=False, risk=None, right="CE", direction="LONG"):
    return {
        "cycle_id": f"c{n}", "session_id": f"s{n}", "index": 0, "date": "2026-10-06", "created_at": created, "mode": mode,
        "practice": practice, "symbol": "NIFTY", "right": right, "direction": direction, "state": "closed", "entry_time": 1000 + n,
        "exit_time": 2000 + n, "net_pnl": pnl, "pnl_pct": pnl / 1000, "r_multiple": None, "risk": risk,
        "label": {"expected_category": expected[0], "expected_strategy": expected[1], "actual_category": actual[0], "actual_strategy": actual[1]},
        "entries": [], "exits": [], "executions": [],
    }


@pytest.fixture
def cycles(monkeypatch):
    class Held(list):
        seen: list

    held = Held()
    seen: list[dict] = []
    held.seen = seen

    def fake_load(user_id, **filters):
        seen.append(filters)
        rows = [c for c in held if not (c["practice"] and not filters.get("include_practice"))]
        if filters.get("session_type"):
            rows = [c for c in rows if c["mode"] == filters["session_type"]]
        return [dict(c) for c in rows]

    monkeypatch.setattr(perf, "load_cycles", fake_load)
    # The cycles above are the few fields the Playbook reads; the full Stats report is tested with real cycles in test_performance.
    monkeypatch.setattr(perf, "cached_report", lambda rows: {"cycles": len(rows)})
    return held


# ── Readiness ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("row", json.loads(FIXTURE.read_text()))
def test_readiness_matches_the_shared_fixture(row):
    got = svc.readiness(row["with_outcome"], row["failed"])
    for name in ("ready", "needed_failed", "more_examples", "more_failed"):
        assert got[name] == row[name], (row, name)


# ── Entries and notes ────────────────────────────────────────────────────────

def test_add_is_idempotent_and_notes_save_per_field(database):
    first = svc.add_entry(USER, CAT, STRAT)
    assert first["retired"] is False and first["notes_enter"] == ""
    svc.save_notes(USER, CAT, STRAT, {"notes_enter": "  Wait for the retest ", "notes_trim": "Poor ones: out at VWAP"})
    svc.save_notes(USER, CAT, STRAT, {"notes_add": "Great ones only"})
    again = svc.add_entry(USER, CAT, STRAT)
    assert again["added_at"] == first["added_at"]
    assert (again["notes_enter"], again["notes_add"], again["notes_trim"], again["notes_thesis_failed"]) == (
        "Wait for the retest", "Great ones only", "Poor ones: out at VWAP", "")


def test_notes_need_an_entry_are_private_and_limited(database, cycles):
    with pytest.raises(LookupError):
        svc.save_notes(USER, CAT, STRAT, {"notes_enter": "x"})
    svc.add_entry(USER, CAT, STRAT)
    with pytest.raises(ValueError, match="too long"):
        svc.save_notes(USER, CAT, STRAT, {"notes_enter": "x" * (svc.NOTE_MAX_CHARS + 1)})
    assert svc.overview("bob")["entries"] == []


def test_removing_retires_the_entry_and_adding_again_brings_the_notes_back(database, cycles):
    svc.add_entry(USER, CAT, STRAT)
    svc.save_notes(USER, CAT, STRAT, {"notes_enter": "keep me"})
    svc.retire_entry(USER, CAT, STRAT)
    assert svc.overview(USER)["entries"] == []
    with pytest.raises(LookupError):
        svc.save_notes(USER, CAT, STRAT, {"notes_enter": "no"})
    assert svc.add_entry(USER, CAT, STRAT)["notes_enter"] == "keep me"
    assert [e["strategy"] for e in svc.overview(USER)["entries"]] == [STRAT]
    with pytest.raises(LookupError):
        svc.retire_entry(USER, CAT, "Never added")


def test_names_are_validated(database):
    with pytest.raises(ValueError):
        svc.add_entry(USER, "A::B", STRAT)


# ── Overview ─────────────────────────────────────────────────────────────────

def trading_days(count):
    from datetime import date, timedelta
    day, out = date(2026, 6, 1), []
    while len(out) < count:
        if day.weekday() < 5:
            try:
                dive._trading_date(day.isoformat())
                out.append(day.isoformat())
            except ValueError:
                pass
        day += timedelta(days=1)
    return out


def mark_days(failed=0, success=0, start=0):
    days = trading_days(start + failed + success)[start:]
    for day, outcome in zip(days, ["success"] * success + ["failed"] * failed):
        mark(day=day, outcome=outcome, **({"strength": "ideal"} if outcome == "success" else {}))


def test_the_badge_follows_the_deep_dive(database, cycles):
    svc.add_entry(USER, CAT, STRAT)
    mark_days(success=18)
    card = svc.overview(USER)["entries"][0]
    assert card["readiness"]["ready"] is False and card["readiness"]["more_examples"] == 2 and card["readiness"]["more_failed"] == 2
    mark_days(failed=1, start=18)  # 19 with an outcome, one failed
    assert svc.overview(USER)["entries"][0]["readiness"]["ready"] is False
    mark_days(failed=1, success=0, start=19)
    card = svc.overview(USER)["entries"][0]
    assert (card["readiness"]["examples"], card["readiness"]["failed"], card["readiness"]["ready"]) == (20, 2, True)
    assert card["deep_dive"]["success_pct"] == 90.0


def test_addable_lists_dives_not_in_the_playbook(database, cycles):
    mark(outcome="success")
    out = svc.overview(USER)
    assert out["entries"] == [] and [(a["category"], a["strategy"]) for a in out["addable"]] == [(CAT, STRAT)]
    svc.add_entry(USER, CAT, STRAT)
    out = svc.overview(USER)
    assert out["addable"] == [] and out["totals"] == {"strategies": 1, "ready": 0, "developing": 1}


def test_trades_count_when_expected_or_actual_is_the_strategy(database, cycles):
    svc.add_entry(USER, CAT, STRAT)
    cycles += [cycle(1, 500), cycle(2, -200, actual=("Other", "Thing")), cycle(3, 100, expected=("Other", "Thing")),
               cycle(4, 900, expected=("Other", "Thing"), actual=("Other", "Thing"))]
    card = svc.overview(USER)["entries"][0]["trades"]
    assert card["trades"] == 3 and card["wins"] == 2 and card["net_pnl"] == 400 and card["win_pct"] == 66.7
    detail = svc.strategy_detail(USER, CAT, STRAT)
    assert sorted(r["matched_as"] for r in detail["trades"]["rows"]) == ["actual", "both", "expected"]
    buckets = {name: b["trades"] for name, b in detail["trades"]["buckets"].items()}
    assert buckets == {"matched": 1, "misjudged": 1, "unexpected": 1, "unlabelled": 0}
    by_bucket = {r["bucket"]: r for r in detail["trades"]["rows"]}
    assert by_bucket["misjudged"]["actual"]["strategy"] == "Thing" and by_bucket["unexpected"]["expected"]["strategy"] == "Thing"


def test_r_prefers_the_first_stop_and_falls_back_to_the_sizing_multiple(database, cycles):
    stopped = cycle(1, 500, risk={"has_stop": True, "realized_r": 2.5, "rr_avg": 1.5, "flags": []})
    older = {**cycle(2, 100), "r_multiple": 0.5}
    nothing = cycle(3, 100, risk={"has_stop": False, "reason": "no_stop_recorded"})
    cycles += [stopped, older, nothing]
    rows = {r["cycle_id"]: r["r"] for r in svc.strategy_detail(USER, CAT, STRAT)["trades"]["rows"]}
    assert rows == {"c1": 2.5, "c2": 0.5, "c3": None}


def test_the_series_is_by_run_date_not_trade_date(database, cycles):
    other_day = MS + 3 * 24 * 3600 * 1000
    cycles += [cycle(1, 100, created=MS), cycle(2, -50, created=MS), cycle(3, 70, created=other_day, mode="paper")]
    days = svc.strategy_detail(USER, CAT, STRAT)["trades"]["by_run_date"]
    assert [d["run_date"] for d in days] == [RUN, perf.created_date_ist(other_day)]
    assert (days[0]["trades"], days[0]["wins"], days[0]["net_pnl"]) == (2, 1, 50) and days[1]["modes"] == ["paper"]


def test_filters_are_applied_to_the_cycles_and_practice_can_be_dropped(database, cycles):
    cycles += [cycle(1, 100), cycle(2, 100, practice=True), cycle(3, 100, mode="paper")]
    detail = svc.strategy_detail(USER, CAT, STRAT, {"created_from": RUN, "created_to": RUN})
    assert len(detail["trades"]["rows"]) == 3  # practice runs are in by default
    assert len(svc.strategy_detail(USER, CAT, STRAT, {"include_practice": False})["trades"]["rows"]) == 2
    assert len(svc.strategy_detail(USER, CAT, STRAT, {"session_types": ["paper"]})["trades"]["rows"]) == 1
    assert len(svc.strategy_detail(USER, CAT, STRAT, {"session_types": ["paper", "sim"]})["trades"]["rows"]) == 3
    assert svc.strategy_detail(USER, CAT, STRAT, {"created_from": "2099-01-01"})["trades"]["rows"] == []
    assert svc.strategy_detail(USER, CAT, STRAT, {"created_to": "2000-01-01"})["trades"]["rows"] == []


def test_every_filter_is_answered_from_one_read(database, cycles):
    """The read of every session is the slow part, so a change of filters in the screen must not repeat it."""
    cycles += [cycle(1, 100), cycle(2, 100, practice=True), cycle(3, 100, mode="paper"), cycle(4, 100, mode="real")]
    for filters in ({}, {"session_types": ["real"]}, {"session_types": ["paper"]}, {"created_from": RUN}, {"include_practice": False}, {"side": "buy"}):
        svc.strategy_detail(USER, CAT, STRAT, filters)
        svc.overview(USER, filters)
    assert len(cycles.seen) == 1
    assert cycles.seen[0].get("include_practice") is True and not cycles.seen[0].get("session_type")
    other = svc.strategy_detail("someone-else", CAT, STRAT)  # another user reads for themselves
    assert len(cycles.seen) == 2 and other["trades"]["headline"]["trades"] == 4


def test_a_cycle_with_no_run_time_is_left_out_of_a_run_date_range(database, cycles):
    cycles += [{**cycle(1, 100), "created_at": 0}, cycle(2, 100)]
    assert len(svc.strategy_detail(USER, CAT, STRAT)["trades"]["rows"]) == 2
    assert [r["cycle_id"] for r in svc.strategy_detail(USER, CAT, STRAT, {"created_from": RUN})["trades"]["rows"]] == ["c2"]


def test_side_filter_uses_the_direction_the_trade_profits_from(database, cycles):
    cycles += [cycle(1, 1, right="CE", direction="LONG"), cycle(2, 1, right="PE", direction="LONG"), cycle(3, 1, right="PE", direction="SHORT")]
    buy = {r["cycle_id"] for r in svc.strategy_detail(USER, CAT, STRAT, {"side": "buy"})["trades"]["rows"]}
    sell = {r["cycle_id"] for r in svc.strategy_detail(USER, CAT, STRAT, {"side": "sell"})["trades"]["rows"]}
    assert buy == {"c1", "c3"} and sell == {"c2"}


@pytest.mark.parametrize("filters", [{"created_from": "2026-13-01"}, {"created_from": "2026-12-05", "created_to": "2026-12-01"},
                                     {"session_types": ["nope"]}, {"side": "up"}])
def test_bad_filters_are_refused(database, cycles, filters):
    with pytest.raises(ValueError):
        svc.strategy_detail(USER, CAT, STRAT, filters)


def test_a_strategy_with_no_trades_and_no_dive_still_answers(database, cycles):
    detail = svc.strategy_detail(USER, CAT, STRAT)
    assert detail["in_playbook"] is False and detail["entry"] is None and detail["report"] is None
    assert detail["trades"]["rows"] == [] and detail["deep_dive"]["all"]["setups"] == 0


def test_the_drift_compares_the_last_ten_with_the_ten_before(database, cycles):
    for n in range(20):
        cycles.append(cycle(n, 1, created=MS + n * 24 * 3600 * 1000, risk={"has_stop": True, "realized_r": 0.0 if n < 10 else 1.0, "flags": []}))
    drift = svc.strategy_detail(USER, CAT, STRAT)["trades"]["headline"]["drift"]
    assert drift == {"last": 1.0, "prior": 0.0, "direction": "up"}


# ── API and the desktop transport ────────────────────────────────────────────

@pytest.fixture
def client(database, cycles):
    app.dependency_overrides[get_request_user_id] = lambda: USER
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_request_user_id, None)


def test_the_web_api_round_trip(client, cycles):
    cycles.append(cycle(1, 100))
    assert client.post(WEB, json={"category": CAT, "strategy": STRAT}).status_code == 200
    assert client.post(f"{WEB}/notes", json={"category": CAT, "strategy": STRAT, "notes_enter": "Retest"}).json()["notes_enter"] == "Retest"
    body = client.get(WEB).json()
    assert body["entries"][0]["trades"]["trades"] == 1
    strategy = client.get(f"{WEB}/strategy", params={"category": CAT, "strategy": STRAT, "session_types": "sim"}).json()
    assert strategy["in_playbook"] and strategy["entry"]["notes_enter"] == "Retest"
    assert client.delete(WEB, params={"category": CAT, "strategy": STRAT}).json()["retired"] is True
    assert client.post(f"{WEB}/notes", json={"category": CAT, "strategy": STRAT, "notes_enter": "x"}).status_code == 404
    assert client.get(f"{WEB}/strategy", params={"category": CAT, "strategy": STRAT, "created_from": "bad"}).status_code == 400


def test_the_desktop_transport_carries_exactly_the_four_routes(database, cycles, as_user):
    client = TestClient(app)
    as_user["user"] = USER
    assert client.post(DESKTOP, json={"category": CAT, "strategy": STRAT}).status_code == 200
    assert client.get(DESKTOP).status_code == 200
    assert client.get(f"{DESKTOP}/strategy", params={"category": CAT, "strategy": STRAT}).status_code == 200
    assert client.post(f"{DESKTOP}/notes", json={"category": CAT, "strategy": STRAT, "notes_add": "x"}).status_code == 200
    assert client.delete(DESKTOP, params={"category": CAT, "strategy": STRAT}).status_code == 200
    for method, path in (("put", DESKTOP), ("post", f"{DESKTOP}/strategy"), ("get", f"{DESKTOP}/notes"), ("delete", f"{DESKTOP}/notes")):
        assert getattr(client, method)(path).status_code in (404, 405), (method, path)


def test_real_cycles_give_the_real_report_and_risk_summary(database, monkeypatch):
    """Built with build_cycles and attached the way load_cycles does, so the Playbook reads the true shapes."""
    from app.services import risk_reward_service as rr
    from tests.test_risk_reward import SESSION, event, fill, long_trade

    built = []
    for n, exits in enumerate([((130, 5), (110, 5)), ((80, 10),)]):
        session = {**SESSION, "session_id": f"s{n}", "created_at": MS + n * 24 * 3600 * 1000}
        cycles = perf.build_cycles(session, long_trade(exits=exits))
        cycles[0]["risk"] = rr.compute_risk(cycles[0], [event("entry_sl", 90.0, 100, "e1", side="BUY")])
        cycles[0]["label"] = {"expected_category": CAT, "expected_strategy": STRAT, "actual_category": CAT, "actual_strategy": STRAT}
        built += cycles
    monkeypatch.setattr(perf, "load_cycles", lambda user_id, **f: [dict(c) for c in built])
    detail = svc.strategy_detail(USER, CAT, STRAT)
    assert detail["trades"]["headline"]["trades"] == 2 and detail["trades"]["headline"]["wins"] == 1
    assert [r["r"] for r in detail["trades"]["rows"]] == [-2.0, 2.0]  # newest run date first
    assert detail["report"]["summary"]["realized_pnl"] == detail["trades"]["headline"]["net_pnl"]
    assert detail["risk"]["measured"] == 2


def test_a_trade_with_no_label_on_the_other_side_is_unlabelled_not_misjudged(database, cycles):
    cycles += [cycle(1, 50, actual=(None, None)), cycle(2, 50, expected=("", ""))]
    detail = svc.strategy_detail(USER, CAT, STRAT)
    assert sorted(r["bucket"] for r in detail["trades"]["rows"]) == ["unlabelled", "unlabelled"]
    assert detail["trades"]["buckets"]["unlabelled"]["trades"] == 2 and detail["trades"]["buckets"]["misjudged"]["win_pct"] is None


def test_buckets_carry_the_cost_of_misjudging(database, cycles):
    cycles += [cycle(1, 300), cycle(2, -100, actual=("Other", "Thing")), cycle(3, -200, actual=("Other", "Thing"))]
    b = svc.strategy_detail(USER, CAT, STRAT)["trades"]["buckets"]
    assert (b["matched"]["net_pnl"], b["misjudged"]["trades"], b["misjudged"]["net_pnl"], b["misjudged"]["win_pct"]) == (300, 2, -300, 0.0)


def test_missed_lists_successful_examples_with_no_trade_on_that_day_symbol_and_side(database, cycles):
    mark(day=D1, outcome="success", strength="ideal")                    # traded below
    mark(day=D2, outcome="success", strength="average")                  # missed
    mark(day=D2, side="sell", outcome="success", strength="poor")        # same day, other side, not traded: missed
    mark(day="2026-10-08", outcome="failed")                             # failed examples are never "missed"
    cycles.append({**cycle(1, 100), "date": D1})                         # a CE bought is a Buy setup
    missed = svc.strategy_detail(USER, CAT, STRAT)["trades"]["missed"]
    assert [(m["date"], m["side"]) for m in missed] == [(D2, "sell"), (D2, "buy")]


def test_missed_ignores_the_run_date_and_session_filters(database, cycles):
    mark(day=D1, outcome="success", strength="ideal")
    cycles.append({**cycle(1, 100, mode="paper"), "date": D1})
    detail = svc.strategy_detail(USER, CAT, STRAT, {"session_types": ["real"]})
    assert detail["trades"]["rows"] == [] and detail["trades"]["missed"] == []   # the paper trade on D1 still counts as taken
