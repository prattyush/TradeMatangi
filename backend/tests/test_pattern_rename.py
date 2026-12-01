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
