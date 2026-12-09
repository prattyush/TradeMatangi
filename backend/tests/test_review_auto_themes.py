"""Trade Review automatic themes (Phase 28, Sprint 30): the four rules, the day-score hook, suppress and re-add."""
from __future__ import annotations

import pytest

from app.services import day_score_service as score
from app.services import review_auto_themes as auto
from app.services import review_theme_service as themes
from tests.test_behavior import database as behavior_database  # noqa: F401  (fixture)
from tests.test_day_score import SESSION, T0, candles, cycles_of, fill, flat, stub_day, trade

NO_CANDLES = lambda c: (None, None, 1)  # noqa: E731
CAPITAL = 100000
DAY = SESSION["date"]


def detect(cycles, ban=12.0, max_win=10.0, load_frame=NO_CANDLES):
    return auto.detect(cycles, capital=CAPITAL, ban_pct=ban, ban_source="saved", max_win_pct=max_win, max_win_source="saved", load_frame=load_frame)


def swing(peak_pnl, loss_pnl):
    """Two closed trades of 100 lots: +peak_pnl then -loss_pnl (price moves of pnl / 100)."""
    return flat(trade(1, 0, peak_pnl / 100, qty=100), trade(2, 300, -loss_pnl / 100, qty=100))


# ── Rule 1: one bad trade after a good start ─────────────────────────────────

def test_the_owners_example_plus_3_to_minus_6_with_a_12_percent_limit_is_flagged():
    found = detect(swing(3000, 9000))  # +3%, then one loss of 9% leaves the day at -6%
    assert list(found) == [auto.BAD_SWING] and "+3.0% of capital" in found[auto.BAD_SWING] and "-6.0%" in found[auto.BAD_SWING]


@pytest.mark.parametrize("peak,loss", [(2900, 8900), (3000, 8900), (4000, 3500), (3000, 2900)])
def test_a_smaller_peak_a_shallower_end_or_a_loss_not_bigger_than_the_peak_is_not_a_swing(peak, loss):
    # (2.9%, -6.0%): peak too low. (3%, -5.9%): did not reach half the limit. (4%, -0.0..): the loss is not bigger than the peak.
    assert auto.BAD_SWING not in detect(swing(peak, loss))


def test_many_small_losses_are_not_one_bad_trade():
    # +3%, then four losses of 2.9% each: the day ends at -8.6%, but no single loss is bigger than the 3% peak.
    cycles = flat(trade(1, 0, 30, qty=100), *[trade(n, n * 300, -29, qty=100) for n in range(2, 6)])
    assert auto.BAD_SWING not in detect(cycles)


def test_a_loss_bigger_than_the_peak_after_earlier_losses_counts_as_the_rule_is_written():
    # +3%, -1.5%, then one loss of 4.5% (bigger than the 3% peak) that ends the day at -3%... not deep enough; -6% is.
    assert auto.BAD_SWING not in detect(flat(trade(1, 0, 30, qty=100), trade(2, 300, -15, qty=100), trade(3, 600, -45, qty=100)))
    assert auto.BAD_SWING in detect(flat(trade(1, 0, 30, qty=100), trade(2, 300, -15, qty=100), trade(3, 600, -75, qty=100)))


def test_the_swing_follows_the_sessions_ban_limit():
    assert auto.BAD_SWING in detect(swing(3000, 6000), ban=6.0)  # +3% to -3% is half of a 6% limit
    assert auto.BAD_SWING not in detect(swing(3000, 6000), ban=12.0)


# ── Rule 2: a low win rate ───────────────────────────────────────────────────

def results(*pnls):
    return flat(*[trade(n, n * 300, p, qty=1) for n, p in enumerate(pnls, 1)])


def test_a_low_win_rate_needs_six_trades_and_less_than_25_percent():
    assert auto.LOW_WIN in detect(results(5, -1, -1, -1, -1, -1))                 # 1 of 6
    assert auto.LOW_WIN not in detect(results(5, -1, -1, -1, -1))                 # 5 trades: too few
    assert auto.LOW_WIN not in detect(results(5, 5, -1, -1, -1, -1))              # 2 of 6 = 33%
    assert auto.LOW_WIN not in detect(results(5, 5, -1, -1, -1, -1, -1, -1))      # 2 of 8 = exactly 25%, not below
    assert auto.LOW_WIN in detect(results(*([-1] * 7)))                           # no win at all
    assert "1 of 6" in detect(results(5, -1, -1, -1, -1, -1))[auto.LOW_WIN]


# ── Rules 3 and 4: crossing the BAN limit and Max Win ────────────────────────

def test_crossing_ban_from_closed_trades_alone():
    assert auto.CROSSED_BAN in detect(flat(trade(1, 0, -12, qty=1000)))            # -12,000 = 12%
    assert auto.CROSSED_BAN not in detect(flat(trade(1, 0, -11.99, qty=1000)))


def test_an_open_drawdown_that_recovered_still_crossed_ban():
    cycles = cycles_of(fill(1, "BUY", 100, 100, 0), fill(2, "SELL", 100, 105, 600))
    rows = [(m * 60, 99 if m != 2 else 0, 101 if m != 2 else 99) for m in range(0, 12)]  # the lot was 10,000 under at its worst... 
    assert auto.CROSSED_BAN not in detect(cycles, ban=12.0, load_frame=candles(rows))
    assert auto.CROSSED_BAN in detect(cycles, ban=9.0, load_frame=candles(rows))


def test_crossing_max_win_uses_the_highest_total_even_if_it_was_given_back():
    cycles = cycles_of(fill(1, "BUY", 100, 100, 0), fill(2, "SELL", 100, 101, 600))  # closes with +100 only
    rows = [(m * 60, 99, 101 if m != 3 else 200) for m in range(0, 12)]             # but was +10,000 (10%) at the high of minute 3
    assert auto.CROSSED_MAX_WIN in detect(cycles, max_win=10.0, load_frame=candles(rows))
    assert auto.CROSSED_MAX_WIN not in detect(cycles, max_win=10.1, load_frame=candles(rows))
    assert auto.CROSSED_MAX_WIN not in detect(cycles, max_win=10.0, load_frame=NO_CANDLES)  # without candles only the closed P&L counts


def test_the_estimated_limits_are_named_in_the_text():
    found = auto.detect(flat(trade(1, 0, -12, qty=1000)), capital=CAPITAL, ban_pct=12.0, ban_source="estimated", max_win_pct=10, max_win_source="saved", load_frame=NO_CANDLES)
    assert "estimated" in found[auto.CROSSED_BAN]


def test_no_closed_trade_finds_nothing():
    assert detect(cycles_of(fill(1, "BUY", 100, 100, 0))) == {}


# ── Writing, suppressing and recalculating through the day score ─────────────

@pytest.fixture
def database(behavior_database, monkeypatch):
    monkeypatch.setattr(score, "_ENSURED", False)
    monkeypatch.setattr(themes, "_THEMES_ENSURED", False)
    monkeypatch.setattr(themes, "_LINKS_ENSURED", False)
    monkeypatch.setattr(auto, "_SEEN", {})
    monkeypatch.setattr(auto, "_current_max_win", lambda user: 10.0)
    return behavior_database


def card(symbol="NIFTY", mode="sim"):
    return themes.card_themes("alice", DAY, mode, symbol)


def day(monkeypatch, cycles, **session):
    sessions = [{**SESSION, "guardrail_limit_snapshot": {"ban_capital_pct": 12.0, "max_win_pct": 10.0}, **session}]
    stub_day(monkeypatch, sessions, {"s1": cycles})
    return sessions


def test_reading_the_score_writes_the_automatic_themes_of_each_symbol_card(database, monkeypatch):
    day(monkeypatch, swing(3000, 9000))
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert card()["day"] == [auto.BAD_SWING] and card()["auto"] == [auto.BAD_SWING]
    assert "peaked at +3.0%" in card()["details"][auto.BAD_SWING]
    assert card("SENSEX")["day"] == [] and themes.card_themes("alice", DAY, "paper", "NIFTY")["day"] == []
    found = themes.search("alice", [auto.BAD_SWING])
    assert [(c["mode"], c["symbol"], c["whole_day"]) for c in found["cards"]] == [("sim", "NIFTY", True)]


def test_a_theme_is_dropped_when_the_trades_no_longer_show_it_and_the_text_follows_changes(database, monkeypatch):
    day(monkeypatch, flat(trade(1, 0, -12, qty=1000)))
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert auto.CROSSED_BAN in card()["day"]
    first = card()["details"][auto.CROSSED_BAN]
    day(monkeypatch, flat(trade(1, 0, -13, qty=1000)))
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert card()["details"][auto.CROSSED_BAN] != first
    day(monkeypatch, flat(trade(1, 0, -10, qty=100)))
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert card()["day"] == []


def test_a_removed_automatic_theme_stays_removed_and_an_added_one_stays(database, monkeypatch):
    day(monkeypatch, swing(3000, 9000))
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    themes.change_day("alice", DAY, "sim", "NIFTY", remove=[auto.BAD_SWING], add=[auto.CROSSED_MAX_WIN])
    day(monkeypatch, flat(trade(1, 0, 30, qty=100), trade(2, 300, -90, qty=100), trade(3, 600, -1, qty=100)))  # a change forces a recalculation
    score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert card()["day"] == [auto.CROSSED_MAX_WIN] and card()["suppressed"] == [auto.BAD_SWING]


def test_the_themes_do_not_wait_for_labels_and_practice_runs_are_left_out(database, monkeypatch):
    cycles = swing(3000, 9000)  # none of the trades is labelled: the day score is "pending_labels", the themes are still found
    day(monkeypatch, cycles)
    assert score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)["status"] == "pending_labels"
    assert card()["day"] == [auto.BAD_SWING]
    assert score._skip_reason({**SESSION, "practice": {"strategy": "x"}}, "alice", DAY) == "practice"


def test_an_unchanged_card_is_not_calculated_again(database, monkeypatch):
    day(monkeypatch, swing(3000, 9000))
    calls = []
    original = auto.detect
    monkeypatch.setattr(auto, "detect", lambda *a, **k: (calls.append(1), original(*a, **k))[1])
    for _ in range(3):
        score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)
    assert len(calls) == 1


def test_a_failure_in_the_themes_never_breaks_the_score(database, monkeypatch):
    day(monkeypatch, swing(3000, 9000))
    monkeypatch.setattr(auto, "detect", lambda *a, **k: 1 / 0)
    assert score.get_day_score("alice", DAY, "sim", load_frame=NO_CANDLES)["status"] == "pending_labels"


# ── The backfill ─────────────────────────────────────────────────────────────

def two_days(monkeypatch):
    other = {**SESSION, "session_id": "s2", "date": "2026-11-17", "guardrail_limit_snapshot": {"ban_capital_pct": 12.0, "max_win_pct": 10.0}}
    first = {**SESSION, "guardrail_limit_snapshot": {"ban_capital_pct": 12.0, "max_win_pct": 10.0}}
    bad = swing(3000, 9000)
    quiet = cycles_of(*[f for g in [trade(9, 0, 5, qty=1)] for f in g], session=other)
    stub_day(monkeypatch, [first, other], {"s1": bad, "s2": quiet})
    monkeypatch.setattr(score, "_user_session_rows", lambda user: [first, other])


def test_the_plan_lists_what_would_change_and_writes_nothing(database, monkeypatch):
    two_days(monkeypatch)
    rows = auto.plan_cards("alice", "2026-11-01", "2026-11-30", load_frame=NO_CANDLES)
    assert [(r["date"], r["symbol"], r["add"], r["remove"]) for r in rows] == [(DAY, "NIFTY", [auto.BAD_SWING], []), ("2026-11-17", "NIFTY", [], [])]
    assert card()["day"] == []


def test_the_plan_leaves_the_traders_choices_alone_and_proposes_dropping_stale_automatic_links(database, monkeypatch):
    two_days(monkeypatch)
    themes.change_day("alice", DAY, "sim", "NIFTY", remove=[auto.BAD_SWING])           # the trader removed it: suppressed
    themes.write_auto("alice", "2026-11-17", "sim", "NIFTY", [auto.LOW_WIN])            # an old automatic link the trades no longer show
    rows = auto.plan_cards("alice", "2026-11-01", "2026-11-30", load_frame=NO_CANDLES)
    assert [(r["date"], r["add"], r["remove"], r["kept"]) for r in rows] == [(DAY, [], [], [auto.BAD_SWING]), ("2026-11-17", [], [auto.LOW_WIN], [])]


def test_the_backfill_script_lists_then_writes_after_a_backup(database, monkeypatch, tmp_path, capsys):
    from unittest.mock import patch
    from tests.test_ddb_maintenance import load_script
    two_days(monkeypatch)
    themes.ensure_links_table()
    original = auto.plan_cards
    monkeypatch.setattr(auto, "plan_cards", lambda *a, **k: original(*a, load_frame=NO_CANDLES, **k))
    script = load_script("backfill-review-themes.py")
    argv = ["backfill-review-themes.py", "--user-id", "alice", "--from", "2026-11-01", "--to", "2026-11-30", "--backup-dir", str(tmp_path)]
    with patch("sys.argv", argv):
        assert script.main() == 0
    assert "1 would change" in capsys.readouterr().out and card()["day"] == []
    with patch("sys.argv", argv + ["--apply"]):
        assert script.main() == 1                                                           # needs --backend-stopped
    with patch("sys.argv", argv + ["--apply", "--backend-stopped"]), patch("builtins.input", return_value="backfill 1"):
        assert script.main() == 0
    assert card()["auto"] == [auto.BAD_SWING] and list(tmp_path.glob("*backfill-review-themes.json")) == []  # no existing links: nothing to back up
    with patch("sys.argv", argv):
        script.main()
    assert "Nothing to do" in capsys.readouterr().out
