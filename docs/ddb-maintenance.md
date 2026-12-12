# DynamoDB backup and Real session cleanup

Run from the repository root using the backend Python environment. Both scripts
use the backend database configuration (`USE_DYNAMODB_LOCAL`, endpoint, region
and credentials). They print the destination before operating. Stop **all backend
instances** using that database before backup, deletion or restoration and keep
them stopped until verification finishes. `--backend-stopped` records your
confirmation; the scripts cannot detect servers running on another machine.

## Back up the entire database

```bash
source ~/venvs/tradematangi/bin/activate
python scripts/backup-ddb.py backup --backend-stopped
```

The script reads every page of every table and saves one verified, timestamped
JSON file under `data/backups/` (gitignored). Use `--backup-dir /safe/path` to choose
another directory. Files contain sensitive trading/account data; keep them private
and copy the backup off the server for protection against disk/server failure.
Backups preserve DynamoDB numbers, binary values, sets, nested values and table key
and index definitions, including empty tables. This is an offline records backup,
not an AWS point-in-time backup; TTL settings, streams, autoscaling, policies and
other operational table settings are not included.

## Inspect and delete one duplicate Real Day session

First make the full backup above. Then:

```bash
python scripts/cleanup-real-session.py --email "you@example.com" --date 2026-10-15
python scripts/cleanup-real-session.py --email "you@example.com" --date 2026-10-15 --backend-stopped
```

The email is resolved to the internal UUID using the existing `Users.EmailIndex`.
The `Users` record contains both `email` and `user_id`; you do not need to find
the UUID manually. Unknown/ambiguous emails abort without deleting anything.
`--user-id UUID` remains available as an alternative.

The first command only lists sessions, trades and orders. The second lists them
again and accepts `delete 1` (or another displayed number). Press Enter to cancel.
Session numbering is local to that listing; check the full IDs and trades. Nothing
is automatically selected or deduplicated. Separate fills with identical displayed
prices/times remain separate.

Deletion creates and verifies a mandatory session backup first, then deletes that
session's trades, orders, strategies, labels, behavior marks, snapshots and AI records, plus its
protection recovery and administrative heartbeat records. Exclusive broker
projection revisions/archives are included. Shared projections remain available;
if needed, their ownership moves to a retained referencing session, and original
records are backed up. The selected session root is deleted last. Wallet balances,
shared fee adjustments, other sessions and broker orders are preserved. No broker
API is called. Runtime/UI caches clear when the backend is restarted.

For trusted admin runs only, `--backend-stopped --no-backup` skips the verified
backup and deletes directly. There is no rollback on that path — prefer the
default (backup-first) unless you are certain and have no need to restore.

Maintenance may scan session metadata and tables lacking a session primary key.
Exclusive projection revisions also require a filtered scan because DynamoDB
cannot query a hash-key prefix. This happens only in the offline tool, never in
trading request paths. Large databases require memory/disk space for the selected
records (or all records for a full backup).

## Restart: delete a user's Replay, Stepwise or Paper sessions between two dates

Phase 28 Sprint 5. A way to start practice over: delete every session of the chosen type or types
whose **market date** lies in a range. Real, swing and other users' sessions are never listed.

```bash
python scripts/reset-sessions.py --email "you@example.com" --type sim --type stepwise --from 2026-11-01 --to 2026-11-30
python scripts/reset-sessions.py --email "you@example.com" --type paper --from 2026-11-01 --to 2026-11-30 --backend-stopped
```

`--type` is `sim` (Replay), `stepwise` or `paper`, repeatable; `real` is refused. `--from` and `--to` are
inclusive market dates (the date a session traded or replayed, not the day it was run). `--skip-practice` keeps
Strategy Practice runs. The user is given by `--email` (resolved through `Users.EmailIndex`) or `--user-id`; there is no
unique user name to look up.

The first command is read-only: it lists each session (date, type, symbol, trades, labels, id) and the number of
records per table. With `--backend-stopped` it asks you to type `reset N` (N is the number of sessions), writes and
verifies one backup of everything it will change, then deletes. `--no-backup` skips the backup (no rollback).
Restore with the command in the next section; the backup includes the wallet and day-score changes below.

What goes: the sessions with their trades, orders, strategies, labels, behaviour marks, snapshots, video links,
what-ifs and AI records. What changes with them:
- **Funds.** A Paper or Replay / Stepwise day left with no session goes back to its opening balance
  (`WalletLedgers` `initial_balance`); a Paper day also loses its claim and fill-receipt rows (`paper:<day>:...`).
  Replay and Stepwise share one funds ledger per day, so deleting only one of them rebuilds that day from the sessions
  that remain (`wallet_service.recalculate_sim_ledger_for_date`, after the deletion).
- **Day scores.** The stored scores of a (day, type) that no longer has a session are removed.
- **Kept.** Day notes, TODOs, drawings, Deep Dive marks, Patterns, other types, other dates, swing and Real sessions.
  The legacy `Wallet` table is not touched. Runtime caches clear when the backend is restarted.

Tests: `backend/tests/test_reset_sessions_script.py` (Moto, never a real database).

## Restore either backup

```bash
python scripts/backup-ddb.py restore data/backups/BACKUP_FILE.json --backend-stopped
```

Check the printed destination/counts, then type `restore`. The checksum and target
endpoint/region and existing table ARNs are checked first. Missing tables are recreated with their
key/index definitions and on-demand billing. Missing records are restored; already
restored identical records are accepted. For cleanup backups, ownership changes
are reversed only if the current record still matches the backed-up change.
Conflicting records cause an error before any records are written. Full restore
restores records; it does **not** wipe the database or remove extra records. To
recover deleted data, restore before restarting trading or changing account data.

If deletion or restore fails, the command exits unsuccessfully. Keep the backend
stopped and restore/retry using the printed backup. A partial restore is safe to
retry. Backup files are never deleted automatically.

## Rename or merge a category, a strategy or a pair

Category and strategy names are plain text copied onto each label, pattern chart, Deep Dive row and practice marker (there are no ids yet), so a rename has to rewrite all of them. `scripts/rename-pattern-names.py` does that for one account:

```bash
# 1. a dry run: prints what would change per table, changes nothing
python scripts/rename-pattern-names.py --email "you@example.com" --kind strategy --from "Opening Breakout Strategy" --to "Breakout"
python scripts/rename-pattern-names.py --email "you@example.com" --kind category --from "Opening Category" --to "Opening"

# a category AND strategy together: a row changes only when both match (here the mistyped "TR" + "TR TR BREAKOUT")
python scripts/rename-pattern-names.py --email "you@example.com" --kind pair --from-category "TR" --from-strategy "TR TR BREAKOUT" --to-category "TR" --to-strategy "TR Breakout"

# 2. stop every backend that uses the database, then apply (a verified backup is written first)
python scripts/rename-pattern-names.py --email "you@example.com" --kind strategy --from "Opening Breakout Strategy" --to "Breakout" --apply --backend-stopped
```

- The "username" is the account email (`--email`, resolved through `Users.EmailIndex`; `--user-id` also works).
- A `--to` that already exists **merges** the two names. `--category "Opening"` limits a strategy rename to the strategy under that category (the name list is shared, so the old name is only removed from it when nothing else uses it). `--kind pair` takes `--from-category`, `--from-strategy`, `--to-category` and `--to-strategy`: a label, chart note, Deep Dive row or practice marker changes only when its category **and** its strategy both match the `--from` pair, and both move to the `--to` pair (the new category may be the same as the old one). The expected and the actual side of a label are matched separately. The name list changes only for the names that differ, and an old name stays while anything else still uses it.
- Rewritten for the account: `TradeLabels` (expected and actual), the real-session copy of each label in `Orders` (`label:N` rows, found with one paged scan of `Orders`), the name list `PatternNames`, `PatternAnnotations` (annotations and their "category — strategy" text, top patterns, risk/reward keys), `DeepDiveSetups` and `DeepDiveTags` (their sort keys hold the pair, so they are re-keyed) and the practice marker on `Sessions`.
- Merge rules: a Deep Dive day whose new key already exists is dropped (the existing one is kept), and so is a risk/reward ratio already stored under the target; both are listed in the output. Two Deep Dive tags with the same name after a merge are reported, not changed.
- Other accounts' rows are not touched, so a name another account shares with you stays as it is for them.
- Safe to repeat (the second run finds nothing). If a run stops half way the script prints the restore command: `python scripts/backup-ddb.py restore <backup> --backend-stopped` (rows the rename created are removed again).
- Deep Dive statistics are cached in the backend for a few minutes: restart it or wait.
- `Orders` is large (broker payloads, ~100,000 rows on the real copy) and has no index for the label rows, so the script reads it in small pages (`--orders-page-size`, default 50; `--orders-pause`, default 0.02 s), retries a failed page, and prints progress. A single large scan once ran DynamoDB Local out of heap. If it still runs short of memory, lower `--orders-page-size` (or give the container more heap). An index was not added: building it makes DynamoDB Local read the whole table inside the same heap, and one user owns almost every row.

## All scripts

`docs/scripts-review.md` lists every script in `scripts/` with its status, and an admin sees the same list (with example commands) under Settings > Scripts on the website, the webapp and the Windows app. The page never runs a script: run them from a terminal, and stop the backend first for anything that deletes or restores.

## Repair the Replay / Stepwise wallet chain (Sprint 5b)

A new Replay or Stepwise day is seeded once, from the previous day's balance at that moment. If sessions are deleted (or a day is reset) afterwards, the days after it keep a balance that still includes the old profit and loss.

`python scripts/repair-sim-wallets.py --email you@example.com --from 2026-10-15` lists every day from that date with the balance it has and the one it should have (read-only). Add `--apply --backend-stopped` and type `repair N` to write: a verified backup first, then the changes, then a check.

- Days are walked in date order. A day that was not set by hand opens at the previous day's closing balance, and its closing balance moves by the same amount, so its own trades stay.
- A day you set by hand (Settings > Wallet reset) keeps its amount.
- `--from` is required: days before it are never changed, they only supply the carry. Use the first day after your last remaining Replay or Stepwise session. `--to` stops earlier.
- Undo with `python scripts/backup-ddb.py restore <backup> --backend-stopped`.
- `reset-sessions.py` now runs this repair itself after deleting Replay or Stepwise sessions (from the first deleted day, with a second backup), so a restart leaves a consistent chain. Paper wallets are not affected.

## Fresh start for Replay / Stepwise (`--fresh-wallets`)

To start the simulation again from a date with a new capital and let profit and loss stack as you move forward:

1. List: `python scripts/reset-sessions.py --email you@example.com --type sim --type stepwise --from 2026-06-01 --to 2026-12-31 --fresh-wallets` (read-only: the sessions, and the wallets it will remove).
2. Stop the backend, add `--backend-stopped`, type `reset N`: a verified backup, the sessions go, and every Replay / Stepwise wallet after `--from` **and up to `--to`** on days that keep no session is removed (including ones set by hand); wallets after `--to` are neither removed nor re-chained. A second backup holds those wallets.
3. Start the backend, choose the `--from` date, and set the capital in Settings > Wallet (no session running). Each date in the range is created again, seeded from the day before, the first time you open it; dates after `--to` keep what they hold (use a later `--to` to cover them).

The wallet on `--from` is kept. Restore with `backup-ddb.py restore <backup> --backend-stopped` (the wallet backup first, then the session backup). Paper wallets are not affected.

## Replay and Stepwise wallets are separate (Sprint 7)

Replay uses `sim:<date>` and Stepwise `stepwise:<date>`. The scripts above work per kind: `reset-sessions.py --type sim` handles the Replay wallets, `--type stepwise` the Stepwise ones, and `--fresh-wallets` removes only the wallets of the types you list. `repair-sim-wallets.py` takes `--kind sim` (default) or `--kind stepwise`. Stepwise sessions created before the split have no saved wallet id and sit on `sim:<date>`; deleting them rebuilds and re-chains the Replay wallet, not the Stepwise one.

## Fresh start when the sessions are already gone

If an earlier restart already deleted the sessions, run the same `--fresh-wallets` command: it lists "No matching sessions to delete: only the wallets will be restarted", the wallets it will remove (per kind you listed), and after `--backend-stopped` asks you to type `fresh N`. A restore of the wallet backup compares numbers by value, so DynamoDB Local's `10500` / `10500.0` difference no longer fails it.

## Backfill the automatic Review themes (Phase 28 Sprint 30)

The Review themes `sys:bad_trade_swing`, `sys:low_win_rate`, `sys:crossed_ban` and `sys:crossed_max_win` are calculated when a day's score is read. For past days run, with the backend stopped for `--apply`:

```bash
python scripts/backfill-review-themes.py --email "you@example.com" --from 2026-10-01 --to 2026-12-09                      # list only
python scripts/backfill-review-themes.py --email "you@example.com" --from 2026-10-01 --to 2026-12-09 --apply --backend-stopped   # then type: backfill N
```

Only `TradeReviewLinks` is written; the existing links of the range are saved in a verified backup first (`python scripts/backup-ddb.py restore <file> --backend-stopped`). Themes you added or removed by hand are never changed. `scripts/reset-sessions.py` also removes the trade themes of the sessions it deletes, and the automatic themes of a day card left with no session.
