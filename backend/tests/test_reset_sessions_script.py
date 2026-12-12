"""Restart script (Phase 28, Sprint 5): delete a user's Replay / Stepwise / Paper sessions between two market dates.

Like the other destructive maintenance tests this runs only against Moto, never a local or live DynamoDB."""
from decimal import Decimal
from unittest.mock import patch

import boto3
import pytest
from moto import mock_aws

from app.services import ddb_maintenance as m
from tests.test_ddb_maintenance import create, load_script, put

USER = "user"


@pytest.fixture
def db():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1", aws_access_key_id="test", aws_secret_access_key="test")
        for name, keys in {
            "Sessions": [("session_id", "S")], "Trades": [("session_id", "S"), ("trade_id", "S")],
            "Orders": [("session_id", "S"), ("order_id", "S")], "Strategies": [("strategy_id", "S")],
            "TradeLabels": [("session_id", "S"), ("round_trip_index", "N")],
            "BehaviorMarks": [("session_id", "S"), ("mark_key", "S")],
            "VideoLinks": [("session_id", "S"), ("video_id", "S")],
            "WhatIfScenarios": [("session_id", "S"), ("scenario_id", "S")],
            "EventSnapshots": [("session_id", "S"), ("event_id", "S")],
            "AICommands": [("user_id", "S"), ("command_id", "S")],
            "AIDecisionLog": [("session_id", "S"), ("ts_command_id", "S")],
            "BrokerProtectionRecovery": [("id", "S")], "WalletLedgers": [("user_id", "S"), ("ledger_id", "S")],
            "DayScores": [("user_id", "S"), ("date", "S")], "DayNotes": [("user_id", "S"), ("date", "S")],
            "TradeReviewLinks": [("user_id", "S"), ("link_key", "S")],
        }.items():
            create(client, name, keys)
        yield client


def session(db, sid, date="2026-11-10", kind="sim", user=USER, **extra):
    row = put(db, "Sessions", session_id=sid, user_id=user, date=date, session_type=kind, symbol="NIFTY", created_at=Decimal(1_000), **extra)
    put(db, "Trades", session_id=sid, trade_id="t1", price=Decimal("1.5"), timestamp=1)
    put(db, "TradeLabels", session_id=sid, round_trip_index=Decimal(0))
    return row


def exists(db, table, field, value):
    return bool(m.query(db, table, field, value))


def run(db, tmp_path, *extra, answer="reset 1", stopped=True):
    script = load_script("reset-sessions.py")
    argv = ["reset-sessions.py", "--user-id", USER, "--backup-dir", str(tmp_path), *extra]
    if stopped:
        argv.append("--backend-stopped")
    with patch("sys.argv", argv), patch("app.services.db.get_dynamodb_client", return_value=db), \
         patch("builtins.input", return_value=answer), patch.object(script, "rebuild_sim_wallets") as rebuild:
        script.main()
    return rebuild


class TestListing:
    def test_filters_type_dates_user_and_kind(self, db):
        wanted = session(db, "a")
        session(db, "before", date="2026-11-09")
        session(db, "after", date="2026-11-11")
        session(db, "edge-start", date="2026-11-10")
        session(db, "step", kind="stepwise")
        session(db, "paper", kind="paper")
        session(db, "real", kind="real")
        session(db, "other", user="someone-else")
        session(db, "swing", trading_style="swing")
        session(db, "prep", record_type="real_preparation")
        session(db, "practice", practice={"category": "c", "strategy": "s"})
        ids = lambda **kw: {m.native(r)["session_id"] for r in m.list_sessions_between(db, USER, ("sim",), "2026-11-10", "2026-11-10", **kw)}
        assert ids() == {"a", "edge-start", "practice"}
        assert ids(skip_practice=True) == {"a", "edge-start"}
        assert wanted in m.list_sessions_between(db, USER, ("sim",), "2026-11-10", "2026-11-10")
        assert {m.native(r)["session_id"] for r in m.list_sessions_between(db, USER, ("sim", "stepwise", "paper"), "2026-11-09", "2026-11-11")} \
            >= {"a", "before", "after", "step", "paper"}

    def test_inclusive_range(self, db):
        for day in ("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12"):
            session(db, day, date=day)
        found = {m.native(r)["session_id"] for r in m.list_sessions_between(db, USER, ("sim",), "2026-11-10", "2026-11-11")}
        assert found == {"2026-11-10", "2026-11-11"}

    def test_real_is_refused(self, db):
        with pytest.raises(ValueError, match="Real is never touched"):
            m.list_sessions_between(db, USER, ("real",), "2026-11-01", "2026-11-30")


class TestScript:
    def test_listing_only_deletes_nothing_and_never_prompts(self, db, tmp_path, capsys):
        session(db, "a")
        script = load_script("reset-sessions.py")
        argv = ["reset-sessions.py", "--user-id", USER, "--type", "sim", "--from", "2026-11-01", "--to", "2026-11-30"]
        with patch("sys.argv", argv), patch("app.services.db.get_dynamodb_client", return_value=db), patch("builtins.input", side_effect=AssertionError("must not prompt")):
            script.main()
        out = capsys.readouterr().out
        assert "Read-only listing" in out and "2026-11-10 | sim | NIFTY | 1 | 1 | a" in out
        assert exists(db, "Sessions", "session_id", "a") and exists(db, "Trades", "session_id", "a")

    def test_delete_removes_sessions_and_their_records_and_keeps_the_rest(self, db, tmp_path):
        session(db, "a")
        session(db, "outside", date="2026-12-01")
        session(db, "paper-same-day", kind="paper")
        session(db, "real-same-day", kind="real")
        put(db, "DayNotes", user_id=USER, date="2026-11-10", note="mine")
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        assert not exists(db, "Sessions", "session_id", "a") and not exists(db, "Trades", "session_id", "a")
        assert not exists(db, "TradeLabels", "session_id", "a")
        for kept in ("outside", "paper-same-day", "real-same-day"):
            assert exists(db, "Sessions", "session_id", kept) and exists(db, "Trades", "session_id", kept)
        assert exists(db, "DayNotes", "user_id", USER)
        assert len(list(tmp_path.glob("*.json"))) == 1

    def test_other_users_are_untouched(self, db, tmp_path):
        session(db, "mine")
        session(db, "theirs", user="someone-else")
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-01", "--to", "2026-11-30")
        assert not exists(db, "Sessions", "session_id", "mine") and exists(db, "Sessions", "session_id", "theirs")

    def test_a_wrong_confirmation_deletes_nothing(self, db, tmp_path):
        session(db, "a")
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-01", "--to", "2026-11-30", answer="yes")
        assert exists(db, "Sessions", "session_id", "a") and not list(tmp_path.glob("*.json"))

    def test_without_backend_stopped_it_is_read_only(self, db, tmp_path):
        session(db, "a")
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-01", "--to", "2026-11-30", stopped=False)
        assert exists(db, "Sessions", "session_id", "a")

    def test_no_backup_flag_writes_no_file(self, db, tmp_path):
        session(db, "a")
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-01", "--to", "2026-11-30", "--no-backup")
        assert not exists(db, "Sessions", "session_id", "a") and not list(tmp_path.glob("*.json"))

    def test_real_and_bad_ranges_are_refused(self, db, tmp_path):
        script = load_script("reset-sessions.py")
        for argv in (["--type", "real", "--from", "2026-11-01", "--to", "2026-11-30"], ["--type", "sim", "--from", "2026-11-30", "--to", "2026-11-01"],
                     ["--type", "sim", "--from", "yesterday", "--to", "2026-11-01"], ["--from", "2026-11-01", "--to", "2026-11-30"]):
            with patch("app.services.db.get_dynamodb_client", return_value=db), pytest.raises(SystemExit) as stop:
                script.main(["--user-id", USER, *argv])
            assert stop.value.code == 2

    def test_restore_brings_everything_back(self, db, tmp_path):
        before = session(db, "a")
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-10", date="2026-11-10", initial_balance=Decimal(100000), current_balance=Decimal(90000))
        session(db, "p", kind="paper")
        run(db, tmp_path, "--type", "sim", "--type", "paper", "--from", "2026-11-10", "--to", "2026-11-10", answer="reset 2")
        assert not exists(db, "Sessions", "session_id", "a")
        restore = load_script("backup-ddb.py")
        path = next(tmp_path.glob("*.json"))
        with patch("sys.argv", ["backup-ddb.py", "restore", str(path), "--backend-stopped"]), patch("app.services.db.get_dynamodb_client", return_value=db), patch("builtins.input", return_value="restore"):
            restore.main()
        assert m.query(db, "Sessions", "session_id", "a") == [before] and exists(db, "Trades", "session_id", "p")
        ledger = m.native(db.get_item(TableName="WalletLedgers", Key={"user_id": {"S": USER}, "ledger_id": {"S": "paper:2026-11-10"}})["Item"])
        assert ledger["current_balance"] == 90000


class TestWalletAndScores:
    def ledger(self, db, ledger_id):
        item = db.get_item(TableName="WalletLedgers", Key={"user_id": {"S": USER}, "ledger_id": {"S": ledger_id}}).get("Item")
        return m.native(item) if item else None

    def test_paper_day_goes_back_to_its_opening_balance_and_loses_its_claims(self, db, tmp_path):
        session(db, "p", kind="paper")
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-10", date="2026-11-10", initial_balance=Decimal(100000), current_balance=Decimal(87500))
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-10:session:NIFTY", session_id="p")
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-10:op:fill:o1", delta=Decimal(5))
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-11", date="2026-11-11", initial_balance=Decimal(1), current_balance=Decimal(2))
        run(db, tmp_path, "--type", "paper", "--from", "2026-11-10", "--to", "2026-11-10")
        assert self.ledger(db, "paper:2026-11-10")["current_balance"] == 100000
        assert self.ledger(db, "paper:2026-11-10:session:NIFTY") is None and self.ledger(db, "paper:2026-11-10:op:fill:o1") is None
        assert self.ledger(db, "paper:2026-11-11")["current_balance"] == 2

    def test_sim_day_without_other_sessions_goes_back_to_its_opening_balance(self, db, tmp_path):
        session(db, "a")
        put(db, "WalletLedgers", user_id=USER, ledger_id="sim:2026-11-10", date="2026-11-10", initial_balance=Decimal(100000), current_balance=Decimal(120000))
        rebuild = run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        assert self.ledger(db, "sim:2026-11-10")["current_balance"] == 100000
        assert rebuild.call_args.args[1] == set()

    def test_stepwise_sessions_left_on_a_shared_sim_ledger_are_rebuilt_not_reset(self, db, tmp_path):
        session(db, "a")
        session(db, "step", kind="stepwise")
        put(db, "WalletLedgers", user_id=USER, ledger_id="sim:2026-11-10", date="2026-11-10", initial_balance=Decimal(100000), current_balance=Decimal(120000))
        rebuild = run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        assert self.ledger(db, "sim:2026-11-10")["current_balance"] == 120000
        assert rebuild.call_args.args == (USER, {("sim", "2026-11-10")})
        assert exists(db, "Sessions", "session_id", "step")

    def test_day_scores_of_the_deleted_type_go_and_the_others_stay(self, db, tmp_path):
        session(db, "a")
        session(db, "step", kind="stepwise")
        for key in ("2026-11-10#sim", "2026-11-10#sim#NIFTY", "2026-11-10#stepwise", "2026-11-11#sim"):
            put(db, "DayScores", user_id=USER, date=key, score=Decimal(80))
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        left = {m.native(r)["date"] for r in m.query(db, "DayScores", "user_id", USER)}
        assert left == {"2026-11-10#stepwise", "2026-11-11#sim"}

    def test_review_themes_of_the_deleted_sessions_go_and_the_traders_own_day_themes_stay(self, db, tmp_path):
        session(db, "a")
        session(db, "keep", date="2026-11-11")
        def link(theme, day, scope, source, mode="sim", **extra):
            put(db, "TradeReviewLinks", user_id=USER, link_key=f"{theme}#{day}#{mode}#NIFTY#{scope}", date=day, mode=mode, symbol="NIFTY",
                scope="D" if scope == "D" else "T", source=source, **extra)
        link("t1", "2026-11-10", "Ta#0", "manual", session_id="a", rt_index=Decimal(0))   # a trade of the deleted session
        link("t1", "2026-11-11", "Tkeep#0", "manual", session_id="keep", rt_index=Decimal(0))
        link("sys:crossed_ban", "2026-11-10", "D", "auto")                                # the card is left with no session
        link("sys:low_win_rate", "2026-11-10", "D", "suppressed")
        link("t2", "2026-11-10", "D", "manual")                                           # the trader's own day theme
        link("sys:crossed_ban", "2026-11-11", "D", "auto")                                # another day
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        left = {m.native(r)["link_key"] for r in m.query(db, "TradeReviewLinks", "user_id", USER)}
        assert left == {"t1#2026-11-11#sim#NIFTY#Tkeep#0", "t2#2026-11-10#sim#NIFTY#D", "sys:crossed_ban#2026-11-11#sim#NIFTY#D"}


def test_non_real_inventory_does_not_scan_the_wallet_ledgers(db):
    selected = session(db, "a")
    with patch.object(m, "scan_equal", wraps=m.scan_equal) as scan:
        m.session_inventory(db, selected)
    assert all(call.args[1] != "WalletLedgers" for call in scan.call_args_list)
