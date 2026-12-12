"""Phase 28 S40 — Risk Reward Measurement: the first stop of a round trip and what the exits earned against it."""
import pytest

from app.services import risk_reward_service as rr
from app.services.performance_service import build_cycles, report

SESSION = {"session_id": "s1", "user_id": "u1", "symbol": "NIFTY", "date": "2026-12-10", "session_type": "sim",
           "instrument_type": "options", "session_capital": 100000, "created_at": 1}
_trade = iter(range(1, 10_000))


def fill(side, qty, price, ts, order_id, analytics=None):
    return {"trade_id": f"t{next(_trade)}", "order_id": order_id, "side": side, "quantity": qty, "price": price, "timestamp": ts,
            "symbol": "NIFTY", "right": "CE", "strike": 24000, "expiry": "2026-12-11", "commission": 0.0, "analytics": analytics}


def event(kind, price, ts, order_id="sl1", side="SELL", n=[0]):
    n[0] += 1
    return {"session_id": "s1", "event_id": f"{n[0]:06d}", "kind": kind, "order_id": order_id, "ts": ts, "price": price,
            "symbol": "NIFTY", "right": "CE", "strike": "24000", "expiry": "2026-12-11", "side": side, "qty": 10}


def one(fills, events):
    cycles = build_cycles(SESSION, fills)
    assert len(cycles) == 1
    return rr.compute_risk(cycles[0], events), cycles[0]


def long_trade(exits=((130, 5), (110, 5)), entry=100.0, extra_entries=()):
    fills = [fill("BUY", 10, entry, 100, "e1")]
    for i, (q, p, ts) in enumerate(extra_entries):
        fills.append(fill("BUY", q, p, ts, f"e{i + 2}"))
    t = 200
    for price, qty in exits:
        fills.append(fill("SELL", qty, price, t, f"x{t}"))
        t += 100
    return fills


def test_plan_rr_average_best_worst_profitable_and_realized_r():
    risk, cycle = one(long_trade(), [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    assert risk["has_stop"] and risk["source"] == "entry_sl" and risk["first_sl"] == 90.0 and risk["risk_pts"] == 10.0
    assert risk["rr_avg"] == 2.0 and risk["rr_best"] == 3.0 and risk["rr_worst_profit"] == 1.0 and risk["rr_worst"] == 1.0
    assert risk["realized_r"] == 2.0                      # 200 net / (10 risk x 10 qty)
    assert risk["widen_factor"] == 1.0 and risk["flags"] == [] and risk["breach"] is None


def test_a_short_trade_is_mirrored():
    fills = [fill("SELL", 10, 100.0, 100, "e1"), fill("BUY", 10, 80.0, 200, "x1")]
    risk, _ = one(fills, [event("entry_sl", 110.0, 100, "e1", side="SELL")])
    assert risk["risk_pts"] == 10.0 and risk["rr_avg"] == 2.0 and risk["realized_r"] == 2.0


def test_a_stop_added_later_is_the_first_stop_and_the_entry_stop_wins_when_there_is_one():
    risk, _ = one(long_trade(), [event("placed", 92.0, 120)])
    assert risk["source"] == "placed" and risk["first_sl"] == 92.0 and risk["risk_pts"] == 8.0
    both = [event("entry_sl", 90.0, 100, "e1", side="BUY"), event("placed", 95.0, 120)]
    risk, _ = one(long_trade(), both)
    assert risk["first_sl"] == 90.0


def test_the_entry_s_recorded_stop_is_used_when_the_log_has_nothing():
    analytics = {"initial_stop": 92.0, "side": "BUY", "reference_price": 100.0}
    fills = [fill("BUY", 10, 100.0, 100, "e1", analytics), fill("SELL", 10, 116.0, 200, "x1")]
    risk, _ = one(fills, [])
    assert risk["source"] == "initial_stop" and risk["first_sl"] == 92.0 and risk["rr_avg"] == 2.0


def test_no_stop_is_never_guessed():
    risk, _ = one(long_trade(), [])
    assert risk == {"has_stop": False, "reason": "no_stop_recorded"}
    wrong_side = one(long_trade(), [event("placed", 105.0, 120)])[0]
    assert wrong_side["has_stop"] is False and wrong_side["reason"] == "stop_not_on_loss_side"


def test_widening_and_tightening_are_measured_from_the_first_stop():
    events = [event("entry_sl", 90.0, 100, "e1", side="BUY"), event("placed", 90.0, 101), event("moved", 80.0, 150),
              event("moved", 95.0, 180)]
    risk, _ = one(long_trade(), events)
    assert risk["widest_sl"] == 80.0 and risk["widen_factor"] == 2.0 and risk["rr_avg_widest"] == 1.0
    assert risk["widened_moves"] == 1 and risk["tightened_moves"] == 1 and risk["moves"] == 2
    assert "widened" in risk["flags"] and [p["price"] for p in risk["stop_path"]] == [90.0, 80.0, 95.0]


def test_a_loss_worse_than_the_stop_is_a_breach():
    fills = [fill("BUY", 10, 100.0, 100, "e1"), fill("SELL", 10, 85.0, 200, "x1")]
    risk, _ = one(fills, [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    assert risk["rr_avg"] == -1.5 and risk["rr_worst"] == -1.5 and risk["rr_worst_profit"] is None
    assert risk["breach"] == 1.5 and "beyond_stop" in risk["flags"] and risk["realized_r"] == -1.5
    inside = one([fill("BUY", 10, 100.0, 100, "e1"), fill("SELL", 10, 90.0, 200, "x1")], [event("entry_sl", 90.0, 100, "e1", side="BUY")])[0]
    assert inside["breach"] is None and inside["rr_worst"] == -1.0


def test_a_small_win_for_a_wide_stop_and_averaging_are_flagged_and_use_the_first_entry():
    fills = long_trade(exits=((103, 20),), extra_entries=((10, 98.0, 150),))
    risk, cycle = one(fills, [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    assert cycle["entry_count"] == 2
    assert risk["first_entry_price"] == 100.0 and risk["first_entry_qty"] == 10 and risk["size_multiple"] == 2.0
    assert risk["rr_avg"] == 0.3 and risk["flags"] == ["small_win_big_risk", "averaged_early_exit"]
    assert risk["realized_r"] == pytest.approx((30 + 50) / 100, abs=0.001)    # 10x3 + 10x5 over 10 pts x 10 qty


def test_events_of_another_contract_or_another_time_are_ignored():
    other = dict(event("placed", 92.0, 120), strike="24100")
    late = event("placed", 91.0, 9999)
    assert one(long_trade(), [other, late])[0]["has_stop"] is False


def test_an_open_trade_has_a_stop_but_no_realized_r():
    cycles = build_cycles(SESSION, [fill("BUY", 10, 100.0, 100, "e1")])
    risk = rr.compute_risk(cycles[0], [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    assert risk["has_stop"] and risk["rr_avg"] is None and risk["realized_r"] is None


def test_attach_risk_adds_the_block_and_never_raises(monkeypatch):
    cycles = build_cycles(SESSION, long_trade())
    monkeypatch.setattr("app.services.sl_log_service.events_for_session", lambda sid: [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    assert rr.attach_risk(SESSION, cycles)[0]["risk"]["first_sl"] == 90.0
    monkeypatch.setattr("app.services.sl_log_service.events_for_session", lambda sid: 1 / 0)
    plain = build_cycles(SESSION, long_trade())
    assert "risk" not in rr.attach_risk(SESSION, plain)[0]
    assert rr.attach_risk({"session_id": "s", "trading_style": "swing"}, plain) is plain


def test_the_stats_report_carries_the_risk_summary(monkeypatch):
    monkeypatch.setattr("app.services.sl_log_service.events_for_session", lambda sid: [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    good = rr.attach_risk(SESSION, build_cycles(SESSION, long_trade()))
    breach = rr.attach_risk(SESSION, build_cycles(SESSION, [fill("BUY", 10, 100.0, 100, "e1"), fill("SELL", 10, 85.0, 200, "x1")]))
    nostop = build_cycles(SESSION, [fill("BUY", 5, 100.0, 100, "z1"), fill("SELL", 5, 101.0, 200, "z2")])
    nostop[0]["risk"] = {"has_stop": False, "reason": "no_stop_recorded"}
    summary = report(good + breach + nostop)["risk"]
    assert summary["closed"] == 3 and summary["measured"] == 2 and summary["unmeasured"] == 1
    assert summary["unmeasured_reasons"] == {"no_stop_recorded": 1}
    assert summary["rr_avg"]["mean"] == pytest.approx((2.0 - 1.5) / 2)
    by_key = {b["key"]: b for b in summary["buckets"]}
    assert by_key["1_2"]["count"] == 0 and by_key["2_plus"]["count"] == 1 and by_key["below_0"]["count"] == 1
    assert [x["cycle_id"] for x in summary["beyond_stop"]] == [breach[0]["cycle_id"]]
    assert {f["key"]: f["count"] for f in summary["flags"]}["beyond_stop"] == 1


def test_a_round_trip_carries_its_risk_to_label_trades(monkeypatch):
    from app.routers.labels import RoundTripOut
    from app.services.trade_label_service import compute_round_trip_state
    monkeypatch.setattr("app.services.sl_log_service.events_for_session", lambda sid: [event("entry_sl", 90.0, 100, "e1", side="BUY")])
    trips = compute_round_trip_state(long_trade(), SESSION, with_risk=True)[0]
    assert trips[0]["risk"]["rr_avg"] == 2.0
    assert RoundTripOut(**{**trips[0], "state": "closed"}).risk["first_sl"] == 90.0
    assert compute_round_trip_state(long_trade(), SESSION)[0][0]["risk"] is None
