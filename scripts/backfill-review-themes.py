#!/usr/bin/env python3
"""Backfill the automatic Review themes of past days (Phase 28, Sprint 30).

The four system themes (bad trade swing, low win rate, crossed BAN, crossed Max Win) are worked out when a day's score is read, so days
you have not opened since Sprint 30 have none yet. This runs the same rules over a range of market dates. Read-only by default: it lists,
for every day card with trades (date, session type and symbol), what the rules found and what would be added or removed. A theme you
removed by hand (suppressed) or added by hand is never touched; an automatic theme the trades no longer show is removed.

  python scripts/backfill-review-themes.py --email you@example.com --from 2026-10-01 --to 2026-12-09                # list (read-only)
  python scripts/backfill-review-themes.py --email you@example.com --from 2026-10-01 --to 2026-12-09 --apply --backend-stopped   # then type: backfill N

Options: --type sim|stepwise|paper|real and --symbol limit the cards. Only the TradeReviewLinks table is written. Before writing, the
existing links of the range are saved in a verified backup (restore with scripts/backup-ddb.py restore); the links this adds are derived
data and harmless, running the script again gives the same result. A session saved before Sprint 29 has no Max Win percent: the
current setting is used and the text says "estimated"; a BAN limit it did not save is 12%. Candles are read from the cache only.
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


def print_plan(rows):
    print("\n  Date        | Type     | Symbol   | Found | Add | Remove | Kept (your own choice)")
    for row in rows:
        mark = "*" if row["add"] or row["remove"] else " "
        short = lambda ids: ", ".join(i.removeprefix("sys:") for i in ids) or "-"  # noqa: E731
        print(f" {mark}{row['date']} | {row['mode']:<8} | {row['symbol']:<8} | {short(row['found'])} | {short(row['add'])} | {short(row['remove'])} | {short(row['kept'])}")


def existing_links(client, user_id, start, end):
    """The user's links dated in the range, as inventory changes (before = after) so the backup can restore them."""
    if "TradeReviewLinks" not in maintenance.tables(client):
        return []
    return [{"table": "TradeReviewLinks", "before": item, "after": item} for item in maintenance.query(client, "TradeReviewLinks", "user_id", user_id)
            if start <= maintenance.native(item).get("date", "") <= end]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    identity = parser.add_mutually_exclusive_group(required=True)
    identity.add_argument("--email", help="Account email; resolved through Users.EmailIndex")
    identity.add_argument("--user-id", help="Internal UUID (alternative to --email)")
    parser.add_argument("--from", dest="start", required=True, type=iso, help="First market date, YYYY-MM-DD (inclusive)")
    parser.add_argument("--to", dest="end", required=True, type=iso, help="Last market date, YYYY-MM-DD (inclusive)")
    parser.add_argument("--type", dest="mode", choices=("sim", "stepwise", "paper", "real"), help="Only this session type")
    parser.add_argument("--symbol", help="Only this symbol")
    parser.add_argument("--apply", action="store_true", help="Write the changes (needs --backend-stopped); the default only lists")
    parser.add_argument("--backend-stopped", action="store_true", help="Confirm every backend instance using this DB is stopped")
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
    from app.services import review_auto_themes
    rows = review_auto_themes.plan_cards(user_id, args.start, args.end, args.mode, args.symbol)
    if not rows:
        print("No day cards with trades in that range.")
        return 0
    print_plan(rows)
    changing = [r for r in rows if r["add"] or r["remove"]]
    print(f"\n{len(rows)} day card(s); {len(changing)} would change (marked *).")
    if not changing:
        print("Nothing to do.")
        return 0
    if not args.apply:
        print("Read-only listing. Add --apply --backend-stopped (backend stopped) to write.")
        return 0
    if not args.backend_stopped:
        print("--apply needs --backend-stopped: stop every backend instance first.", file=sys.stderr)
        return 1
    expected = f"backfill {len(changing)}"
    if input(f"\nType '{expected}' to back up and write these themes, or press Enter to exit: ").strip() != expected:
        print("Nothing changed.")
        return 0
    if not args.no_backup:
        saved = existing_links(client, user_id, args.start, args.end)
        if saved:
            path = maintenance.save_backup(client, saved, args.backup_dir, "backfill-review-themes")
            print(f"Verified backup of {len(saved)} existing link(s): {path}", flush=True)
        else:
            print("No existing links in the range: nothing to back up.", flush=True)
    from app.services import review_theme_service
    review_theme_service.ensure_links_table()
    for row in changing:
        review_theme_service.write_auto(user_id, row["date"], row["mode"], row["symbol"], row["details"])
        print(f"  {row['date']} {row['mode']} {row['symbol']}: +{len(row['add'])} -{len(row['remove'])}", flush=True)
    print(f"Done: {len(changing)} day card(s) updated.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Exception, KeyboardInterrupt) as error:
        print(f"Error: {error}", file=sys.stderr)
        sys.exit(1)
