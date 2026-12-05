"""Stats show a trade's category and strategy together ("Opening Breakout") and group on the pair."""
import pytest

from app.services import day_score_service, day_summary_service as summary
from app.services import performance_service as performance
from app.services.pattern_names import label_pattern, pattern_display_name
from tests.test_day_score import cycles_of, trade
from tests.test_phase20_performance import SESSION, build_cycles, fill, report


def test_the_display_name_joins_category_and_strategy():
    assert pattern_display_name("Opening", "Breakout") == "Opening Breakout"
    assert pattern_display_name("Opening Trading Range", "Breakout") == "Opening Trading Range Breakout"
    assert pattern_display_name("  Trading Range ", " Breakout ") == "Trading Range Breakout"
    assert pattern_display_name("", "Breakout") == "Breakout" and pattern_display_name(None, "Breakout") == "Breakout"
    assert pattern_display_name("Opening", "") == "" and pattern_display_name("Opening", None) == ""
    assert label_pattern({"expected_category": "Opening", "expected_strategy": "Breakout", "actual_strategy": "Reversal"}, "actual") == "Reversal"
    assert label_pattern(None, "expected") == ""


def labelled_cycles():
    """Two trades, each a closed cycle: the same strategy under two categories."""
    cs = []
    for n, (category, pnl) in enumerate((("Opening", 110), ("Trading Range", 90)), start=1):
        part = build_cycles({**SESSION, "session_id": f"s{n}"}, [fill(n * 10 + 1, "BUY", 10, 100, time=1000 * n), fill(n * 10 + 2, "SELL", 10, pnl, time=1000 * n + 60)])
        part[0]["label"] = {"expected_category": category, "expected_strategy": "Breakout", "actual_category": category, "actual_strategy": "Breakout"}
        cs += part
    return cs


def test_the_same_strategy_under_two_categories_is_two_rows():
    comparisons = report(labelled_cycles())["comparisons"]
    assert sorted(row["key"] for row in comparisons["expected_pattern"]) == ["Opening Breakout", "Trading Range Breakout"]
    assert sorted(row["key"] for row in comparisons["actual_pattern"]) == ["Opening Breakout", "Trading Range Breakout"]
    # the strategy-only table stays for older clients
    assert [row["key"] for row in comparisons["expected_strategy"]] == ["Breakout"]


def test_an_unlabelled_trade_stays_unlabeled():
    cs = build_cycles(SESSION, [fill(1, "BUY", 10, 100), fill(2, "SELL", 10, 110)])
    assert [row["key"] for row in report(cs)["comparisons"]["expected_pattern"]] == ["Unlabeled"]


def test_the_filter_and_the_comparison_read_the_same_pattern_value():
    label = {"expected_category": "Opening", "expected_strategy": "Breakout", "actual_category": "", "actual_strategy": "Reversal"}
    assert performance._label_value(label, "expected_pattern") == "Opening Breakout"
    assert performance._label_value(label, "actual_pattern") == "Reversal"
    assert performance._label_value(label, "expected_strategy") == "Breakout"
    assert performance._label_value(None, "expected_pattern") == ""


def test_a_day_card_separates_the_same_strategy_by_category_and_compares_pairs():
    d1 = cycles_of(*trade(1, 0, +5), *trade(2, 300, +3), *trade(3, 600, +2))
    labels = [("Opening", "Breakout", "Opening", "Breakout"), ("Trading Range", "Breakout", "Trading Range", "Breakout"), ("Opening", "Breakout", "Trading Range", "Breakout")]
    for cycle, (ec, es, ac, as_) in zip(sorted(d1, key=lambda c: c["entry_time"]), labels):
        cycle["label"] = {"expected_category": ec, "expected_strategy": es, "actual_category": ac, "actual_strategy": as_}
    card = summary.build_days(d1)["days"][0]
    assert sorted(row["strategy"] for row in card["strategies"]) == ["Opening Breakout", "Trading Range Breakout"]
    # the third trade planned Opening Breakout and did Trading Range Breakout: the plan was not followed
    assert card["labels"]["plan_followed"] == 2 and card["labels"]["plan_not_followed"] == 1


def test_a_repeat_entry_needs_the_same_category_and_strategy():
    same = cycles_of(*trade(1, 0, -5), *trade(2, 120, -5))
    other = cycles_of(*trade(1, 0, -5), *trade(2, 120, -5))
    for cycles, second in ((same, "Opening"), (other, "Trading Range")):
        ordered = sorted(cycles, key=lambda c: c["entry_time"])
        ordered[0]["label"] = {"expected_category": "Opening", "expected_strategy": "Breakout"}
        ordered[1]["label"] = {"expected_category": second, "expected_strategy": "Breakout"}
    assert len(day_score_service.repeat_entry_events(same)) == 1
    assert day_score_service.repeat_entry_events(other) == [], "a different category is a different setup"


def test_stats_read_every_page_of_labels(monkeypatch):
    from app.services import trade_label_service as labels

    def item(i, pnl):
        return {"session_id": f"s{i}", "round_trip_index": 0, "user_id": "u", "date": "2026-11-16", "expected_category": "Opening", "expected_strategy": "Breakout",
                "round_trip_pnl": pnl, "round_trip_pnl_pct": pnl}

    pages = [{"Items": [item(1, 5)], "LastEvaluatedKey": {"k": 1}}, {"Items": [item(2, -3)]}]
    calls = []

    class Table:
        def query(self, **kwargs):
            calls.append(kwargs.get("ExclusiveStartKey"))
            return pages[len(calls) - 1]

    monkeypatch.setattr(labels, "_table", lambda: Table())
    stats = labels.get_stats("u")
    assert calls == [None, {"k": 1}]
    assert stats["per_pattern"][0]["count"] == 2


def guess_cycles(*pairs):
    """One closed cycle per (expected, actual, pnl); a pair is (category, strategy) or None for a side with no label."""
    cs = []
    for n, (expected, actual, pnl) in enumerate(pairs, start=1):
        part = build_cycles({**SESSION, "session_id": f"g{n}"}, [fill(n * 10 + 1, "BUY", 10, 100, time=1000 * n), fill(n * 10 + 2, "SELL", 10, 100 + pnl / 10, time=1000 * n + 60)])
        label = {}
        for side, pair in (("expected", expected), ("actual", actual)):
            label[f"{side}_category"], label[f"{side}_strategy"] = pair or ("", "")
        part[0]["label"] = label
        cs += part
    return cs


def test_a_guess_is_right_only_when_category_and_strategy_both_agree():
    from app.services.pattern_names import guess_outcome
    ob, tb, rev = ("Opening", "Breakout"), ("Trading Range", "Breakout"), ("Opening", "Reversal")
    label = lambda e, a: {"expected_category": e[0], "expected_strategy": e[1], "actual_category": a[0], "actual_strategy": a[1]}
    assert guess_outcome(label(ob, ob)) == "right"
    assert guess_outcome(label(ob, tb)) == "wrong"      # same strategy, other category
    assert guess_outcome(label(ob, rev)) == "wrong"
    assert guess_outcome(label(ob, ("", ""))) == "" and guess_outcome(None) == ""
    assert performance._label_value(label(ob, ob), "pattern_match") == "Right guess"
    assert performance._label_value(label(ob, tb), "pattern_match") == "Wrong guess"
    assert performance._label_value(label(ob, ("", "")), "pattern_match") == ""


def test_guess_accuracy_lists_the_worst_guessed_setup_first_with_the_net_of_each_group():
    ob, tb, rev = ("Opening", "Breakout"), ("Trading Range", "Breakout"), ("Opening", "Reversal")
    cs = guess_cycles((ob, ob, 100), (ob, ob, 50), (ob, tb, -80), (rev, ob, -40), (rev, rev, 30), (tb, None, 20))
    rows = {r["key"]: r for r in report(cs)["guessing"]["by_expected"]}
    assert list(rows) == ["Opening Reversal", "Opening Breakout"]
    ob_row = rows["Opening Breakout"]
    assert (ob_row["compared"], ob_row["right"], ob_row["wrong"]) == (3, 2, 1)
    assert round(ob_row["right_pct"], 1) == 66.7
    assert ob_row["right_net"] > 0 > ob_row["wrong_net"]
    assert ob_row["net_pnl"] == pytest.approx(ob_row["right_net"] + ob_row["wrong_net"])
    assert ob_row["exploratory"] is True
    assert "Trading Range Breakout" not in rows          # its actual side was not labelled: not compared
    by_actual = {r["key"]: r for r in report(cs)["guessing"]["by_actual"]}
    assert (by_actual["Opening Breakout"]["right"], by_actual["Opening Breakout"]["wrong"]) == (2, 1)


def test_guess_breakdown_lists_what_each_setup_really_was_costliest_confusion_first():
    ob, tb, rev = ("Opening", "Breakout"), ("Trading Range", "Breakout"), ("Opening", "Reversal")
    cs = guess_cycles((ob, ob, 100), (ob, ob, 50), (ob, rev, -300), (ob, rev, -200), (ob, tb, -80), (rev, ob, -40))
    expected = {r["key"]: r for r in report(cs)["guessing"]["by_expected"]}
    row = expected["Opening Breakout"]
    groups = row["breakdown"]
    assert [g["key"] for g in groups] == ["Opening Reversal", "Trading Range Breakout", "Opening Breakout"]   # costliest first, right last
    assert [g["right"] for g in groups] == [False, False, True]
    assert groups[0]["pair"] == "Opening Breakout → Opening Reversal"
    assert [g["count"] for g in groups] == [2, 1, 2]
    assert groups[0]["net_pnl"] == pytest.approx(-500, abs=1) and groups[0]["share_of_wrong"] == pytest.approx(200 / 3)
    assert groups[2]["share_of_wrong"] is None and groups[2]["win_pct"] == 100
    assert sum(g["net_pnl"] for g in groups) == pytest.approx(row["right_net"] + row["wrong_net"])
    assert sum(g["count"] for g in groups) == row["compared"]
    # By actual setup the groups are what was expected, and the pair keeps the expected side first.
    actual = {r["key"]: r for r in report(cs)["guessing"]["by_actual"]}
    reversal = actual["Opening Reversal"]["breakdown"]
    assert [(g["key"], g["pair"], g["right"]) for g in reversal] == [("Opening Breakout", "Opening Breakout → Opening Reversal", False)]
    ob_actual = actual["Opening Breakout"]["breakdown"]
    assert ob_actual[-1]["right"] is True and ob_actual[-1]["pair"] == "Opening Breakout → Opening Breakout"


def test_right_wrong_and_not_compared_cover_every_closed_trade():
    ob, tb = ("Opening", "Breakout"), ("Trading Range", "Breakout")
    cs = guess_cycles((ob, ob, 10), (ob, tb, -10), (tb, None, 5), (None, None, 5))
    rows = {r["key"]: r["count"] for r in report(cs)["comparisons"]["pattern_match"]}
    assert rows == {"Right guess": 1, "Wrong guess": 1, "Not compared": 2}
    assert report(guess_cycles())["guessing"] == {"by_expected": [], "by_actual": []}
