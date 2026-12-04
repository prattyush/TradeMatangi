#!/usr/bin/env python3
"""Rename or merge a category, a strategy, or a category + strategy pair everywhere for one user.

Category and strategy names are plain text copied onto labels, pattern charts, Deep Dive rows and practice
markers, so one rename rewrites each of them (see docs/ddb-maintenance.md). The default is a dry run that only
prints what would change. With --apply the script first writes a verified backup, then changes the rows and
verifies them; a failure prints how to restore. Stop every backend that uses the database before --apply.

  python scripts/rename-pattern-names.py --email me@x.com --kind strategy --from "Opening Breakout Strategy" --to "Breakout"
  python scripts/rename-pattern-names.py --email me@x.com --kind category --from "Opening Category" --to "Opening" --apply --backend-stopped

  python scripts/rename-pattern-names.py --email me@x.com --kind pair --from-category "TR" --from-strategy "TR TR BREAKOUT" --to-category "TR" --to-strategy "TR Breakout"

Giving a --to that already exists merges the two names. --category limits a strategy rename to one category.
--kind pair changes a row only when its category AND its strategy both match the --from pair, and moves both to the --to pair.

The real-session label copies live in the large Orders table, which has no index for them. They are read with small
paged scans (--orders-page-size, --orders-pause) so DynamoDB Local never holds much in memory.
"""
import argparse
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from boto3.dynamodb.conditions import Attr, Key  # noqa: E402
from boto3.dynamodb.types import TypeSerializer  # noqa: E402
from botocore.exceptions import BotoCoreError, ClientError  # noqa: E402

from app.services import ddb_maintenance as maintenance  # noqa: E402
from app.services import pattern_rename as rename  # noqa: E402

ORDERS_PAGE = 50     # items per Orders scan request: keeps DynamoDB Local's memory use low
ORDERS_PAUSE = 0.02  # seconds between those requests
ORDERS_TRIES = 3     # tries per page before giving up (a slow or restarting DynamoDB Local)
ORDERS_PROGRESS = 200  # print a progress line every this many pages


class AwsSource:
    """One user's rows, read with the backend's own database configuration."""

    def __init__(self, user_id, orders_page=ORDERS_PAGE, orders_pause=ORDERS_PAUSE):
        from app.services.db import get_dynamodb_client, get_dynamodb_resource
        self.user_id = user_id
        self.orders_page = orders_page
        self.orders_pause = orders_pause
        self.client = get_dynamodb_client()
        self.db = get_dynamodb_resource()
        self.tables = set(maintenance.tables(self.client))

    def _pages(self, table, operation, **params):
        rows = []
        while True:
            page = getattr(self.db.Table(table), operation)(**params)
            rows.extend(page.get("Items", []))
            if not page.get("LastEvaluatedKey"):
                return rows
            params["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def _by_user(self, table):
        """Every row of the user: by the partition key, or by the table's GSI that starts with user_id."""
        if table not in self.tables:
            return []
        schema = self.client.describe_table(TableName=table)["Table"]
        hash_key = next(k["AttributeName"] for k in schema["KeySchema"] if k["KeyType"] == "HASH")
        if hash_key == "user_id":
            return self._pages(table, "query", KeyConditionExpression=Key("user_id").eq(self.user_id), ConsistentRead=True)
        for index in schema.get("GlobalSecondaryIndexes", []):
            if index["KeySchema"][0]["AttributeName"] == "user_id":
                return self._pages(table, "query", IndexName=index["IndexName"], KeyConditionExpression=Key("user_id").eq(self.user_id))
        return self._pages(table, "scan", FilterExpression=Attr("user_id").eq(self.user_id))

    def labels(self):
        return self._by_user("TradeLabels")

    def _orders_page(self, table, params):
        """One Orders scan page; a failed request is retried (resuming from the same start key)."""
        for attempt in range(1, ORDERS_TRIES + 1):
            try:
                return table.scan(**params)
            except (ClientError, BotoCoreError) as error:
                if attempt == ORDERS_TRIES:
                    raise
                wait = attempt * 2
                print(f"  Orders page failed ({error}); retrying in {wait}s ({attempt}/{ORDERS_TRIES - 1}) ...", flush=True)
                time.sleep(wait)

    def order_labels(self):
        # The labels of real sessions are also kept in Orders ("label:N" rows). No index, so this reads the table once.
        # Orders also holds large broker payloads, and one big scan exhausted DynamoDB Local's heap. So read small
        # pages, only the three fields needed, and hand the matching rows on one at a time, each re-read in full.
        if "Orders" not in self.tables:
            return
        table = self.db.Table("Orders")
        params = {
            "FilterExpression": Attr("order_id").begins_with("label:") & Attr("mapped_label.user_id").eq(self.user_id),
            "ProjectionExpression": "session_id, order_id, mapped_label",
            "Limit": self.orders_page,
        }
        pages = scanned = found = 0
        while True:
            page = self._orders_page(table, params)
            pages += 1
            scanned += page.get("ScannedCount", 0)
            for hit in page.get("Items", []):
                # The scan returned only three fields; the rename writes the whole row back, so read it in full.
                full = table.get_item(Key={"session_id": hit["session_id"], "order_id": hit["order_id"]}, ConsistentRead=True).get("Item")
                if full is not None:
                    found += 1
                    yield full
            if pages % ORDERS_PROGRESS == 0:
                print(f"  Orders: {scanned} rows read, {found} label row(s) found ...", flush=True)
            if not page.get("LastEvaluatedKey"):
                print(f"  Orders: {scanned} rows read, {found} label row(s) found.", flush=True)
                return
            params["ExclusiveStartKey"] = page["LastEvaluatedKey"]
            time.sleep(self.orders_pause)

    def names(self):
        return self._by_user("PatternNames")

    def charts(self):
        return self._by_user("PatternAnnotations")

    def setups(self):
        return self._by_user("DeepDiveSetups")

    def tags(self):
        return self._by_user("DeepDiveTags")

    def sessions(self):
        return [r for r in self._by_user("Sessions") if r.get("practice")]


def typed(item):
    if item is None:
        return None
    serializer = TypeSerializer()
    return {k: serializer.serialize(v) for k, v in item.items()}


def apply_changes(source, changes):
    """New rows first, then updates, then deletes; each is read back and compared."""
    db = source.db
    for change in rename.order_changes(changes):
        table = db.Table(change["table"])
        if change["after"] is None:
            table.delete_item(Key=rename.key_of(change["table"], change["before"]))
        else:
            table.put_item(Item=change["after"])
    for change in changes:
        table = db.Table(change["table"])
        row = change["after"] if change["after"] is not None else change["before"]
        stored = table.get_item(Key=rename.key_of(change["table"], row), ConsistentRead=True).get("Item")
        if change["after"] is None:
            if stored is not None:
                raise RuntimeError(f"{change['table']}: a row is still there after the delete")
        elif typed(stored) != typed(change["after"]):
            raise RuntimeError(f"{change['table']}: a row differs from the plan after writing")


def report(plan, rn):
    print(f"\n{rn.describe()}")
    if not plan.changes:
        print("Nothing to change: the old name is not used by this account.")
        return
    for (table, what), count in sorted(plan.counts.items()):
        print(f"  {table}: {count} row(s) {what}")
    for note in plan.notes:
        print(f"  note: {note}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    identity = parser.add_mutually_exclusive_group(required=True)
    identity.add_argument("--email", help="Account email; resolved through Users.EmailIndex")
    identity.add_argument("--user-id", help="Internal UUID (alternative to --email)")
    parser.add_argument("--kind", required=True, choices=("category", "strategy", "pair"))
    parser.add_argument("--from", dest="old", help="The current name (category or strategy kind)")
    parser.add_argument("--to", dest="new", help="The new name; an existing name merges the two (category or strategy kind)")
    parser.add_argument("--category", help="Only rename the strategy under this category")
    parser.add_argument("--from-category", help="pair kind: the current category")
    parser.add_argument("--from-strategy", help="pair kind: the current strategy; a row changes only when both match")
    parser.add_argument("--to-category", help="pair kind: the new category (may be the same as the current one)")
    parser.add_argument("--to-strategy", help="pair kind: the new strategy; an existing pair merges")
    parser.add_argument("--orders-page-size", type=int, default=ORDERS_PAGE, help=f"Orders rows read per request (default {ORDERS_PAGE}); lower it if DynamoDB Local still runs short of memory")
    parser.add_argument("--orders-pause", type=float, default=ORDERS_PAUSE, help=f"Seconds to wait between Orders requests (default {ORDERS_PAUSE})")
    parser.add_argument("--apply", action="store_true", help="Make the change (default: a dry run that only prints)")
    parser.add_argument("--backend-stopped", action="store_true", help="Confirm every backend using this database is stopped; needed with --apply")
    parser.add_argument("--backup-dir", type=Path, default=ROOT / "data" / "backups")
    args = parser.parse_args()
    if args.orders_page_size < 1 or args.orders_pause < 0:
        parser.error("--orders-page-size must be at least 1 and --orders-pause cannot be negative")
    if args.kind != "pair" and (args.old is None or args.new is None):
        parser.error("--from and --to are required for --kind category and --kind strategy")
    rn = rename.Rename(args.kind, args.old or "", args.new or "", args.category,
                       args.from_category or "", args.from_strategy or "", args.to_category or "", args.to_strategy or "").validate()

    from app.services.db import get_dynamodb_client
    client = get_dynamodb_client()
    print(f"Database: {maintenance.target(client)}")
    user_id = maintenance.user_id_for_email(client, args.email) if args.email is not None else args.user_id
    print(f"Account: {args.email.strip().lower() if args.email else user_id} | User ID: {user_id}")
    source = AwsSource(user_id, args.orders_page_size, args.orders_pause)
    print("Reading the account's rows ...", flush=True)
    plan = rename.build_plan(source, rn)
    report(plan, rn)
    if not plan.changes:
        return
    if not args.apply:
        print("\nDry run: nothing was changed. Add --apply (with every backend stopped and --backend-stopped) to make the change.")
        return
    if not args.backend_stopped:
        raise SystemExit("--apply needs --backend-stopped: stop every backend that uses this database first.")
    changes = [{"table": c["table"], "before": typed(c["before"]), "after": typed(c["after"])} for c in plan.changes]
    path = maintenance.save_backup(client, changes, args.backup_dir, "rename-pattern-names")
    print(f"Verified backup: {path}", flush=True)
    try:
        apply_changes(source, plan.changes)
    except Exception:
        print(f"Rename incomplete. Keep the backend stopped. Restore with:\npython scripts/backup-ddb.py restore {path} --backend-stopped", file=sys.stderr)
        raise
    print("Done and verified. Start the backend again; Deep Dive statistics refresh within a few minutes (or on restart).")
    print(f"Backup retained: {path}")


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print(f"Error: {error}", file=sys.stderr)
        sys.exit(1)
