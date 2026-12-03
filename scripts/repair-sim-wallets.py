#!/usr/bin/env python3
"""Repair the Replay (or, with --kind stepwise, Stepwise) wallet chain: each day opens at the previous day's close.

A new simulation day is seeded once from the previous day's balance. After sessions are deleted or a day is reset, the days after it
keep the old seed. This lists every day (read-only by default) with the balance it has and the one it should have, and with --apply
writes the changes after a verified backup. A day you set by hand (Settings > Wallet reset) keeps its own starting amount. A day's own
trades are kept: its closing balance moves by the same amount as its opening balance.

  python scripts/repair-sim-wallets.py --email you@example.com --from 2026-10-28     # list the days that would change (read-only)
  python scripts/repair-sim-wallets.py --email you@example.com --from 2026-10-28 --apply --backend-stopped   # then type: repair N

Use --kind stepwise for the Stepwise wallets (Replay is the default). Pick --from as the first day after your last remaining session of that kind (or the first restarted day). Older days are left alone.

Stop all backend instances before --apply. Configuration and AWS credentials are those of the backend. See docs/ddb-maintenance.md.
"""
import argparse
from datetime import date
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app.services import ddb_maintenance as maintenance


def iso(value):
    return date.fromisoformat(value).isoformat()


def money(value):
    return f"{value:,.2f}"


def print_days(rows, start, end, only_changes=False):
    print("  Date        | Opening now -> should be | Closing now -> should be | Set by hand")
    for day, initial, new_initial, current, new_current, by_hand in rows:
        changed = new_initial != initial or new_current != current
        if only_changes and not changed:
            continue
        if not changed and ((start and day < start) or (end and day > end)):
            continue
        mark = "  *" if changed else "   "
        print(f"{mark}{day} | {money(initial):>12} -> {money(new_initial):>12} | {money(current):>12} -> {money(new_current):>12} | {'yes' if by_hand else ''}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    identity = parser.add_mutually_exclusive_group(required=True)
    identity.add_argument("--email", help="Account email; resolved through Users.EmailIndex")
    identity.add_argument("--user-id", help="Internal UUID (alternative to --email)")
    parser.add_argument("--from", dest="start", required=True, type=iso, help="First market date that may change, YYYY-MM-DD (earlier days are never changed; they only supply the carry)")
    parser.add_argument("--to", dest="end", type=iso, help="Last market date that may change (default: every day after --from)")
    parser.add_argument("--kind", choices=("sim", "stepwise"), default="sim", help="Which wallet: sim = Replay (default) or stepwise")
    parser.add_argument("--apply", action="store_true", help="Write the changes (needs --backend-stopped); the default only lists")
    parser.add_argument("--backend-stopped", action="store_true", help="Confirm every backend instance using this DB is stopped")
    parser.add_argument("--no-backup", action="store_true", help="Admin only: skip the verified backup (no rollback). Requires --backend-stopped.")
    parser.add_argument("--backup-dir", type=Path, default=ROOT / "data" / "backups")
    args = parser.parse_args(argv)
    if args.start and args.end and args.start > args.end:
        parser.error("--from must not be after --to")
    from app.services.db import get_dynamodb_client
    client = get_dynamodb_client()
    print(f"Database: {maintenance.target(client)}")
    user_id = maintenance.user_id_for_email(client, args.email) if args.email is not None else args.user_id
    print(f"Account: {args.email.strip().lower() if args.email else user_id} | User ID: {user_id}")
    changes, rows = maintenance.sim_chain_changes(client, user_id, args.start, args.end, kind=args.kind)
    if not rows:
        print(f"No {'Stepwise' if args.kind == 'stepwise' else 'Replay'} wallets.")
        return 0
    print_days(rows, args.start, args.end)
    print(f"\n{len(changes)} of {len(rows)} day(s) would change (marked *).")
    if not changes:
        print("The chain is already consistent.")
        return 0
    if not args.apply:
        print("Read-only listing. Add --apply --backend-stopped (backend stopped) to write.")
        return 0
    if not args.backend_stopped:
        print("--apply needs --backend-stopped: stop every backend instance first.", file=sys.stderr)
        return 1
    expected = f"repair {len(changes)}"
    if input(f"\nType '{expected}' to back up and change these wallets, or press Enter to exit: ").strip() != expected:
        print("Nothing changed.")
        return 0
    if args.no_backup:
        maintenance.delete_inventory(client, changes, progress=lambda m: print(m, flush=True))
        print("Wallets repaired (no backup taken).")
        return 0
    path = maintenance.save_backup(client, changes, args.backup_dir, "repair-sim-wallets")
    print(f"Verified backup: {path}", flush=True)
    try:
        maintenance.delete_inventory(client, changes, maintenance.load_backup(path), progress=lambda m: print(m, flush=True))
    except Exception:
        print(f"Repair incomplete. Keep backend stopped. Restore using:\npython scripts/backup-ddb.py restore {path} --backend-stopped", file=sys.stderr)
        raise
    print(f"Wallets repaired and verified. Backup retained: {path}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Exception, KeyboardInterrupt) as error:
        print(f"Error: {error}", file=sys.stderr)
        sys.exit(1)
