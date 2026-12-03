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
