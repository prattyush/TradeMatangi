"""Renaming or merging a category / strategy name for one user: the planner (pure) and the script on a mock database."""
import json
from decimal import Decimal
from unittest.mock import patch

import boto3
import pytest
from moto import mock_aws

from app.services import ddb_maintenance as maintenance
from app.services import pattern_rename as pr
from tests.test_ddb_maintenance import load_script

USER = "u1"
OTHER = "u2"


def label(session, index, ec, es, ac=None, as_=None, user=USER):
    return {"session_id": session, "round_trip_index": index, "user_id": user, "date": "2026-11-16",
            "expected_category": ec, "expected_strategy": es, "actual_category": ac if ac is not None else ec,
            "actual_strategy": as_ if as_ is not None else es, "entry_tag": "AS_PER_PATTERN", "round_trip_pnl": Decimal("5")}


class FakeSource:
    user_id = USER

    def __init__(self, **tables):
        self.tables = tables

    def __getattr__(self, name):
        if name in ("labels", "order_labels", "names", "charts", "setups", "tags", "sessions"):
            return lambda: self.tables.get(name, [])
        raise AttributeError(name)


def test_validation():
    ok = pr.Rename("strategy", "Opening Breakout Strategy", " Breakout ").validate()
    assert ok.new == "Breakout"
    for bad in (pr.Rename("strategy", "A", ""), pr.Rename("strategy", "A", "A"), pr.Rename("strategy", "A", "x" * 61),
                pr.Rename("strategy", "A", "B::C"), pr.Rename("strategy", "A", "B#C"), pr.Rename("color", "A", "B"),
                pr.Rename("category", "A", "B", category="C")):
        with pytest.raises(ValueError):
            bad.validate()


def test_a_strategy_rename_can_be_limited_to_one_category():
    rn = pr.Rename("strategy", "Breakout", "Break", "Opening").validate()
    assert rn.swap("Opening", "Breakout") == ("Opening", "Break")
    assert rn.swap("Trading Range", "Breakout") == ("Trading Range", "Breakout")
    assert pr.Rename("strategy", "Breakout", "Break").validate().swap("Trading Range", "Breakout") == ("Trading Range", "Break")
    assert pr.Rename("category", "Opening Category", "Opening").validate().swap("Opening Category", "Breakout") == ("Opening", "Breakout")


def test_a_label_changes_on_the_expected_and_the_actual_side_only_when_it_matches():
    rn = pr.Rename("strategy", "Opening Breakout Strategy", "Breakout").validate()
    row = label("s1", 0, "Opening", "Opening Breakout Strategy", as_="Reversal")
    new = pr.rename_label(row, rn)
    assert (new["expected_strategy"], new["actual_strategy"]) == ("Breakout", "Reversal")
    assert pr.rename_label(label("s1", 1, "Opening", "Reversal"), rn) is None


def test_the_real_session_copy_in_orders_is_renamed_too():
    rn = pr.Rename("category", "Opening Category", "Opening").validate()
    row = {"session_id": "p", "order_id": "label:0", "mapped_label": label("s1", 0, "Opening Category", "Breakout")}
    new = pr.rename_order_label(row, rn)
    assert new["mapped_label"]["expected_category"] == "Opening" and new["mapped_label"]["actual_category"] == "Opening"
    as_text = {**row, "mapped_label": json.dumps({"expected_category": "Opening Category", "expected_strategy": "Breakout"})}
    assert json.loads(pr.rename_order_label(as_text, rn)["mapped_label"])["expected_category"] == "Opening"


def test_a_chart_renames_annotations_top_patterns_and_risk_reward_keys():
    rn = pr.Rename("strategy", "Opening Breakout Strategy", "Breakout").validate()
    chart = {"chart_id": "c1", "user_id": USER,
             "annotations": json.dumps([{"strategy_name": "Opening Breakout Strategy", "category": "Opening", "text": "Opening — Opening Breakout Strategy (entry)"},
                                        {"strategy_name": "Reversal", "category": "Opening", "text": "x"}]),
             "top_patterns": json.dumps({"top_1": {"strategy_name": "Opening Breakout Strategy", "category": "Opening"}}),
             "risk_reward_ratios": json.dumps({"Opening::Opening Breakout Strategy": 2.5, "Opening::Reversal": 1.0})}
    notes = []
    new = pr.rename_chart(chart, rn, notes)
    annotations = json.loads(new["annotations"])
    assert annotations[0]["strategy_name"] == "Breakout" and annotations[0]["text"] == "Opening — Breakout (entry)"
    assert annotations[1]["strategy_name"] == "Reversal"
    assert json.loads(new["top_patterns"])["top_1"]["strategy_name"] == "Breakout"
    assert json.loads(new["risk_reward_ratios"]) == {"Opening::Breakout": 2.5, "Opening::Reversal": 1.0}
    assert notes == [] and pr.rename_chart(new, rn, notes) is None, "idempotent"


def test_a_merge_keeps_the_targets_risk_reward():
    rn = pr.Rename("strategy", "Old", "New").validate()
    chart = {"chart_id": "c", "risk_reward_ratios": json.dumps({"A::Old": 1.0, "A::New": 3.0})}
    notes = []
    assert json.loads(pr.rename_chart(chart, rn, notes)["risk_reward_ratios"]) == {"A::New": 3.0}
    assert len(notes) == 1


def test_setups_and_tags_are_rekeyed_and_a_merge_drops_a_clashing_day():
    rn = pr.Rename("strategy", "Old", "New").validate()
    setups = [{"user_id": USER, "setup_key": "Opening::Old#2026-11-16#NIFTY#buy", "category": "Opening", "strategy": "Old", "date": "2026-11-16", "symbol": "NIFTY", "side": "buy"},
              {"user_id": USER, "setup_key": "Opening::Old#2026-11-17#NIFTY#buy", "category": "Opening", "strategy": "Old", "date": "2026-11-17", "symbol": "NIFTY", "side": "buy"},
              {"user_id": USER, "setup_key": "Opening::New#2026-11-17#NIFTY#buy", "category": "Opening", "strategy": "New", "date": "2026-11-17", "symbol": "NIFTY", "side": "buy"}]
    tags = [{"user_id": USER, "tag_key": "Opening::Old#t1", "tag_id": "t1", "category": "Opening", "strategy": "Old", "name": "Valid", "status": "active"},
            {"user_id": USER, "tag_key": "Opening::New#t2", "tag_id": "t2", "category": "Opening", "strategy": "New", "name": "valid", "status": "active"}]
    plan = pr.build_plan(FakeSource(setups=setups, tags=tags), rn)
    by = {(c["table"], (c["before"] or c["after"]).get("setup_key") or (c["before"] or c["after"]).get("tag_key")): c for c in plan.changes}
    assert by[("DeepDiveSetups", "Opening::New#2026-11-16#NIFTY#buy")]["before"] is None  # created
    assert by[("DeepDiveSetups", "Opening::Old#2026-11-16#NIFTY#buy")]["after"] is None  # old key deleted
    clash = by[("DeepDiveSetups", "Opening::Old#2026-11-17#NIFTY#buy")]
    assert clash["after"] is None and ("DeepDiveSetups", "Opening::New#2026-11-17#NIFTY#buy") not in by, "the target day is kept as it is"
    assert ("DeepDiveTags", "Opening::New#t1") in by
    assert any("same name" in n for n in plan.notes) and any("dropped" in n for n in plan.notes)


def test_the_name_list_swaps_the_name_unless_it_is_still_used():
    names = [{"user_id": USER, "name_key": "strategy#Breakout", "kind": "strategy", "name": "Breakout"}]
    labels = [label("s1", 0, "Opening", "Breakout"), label("s1", 1, "Trading Range", "Breakout")]
    scoped = pr.build_plan(FakeSource(labels=labels, names=names), pr.Rename("strategy", "Breakout", "Break", "Opening"))
    assert ("PatternNames", "created") in scoped.counts and ("PatternNames", "deleted") not in scoped.counts
    assert any("still used" in n for n in scoped.notes)
    everywhere = pr.build_plan(FakeSource(labels=labels, names=names), pr.Rename("strategy", "Breakout", "Break"))
    assert ("PatternNames", "created") in everywhere.counts and ("PatternNames", "deleted") in everywhere.counts


def test_nothing_to_change_gives_an_empty_plan():
    assert pr.build_plan(FakeSource(labels=[label("s1", 0, "Opening", "Reversal")]), pr.Rename("strategy", "Nope", "X")).changes == []


# ── The script, on a mock database ─────────────────────────────────────────

def make_tables(client):
    def create(name, keys, gsis=()):
        attrs = {k: t for k, t in keys}
        for _, hash_key, range_key in gsis:
            attrs[hash_key] = "S"
            if range_key:
                attrs[range_key] = "S"
        params = dict(TableName=name, BillingMode="PAY_PER_REQUEST",
                      KeySchema=[{"AttributeName": k, "KeyType": "HASH" if i == 0 else "RANGE"} for i, (k, _) in enumerate(keys)],
                      AttributeDefinitions=[{"AttributeName": k, "AttributeType": t} for k, t in attrs.items()])
        if gsis:
            params["GlobalSecondaryIndexes"] = [
                {"IndexName": n, "KeySchema": [{"AttributeName": h, "KeyType": "HASH"}] + ([{"AttributeName": r, "KeyType": "RANGE"}] if r else []),
                 "Projection": {"ProjectionType": "ALL"}} for n, h, r in gsis]
        client.create_table(**params)
    create("TradeLabels", [("session_id", "S"), ("round_trip_index", "N")], [("UserIdDateIndex", "user_id", "date")])
    create("Orders", [("session_id", "S"), ("order_id", "S")])
    create("PatternNames", [("user_id", "S"), ("name_key", "S")])
    create("PatternAnnotations", [("chart_id", "S")], [("UserIdIndex", "user_id", None)])
    create("DeepDiveSetups", [("user_id", "S"), ("setup_key", "S")])
    create("DeepDiveTags", [("user_id", "S"), ("tag_key", "S")])
    create("Sessions", [("session_id", "S")], [("UserIdIndex", "user_id", None)])


@pytest.fixture
def aws():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1", aws_access_key_id="t", aws_secret_access_key="t")
        db = boto3.resource("dynamodb", region_name="us-east-1", aws_access_key_id="t", aws_secret_access_key="t")
        make_tables(client)
        with patch("app.services.db.get_dynamodb_client", return_value=client), patch("app.services.db.get_dynamodb_resource", return_value=db):
            yield client, db


def seed(db):
    db.Table("TradeLabels").put_item(Item=label("s1", 0, "Opening Category", "Opening Breakout Strategy"))
    db.Table("TradeLabels").put_item(Item=label("s1", 1, "Trading Range", "Reversal"))
    db.Table("TradeLabels").put_item(Item=label("x1", 0, "Opening Category", "Opening Breakout Strategy", user=OTHER))
    db.Table("Orders").put_item(Item={"session_id": "p1", "order_id": "label:0", "mapped_label": label("r1", 0, "Opening Category", "Opening Breakout Strategy")})
    db.Table("Orders").put_item(Item={"session_id": "p1", "order_id": "o1", "side": "BUY"})
    db.Table("PatternNames").put_item(Item={"user_id": USER, "name_key": "category#Opening Category", "kind": "category", "name": "Opening Category"})
    db.Table("PatternNames").put_item(Item={"user_id": USER, "name_key": "strategy#Opening Breakout Strategy", "kind": "strategy", "name": "Opening Breakout Strategy"})
    db.Table("PatternAnnotations").put_item(Item={"chart_id": "c1", "user_id": USER, "annotations": json.dumps([{"strategy_name": "Opening Breakout Strategy", "category": "Opening Category"}]),
                                                  "risk_reward_ratios": json.dumps({"Opening Category::Opening Breakout Strategy": 2})})
    db.Table("DeepDiveSetups").put_item(Item={"user_id": USER, "setup_key": "Opening Category::Opening Breakout Strategy#2026-11-16#NIFTY#buy", "category": "Opening Category",
                                              "strategy": "Opening Breakout Strategy", "date": "2026-11-16", "symbol": "NIFTY", "side": "buy"})
    db.Table("DeepDiveTags").put_item(Item={"user_id": USER, "tag_key": "Opening Category::Opening Breakout Strategy#t1", "tag_id": "t1", "category": "Opening Category",
                                            "strategy": "Opening Breakout Strategy", "name": "Valid", "status": "active"})
    db.Table("Sessions").put_item(Item={"session_id": "s1", "user_id": USER, "practice": json.dumps({"category": "Opening Category", "strategy": "Opening Breakout Strategy"})})


def run(script, tmp_path, *args):
    argv = ["rename-pattern-names.py", "--user-id", USER, "--backup-dir", str(tmp_path), *args]
    with patch("sys.argv", argv):
        script.main()


def dump(db):
    return {t: sorted(db.Table(t).scan()["Items"], key=lambda r: json.dumps(r, default=str)) for t in
            ("TradeLabels", "Orders", "PatternNames", "PatternAnnotations", "DeepDiveSetups", "DeepDiveTags", "Sessions")}


def test_a_dry_run_changes_nothing(aws, tmp_path, capsys):
    client, db = aws
    seed(db)
    before = dump(db)
    run(load_script("rename-pattern-names.py"), tmp_path, "--kind", "strategy", "--from", "Opening Breakout Strategy", "--to", "Breakout")
    assert dump(db) == before and "Dry run" in capsys.readouterr().out and not list(tmp_path.iterdir())


def test_apply_needs_the_backend_stopped(aws, tmp_path):
    seed(aws[1])
    with pytest.raises(SystemExit):
        run(load_script("rename-pattern-names.py"), tmp_path, "--kind", "strategy", "--from", "Opening Breakout Strategy", "--to", "Breakout", "--apply")


def test_a_rename_rewrites_every_table_for_the_user_only_and_a_restore_undoes_it(aws, tmp_path):
    client, db = aws
    seed(db)
    before = dump(db)
    script = load_script("rename-pattern-names.py")
    for kind, old, new in (("strategy", "Opening Breakout Strategy", "Breakout"), ("category", "Opening Category", "Opening")):
        run(script, tmp_path, "--kind", kind, "--from", old, "--to", new, "--apply", "--backend-stopped")
    after = dump(db)
    labels = {(r["session_id"], int(r["round_trip_index"])): r for r in after["TradeLabels"]}
    assert (labels[("s1", 0)]["expected_category"], labels[("s1", 0)]["actual_strategy"]) == ("Opening", "Breakout")
    assert labels[("s1", 1)]["expected_strategy"] == "Reversal"
    assert labels[("x1", 0)]["expected_strategy"] == "Opening Breakout Strategy", "another user's rows are not touched"
    assert after["Orders"][0] != before["Orders"][0] or after["Orders"][1] != before["Orders"][1]
    mapped = next(r["mapped_label"] for r in after["Orders"] if "mapped_label" in r)
    assert (mapped["expected_category"], mapped["expected_strategy"]) == ("Opening", "Breakout")
    assert {r["name_key"] for r in after["PatternNames"]} == {"category#Opening", "strategy#Breakout"}
    assert [r["setup_key"] for r in after["DeepDiveSetups"]] == ["Opening::Breakout#2026-11-16#NIFTY#buy"]
    assert [r["tag_key"] for r in after["DeepDiveTags"]] == ["Opening::Breakout#t1"]
    assert json.loads(after["PatternAnnotations"][0]["risk_reward_ratios"]) == {"Opening::Breakout": 2}
    assert json.loads(after["Sessions"][0]["practice"]) == {"category": "Opening", "strategy": "Breakout"}
    # a second run finds nothing
    run(script, tmp_path, "--kind", "strategy", "--from", "Opening Breakout Strategy", "--to", "Breakout", "--apply", "--backend-stopped")
    assert dump(db) == after
    # restoring both backups (newest first) brings the original rows back, including the re-keyed ones
    for path in sorted(tmp_path.iterdir(), reverse=True):
        maintenance.restore(client, maintenance.load_backup(path))
    assert dump(db) == before


# ── A category + strategy pair renamed together ─────────────────────────────

def pair(**over):
    values = dict(old_category="TR", old_strategy="TR TR BREAKOUT", new_category="TR", new_strategy="TR Breakout")
    return pr.Rename("pair", **{**values, **over})


def test_pair_validation():
    ok = pair(new_strategy=" TR Breakout ").validate()
    assert (ok.new_category, ok.new_strategy) == ("TR", "TR Breakout")
    for bad in (pair(old_category=""), pair(old_strategy=" "), pair(new_category=""), pair(new_strategy=""),
                pair(new_strategy="TR TR BREAKOUT"),  # the same pair
                pair(new_strategy="A::B"), pair(new_category="A#B"), pair(new_strategy="x" * 61),
                pr.Rename("pair", old="A", new="B", old_category="TR", old_strategy="S", new_category="TR", new_strategy="T"),
                pr.Rename("strategy", "A", "B", old_category="TR")):
        with pytest.raises(ValueError):
            bad.validate()


def test_a_pair_matches_only_when_the_category_and_the_strategy_both_match():
    rn = pair().validate()
    assert rn.swap("TR", "TR TR BREAKOUT") == ("TR", "TR Breakout")
    assert rn.swap("TR", "Reversal") == ("TR", "Reversal")
    assert rn.swap("Opening", "TR TR BREAKOUT") == ("Opening", "TR TR BREAKOUT")
    moved = pair(new_category="Range").validate()
    assert moved.swap("TR", "TR TR BREAKOUT") == ("Range", "TR Breakout")


def test_a_pair_changes_each_side_of_a_label_on_its_own():
    rn = pair().validate()
    both = pr.rename_label(label("s1", 0, "TR", "TR TR BREAKOUT"), rn)
    assert (both["expected_category"], both["expected_strategy"], both["actual_strategy"]) == ("TR", "TR Breakout", "TR Breakout")
    expected_only = pr.rename_label(label("s1", 1, "TR", "TR TR BREAKOUT", "TR", "Reversal"), rn)
    assert (expected_only["expected_strategy"], expected_only["actual_strategy"]) == ("TR Breakout", "Reversal")
    assert pr.rename_label(label("s1", 2, "Opening", "TR TR BREAKOUT"), rn) is None, "another category is left alone"
    assert pr.rename_label(label("s1", 3, "TR", "Reversal"), rn) is None


def test_a_pair_rewrites_annotations_risk_reward_and_the_deep_dive_keys():
    rn = pair().validate()
    chart = {"chart_id": "c1", "user_id": USER,
             "annotations": json.dumps([{"strategy_name": "TR TR BREAKOUT", "category": "TR", "text": "TR — TR TR BREAKOUT (entry)"},
                                        {"strategy_name": "TR TR BREAKOUT", "category": "Opening", "text": "x"}]),
             "risk_reward_ratios": json.dumps({"TR::TR TR BREAKOUT": 2.0, "TR::TR Breakout": 3.0, "Opening::TR TR BREAKOUT": 1.0})}
    notes = []
    new = pr.rename_chart(chart, rn, notes)
    annotations = json.loads(new["annotations"])
    assert annotations[0]["strategy_name"] == "TR Breakout" and annotations[0]["text"] == "TR — TR Breakout (entry)"
    assert annotations[1]["strategy_name"] == "TR TR BREAKOUT", "the pair did not match: category differs"
    assert json.loads(new["risk_reward_ratios"]) == {"TR::TR Breakout": 3.0, "Opening::TR TR BREAKOUT": 1.0}, "a merge keeps the target's ratio"
    assert len(notes) == 1
    setup = {"user_id": USER, "setup_key": "TR::TR TR BREAKOUT#2026-11-16#NIFTY#buy", "category": "TR", "strategy": "TR TR BREAKOUT"}
    assert pr.rename_setup(setup, rn)["setup_key"] == "TR::TR Breakout#2026-11-16#NIFTY#buy"
    tag = {"user_id": USER, "tag_key": "TR::TR TR BREAKOUT#t1", "category": "TR", "strategy": "TR TR BREAKOUT"}
    assert pr.rename_tag(tag, rn)["tag_key"] == "TR::TR Breakout#t1"
    practice = {"session_id": "s1", "practice": json.dumps({"category": "TR", "strategy": "TR TR BREAKOUT"})}
    assert json.loads(pr.rename_practice(practice, rn)["practice"]) == {"category": "TR", "strategy": "TR Breakout"}


def test_a_pair_updates_the_name_list_for_the_names_that_changed_only():
    names = [{"user_id": USER, "name_key": "category#TR", "kind": "category", "name": "TR"},
             {"user_id": USER, "name_key": "strategy#TR TR BREAKOUT", "kind": "strategy", "name": "TR TR BREAKOUT"},
             {"user_id": USER, "name_key": "strategy#TR Breakout", "kind": "strategy", "name": "TR Breakout"}]
    labels = [label("s1", 0, "TR", "TR TR BREAKOUT"), label("s1", 1, "TR", "TR Breakout")]
    plan = pr.build_plan(FakeSource(labels=labels, names=names), pair())
    assert plan.counts[("TradeLabels", "updated")] == 1
    assert plan.counts[("PatternNames", "deleted")] == 1 and ("PatternNames", "created") not in plan.counts, "the new names already exist"
    deleted = next(c for c in plan.changes if c["table"] == "PatternNames")
    assert deleted["before"]["name_key"] == "strategy#TR TR BREAKOUT", "the unchanged category is not touched"
    # the old strategy is still used under another category, so it stays in the list
    kept = pr.build_plan(FakeSource(labels=labels + [label("s1", 2, "Opening", "TR TR BREAKOUT")], names=names), pair())
    assert ("PatternNames", "deleted") not in kept.counts and any("still used" in n for n in kept.notes)
    assert "Pair 'TR' / 'TR TR BREAKOUT' -> 'TR' / 'TR Breakout'" == pair().validate().describe()


def test_a_pair_run_on_the_database_rewrites_the_user_only_and_a_restore_undoes_it(aws, tmp_path):
    client, db = aws
    bad = dict(cat="TR", strat="TR TR BREAKOUT")
    db.Table("TradeLabels").put_item(Item=label("s1", 0, "TR", "TR TR BREAKOUT"))
    db.Table("TradeLabels").put_item(Item=label("s1", 1, "TR", "Reversal"))
    db.Table("TradeLabels").put_item(Item=label("x1", 0, "TR", "TR TR BREAKOUT", user=OTHER))
    db.Table("Orders").put_item(Item={"session_id": "p1", "order_id": "label:0", "mapped_label": label("r1", 0, "TR", "TR TR BREAKOUT"), "extra": "kept"})
    db.Table("PatternNames").put_item(Item={"user_id": USER, "name_key": "strategy#TR TR BREAKOUT", "kind": "strategy", "name": "TR TR BREAKOUT"})
    db.Table("PatternNames").put_item(Item={"user_id": USER, "name_key": "strategy#TR Breakout", "kind": "strategy", "name": "TR Breakout"})
    before = dump(db)
    script = load_script("rename-pattern-names.py")
    args = ("--kind", "pair", "--from-category", bad["cat"], "--from-strategy", bad["strat"], "--to-category", "TR", "--to-strategy", "TR Breakout")
    run(script, tmp_path, *args)
    assert dump(db) == before, "a dry run changes nothing"
    run(script, tmp_path, *args, "--apply", "--backend-stopped")
    after = dump(db)
    labels = {(r["session_id"], int(r["round_trip_index"])): r for r in after["TradeLabels"]}
    assert (labels[("s1", 0)]["expected_strategy"], labels[("s1", 0)]["actual_strategy"]) == ("TR Breakout", "TR Breakout")
    assert labels[("s1", 1)]["expected_strategy"] == "Reversal"
    assert labels[("x1", 0)]["expected_strategy"] == "TR TR BREAKOUT", "another user's rows are not touched"
    order = next(r for r in after["Orders"] if "mapped_label" in r)
    assert order["mapped_label"]["expected_strategy"] == "TR Breakout" and order["extra"] == "kept", "the whole Orders row is written back"
    assert [r["name_key"] for r in after["PatternNames"]] == ["strategy#TR Breakout"]
    run(script, tmp_path, *args, "--apply", "--backend-stopped")
    assert dump(db) == after, "a second run finds nothing"
    for path in sorted(tmp_path.iterdir(), reverse=True):
        maintenance.restore(client, maintenance.load_backup(path))
    assert dump(db) == before


def test_the_pair_options_are_checked_before_anything_is_read(aws, tmp_path):
    script = load_script("rename-pattern-names.py")
    for args in (("--kind", "pair", "--from", "A", "--to", "B"),
                 ("--kind", "pair", "--from-category", "TR", "--from-strategy", "S"),
                 ("--kind", "strategy", "--from", "A"),
                 ("--kind", "strategy", "--from", "A", "--to", "B", "--from-category", "TR")):
        with pytest.raises((SystemExit, ValueError)):
            run(script, tmp_path, *args)
    with pytest.raises(SystemExit):
        run(script, tmp_path, "--kind", "strategy", "--from", "A", "--to", "B", "--orders-page-size", "0")


# ── The Orders read: small pages, retried, complete ─────────────────────────

def seed_label_rows(db, count):
    for i in range(count):
        db.Table("Orders").put_item(Item={"session_id": f"p{i % 7}", "order_id": f"label:{i}", "mapped_label": label(f"r{i}", i, "TR", "TR TR BREAKOUT"), "extra": i})
        db.Table("Orders").put_item(Item={"session_id": f"p{i % 7}", "order_id": f"o{i}", "side": "BUY"})
        db.Table("Orders").put_item(Item={"session_id": f"q{i % 5}", "order_id": f"label:{i}", "mapped_label": label(f"z{i}", i, "TR", "TR TR BREAKOUT", user=OTHER)})


def test_the_orders_read_uses_the_page_size_and_returns_every_label_row_in_full(aws):
    client, db = aws
    seed_label_rows(db, 12)
    script = load_script("rename-pattern-names.py")
    source = script.AwsSource(USER, orders_page=5, orders_pause=0)
    limits = []
    original = source._orders_page
    def spy(table, params):
        limits.append(params["Limit"])
        return original(table, params)
    source._orders_page = spy
    rows = list(source.order_labels())
    assert sorted(r["extra"] for r in rows) == list(range(12)), "the user's label rows only, each read in full"
    assert set(limits) == {5} and len(limits) >= 36 // 5


def test_a_failed_orders_page_is_retried_and_a_persistent_failure_is_raised(aws):
    from botocore.exceptions import ClientError
    client, db = aws
    script = load_script("rename-pattern-names.py")
    source = script.AwsSource(USER, orders_page=5, orders_pause=0)
    error = ClientError({"Error": {"Code": "InternalServerError", "Message": "restarting"}}, "Scan")

    class Flaky:
        def __init__(self, failures):
            self.failures, self.calls = failures, 0

        def scan(self, **params):
            self.calls += 1
            if self.calls <= self.failures:
                raise error
            return {"Items": [{"session_id": "p", "order_id": "label:0"}]}

    with patch.object(script.time, "sleep"):
        table = Flaky(2)
        assert source._orders_page(table, {})["Items"] and table.calls == 3
        with pytest.raises(ClientError):
            source._orders_page(Flaky(3), {})
