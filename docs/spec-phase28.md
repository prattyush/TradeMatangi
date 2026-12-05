### Guardrail Addition

Just adding another guardrail to the list.

#### Order
This will have a setting, which will take the candle interval (3 min, 5 min). Once that is fixed, default can be 3 min. When enabled it will block all orders placement, modification outside of 10 seconds before bar closing and 10 mins after bar closing. So, user will have only 20 seconds to modify stoploss, place new orders, or auto stop automatically placing orders.

However, any target or strategy already placed will execute, let say price reaches stoploss it would obviously exit. If price reaches target strategy it will convert the orders to limit and exit.

What I mean by blocking order and strategy modifications, is all manual actions are prohibited except those 20 seconds, 10 before and 10 after bar closing.

This guardrail is specifically, designed to create more disipline in users, and prevent them from taking panic entries or exits.


### Dynamic GuardRails

These Guardrails, can be enabled or disabled during a trading session. These Guardrails whether to enable or not, can you present as dropdown with tick boxes against them, and this dropdown menu can sit beside layout or other menus, or somewhere else.

Feel free to decide the UI. Just that these guardrails can be enabled and disabled during trading.


#### Block Rectangle

It is a guardrail with requires, users draw a rectangle on the chart, the condition is that the price should be inside the triangle when drawn. Once the drawing is complete, it would block any order placement, until the price crosses the boundaries of the rectangle, but only at the end of bar. So, if the high of the bar crosses the boundary but the close doesn't, it will remain blocked.


### Restart script (owner's requirement, 2026-12-03)

Can you make a script, given the user name and the type (simulated, stepwise, paper), that deletes all entries between a start and an end date. Basically, it is a way to restart.

### Label before restart guardrail (owner's requirement, 2026-12-03)

Introduce a new guardrail which does not allow starting another session of the type if any trading session does not have all its trades labelled. In the settings, the user will have an option to select simulated, stepwise or paper. Real trading sessions are exempted.


### Admin scripts page and a script review (owner's requirement, 2026-12-03)

We have too many scripts in the scripts folder. Is it possible to create an Admin UI that helps in running them? It can run as a separate process. The tooltips will have details on what the scripts do. The Admin UI will be shown only when an Admin is logged in.

Revised by the owner the same day: no need to run the scripts from the UI (they can be destructive, so it is safer from the command prompt). The Admin UI only lists the scripts, with an example of how to run each and a description of each. It is on the desktop as well, with the same details. Also review all the scripts: are they up to date with the latest changes, and is any script no longer valid with the latest code? Put all of it in the Phase 28 documentation as requirements, with any other details that fit.

---

## Decisions and status (2026-12-03)

Plan: `docs/spec-phase28.md` sprints below. All of Phase 28 stays on `dev`; the order paths are real-trading code, so nothing goes to `preprod` without the owner's real-session try.

Decisions from the owner:
- The window after the bar close is **10 seconds** ("10 mins" above is a typo): orders are allowed from 10 s before to 10 s after each bar close, 20 s per bar.
- **Never held back:** Flatten / Exit All, cancel order, cancel strategy, AIHelper / hotword orders, and (added to the Sprint 3 PR) **starting an AutoStop**, which only fires at a bar boundary so arming it at any time is fine for Order timing (the Block Rectangle still refuses it). Targets, stoplosses and strategy exits already placed always execute.
- **Everything else manual is held back outside the window**, including a market or limit order that only closes a position (the guardrail exists to stop panic exits too), a stoploss placement or edit, order convert and split, bulk SL / convert, and strategy start, price and size changes.
- **Stepwise:** the pause at a bar end counts as inside the window; orders are held back only while a bar is running.
- "Triangle" in Block Rectangle means rectangle.
- **Window setting (added after Sprint 3):** the 10 s either side is the default of a setting, `guardrail_timing_window_secs`, 10, 15, 20, 25 or 30 (one value for both sides, so 20 to 60 s in all). The owner found 20 s too short to change orders or place targets. Settings > GuardRails > ORDER TIMING (website) and the GuardRails & Block form (desktop) have the dropdown; the session snapshots it at create like the other timing settings; the refusal text and "opens in Ns" use it; `guardrail_service.timing_window_secs` falls back to 10 for anything unreadable and clamps to 10 to 30. The desktop snapshot `timing` carries `window_secs`. Tests: `test_guardrail_timing.py` (window parametrized over the five choices, one minute in all, settings round trip and validation).

### Sprint 1 — Order timing (built on `dev` branch `feat/guardrail-order-timing`)
- Settings `guardrail_timing_enabled` (default off) and `guardrail_timing_interval_min` (3 or 5, default 3), snapshotted on the session at create like the other guardrails.
- `guardrail_service.check_order_timing` / `enforce_order_timing` / `timing_window_status`: window test `ts % interval >= interval - 10 or ts % interval < 10`. Replay uses the session clock; paper and real use the wall clock (IST as UTC). 403 detail `GUARDRAIL:TIMING: ...`, shown as an "Outside Order Window" toast.
- Gated at the route level only (never in `order_service`, `_update_order_locked`, `_cancel_order_locked` or the strategy exit functions): place order, buy / sell, update, convert, split, bulk-update-sl, bulk-convert, strategy start / price / size, and the desktop bulk and target-profit routes.
- AIHelper sends `X-Order-Source: aihelper` (`aihelper/services/backend_client.py`); `app/order_source.py` keeps it for the request. The header is a courtesy for the owner's own tooling, not a security boundary.
- The desktop snapshot has `guardrails.timing: {enabled, interval_min, allowed_now, seconds_to_window}`.
- Settings UI: website Settings > GuardRails (ORDER TIMING) and the desktop GuardRails & Block form.
- Tests: `backend/tests/test_guardrail_timing.py` (46), `windowsapp/src/guardrailSettings.test.ts`, `guardrailFeedback.test.ts`. Not built yet: the "orders open in N s" countdown hint.

### Sprint 2 — Dynamic guardrails (in-session toggles) (built on branch `feat/guardrail-dynamic-toggles`, on top of Sprint 1)
- A **Guardrails (n) ▾** dropdown with tick boxes in the trading header while a session runs or is paused (website and webapp: next to BLOCK; Windows app: next to the Block button). Rows: Cooldown, Ban, Max size, Max per entry, Min gap, Order timing. Switching one **on** applies at once; switching one **off** asks "Turn off X?" first.
- Applies to **this session only**: the toggle sets the session's own `guardrail_<name>_enabled` flag (so no check site changed) and records it in `session.guardrail_overrides`; the saved user settings are never touched and the next session starts from them.
- A **BAN that has fired cannot be switched off** (the row is locked, the backend answers 409). A BAN may be switched on or off before it fires.
- Resume: overrides are saved on the Sessions row (`guardrail_overrides`, all session types) and re-applied after the user's settings are re-read (`apply_overrides`).
- API: `PUT /api/guardrails/session` `{session_id, guardrails: {name: bool}}` (own sessions only; an unknown name changes nothing, 400); desktop `PUT /api/desktop/v1/trading/{sid}/guardrails/active`. `GET /api/guardrails/status` and the desktop snapshot carry `active`.
- Code: `guardrail_service.TOGGLEABLE / set_guardrail_active / apply_overrides / guardrail_flags`, `routers/guardrails.toggle_session_guardrails`, `shared/GuardrailMenu.tsx`.
- Tests: `backend/tests/test_guardrail_toggles.py` (14), `windowsapp/src/guardrailMenu.test.tsx` (3).
- Dropped from Sprint 1: the "orders open in N s" countdown. The refusal already says "opens in Ns". Still not built: a Playwright spec for the settings tab and the dropdown.
### Sprint 2 change — only Order timing is dynamic (owner's requirement, 2026-12-03; branch `feat/guardrails-dynamic-only`)
The dropdown originally let a session switch off all six guardrails. Only **Order timing** may now be switched in a session; **Cooldown, Ban, Max size, Max per entry and Min gap** are fixed from the session's start (the saved Settings) and the dropdown shows them locked. Backend: `guardrail_service.FLAG_NAMES` (what is reported), `DYNAMIC = ("timing",)` (what can change; `TOGGLEABLE` is now the same tuple); `PUT /api/guardrails/session` and the desktop `guardrails/active` answer 409 for a fixed guardrail (nothing in the request is applied), 400 for an unknown name; on resume `apply_overrides` ignores saved overrides for guardrails that are no longer dynamic, so an older session that had Ban or Min gap switched off comes back with them on. The "a fired BAN cannot be switched off" rule is now covered by Ban being fixed. Frontend: `GUARDRAIL_MENU_ITEMS` has `dynamic`; `shared/GuardrailMenu.tsx` locks the rest (the `banActive` prop is gone). Website and Windows app (needs a Windows rebuild).
### Sprint 3 — Block Rectangle (built on branch `feat/guardrail-block-rectangle`)
Decisions from the owner: it refuses **the same actions as Order timing** (placement and edits, including closing orders; Flatten / Exit All, cancels and AIHelper still work; placed stoplosses, targets and strategies execute); **the drawn chart decides** when it lifts and the block applies to every instrument; drawing starts from a **button in the Guardrails menu**.
- **Draw:** Guardrails menu > *Draw block rectangle*, then pick the ordinary Rectangle tool and draw the box on any chart (KLine or Lightweight, website, webapp or Windows app) around the current price. The chart saves the rectangle as a normal drawing, so the box stays visible; the host sends its top, bottom, chart (underlying, CE or PE with strike and expiry) and candle length to the backend. One box per session; a new one replaces the old; *Remove block* clears it.
- **Draw-time check:** the last price of the drawn chart's right (underlying, CE or PE) must be inside the box, otherwise 400 "The price must be inside the box when it is drawn". A fired BAN refuses a new box (409).
- **Block:** `check_block_rect` runs with Order timing at the same route gates (`enforce_order_timing`), with the same AIHelper exemption. Reason `GUARDRAIL:RECTANGLE: ...`.
- **Lift:** `on_block_rect_tick` follows the drawn chart's bars from the tick path (both the simulated and the real tick functions); when a new bar starts, the previous bar's **close** is judged: above the top or below the bottom lifts it (a close exactly on the edge, or a high or low poking out, does not). Stepwise has no tick after the last one of a bar, so `on_block_rect_bar_paused` judges the closed bar at the pause when the chart interval equals the stepwise bar. A lift emits `block_rect_lifted`, saves the session and shows a toast.
- **State:** `session.block_rect` is saved on the Sessions row and restored on resume while active; `GET /api/guardrails/status` and the desktop snapshot carry `block_rect`.
- **API:** `PUT/DELETE /api/guardrails/block-rect`, desktop `PUT/DELETE /api/desktop/v1/trading/{sid}/guardrails/block-rect`.
- **Code:** `guardrail_service` (Block Rectangle section), `routers/guardrails.py`, `shared/charts/blockRectArm.ts` (arming; reported from `KLineChart.tsx` `onDrawEnd` and the Lightweight controller `finish`), `shared/GuardrailMenu.tsx`.
- **Tests:** `backend/tests/test_guardrail_blockrect.py` (27), `windowsapp/src/blockRectArm.test.ts` (5).
- **Not built:** the drawn rectangle is not recoloured red while active (the Guardrails button turns red and lists the limits instead); deleting the drawn rectangle from the chart does not clear the block (use *Remove block*).

### Sprint 4 — Label before restart guardrail (built on branch `feat/guardrail-label-gate`)
Decisions from the owner (2026-12-03):
- **Settings:** `guardrail_labels_sim`, `guardrail_labels_stepwise`, `guardrail_labels_paper` (tick boxes in Settings > GuardRails and the desktop GuardRails & Block form, default off). Real is never gated and never counted.
- **What blocks:** starting a new session of a ticked type is refused (403 `GUARDRAIL:LABELS: ...`, naming the sessions) while an earlier **finished session of the same type** has a **closed round trip without a label**. Open positions, sessions without trades, sessions still running or paused, practice runs, shared and swing sessions never block. Resuming a session is not a new start.
- **How far back:** only sessions created **after the type was switched on**. The server stores `guardrail_labels_<type>_since` (epoch ms) when the box goes off to on and clears it when it goes off, so old history never locks the owner out.
- **Label rule:** the same as the day score's `pending_labels`: a closed cycle with no label. Code: `label_gate_service`, enforced at `routers/simulation.py` start, `desktop_replay` start and the desktop paper start.
- A storage read failure lets the start through (logged): an outage must not lock trading.

### Sprint 5 — Restart script (built on branch `feat/reset-sessions-script`)
Decisions from the owner (2026-12-03):
- `scripts/reset-sessions.py --email|--user-id --type sim|stepwise|paper (repeatable) --from DATE --to DATE`; the dates are **market dates**, inclusive. `real` is refused.
- Read-only listing by default; deleting needs `--backend-stopped` and a typed confirmation; a verified backup is written first (`--no-backup` for admins), using `ddb_maintenance`.
- Deletes the sessions with their trades, orders, strategies, labels, behaviour marks, snapshots, video links, what-ifs and AI records; rebuilds the shared simulation wallet for the affected days, clears the paper wallet entry and the stored day scores of days left with no session. Notes, TODOs, drawings, Deep Dive marks and Patterns are kept.
- The user is given by `--email` (resolved through `Users.EmailIndex`, like `cleanup-real-session.py`) or `--user-id`; there is no unique user name to look up.
- **Built:** `backend/app/services/label_gate_service.py`; the check runs in `routers/simulation._enforce_labels_before_start`, called at the top of `start_with_paper_claim` (sim and stepwise) and before the paper claim when the paper context is new (an existing paper session is a resume); `desktop_trading` start and resume reach it through the same function. Website Settings > GuardRails has a LABEL BEFORE RESTART section and the desktop form three tick boxes; the refusal shows as a "Label Trades First" toast on the website. Tests: `backend/tests/test_guardrail_labels.py` (25), `windowsapp/src/guardrailSettings.test.ts`.
- **Not covered:** a session left running (not stopped) never counts, so stop a run to have it checked; with several server processes only the process holding a session knows it is running.
- **Built:** `scripts/reset-sessions.py` with `ddb_maintenance.list_sessions_between`, `restart_extras` and `restart_inventory` (wallet and day-score changes are part of the backup, so a restore brings them back; `session_inventory` no longer scans `WalletLedgers` for non-Real sessions). Usage and what is kept: `docs/ddb-maintenance.md`. Tests: `backend/tests/test_reset_sessions_script.py` (17, Moto).
- **Not covered:** the legacy `Wallet` table is left alone; the confirmation is typed (`reset N`), there is no interactive picker.

### Sprint 6 — Scripts review and the admin Scripts page (built; PRs: review #961, Scripts page `feat/admin-scripts-page`; the owner's acceptance is section F of `docs/phase28-manual-acceptance.md`)
Decisions from the owner (2026-12-03):
- **Read only.** The page lists scripts, never runs one. Each entry has a tooltip summary, details, what it needs (backend stopped, venv, a built app), a safety badge (read-only, writes, destructive), example commands to copy and links to the docs. Scripts stay on the command prompt.
- **Admin only, on every client.** Website and webapp (Settings > Scripts tab, shown when `is_admin`) and the **Windows app** (Settings > Scripts, same shared component and the same data). Backend: `GET /api/admin/scripts` and `GET /api/desktop/v1/settings/admin/scripts`, both behind the admin check (403 otherwise). The desktop settings request has no path allow-list in Rust, so no Rust change.
- **Separate process: possible, not needed.** A read-only catalogue needs no process of its own; the catalogue file (`scripts/catalogue.json`) could be served by a small FastAPI app on another port later (like `aihelper` on 8701) with the same admin check.
- **Kept true by a test:** every file in `scripts/` needs a catalogue entry, every entry a real file, and every example must start with its own file name.
- **Review (done 2026-12-03, PR `feat/scripts-review`; full table in `docs/scripts-review.md`).** Python scripts import and call current code and all 20 with argparse start with `--help`; the 20 shell scripts parse and use the documented ports. Findings and what was done: four scripts built their own database client from the old `[aws] url / access_key` keys (and `setup-dynamodb-tables.py` hard-coded port 8000), so `DYNAMODB_LOCAL_ENDPOINT` was ignored; they now use `app.services.db` and print their target (fixed, checked against Moto); `import_kotak_orders.py` is obsolete (legacy `Wallet` table, no `created_at` or broker projection; marked, not fixed); `dynamodb-export-import.py` is superseded by `backup-ddb.py`; three docs named scripts that do not exist (fixed or annotated); 18 scripts were in no doc. The 44 `.mjs` files (42 checks, 2 fixtures) were each run once: 31 pass (two needed a fix: a moved CSS path, and a missing `import.meta.env` define), 11 **need an update** because the app's screens changed since they were written (listed with the failing step; not rewritten blindly). Running them needs `PLAYWRIGHT_MODULE` pointing at `playwright-core/index.mjs`, `windowsapp` dependencies installed, and for the desktop ones a fresh `windowsapp/dist`.

### Sprint 5b — Replay / Stepwise wallet chain (found 2026-12-03, built)
A simulation day's wallet is seeded once from the previous day's balance. The restart script (Sprint 5) set each emptied day back to its own opening balance, which already contained the deleted days' profit and loss, and left later days with the old seed. Checked on a copy of the owner's database: nine days from 2026-10-30 to 2026-12-01 sat at ₹20,809 to ₹24,908 where ₹12,500 / ₹12,000 was expected. Fix: `scripts/repair-sim-wallets.py` (list, then `--apply` with a verified backup; a day set by hand keeps its amount, a day's own trades are kept) and `reset-sessions.py` re-chains from the first deleted day after it deletes Replay or Stepwise sessions. Tested on Moto and on the copy (apply, consistent, restore).

### Sprint 5c — Fresh start for Replay / Stepwise (requested 2026-12-03, built)
The owner wants to restart the simulation from a date (June 1 was the example) with a new capital and have profit and loss stack as they move forward. Wallets after that date already exist with seeds frozen at creation, and some were set by hand, so re-chaining alone (Sprint 5b) would restart the stack at each of them. `reset-sessions.py --fresh-wallets` (Replay / Stepwise only) deletes the sessions, then removes every Replay / Stepwise wallet after `--from` on days with no remaining Replay / Stepwise session (including hand-set ones; the list is shown before the typed confirmation); days that keep a session are re-chained. The wallet on `--from` stays; the owner sets the capital on it in Settings. Two backups (sessions, then wallets).

### Sprint 7 — Separate Replay and Stepwise wallets (requested 2026-12-03, built on branch `feat/separate-stepwise-wallet`; Replay / Stepwise / Paper only, not a real-trading path)
Replay (`session_type` `sim`) and Stepwise shared one dated wallet, `sim:<date>`; Paper already had `paper:<date>`. Stepwise now has its own, `stepwise:<date>`, and Replay keeps `sim:<date>`. Each kind carries forward only from its own earlier days (`practice_wallets.previous_balance` looks at its own prefix) and starts at the default ₹1,50,000 when it has none; a reset, a start/reset handshake (`begin_start` / `confirm_start`) and the "wallet is locked while a session runs" check (`blocked`) are per kind.
- **No migration.** A session keeps the ledger id saved on it; one saved before this change (no id) stays on `sim:<date>`, so resuming or deleting it still hits the Replay wallet. Only Stepwise sessions started after the change use `stepwise:<date>`.
- Backend: `practice_wallets.kind_for` maps mode `stepwise` to `stepwise`, plus `kind_for_session_type` and `ledger_kind_of`; session start (`routers/simulation.py`, `services/simulation.py`) gives a new Stepwise session `stepwise:<date>`; `wallet_service.recalculate_sim_ledger_for_date(user, date, kind)` rebuilds from the sessions on that ledger; the order paths pass the kind from the session's ledger id.
- Website and webapp: the wallet beside the controls and Settings > Wallet follow the Replay / Stepwise start switch (remembered in `startStepwiseMode`) and show `REPLAY WALLET` / `STEPWISE WALLET`. The Windows app already sent `desktop_mode=stepwise`; no desktop code change. The phone app has no wallet screen.
- Scripts: `reset-sessions.py` removes / re-chains each selected kind from its own first day (`--type stepwise` touches `stepwise:` wallets and any legacy Stepwise sessions on `sim:`); `repair-sim-wallets.py --kind stepwise`; `ddb_maintenance` has `session_ledger`, and `sim_chain_changes`, `sim_wallet_days`, `fresh_wallet_days` take a `kind`.
- Tests: `test_dated_practice_wallets.py` (separate wallets, per-kind carry, blocked, recalculation, new session ledger), `test_sim_wallet_chain.py::TestSeparateStepwiseWallets`.

### Sprint 5d — Fresh start with no sessions left, and a restore check fix (2026-12-03, built)
`reset-sessions.py --fresh-wallets` used to stop with "No matching sessions." when the sessions were already deleted by an earlier restart, leaving the old wallets (the owner's copy had 77 Replay wallets, 74 after 2026-06-01). It now still removes the wallets of the listed types after `--from` (confirmation `fresh N`, its own verified backup); with nothing to delete it says "Nothing to remove." Also found on the owner's DynamoDB Local data: a restore could report "Restore verification failed" when a number came back as `10500` for a stored `10500.0` (same value). `ddb_maintenance.restore` now compares numbers by value (`same_item`) in its conflict check and its verification.

### Sprint 8 — Desktop Settings clean-up (requested 2026-12-03, built on branch `feat/desktop-settings-ui`; Windows app only, needs a rebuild)
The Windows Settings showed every tab as a flat two-column grid of mixed checkboxes, selects and numbers, and GuardRails as 25 fields with checkbox labels up to 200 characters. GuardRails is now one card per guardrail (Block, Cooldown, Ban, Max size, Max per entry, Minimum gap between entries, Order timing, Label before restart) with the enable switch in the card header, short labels with the explanation as a hint, the fields of an off guardrail greyed out, and only the amount that matches the Percentage / Value mode shown. Every other tab (General, Trading, Analytics, Strategies, Desktop Options, Sharing, Drawing & Display, Admin, Profile) uses the same cards and rows, Order sizing shows its presets as an L / M / H table, and trade labelling is one row per session type. Same settings, same saved keys and payloads, no backend or website change. Building blocks: see `docs/architecture-frontend.md`.

### Deep Dive Mark days: market holidays are closed (owner's request, 2026-12-04)
The Mark days calendar offered every weekday before today, so a market holiday could be picked (the server already refused it on save). The calendar now shows holidays struck through on a red tint with no B / S buttons, they cannot be selected, and "Latest" skips them. The list comes from `GET /api/deep-dive/holidays` (the built-in NSE list plus holidays added at run time with `/api/admin/holidays`); the shared client has `holidays()`, so the website, webapp and Windows app all get it (the desktop route allowlist in `lib.rs` and `patternsApi.ts` has the new path, so the Windows app needs a rebuild). If the list cannot be read the calendar behaves as before. Code: `shared/deepdive/calendar.ts` (`pickableDay`, `lastPickableDay`), `ui/DiveCalendar.tsx`, `ui/DateMarking.tsx`.

### Sprint 9 — Admin Holidays screen (owner's request, 2026-12-04, branch `feat/admin-holidays-ui`)
**Requirement:** an admin can add market holidays from the UI, see the holidays of the current year, and change them if required (until now only `curl` against `/api/admin/holidays` could do it).

**What was built** (website, webapp and Windows app; admin accounts only, a normal user sees no tab):
- A **Holidays** tab in Settings, after Admin and before Scripts (`shared/admin/HolidaysAdmin.tsx`, one screen for all hosts; the host passes a `HolidayApi` of `list / add / remove`).
- **List:** the holidays of one year in date order, opening on the current year, with ‹ › to look at other years and a **This year** button. Each row has the date and weekday, a **source** badge and the reason. Past days are dimmed. A year the built-in list does not cover (the list is typed in by hand each year, so 2027 has none yet) shows a notice saying every closure has to be added here.
- **NSE list** rows (the built-in `NSE_HOLIDAYS`, part of the code) are shown but cannot be edited or removed. **Added** rows come from `DATA_DIR/holidays.json`: the reason is an editable box with a **Save note** button (Enter also saves), and **Remove** (after a confirmation) turns the day back into a trading day.
- **Add form:** a date and an optional reason (100 characters). The button says **Update note** when the date is already an added holiday (adding the same date again changes its note, there is still one row per date). A weekend, a date already in the NSE list, or a half-typed date is explained under the form and the button stays disabled; the server checks the same rules.
- The change applies at once, with no restart, to everything that asks `is_trading_day` or reads the list: Browse, backtests and prior-trading-day lookups, Deep Dive (its Mark days calendar from the section above), option expiry shifts. Sessions already saved for that day are not changed or deleted.

**Backend** (`routers/admin.py`, `routers/desktop_settings.py`):
- `GET /api/admin/holidays` keeps `added` and `built_in` and now also returns `all`: one merged, date-sorted list of `{date, note, source}` (`source` is `nse` or `added`; an added date that is also in the NSE list is shown once, as added).
- `POST /api/admin/holidays {date, note}` now answers **422** for a weekend (the market is closed anyway) and **409** for a date already in the NSE list; it is still an upsert, so posting an added date again edits its note. `DELETE /api/admin/holidays/{date}` is unchanged (it never touches the NSE list).
- The Windows app reaches the same three routes through its settings transport: `GET/POST /api/desktop/v1/settings/admin/holidays` and `DELETE .../admin/holidays/{date}`, admin only (403 otherwise). That transport takes any `admin/...` path, so there is **no Rust allowlist change**; the new tab is TypeScript only, but the Windows app still needs a **rebuild** to show it.

**Not built / limits:** an admin cannot remove or override a day of the built-in NSE list (a wrong entry still needs a code change); a day cannot be moved to another date (remove it and add the new one); the file is per machine (`DATA_DIR/holidays.json`), so with several backend machines each one needs the same change, as before; there is no history of who changed what (the backend logs each add and remove with the admin's id).

**Tests:** `backend/tests/test_holiday_overrides.py` (merged list and sources, note update keeps one row, weekend 422, NSE day 409, desktop routes do the same), `test_shared_desktop_settings.py` (desktop routes refuse a non-admin); `windowsapp/src/holidaysAdmin.test.tsx` (model helpers, server wording of an error, screen render), `scriptsCatalogue.test.tsx` (tab list); website Playwright `frontend/tests/phase22/admin-holidays.spec.ts` (no tab for a normal user; list, weekend refused, add, edit note, built-in rows have no Remove, remove); `scripts/desktop-settings-ui-check.mjs` now covers the Holidays tab at 1100 and 700 px.

## Charts: Day / Week candles and scroll-back (owner's requirement, 2026-12-05; Sprints 10 to 12)

**Requirement.** The static Daily scale chart of the Summary looked odd and could not be panned, given indicators or drawn on. Replace it with real, dynamic charts:
1. The **Underlying** chart (never CE / PE) offers **Day** and **Week** candle intervals, first in Notes and Summary, then in the other charts, on both the KLine and the Lightweight renderer. The static Daily chart is removed.
2. **Scroll-back like Browse**: scrolling left on an Underlying chart loads earlier days. CE / PE keep the Historical Days setting (1 to 5).
3. Depth: Week about two years, Day about 800 calendar days (the daily horizon of Browse).
4. The owner mainly wants Analysis and Patterns. The trading charts are a "maybe" (a previous weekly high / low and a breakout), so they come last, behind a fail-safe setting.

**Decisions.** Day and Week are a choice **local to the Underlying chart** (`dayWeek`), never the shared interval, so CE / PE, Snapshot and Label charts are untouched. Drawings are saved by instrument and scope with no interval, so a drawing made on 3m shows on Day and the reverse; on the Lightweight chart a drawing is shown on the bar that holds its time (snapping; the saved record is never changed). Week bars start on Monday 00:00 (IST-as-UTC; the epoch is a Thursday, so `candleBucket` in `shared/charts/chartInterval.ts` is not a plain floor). VWAP restarts every day, so it is not offered on Day / Week.

**Sprints** (each its own PR into `dev`):
- **Sprint 10 — Analysis (built).** Backend `browse/history`: intervals 10 and 10080 (Week, Monday-start bars built from the daily file, one page for the whole horizon, the week in progress `partial`), horizon 800 days for Day and Week, mirrored in `windowsapp/src/historyPaging.ts`. Shared: `shared/charts/chartInterval.ts` (labels, `candleBucket`, KLine period) and `shared/browse/underlyingPaging.ts` (first coarse page, `makeLoadOlder`: one request at a time, off for CE / PE and for Week). KLine `AnalysisChart` and the Lightweight `WebsiteAnalysisChart`: Day / Week in Notes and Summary (`dayWeek`), scroll-back on every Underlying analysis chart, markers and What-If on the right bar, the Daily scale chart and its tab removed from the Summary card and deck. Not a real-trading path.
- **Sprint 11 — Patterns, Chart Structures, Fine Structures, Deep Dive, Pattern Library (built).** The same Day / Week choice and scroll-back on the Underlying chart of: Analysis > Patterns (Trades vs Pattern comparison, both renderers), the Pattern Library (website pane and desktop), Deep Dive (Mark days, the day workspace and Compare, both renderers), Chart Structures (website modal gets a `3m / Day / Week` choice; desktop) and the desktop Fine Builder and Fine Search. **Day and Week are for viewing**: on a chart that takes marks (a pick), a click on a Day or Week bar marks nothing and the chart says "choose a minute interval to mark" (a mark would be saved at midnight and sit wrong on the minute charts); the page's own interval, saved with a pattern chart, is not changed by the choice. Shared pieces: `frontend/src/components/analysis/useScrollBack.ts` (the Lightweight hook that prepends older candles and keeps the view in place), the same `chartInterval` / `underlyingPaging` as Sprint 10, `dayWeek` on `DiveChartProps`. Not included: the website's **Fine Structures** builder (it rebuilds its chart on every load and its steps are minute bars; the desktop Fine Builder and Fine Search do offer Day and Week). Not a real-trading path.
- **Sprint 12 — Trading charts (planned, dev only).** Discovery first (what the candle interval drives in a session: bar-close hooks, Block Rectangle, Order timing, AIHelper). The host owns the merged series; Day / Week is a non-live context view that stops at the previous trading day (no look-ahead in replay or stepwise). A fail-safe setting **History tools on trading charts**: **Off** (default) / **Replay, Stepwise and Paper only** / **All sessions including Real**. The owner runs real with it off and tries paper with it on. It does not affect Analysis, Patterns, Chart Structures, Deep Dive or Browse. Real-trading code stays on `dev` until the owner's replay, paper, then real try.

**Risks of the trading charts (why Sprint 12 is last and gated).** Two writers on one live series (older pages and ticks), bar-close guardrails that depend on the chart's bars, look-ahead in replay, per-tick indicator cost, broker and history-pool load from long scrolls, actions that read the displayed candles, a stale non-live Day view left on screen, memory growth, and the IST-as-UTC and 3-minute alignment invariants (the Week bucket must never touch the minute bucketing). The full list and mitigations are in the approved plan.
