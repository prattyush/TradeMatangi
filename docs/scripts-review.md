# Scripts review (Phase 28, Sprint 6)

Reviewed 2026-12-03 against `dev` (after #960). `scripts/` holds 90 files: 26 Python, 20 shell and 44 `.mjs` browser checks (two of them fixtures). This page records, for each one, what it does and whether it is still valid with the current code. The same facts feed the admin **Scripts** page (`scripts/catalogue.json`, Sprint 6 part 2), which lists them with examples and never runs them.

## Status values
| Status | Meaning |
|---|---|
| `current` | Checked this review and valid against the current code. |
| `fixed` | Was out of date; corrected in this review. |
| `superseded` | Still works but a newer script does the job better. |
| `obsolete` | Does not match the current data model; do not run. |
| `not run` | Needs credentials, a live market or a built app; imports and `--help` were verified instead. |

## How it was checked
- **Python:** every `from app... import` and every call into backend code was resolved against `backend/app` (no missing module, name or changed signature), every script with argparse was started with `--help` (all 20 exit 0), and the database scripts were run against Moto.
- **Shell:** `bash -n` on all 20 (all parse); ports checked against the docs (backend 8700, aihelper 8701, frontend 5173, webapp 5174, DynamoDB Local 8000).
- **Browser checks (`.mjs`):** each was run once with synthetic data (they start their own tiny static server and mock `/api`; none touches DynamoDB, a broker or the real data). Results are in the last table.
- **Docs:** every `scripts/...` path named in `docs/` and `CLAUDE.md` was checked for existence.

## Findings
1. **Database client drift (fixed).** `backend/app/services/db.py` is the one place that decides where DynamoDB is (`USE_DYNAMODB_LOCAL`, `DYNAMODB_LOCAL_ENDPOINT`, `DYNAMODB_REGION`; real AWS uses `[aws] aws_access_key_id / aws_secret_access_key`). Four scripts built their own client from the old `[aws] url / access_key / secret_access_key` keys and one hard-coded `http://localhost:8000`, so `DYNAMODB_LOCAL_ENDPOINT` (the throwaway test database on 8001) was ignored and a missing `url` meant boto3 fell back to real AWS. `setup-dynamodb-tables.py`, `dynamodb-export-import.py`, `classify_chart_structures.py` and `backfill_underlying_prices.py` now call `get_dynamodb_client()` / `get_dynamodb_resource()`; the setup script and the export script print the target first.
2. **`import_kotak_orders.py` is obsolete.** It writes a bare `real` session and the legacy `Wallet` table: no `created_at`, `execution_broker`, `trading_style` or broker-day projection, and the Real wallet is now `WalletLedgers`. Analysis, the Run on filter, the label gate and the reset script would all treat its sessions wrongly. Marked in its docstring; not fixed.
3. **`dynamodb-export-import.py` is superseded** by `backup-ddb.py` (typed, verified, checksummed, restorable). Kept for moving tables between databases as plain JSON.
4. **`setup-dynamodb-tables.py` creates the core tables only, by design.** The backend creates `BrokerProtectionRecovery`, `BrokerTokens`, `DesktopRefreshTokens`, `RealTradingWhitelist`, `SessionGroups`, `UserSettings` and `WalletLedgers` the first time it needs them.
5. **Doc references to scripts that do not exist (fixed or annotated).** `fetch-ffmpeg.sh` is `fetch-ffmpeg.py` (`docs/spec-phase24-implementation-plan.md`, fixed); `update_nifty100_catalogue.py` (`docs/spec-phase16.md`) and `convert_data.py` (`docs/review.md`) were planned and never built (annotated).
6. **Browser checks moved a file (fixed).** Three `.mjs` checks imported `windowsapp/src/desktopAnalysis.css`, which moved to `shared/analysis/kline/desktopAnalysis.css`.
7. **The `.mjs` checks need a prepared environment.** `PLAYWRIGHT_MODULE` must point at `frontend/node_modules/playwright-core/index.mjs` (the `.js` entry is CommonJS and fails with "Cannot read properties of undefined (reading 'launch')"), `windowsapp` needs `npm install --no-bin-links` (the desktop checks bundle `shared/` code that imports `klinecharts`, resolved through a `node_modules` next to the repository root, for example a symlink to `windowsapp/node_modules`), Chrome at `/usr/bin/google-chrome` or `CHROME_BIN`, and `PYTHON_BIN` for the few that call backend code. The checks that load `windowsapp/dist` need `cd windowsapp && npx vite build` first and test whatever was built, so a stale build gives a stale answer.
8. **18 scripts were named in no doc**; they are now in the catalogue and in the tables below.

## Python scripts
| Script | What it does | Writes? | Status |
|---|---|---|---|
| `setup-dynamodb-tables.py` | Creates the core DynamoDB tables (skips existing ones). | creates tables | fixed |
| `backup-ddb.py` | Backs up every table (typed, checksummed, verified) or restores a full or session-cleanup backup. | restore writes | current |
| `cleanup-real-session.py` | Lists Real Day sessions and deletes one with a verified backup. | deletes | current |
| `reset-sessions.py` | Restart: deletes a user's Replay, Stepwise or Paper sessions between two market dates, with a verified backup. | deletes | current |
| `backfill-review-themes.py` | Runs the automatic Review theme rules over a range of past days and writes the themes found (lists first; backup of existing links; `--apply --backend-stopped`). Added in Phase 28 Sprint 30. | writes | current |
| `repair-sim-wallets.py` | Re-chains the Replay wallets (or Stepwise with `--kind stepwise`): each day opens at the previous day's close (added 2026-12-03 after a restart left stale balances). | writes | current |
| `rename-pattern-names.py` | Renames or merges a category, a strategy or a category + strategy pair everywhere for one user. | writes | current |
| `dynamodb-export-import.py` | Exports tables to JSON files and imports them back. | import writes | superseded (and fixed) |
| `import_kotak_orders.py` | Imported Kotak orders as a bare Real session. | writes | obsolete |
| `backfill_underlying_prices.py` | Fills a missing `underlying_price` on options trades. | writes | fixed |
| `classify_chart_structures.py` | Batch-classifies daily chart structures into `ChartStructures`. | writes | fixed |
| `build-games-index.py` | Builds the index of cached second-level days for the Games list. | writes a file | current |
| `build-word-lists.py` | Builds the Word games' lists from ENABLE and SCOWL. | writes files | current |
| `fetch-ffmpeg.py` | Downloads the pinned FFmpeg the desktop installer bundles. | writes a binary | current |
| `fetch-patterns-data.py` | Pre-fetches the minute data the Patterns screens use for a range of days. | writes the cache | current |
| `update_index_extras.py` | Rebuilds `index_extras.json` (Midcap 50, sectoral constituents). | writes a file | current |
| `generate-whatif-golden.py` | Writes `windowsapp/src/whatIfGolden.json` from the backend's own What If maths. | writes a file | current |
| `options_indicator.py` | Options indicator analysis over 1-second underlying, CE and PE data; `--save` writes a PNG. | read-only | current |
| `phase20-browser-fixture.py` | Prints the synthetic Phase 20 analytics fixture the browser checks read. | read-only | current |
| `check-history-volume-probe.py` | Read-only one-day, 1-minute history probe (candles and volume per provider). | read-only | not run (broker login) |
| `check-nifty100-providers.py` | Read-only catalogue mapping and quote probe. | read-only | not run (broker login) |
| `probe-breeze-history-window.py` | Read-only Breeze history window probe. | read-only | not run (broker login) |
| `probe-live-volume.py` | Read-only live tick probe: does each feed carry cumulative volume? | read-only | not run (live market) |
| `benchmark-kite-quote-batching.py` | Synthetic cost check of Kite quote batching; never connects. | read-only | current |
| `habit-ledger-benchmark.py` | Times the habit ledger route against the Stats overview on a large seeded history (Moto). | read-only | current |
| `test_breeze_paper_flow.py` | End-to-end Breeze paper flow (REST history, then live socket). | read-only | not run (broker login) |
| `test_broker_streaming.py` | Standalone broker streaming test. | read-only | not run (broker login) |

## Shell scripts
| Script | What it does | Status |
|---|---|---|
| `start-backend.sh`, `stop-backend.sh` | Backend on 8700 (WSL), `--reload`. | current |
| `start-backend-ec2.sh`, `stop-backend-ec2.sh` | The same on Amazon Linux 2023. | current (not run, EC2) |
| `start-frontend.sh`, `stop-frontend.sh` | Website preview on 5173. | current |
| `start-frontend-ec2.sh` | The same on EC2. | current (not run, EC2) |
| `start-webapp.sh`, `stop-webapp.sh` | The webapp on 5174. | current |
| `start-aihelper.sh`, `stop-aihelper.sh` (+ `-ec2`) | The AIHelper server on 8701. | current |
| `start-dynamodb.sh`, `stop-dynamodb.sh` (+ `start-dynamodb-ec2.sh`) | DynamoDB Local in Docker on 8000. | current |
| `install-backend-dependencies.sh` | Shared WSL and EC2 venv installer; stop the backend first. | current |
| `build-frontend-with-webapp.sh` | Builds the website with the webapp. | current |
| `build-android-phone.sh` | Debug APK of the phone app (needs JDK 21 and the Android SDK). | current (not run) |
| `check-preprod-synced.sh` | Fails if `preprod` has commits `dev` lacks; warns on a conflicting dev to preprod merge. | current |

## Browser checks (`.mjs`)
Results of one run on 2026-12-03 (see "How it was checked"). `pass` means the script exited 0 and printed its own acceptance line.

| Check | What it covers | Result |
|---|---|---|
| `analysis-interval-check.mjs` | Website and desktop analysis chart intervals, synchronized selectors | pass after fix (the bundle now defines `import.meta.env`) |
| `day-journey-check.mjs` | Day journey UI on website and desktop | pass after fix (CSS path) |
| `day-journey-inspection-check.mjs` | Stats drawer selection beyond pagination, grouped closes, request fencing | pass |
| `desktop-analysis-check.mjs` | Built desktop Analysis integration | pass |
| `desktop-analysis-continuity.mjs` | Paper, Replay and Stepwise stream continuity across Analysis tabs | pass |
| `desktop-analysis-workflows.mjs` | Desktop workflows and real KLine hit-testing (StrictMode) | **needs update**: waits for `Trade 1 of 2` (still rendered by `OneByOneLabeling.tsx`), so the screen before it changed; not yet investigated |
| `desktop-deepdive-check.mjs` | Desktop Deep Dive tab (built app) | **needs update**: fails on the day-cell `B` button (also after rebuilding `windowsapp/dist`) |
| `desktop-kotak-login-check.mjs` | Desktop Kotak login popup (built app) | pass |
| `desktop-settings-ui-check.mjs` | Desktop Settings tabs as cards and rows, GuardRails switches and payload | pass |
| `desktop-live-label-check.mjs` | Desktop in-session behaviour labelling | pass |
| `desktop-notification-icon-check.mjs` | Desktop notification icon and history | pass |
| `desktop-practice-check.mjs` | Strategy Practice on the desktop (built app) | pass |
| `desktop-strategy-menu-check.mjs` | Desktop chart context menu | pass |
| `habits-browser-check.mjs` | Stats > Habits scorecard, chart, controls, phone layout | **needs update**: waits for `Trends across days`, which `HabitsView.tsx` shows only on the day axis (the session axis shows `Trends across sessions`), so the fixture or default axis changed |
| `habits-ledger-fixture.mjs` | Fixture shared by other checks (not a check) | n/a |
| `history-sharing-settings-check.mjs` | Website history-sharing settings | pass |
| `native-replay-mock.mjs` | Fixture shared by other checks (not a check) | n/a |
| `performance-chart-soak.mjs` | Four charts plus order editor memory and tick soak (benchmark) | **needs update**: `--dump-dom` returns the page script instead of the result: the page ends before it writes one |
| `phase20-browser-check.mjs` | Phase 20 analytics dashboard | pass |
| `phase20-chart-check.mjs` | Desktop chart loader and viewport | **needs update**: `waitForFunction` times out |
| `phase21-desktop-check.mjs` | Phase 21 acceptance on the built desktop | pass |
| `phase21-real-linked-check.mjs` | Real and linked-screen extensions | pass |
| `phase21-swing-check.mjs` | Paper Swing controls (built app) | pass |
| `real-broker-policy-browser-check.mjs` | Admin Real broker restriction switch | pass |
| `real-charges-browser-check.mjs` | Real charges editor | pass |
| `real-day-recovery-browser-check.mjs` | Real Day recovery in the session hook | pass |
| `real-session-link-browser-check.mjs` | Real session link repair | pass |
| `real-simple-swing-browser-check.mjs` | Shared Swing lifecycle controls | pass |
| `replay-order-split-check.mjs` | Replay hooks, charts and both order panels | **needs update**: times out after 85 s |
| `snapshot-candle-browser-check.mjs` | Desktop snapshot viewer and KLine | **needs update**: waits for a button named `Fit`; the button is now `Fit chart` (`shared/analysis/kline/AnalysisChart.tsx`), a plain rename |
| `swing-drawings-browser-check.mjs` | Day/Swing option drawings | pass |
| `swing-linked-analytics-browser-check.mjs` | Shared-book windows, both renderers | pass |
| `swing-order-actions-browser-check.mjs` | Swing order actions, both renderers | pass |
| `swing-workspace-browser-check.mjs` | Swing workspace, both renderers | pass |
| `wallet-settings-check.mjs` | Dated practice wallets in Settings | pass |
| `website-analysis-renderers-check.mjs` | Seven website Analysis renderer slots | pass |
| `website-entry-ticket-check.mjs` | Website right-click entry ticket (Qty / Capital % / Risk %) | **needs update**: waits for a `switch` role (only `BehaviorChecklist.tsx` renders one now); the ticket screen changed, not yet investigated |
| `website-label-trades-check.mjs` | Website Label Trades, one round trip at a time | **needs update**: waits for `Trade 1 of 2` (still rendered by `OneByOneLabeling.tsx`), so the screen before it changed; not yet investigated |
| `website-live-deepdive-check.mjs` | Live labelling with Deep Dive percentages | pass |
| `website-live-label-check.mjs` | Website in-session behaviour labelling | pass |
| `website-notification-check.mjs` | Header notification history and order-panel clicks | **needs update**: `waitForFunction` times out |
| `website-paper-restart-check.mjs` | Empty Paper restart choices | pass |
| `website-real-mode-check.mjs` | Running session mode | pass |
| `website-safety-check.mjs` | Trading safety actions (Exit all now) | **needs update**: waits for `Exit all now` (still in `TradingSafetyActions.tsx`), so the screen before it changed; not yet investigated |
| `website-startup-charts-check.mjs` | Website startup, candles, Settings | pass |

**31 pass, 11 need an update** (42 run, 2 fixtures). The failures are listed, not rewritten: each needs a look at what the screen does now before the check is edited (one is a plain rename, `Fit` to `Fit chart`; the others fail before a label that still exists, so something earlier in the flow changed). `snapshot-candle-browser-check.mjs` and `day-journey-check.mjs` also had the moved `desktopAnalysis.css` path fixed, and that did not make the former pass.
