"""Replay / Stepwise wallet chain (Phase 28, Sprint 5b): each day opens at the previous day's close.

Moto only, like the other destructive maintenance tests."""
from decimal import Decimal
from unittest.mock import patch

import pytest

from app.services import ddb_maintenance as m
from tests.test_ddb_maintenance import load_script, put
from tests.test_reset_sessions_script import USER, db, run, session  # noqa: F401  (fixtures)


def ledger(db, day, initial, current, by_hand=False, user=USER):
    extra = {"reset_at": Decimal(1)} if by_hand else {}
    put(db, "WalletLedgers", user_id=user, ledger_id=f"sim:{day}", date=day,
        initial_balance=Decimal(str(initial)), current_balance=Decimal(str(current)), **extra)


def balances(db, user=USER):
    rows = {}
    for raw in m.query_prefix(db, "WalletLedgers", "user_id", user, "ledger_id", "sim:"):
        row = m.native(raw)
        rows[row["date"]] = (float(row["initial_balance"]), float(row["current_balance"]))
    return rows


def stale_account(db):
    """Mirrors a restart: 11-09 was set by hand to 12,000; later days still hold 24,908 from deleted sessions."""
    ledger(db, "2026-11-02", 12500, 12500)
    ledger(db, "2026-11-09", 12000, 12000, by_hand=True)
    ledger(db, "2026-11-13", 24908, 24908)
    ledger(db, "2026-11-16", 24908, 25908)  # one session left on this day: +1,000
    ledger(db, "2026-11-17", 25908, 25908)
    ledger(db, "2026-11-20", 15000, 15000, by_hand=True)  # set by hand: keeps its own start
    ledger(db, "2026-11-23", 99999, 99999)


class TestChain:
    def test_each_day_opens_at_the_previous_close_and_keeps_its_own_trades(self, db):
        stale_account(db)
        changes, rows = m.sim_chain_changes(db, USER, "2026-11-10")
        assert len(changes) == 4
        for change in changes:
            db.put_item(TableName="WalletLedgers", Item=change["after"])
        assert balances(db) == {
            "2026-11-02": (12500, 12500), "2026-11-09": (12000, 12000),
            "2026-11-13": (12000, 12000),
            "2026-11-16": (12000, 13000),   # its +1,000 stays
            "2026-11-17": (13000, 13000),
            "2026-11-20": (15000, 15000),   # set by hand
            "2026-11-23": (15000, 15000),   # carries from the hand-set day
        }
        assert [r[0] for r in rows] == sorted(r[0] for r in rows)

    def test_days_before_from_only_supply_the_carry(self, db):
        stale_account(db)
        changes, _ = m.sim_chain_changes(db, USER, "2026-11-13")
        assert {m.native(c["before"])["date"] for c in changes} == {"2026-11-13", "2026-11-16", "2026-11-17", "2026-11-23"}
        none, _ = m.sim_chain_changes(db, USER, "2026-11-02")  # the first day has no carry: it keeps its own start
        assert "2026-11-02" not in {m.native(c["before"])["date"] for c in none}

    def test_to_limits_the_last_day_that_changes(self, db):
        stale_account(db)
        changes, _ = m.sim_chain_changes(db, USER, "2026-11-10", "2026-11-16")
        assert {m.native(c["before"])["date"] for c in changes} == {"2026-11-13", "2026-11-16"}

    def test_a_consistent_chain_changes_nothing_and_other_users_are_ignored(self, db):
        ledger(db, "2026-11-02", 12500, 12500)
        ledger(db, "2026-11-03", 12500, 12700)
        ledger(db, "2026-11-04", 12700, 12700)
        ledger(db, "2026-11-03", 1, 5, user="someone-else")
        assert m.sim_chain_changes(db, USER, "2026-11-02")[0] == []

    def test_paper_and_sub_rows_are_not_part_of_the_sim_chain(self, db):
        ledger(db, "2026-11-02", 12500, 12500)
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-11-03", date="2026-11-03", initial_balance=Decimal(1), current_balance=Decimal(2))
        put(db, "WalletLedgers", user_id=USER, ledger_id="sim:2026-11-03:op:x", date="2026-11-03", current_balance=Decimal(9))
        ledger(db, "2026-11-04", 5, 5)
        changes, rows = m.sim_chain_changes(db, USER, "2026-11-03")
        assert [r[0] for r in rows] == ["2026-11-02", "2026-11-04"]
        assert len(changes) == 1

    def test_numbers_are_written_the_way_dynamodb_stores_them(self, db):
        stale_account(db)
        changes, _ = m.sim_chain_changes(db, USER, "2026-11-10")
        for change in changes:
            after = m.native(change["after"])
            assert change["after"]["initial_balance"]["N"] == format(after["initial_balance"].normalize(), "f")
            assert not change["after"]["initial_balance"]["N"].endswith(".00")


class TestRepairScript:
    def repair(self, db, tmp_path, *extra, answer="repair 4", stopped=True):
        script = load_script("repair-sim-wallets.py")
        argv = ["repair-sim-wallets.py", "--user-id", USER, "--backup-dir", str(tmp_path), *extra]
        if stopped:
            argv.append("--backend-stopped")
        with patch("sys.argv", argv), patch("app.services.db.get_dynamodb_client", return_value=db), patch("builtins.input", return_value=answer):
            return script.main()

    def test_listing_changes_nothing(self, db, tmp_path, capsys):
        stale_account(db)
        before = balances(db)
        self.repair(db, tmp_path, "--from", "2026-11-10", stopped=False)
        assert balances(db) == before and not list(tmp_path.iterdir())
        assert "4 of 7 day(s) would change" in capsys.readouterr().out

    def test_from_is_required(self, db, tmp_path):
        with pytest.raises(SystemExit):
            self.repair(db, tmp_path)

    def test_apply_needs_backend_stopped_and_the_typed_answer(self, db, tmp_path):
        stale_account(db)
        before = balances(db)
        assert self.repair(db, tmp_path, "--from", "2026-11-10", "--apply", stopped=False) == 1
        self.repair(db, tmp_path, "--from", "2026-11-10", "--apply", answer="yes")
        assert balances(db) == before and not list(tmp_path.iterdir())

    def test_apply_backs_up_repairs_and_restore_undoes_it(self, db, tmp_path):
        stale_account(db)
        before = balances(db)
        self.repair(db, tmp_path, "--from", "2026-11-10", "--apply")
        assert balances(db)["2026-11-13"] == (12000, 12000)
        backups = list(tmp_path.glob("*repair-sim-wallets.json"))
        assert len(backups) == 1
        m.restore(db, m.load_backup(backups[0]))
        assert balances(db) == before
        # and a second run on the repaired data has nothing left to do
        self.repair(db, tmp_path, "--from", "2026-11-10", "--apply")
        assert self.repair(db, tmp_path, "--from", "2026-11-10") == 0
        assert m.sim_chain_changes(db, USER, "2026-11-10")[0] == []


class TestRestartRepairsTheChain:
    def test_restart_re_chains_the_days_after_the_deleted_sessions(self, db, tmp_path):
        # 11-10 had a session that made 2,000; 11-13 was seeded from it and still holds that profit.
        session(db, "a", date="2026-11-10")
        ledger(db, "2026-11-09", 12000, 12000, by_hand=True)
        ledger(db, "2026-11-10", 12000, 14000)
        ledger(db, "2026-11-13", 14000, 14000)
        ledger(db, "2026-11-17", 14000, 14000)
        run(db, tmp_path, "--type", "sim", "--from", "2026-11-10", "--to", "2026-11-10")
        assert balances(db) == {"2026-11-09": (12000, 12000), "2026-11-10": (12000, 12000),
                                "2026-11-13": (12000, 12000), "2026-11-17": (12000, 12000)}
        assert len(list(tmp_path.glob("*reset-sessions-wallets.json"))) == 1

    def test_a_paper_only_restart_does_not_touch_the_sim_chain(self, db, tmp_path):
        session(db, "p", date="2026-11-10", kind="paper")
        ledger(db, "2026-11-09", 12000, 12000, by_hand=True)
        ledger(db, "2026-11-13", 14000, 14000)
        run(db, tmp_path, "--type", "paper", "--from", "2026-11-10", "--to", "2026-11-10")
        assert balances(db)["2026-11-13"] == (14000, 14000)
        assert not list(tmp_path.glob("*reset-sessions-wallets.json"))


class TestFreshWallets:
    """--fresh-wallets: delete the sessions from a date and remove the later Replay / Stepwise wallets, up to --to, so they are seeded again."""

    def account(self, db):
        session(db, "a", date="2026-06-09")
        session(db, "b", date="2026-06-20", kind="stepwise")
        session(db, "keep", date="2026-07-15")  # after --to: stays
        ledger(db, "2026-05-06", 150000, 150000)
        ledger(db, "2026-06-01", 10000, 10000, by_hand=True)
        ledger(db, "2026-06-09", 10000, 12000, by_hand=True)
        ledger(db, "2026-06-10", 150000, 150000)
        ledger(db, "2026-06-20", 12000, 13000)
        ledger(db, "2026-07-15", 13000, 14000)
        ledger(db, "2026-07-16", 14000, 14000)
        put(db, "WalletLedgers", user_id=USER, ledger_id="paper:2026-06-20", date="2026-06-20", initial_balance=Decimal(1), current_balance=Decimal(2))

    def test_wallets_after_to_are_left_alone(self, db, tmp_path):
        self.account(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-30", "--fresh-wallets", answer="reset 2")
        days = balances(db)
        # 07-15 (a session kept) and 07-16 (none) are after --to 06-30: neither removed nor re-chained
        assert set(days) == {"2026-05-06", "2026-06-01", "2026-07-15", "2026-07-16"}
        assert days["2026-06-01"] == (10000, 10000)  # the start day keeps its capital
        assert days["2026-07-15"] == (13000, 14000) and days["2026-07-16"] == (14000, 14000)
        assert m.get(db, "WalletLedgers", db.describe_table(TableName="WalletLedgers")["Table"], {"user_id": {"S": USER}, "ledger_id": {"S": "paper:2026-06-20"}})
        assert exists_session(db, "keep") and not exists_session(db, "a")

    def test_a_short_range_does_not_list_or_remove_wallets_beyond_to(self, db, tmp_path, capsys):
        # The owner's case: --from 06-01 --to 06-10 must not reach the wallets of 06-20 or July.
        self.account(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-10", "--fresh-wallets", answer="", stopped=False)
        out = capsys.readouterr().out
        assert "2 Replay wallet(s) after 2026-06-01 up to 2026-06-10 will be removed" in out
        assert "2026-06-09, 2026-06-10" in out and "2026-06-20" not in out.split("will be removed")[1].split("\n")[1]
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-10", "--fresh-wallets", answer="reset 1")
        days = balances(db)
        assert "2026-06-09" not in days and "2026-06-10" not in days
        assert days["2026-06-20"] == (12000, 13000) and days["2026-07-15"] == (13000, 14000) and days["2026-07-16"] == (14000, 14000)

    def test_it_lists_the_wallets_before_asking(self, db, tmp_path, capsys):
        self.account(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-30", "--fresh-wallets", answer="", stopped=False)
        out = capsys.readouterr().out
        assert "3 Replay wallet(s) after 2026-06-01 up to 2026-06-30 will be removed" in out
        assert "2026-06-09, 2026-06-10, 2026-06-20" in out
        listed = out.split("will be removed")[1].split("\n")[1]
        assert len(balances(db)) == 7 and "2026-07-15" not in listed and "2026-07-16" not in listed

    def test_restore_brings_the_wallets_back(self, db, tmp_path):
        self.account(db)
        before = balances(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-30", "--fresh-wallets", answer="reset 2")
        backup = sorted(tmp_path.glob("*reset-sessions-wallets.json"))
        assert len(backup) == 1
        m.restore(db, m.load_backup(backup[0]))
        assert set(balances(db)) == set(before)  # the removed wallets are back

    def test_without_the_flag_the_wallets_stay(self, db, tmp_path):
        self.account(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-30", answer="reset 2")
        assert {"2026-06-10", "2026-06-20"} <= set(balances(db))

    def leftovers(self, db):
        """The sessions are already gone (an earlier restart); their wallets were left behind."""
        ledger(db, "2026-05-06", 150000, 150000)
        ledger(db, "2026-06-09", 10000, 10000, by_hand=True)
        ledger(db, "2026-06-10", 150000, 150000)
        ledger(db, "2026-07-15", 231064, 231064)
        stepwise_ledger(db, "2026-06-10", 150000, 150000)
        session(db, "paper", date="2026-06-12", kind="paper")

    def test_fresh_wallets_still_clear_the_wallets_when_no_session_is_left(self, db, tmp_path, capsys):
        self.leftovers(db)
        run(db, tmp_path, "--type", "sim", "--from", "2026-06-01", "--to", "2026-12-31", "--fresh-wallets", answer="fresh 3")
        assert set(balances(db)) == {"2026-05-06"}  # everything after --from went, including the one set by hand
        assert set(stepwise_balances(db)) == {"2026-06-10"}  # Stepwise was not listed
        assert exists_session(db, "paper")
        assert "No matching sessions to delete: only the wallets will be restarted." in capsys.readouterr().out
        assert len(list(tmp_path.glob("*reset-sessions-wallets.json"))) == 1

    def test_both_kinds_and_restore(self, db, tmp_path):
        self.leftovers(db)
        before = balances(db), stepwise_balances(db)
        run(db, tmp_path, "--type", "sim", "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-12-31", "--fresh-wallets", answer="fresh 4")
        assert set(balances(db)) == {"2026-05-06"} and stepwise_balances(db) == {}
        for backup in sorted(tmp_path.glob("*reset-sessions-wallets*.json")):
            m.restore(db, m.load_backup(backup))
        assert (balances(db), stepwise_balances(db)) == before

    def test_listing_without_the_stopped_flag_changes_nothing(self, db, tmp_path, capsys):
        self.leftovers(db)
        run(db, tmp_path, "--type", "sim", "--from", "2026-06-01", "--to", "2026-12-31", "--fresh-wallets", answer="", stopped=False)
        out = capsys.readouterr().out
        assert "3 Replay wallet(s) after 2026-06-01 up to 2026-12-31 will be removed" in out and "Read-only listing" in out
        assert len(balances(db)) == 4

    def test_a_wrong_confirmation_changes_nothing(self, db, tmp_path):
        self.leftovers(db)
        run(db, tmp_path, "--type", "sim", "--from", "2026-06-01", "--to", "2026-12-31", "--fresh-wallets", answer="reset 0")
        assert len(balances(db)) == 4

    def test_nothing_to_do_when_no_session_and_no_wallet_is_left(self, db, tmp_path, capsys):
        ledger(db, "2026-05-06", 150000, 150000)
        run(db, tmp_path, "--type", "sim", "--from", "2026-06-01", "--to", "2026-12-31", "--fresh-wallets", answer="")
        assert "Nothing to remove." in capsys.readouterr().out and len(balances(db)) == 1

    def test_without_the_flag_no_sessions_still_just_says_so(self, db, tmp_path, capsys):
        self.leftovers(db)
        run(db, tmp_path, "--type", "sim", "--from", "2026-06-01", "--to", "2026-12-31", answer="")
        assert "No matching sessions." in capsys.readouterr().out and len(balances(db)) == 4

    def test_it_is_for_replay_and_stepwise_only(self, db, tmp_path):
        session(db, "p", date="2026-06-09", kind="paper")
        with pytest.raises(SystemExit):
            run(db, tmp_path, "--type", "paper", "--from", "2026-06-01", "--to", "2026-06-30", "--fresh-wallets")


def exists_session(db, sid):
    return bool(m.query(db, "Sessions", "session_id", sid))


def stepwise_ledger(db, day, initial, current, by_hand=False):
    extra = {"reset_at": Decimal(1)} if by_hand else {}
    put(db, "WalletLedgers", user_id=USER, ledger_id=f"stepwise:{day}", date=day,
        initial_balance=Decimal(str(initial)), current_balance=Decimal(str(current)), **extra)


def stepwise_balances(db):
    rows = {}
    for raw in m.query_prefix(db, "WalletLedgers", "user_id", USER, "ledger_id", "stepwise:"):
        row = m.native(raw)
        rows[row["date"]] = (float(row["initial_balance"]), float(row["current_balance"]))
    return rows


class TestSeparateStepwiseWallets:
    """Replay (sim:<date>) and Stepwise (stepwise:<date>) are separate ledgers; sessions saved earlier sit on sim:<date>."""

    def test_session_ledger_follows_the_saved_id_and_defaults_to_replay(self, db):
        legacy = session(db, "old", date="2026-11-10", kind="stepwise")
        new = session(db, "new", date="2026-11-10", kind="stepwise", wallet_ledger_id="stepwise:2026-11-10")
        paper = session(db, "p", date="2026-11-10", kind="paper")
        assert m.session_ledger(legacy) == "sim:2026-11-10"
        assert m.session_ledger(new) == "stepwise:2026-11-10"
        assert m.session_ledger(paper) == "paper:2026-11-10"
        assert m.session_ledger(m.native(new)) == "stepwise:2026-11-10"  # an already-native row passes through

    def test_the_chain_of_one_kind_ignores_the_other(self, db):
        ledger(db, "2026-11-02", 12500, 13500)
        ledger(db, "2026-11-03", 99999, 99999)
        stepwise_ledger(db, "2026-11-02", 20000, 19000)
        stepwise_ledger(db, "2026-11-03", 77777, 77777)
        changes, rows = m.sim_chain_changes(db, USER, "2026-11-03", kind="stepwise")
        assert [r[0] for r in rows] == ["2026-11-02", "2026-11-03"]
        assert all(c["before"]["ledger_id"]["S"].startswith("stepwise:") for c in changes)
        assert rows[1][2] == Decimal("19000")  # opens at the previous Stepwise close, not the Replay one (13,500)
        assert m.sim_wallet_days(db, USER, "stepwise") == ["2026-11-02", "2026-11-03"]

    def test_deleting_stepwise_sessions_resets_only_the_stepwise_wallet(self, db, tmp_path):
        session(db, "s1", date="2026-11-10", kind="stepwise", wallet_ledger_id="stepwise:2026-11-10")
        ledger(db, "2026-11-10", 10000, 11000)
        stepwise_ledger(db, "2026-11-10", 10000, 9000)
        run(db, tmp_path, "--type", "stepwise", "--from", "2026-11-10", "--to", "2026-11-10")
        assert balances(db)["2026-11-10"] == (10000, 11000)  # Replay untouched
        assert stepwise_balances(db)["2026-11-10"] == (10000, 10000)

    def test_a_remaining_stepwise_session_is_rebuilt_as_stepwise(self, db, tmp_path):
        session(db, "s1", date="2026-11-10", kind="stepwise", wallet_ledger_id="stepwise:2026-11-10")
        session(db, "s2", date="2026-11-10", kind="stepwise", wallet_ledger_id="stepwise:2026-11-10", note="x")
        stepwise_ledger(db, "2026-11-10", 10000, 9000)
        # delete one of the two via a narrower type filter is not possible, so list extras directly
        rows = m.list_sessions_between(db, USER, ["stepwise"], "2026-11-10", "2026-11-10")
        all_rows = m.query_index(db, "Sessions", "UserIdIndex", "user_id", USER)
        _, sim_dates = m.restart_extras(db, USER, rows[:1], all_rows)
        assert sim_dates == {("stepwise", "2026-11-10")}

    def test_a_legacy_stepwise_session_rebuilds_the_replay_wallet(self, db):
        session(db, "old", date="2026-11-10", kind="stepwise")
        session(db, "r", date="2026-11-10", kind="sim")
        ledger(db, "2026-11-10", 10000, 9000)
        rows = m.list_sessions_between(db, USER, ["stepwise"], "2026-11-10", "2026-11-10")
        all_rows = m.query_index(db, "Sessions", "UserIdIndex", "user_id", USER)
        _, sim_dates = m.restart_extras(db, USER, rows, all_rows)
        assert sim_dates == {("sim", "2026-11-10")}

    def test_fresh_wallets_for_stepwise_leave_replay_wallets_alone(self, db, tmp_path):
        session(db, "a", date="2026-06-09", kind="stepwise", wallet_ledger_id="stepwise:2026-06-09")
        ledger(db, "2026-06-01", 10000, 10000, by_hand=True)
        ledger(db, "2026-06-10", 10000, 10000)
        stepwise_ledger(db, "2026-06-01", 10000, 10000, by_hand=True)
        stepwise_ledger(db, "2026-06-09", 10000, 10500)
        stepwise_ledger(db, "2026-06-10", 10500, 10500)
        run(db, tmp_path, "--type", "stepwise", "--from", "2026-06-01", "--to", "2026-06-30", "--fresh-wallets", answer="reset 1")
        assert set(stepwise_balances(db)) == {"2026-06-01"}
        assert set(balances(db)) == {"2026-06-01", "2026-06-10"}

    def test_repair_script_takes_a_kind(self, db, tmp_path):
        stepwise_ledger(db, "2026-11-02", 20000, 19000)
        stepwise_ledger(db, "2026-11-03", 77777, 77777)
        ledger(db, "2026-11-02", 12500, 13500)
        ledger(db, "2026-11-03", 99999, 99999)
        script = load_script("repair-sim-wallets.py")
        argv = ["repair-sim-wallets.py", "--user-id", USER, "--from", "2026-11-03", "--kind", "stepwise", "--apply", "--backend-stopped",
                "--backup-dir", str(tmp_path)]
        with patch("sys.argv", argv), patch("app.services.db.get_dynamodb_client", return_value=db), patch("builtins.input", return_value="repair 1"):
            script.main()
        assert stepwise_balances(db)["2026-11-03"][0] == 19000
        assert balances(db)["2026-11-03"] == (99999, 99999)
