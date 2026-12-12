#!/usr/bin/env python3
"""Restart: delete a user's Replay, Stepwise or Paper sessions between two market dates, with a verified backup.

Lists first (read-only). Deleting needs --backend-stopped and a typed confirmation. Real sessions are never touched. For Replay and
Stepwise it then re-chains the wallets of the days from the first deleted day on (each day opens at the previous day's close), with a
second backup; the same repair is available alone as scripts/repair-sim-wallets.py. With --fresh-wallets it instead removes the Replay /
Stepwise wallets after --from and up to --to (days that keep no session), so every date in that range is created again from the day before as you reach it; wallets after --to are left alone. Stop all backend
instances before deletion and restoration. Configuration and AWS credentials are those of the backend. See docs/ddb-maintenance.md.
"""
import argparse
from collections import Counter
from datetime import date
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app.services import ddb_maintenance as maintenance


def iso(value):
    return date.fromisoformat(value).isoformat()


def describe(client, selected):
    print(f"\n{len(selected)} session(s) will be deleted:")
    print("  Date | Type | Symbol | Trades | Labels | Session ID")
    for raw in selected:
        row = maintenance.native(raw)
        sid = row["session_id"]
        trades = len(maintenance.query(client, "Trades", "session_id", sid))
        labels = len(maintenance.query(client, "TradeLabels", "session_id", sid)) if "TradeLabels" in maintenance.tables(client) else 0
        practice = " [practice]" if row.get("practice") else ""
        print(f"  {row.get('date')} | {row.get('session_type', 'sim')} | {row.get('symbol')}{practice} | {trades} | {labels} | {sid}")


KIND_NAME = {"sim": "Replay", "stepwise": "Stepwise"}


def rebuild_sim_wallets(user_id, days):
    """Replay and Stepwise each have a funds ledger per day: rebuild it from the sessions that remain on it.
    ``days`` are (kind, day) pairs, kind ``sim`` (Replay) or ``stepwise``."""
    from app.services import wallet_service
    for kind, day in sorted(days):
        try:
            wallet_service.recalculate_sim_ledger_for_date(user_id, day, kind)
            print(f"Rebuilt the {KIND_NAME[kind]} funds of {day} from the remaining sessions.")
        except Exception as error:  # the deletion is already verified; say what is left to do
            print(f"Could not rebuild the funds of {day} ({error}); set them in Settings > Wallet after the backend starts.", file=sys.stderr)


def repair_wallet_chain(client, user_id, start, args, drop=(), kind="sim", end=None):
    """After Replay (or Stepwise) sessions are gone, the days after them still hold balances that include the deleted profit and loss.
    Re-chain that wallet's days from ``start`` on (each opens at the previous day's close; a day set by hand keeps its amount), with its own backup."""
    name = KIND_NAME[kind]
    changes, rows = maintenance.sim_chain_changes(client, user_id, start, end=end, drop=set(drop), kind=kind)
    if not changes:
        print(f"{name} wallets: the chain is already consistent.")
        return
    print(f"\n{name} wallets: {len(changes)} day(s) from {start} on still hold balances from the deleted sessions:")
    print("  Date        | Opening now -> new | Closing now -> new")
    for day, initial, new_initial, current, new_current, _ in rows:
        if new_initial is None:
            print(f"  {day} | {initial:,.2f} -> (removed; created again when the day is opened) | {current:,.2f}")
        elif new_initial != initial or new_current != current:
            print(f"  {day} | {initial:,.2f} -> {new_initial:,.2f} | {current:,.2f} -> {new_current:,.2f}")
    if args.no_backup:
        maintenance.delete_inventory(client, changes)
        print("Wallets re-chained (no backup taken).")
        return
    path = maintenance.save_backup(client, changes, args.backup_dir, "reset-sessions-wallets" + ("" if kind == "sim" else f"-{kind}"))
    print(f"Verified backup: {path}", flush=True)
    try:
        maintenance.delete_inventory(client, changes, maintenance.load_backup(path))
    except Exception:
        print(f"Wallet re-chaining incomplete. Keep backend stopped. Restore using:\npython scripts/backup-ddb.py restore {path} --backend-stopped", file=sys.stderr)
        raise
    print(f"Wallets re-chained and verified. Backup retained: {path}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    identity = parser.add_mutually_exclusive_group(required=True)
    identity.add_argument("--email", help="Account email; resolved through Users.EmailIndex")
    identity.add_argument("--user-id", help="Internal UUID (alternative to --email)")
    parser.add_argument("--type", dest="types", action="append", required=True, choices=maintenance.RESTART_TYPES,
                        help="Session type to delete: sim (Replay), stepwise or paper; repeat for several. Real is never allowed.")
    parser.add_argument("--from", dest="start", required=True, type=iso, help="First market date, YYYY-MM-DD (inclusive)")
    parser.add_argument("--to", dest="end", required=True, type=iso, help="Last market date, YYYY-MM-DD (inclusive)")
    parser.add_argument("--skip-practice", action="store_true", help="Keep Strategy Practice runs")
    parser.add_argument("--fresh-wallets", action="store_true",
                        help="Replay / Stepwise only: also remove every Replay / Stepwise wallet after --from and up to --to (days that keep no session), "
                             "including ones set by hand, so each of those dates is created again, seeded from the day before, when you open it; wallets after --to are not touched. "
                             "The wallet on --from is kept: set the new capital on it in Settings afterwards.")
    parser.add_argument("--backend-stopped", action="store_true", help="Confirm every backend instance using this DB is stopped; needed to delete")
    parser.add_argument("--no-backup", action="store_true", help="Admin only: skip the verified backup (no rollback). Requires --backend-stopped.")
    parser.add_argument("--backup-dir", type=Path, default=ROOT / "data" / "backups")
    args = parser.parse_args(argv)
    if args.start > args.end:
        parser.error("--from must not be after --to")
    from app.services.db import get_dynamodb_client
    client = get_dynamodb_client()
    print(f"Database: {maintenance.target(client)}")
    user_id = maintenance.user_id_for_email(client, args.email) if args.email is not None else args.user_id
    print(f"Account: {args.email.strip().lower() if args.email else user_id} | User ID: {user_id}")
    types = sorted(set(args.types))
    if args.fresh_wallets and not set(types) & {"sim", "stepwise"}:
        parser.error("--fresh-wallets is for Replay / Stepwise: add --type sim and/or --type stepwise")
    print(f"Types: {', '.join(types)} | market dates {args.start} to {args.end}")
    selected = maintenance.list_sessions_between(client, user_id, types, args.start, args.end, args.skip_practice)
    if not selected and not args.fresh_wallets:
        print("No matching sessions.")
        return 0
    all_rows = maintenance.query_index(client, "Sessions", "UserIdIndex", "user_id", user_id)
    def progress(message):
        print(message, flush=True)
    if selected:
        describe(client, selected)
        changes, sim_dates = maintenance.restart_inventory(client, user_id, selected, all_rows, progress=progress)
        print(f"Records to delete or change: {dict(Counter(c['table'] for c in changes))}")
    else:
        # The sessions are already gone (an earlier restart): --fresh-wallets can still clear the wallets that were left behind.
        changes, sim_dates = [], set()
        print("No matching sessions to delete: only the wallets will be restarted.")
    fresh_kinds = [k for k in ("sim", "stepwise") if k in types] if args.fresh_wallets else []
    fresh_days = {k: maintenance.fresh_wallet_days(client, user_id, args.start, all_rows, selected, k, args.end) for k in fresh_kinds}
    for k in fresh_kinds:
        print(f"Fresh wallets: {len(fresh_days[k])} {KIND_NAME[k]} wallet(s) after {args.start} up to {args.end} will be removed (the one on {args.start} is kept; later dates are left alone):")
        print("  " + (", ".join(fresh_days[k]) if fresh_days[k] else "none"))
    wallets_to_remove = sum(len(days) for days in fresh_days.values())
    if not selected and not wallets_to_remove:
        print("Nothing to remove.")
        return 0
    print("Kept: day notes, TODOs, drawings, Deep Dive marks, Patterns, other types, other dates, swing and Real sessions.")
    if not args.backend_stopped:
        print("Read-only listing. Stop all backend instances and add --backend-stopped to enable deletion.")
        return 0
    expected = f"reset {len(selected)}" if selected else f"fresh {wallets_to_remove}"
    what = "delete these sessions" if selected else "remove these wallets"
    if input(f"\nType '{expected}' to back up and {what}, or press Enter to exit: ").strip() != expected:
        print("Nothing deleted.")
        return 0
    # With no session records, the wallets are removed (with their own backup) in the re-chain step below.
    if selected and args.no_backup:
        maintenance.delete_inventory(client, changes, progress=progress)
        print("Sessions deleted (no backup taken).")
    elif selected:
        path = maintenance.save_backup(client, changes, args.backup_dir, "reset-sessions")
        print(f"Verified backup: {path}", flush=True)
        try:
            maintenance.delete_inventory(client, changes, maintenance.load_backup(path), progress=progress)
            if maintenance.list_sessions_between(client, user_id, types, args.start, args.end, args.skip_practice):
                raise RuntimeError("Sessions remain after the reset")
        except Exception:
            print(f"Reset incomplete. Keep backend stopped. Restore using:\npython scripts/backup-ddb.py restore {path} --backend-stopped", file=sys.stderr)
            raise
        print("Sessions deleted and verified.")
        print(f"Backup retained: {path}")
    rebuild_sim_wallets(user_id, sim_dates)
    # Each wallet kind is re-chained from its own first deleted day (a Stepwise session saved before it had its own wallet sits on the
    # Replay one, so deleting it re-chains Replay too).
    first_days = {}
    for row in selected:
        ledger = maintenance.session_ledger(row)
        kind = maintenance.ledger_kind(ledger)
        if kind in maintenance.PRACTICE_WALLETS:
            first_days[kind] = min(first_days.get(kind, "9999-12-31"), maintenance.native(row)["date"])
    for kind in fresh_kinds:
        first_days[kind] = min(first_days.get(kind, args.start), args.start)
    for kind in sorted(first_days):
        # A fresh restart stops at --to: wallets after it are neither removed nor re-chained.
        repair_wallet_chain(client, user_id, first_days[kind], args, drop=fresh_days.get(kind, ()), kind=kind, end=args.end if kind in fresh_kinds else None)
    if fresh_kinds:
        print(f"Now set the new capital on {args.start} in Settings > Wallet (no session running); dates up to {args.end} start from it as you reach them.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Exception, KeyboardInterrupt) as error:
        print(f"Error: {error}", file=sys.stderr)
        sys.exit(1)
