# Phase 27: Manual acceptance (owner)

**Status (2026-11-21): every sprint is merged to `dev` (S1 #905 to S7 #911); nothing below has been tried by the owner yet.** Tick each item when tried. The sections follow the sprints of `docs/spec-phase27-implementation-plan.md`; a section is added when its sprint merges. Website and webapp come from `dev` after a redeploy; the Windows app needs a rebuild when a sprint changes a Rust allowlist.

## A. Lightweight drawings shared with KLine (S1, real-trading chart: dev only)
Status: merged #905 (S1), waiting for your try.
1. Browse, KLine: draw a Horizontal line, a Trend line and a Text. Switch Settings > Trading Chart to Lightweight: the same three are on the Browse chart.
2. Browse, Lightweight: draw a Fib Retracement and a Rectangle. Switch back to KLine: they are there.
3. Delete one drawing in Lightweight: it is gone in KLine (and the other way round).
4. Change the candle interval in Browse: the drawings stay (they no longer belong to an interval).
5. A drawing that was kept only in this browser before (made in Lightweight Browse, Day or Swing) is copied up once and then shows in KLine.
6. Day chart in a replay, then paper session (Lightweight): draw, reload, the drawing is still there. Check the chart still updates on every tick. Swing chart: a line drawn on a swing contract in KLine shows in Lightweight and the other way round; it is the same drawing the Day chart shows for that contract.
7. Only after 1 to 6 on replay and paper: one try in a real session.

## B. Analysis Maximize (S2)
Status: merged #906 (S2), waiting for your try. Website, webapp and Windows app (a Windows rebuild picks up shared code).
1. Analysis, open a day: there is one Maximize button at the right of the tab bar (Trades, Label Trades, Walkthrough, What If), and none inside the tabs.
2. Maximize on Trades: the day fills the window (the Windows app keeps its top bar); the trade list, the journey chart and the chart panel are all reachable.
3. While maximized, switch to Label Trades, Walkthrough and What If: it stays maximized; Underlying and strike charts are stacked, with Prev / Next working.
4. Restore, or Esc: back to the day list with the same filters and the same day open. Esc inside a maximized chart only returns that chart first.
5. A chart's own Maximize (KLine) still works inside the maximized card.
6. Phone: Label trades, Walkthrough and What If look as before (no Maximize button).

## C. Group tab (S3; the live popups are real-trading screens: dev only)
Status: merged #907 (S3), waiting for your try. Website, webapp and Windows app (a Windows rebuild picks up shared code).
1. Pattern Library > Deep dive > a strategy with at least two tags, marked on several days > Results: a **Group** button beside All / Buy / Sell.
2. Group: pick tag A and tag B. Check the numbers on a few days by hand: only days where both tags are marked count; "n not counted" lists the others and says which tag is missing.
3. "When A was valid, B was valid x% (n of m)" matches a count of the days where A is Valid. Swap A and B and the conditional lines swap.
4. Click a cell (for example "both valid"): its days are listed; click a day and it opens in the in-depth step.
5. The Group side buttons (All / Buy / Sell) change the counts. A strategy with fewer than two tags says "Group needs two tags".
6. Label a trade in Label Trades (Analysis): pick the expected category and strategy of that deep dive; the panel has a **Group** button, on the position's own side. Same on the live popup in a **replay** session first, then paper, then one real session (the popup is the real-trading screen).
7. Saving a label with the Group view open changes nothing in what is saved.

## D. Compare tab (S4)
Status: merged #908 (S4), waiting for your try. Website, webapp and Windows app (needs a Windows rebuild for the shared code).
1. Pattern Library: a **Compare** tab beside Deep dive. With no marked days anywhere it says "Nothing to compare yet".
2. Two panes. Pick a different strategy in each, and a marked day in each (newest first). The day's chart shows with its marks.
3. Switch pane A to CE and pane B to PE (for example a Buy day on CE and a Sell day on PE): each uses the strike saved with that day. A day with no saved strike shows a preview strike and the note says so.
4. Change the candle interval on one chart: the other pane keeps its own, and the chart in Analysis or in Deep dive is not changed.
5. Maximize one pane: the other hides; Restore brings both back. Try it on both chart renderers (Settings, Analysis and Patterns chart).
6. Nothing is saved: open the same strategy in Deep dive afterwards, its days are unchanged.
7. A strategy shared with you can be compared too (it is marked "(shared)").

## E. Notes and TODOs (S5)
Status: merged #909 (S5), waiting for your try. Website, webapp and Windows app (needs a Windows rebuild: new analysis routes). The phone has no Notes tab yet.
1. Analysis, open a day: a fifth tab **Notes** after What If.
2. Write in the four boxes and wait a second: "Saved" appears. Reload Analysis and open the same day: the note is there. Clear all four boxes: the note is removed.
3. Type in a box and switch to Trades at once: come back, the text was kept.
4. Add a TODO. Open **the next trading day** (or any later one): the TODO is there, marked "from <date>", at the top.
5. Mark it **Working on it** on the next day, then **Improved** on a later one. On days after that it is gone; on the day it was closed it still shows as Improved; on the day it was Working it still shows as Working (reviewing an old day shows it as it stood then).
6. **Review**: the totals match, the week table counts written and closed per week, and each TODO's history reads "14 Oct: Open → 16 Oct: Working on it → ...".
7. Label Trades on a day that has open TODOs: a banner above the form lists them (read only). Change a status in Notes and the banner follows when you reopen the tab.
8. Delete a TODO: it asks, then it is gone from the day and the review.
9. Delete a session from Sessions: the day's note and TODOs stay (they belong to the date, not the session).
10. A day shared with you does not show the Notes tab.

## F. Day score and system habits (S6, S7)
Status: merged (S6 #910, the backend and the session-create snapshot, real-trading path: dev only; S7 #911, the screens). Needs a Windows rebuild (new analysis routes). The phone shows the System habits but no chip or breakdown.
S7, the screens (website, webapp, Windows app):
- Analysis, a day whose trades are all labelled: a chip **Score nn** next to the "n/n labelled" badge (green 75+, amber 50 to 74, red below), on the card and, once any card has scored the day, in the list.
- Open the day, Notes tab: **Day score** first: the score, "A plain day 60", each rule with its points and what was found, the lowest point of the day against the limit, and a yellow note if the limit is estimated or candles were missing.
- A day with a trade not yet labelled: no chip; the Notes tab says how many trades still need a label. Label them in Label Trades, go back: the score is there.
- Habits (Stats): a **System** filter beside Entry and Exit with the three calculated habits, each with the usual Costly / Rewarding verdict, deep dive and compare. They cannot be archived (Manage questions does not list them).
- Stats > Behavior > Day P&L path: the metric **Day score (0 to 100)** plots your scored days over the range; it may take a moment the first time (it scores up to 31 new days per round, then say "more days still to score"; choose the metric again to continue).
- **One score per session type (2026-11-22).** A date with a Paper session and a Replay run: the Paper card scores only its Paper trades ("Day score · Paper" in the Notes tab), the Replay card its own; label the Replay trades and that card scores too, without changing the Paper score. The Summary shows a chip per type ("Replay", "Paper") when a day has both. Old scores stored before this change are not shown until a card is opened (then they are worked out again).
- Tell me if a day's score or one of the three system habits does not match what you remember: the weights are a first guess and are all in `CONFIG` in `day_score_service.py`.

S6, the backend and the guardrail snapshot (use the website's address bar while signed in, or the browser's Network tab):
1. Start a **replay** session (Day, any date), trade a little, Stop. In DynamoDB the session's `Sessions` row has `guardrail_limit_snapshot` with your Guardrail BAN % and whether the ban was on. Then paper, then one real session: the same.
2. Change the BAN % in Settings, then resume a paper or real session from before: the row still has the old value (the limit does not follow settings).
3. A session from before this change has no such field; the score uses a fixed 12 % and says `limit_source: estimated`.
4. `GET /api/analysis/day-score?date=YYYY-MM-DD` for a day whose trades are all labelled: `status: scored` with a score and five items; with one trade unlabelled: `status: pending_labels` with `labelled` and `closed`; a day with no trades: `no_trades`.
5. For a day you remember: check each rule against your trades (a repeat loss within 9 minutes on the same contract, an add to a loser, a day whose closed P&L stayed above zero, one loss after three wins) and the drawdown against what the day really touched. Tell me which numbers feel too harsh or too soft: they are all in `CONFIG` in `day_score_service.py`.
6. Label or change a trade and read the score again: it follows. Delete a label: the day goes back to `pending_labels`.

## G. Notes chart and score rules (S8, S9)
Status: S8 merged #914 (the scoped drawings, shared with the trading chart's controller: dev only), S9 merged #915; waiting for your try. Website, webapp and Windows app (a rebuild picks up shared code). Not the phone.
1. Analysis, open a day, **Notes**: a header with the full date and the day's score, then the day's charts. On a date with two symbols there is a tab per symbol (both sessions' trades, replay, paper and real, together); with options the Underlying and the CE / PE chart show, with the buy and sell markers. Try on both chart renderers (Settings, Analysis and Patterns chart).
2. Draw a Horizontal line, a Trend line and a **Text** on the Notes chart; reload and reopen the day: they are there.
3. Open the same contract in the **Trades** tab, in Browse and on a live chart: the lines and the text you drew in Notes are **not** there.
4. A line you had drawn earlier on another chart (for example a support line from Browse) is on the Notes chart the first time you open that day. Delete it in Notes: it is still on the other charts. Reopen Notes: it does not come back.
5. A line drawn on the other chart **after** you opened that day in Notes is not added to it (the one limit of this design).
6. The note beside the Day score and the TODOs (two columns on a wide window, one on a narrow one); Maximize: the chart keeps a good height and everything still scrolls.
7. Day score: click a rule, for example "Drawdown against the guardrail limit": why it counts, how its points are set (the numbers match the score you see) and, for repeat entries, adding to a loser and one loss wiping the wins, the times it was found. Click again: it closes.
8. A day with no trades (or only a shared day) shows no chart and a plain message.

## H. Summary (S10 data, S11 screens)
Status: S10 merged #916, S11 merged #917; waiting for your try. Items 1 to 6 are the data (a request in the browser); items 7 on are the screens (website, webapp, Windows app; not the phone). Needs the backend from this branch (and a Windows rebuild for the desktop route).
1. Signed in on the website, open `/api/analysis/day-summary?start_date=<a month ago>&end_date=<today>` in the same browser (or ask for it from the Windows app later in S11). You get `days`, newest first, one per market date you traded, each with `symbols`, `totals`, `strategies`, `labels`, `best`, `worst`, `journeys`, `score` and `note`.
2. Pick one day and compare with Stats for the same single date and the same Mode / Type / Symbol: the trade count, win % and net P&L match; the Day P&L Journey end point equals the net P&L.
3. A day where every trade is labelled shows the strategy rows by name; a day with unlabelled trades has an "Unlabelled" row last. "plan_followed" counts only trades that have both an expected and an actual strategy.
4. A Strategy Practice run and a swing portfolio are not in the list.
5. `note` is `null` on a day you wrote nothing for; once you write a Context line in the Notes tab it appears here. `score` is `null` for a day whose score was never stored (open its Notes tab once), and the number after.
6. A range of more than 62 trading days returns the newest 62 with `truncated: true`.
7. Analysis page: **🧾 Summary** beside Stats (Windows app: the **Summary** button next to Sessions and Stats). It opens with your page's dates, or the last 14 days, and shows a card per trading day, newest first. Change From, Through, Mode, Symbol and the others: the cards follow, and the headline counts days, closed trades and net P&L.
8. A card shows the figures, the strategy table, "Labelled n of m" and plan followed, best and worst trade, the Day P&L Journey, and the day's note only on days where you wrote one (Context first). Compare a day with Stats and the Notes tab.
9. **Show charts**: the small daily chart of the underlying (the day highlighted) and the day's chart with a tab per symbol and the buy and sell markers. The lines, Risk Reward and **texts you drew in that day's Notes are there**, and there are no drawing tools (view only). A day whose Notes you never opened shows the other charts' lines instead. A stock or index shows the daily chart; anything without daily history just says so.
10. **Deck** (the switch at the top right, or "Open in deck" on a card): the newest day first with the charts large and the figures beside them. Previous / Next, the Left and Right arrow keys, Home and End and the strip of days move through it; Esc goes back to the list. Pick a symbol tab, then step: the same symbol stays while the day has it. Leave and come back later: the List or Deck choice is remembered.
11. A range with more than 62 days says how many are shown and asks you to narrow the dates. A failed read shows a plain message, not a blank page.
12. The phone has no Summary (as agreed). Real trading is untouched by this sprint.

## I. Default chart view: previous day from 14:00 to the selected date
Status: built on `feat/default-chart-viewport`, waiting for your try. Website, webapp, Windows app (a rebuild picks up the shared code) and the phone (a new APK). Every day chart opens on **the previous trading day from 14:00 up to the selected date**, not the last 150 bars or the whole data.
1. Trading chart (Replay, Stepwise, Paper): start a session on a day with a trading day before it. The first view starts at 14:00 of the previous trading day and ends at the newest candle. Pan, zoom and let ticks arrive: the view is not reset. Reload the page: the pane's saved range (website) still wins.
2. A Monday (or the day after a market holiday): the view starts at 14:00 of the last day that has data, not on the weekend.
3. Browse (website, desktop, phone), on both Lightweight and KLine: the same first view; scrolling back keeps loading older days and the view does not jump.
4. Analysis (Trades, Walkthrough, What If, Notes), Deep Dive, Compare, Practice review, Patterns, Chart Structures, Fine Structures: the same first view. A chart opened from a trade (Prev / Next in Label Trades, Practice review) still centres on that trade.
5. Still as before: the event **snapshot** charts (the last 90 minutes), daily (1D) charts, and a chart whose data has no earlier day (history set to 0 days: the selected day only).
6. The **Fit** button still fits all the loaded candles.
7. Live Browse on the phone and a live paper tile on the desktop follow the newest candle after the first view.

## J. Hide the tools list (Windows app, issue #926)
Status: built on `feat/tools-list-hide`, waiting for your try on Windows (a rebuild is needed).
1. Open **Tools**. Next to the view selector there is a **☰** button. Click it: the list of tools on the left (Trading Video Maker, Pattern Library, Chart Structures) goes away, the open tool uses the whole width, and the bar reads "Tools · <the open tool>".
2. Open the Pattern Library and Chart Structures with the list hidden: the charts fill the window and resize to the new width (no strip left on the right, no cut-off chart).
3. Click **☰** again: the list comes back and the charts shrink to fit.
4. Close and reopen the app (or switch to another view and back): the list is hidden or shown as you left it. The choice is local to the machine; the drawing-tools rail on a chart (✎) is separate and unchanged.

## K. Stacked or side by side in Pattern view (issue #928)
Status: built on `feat/pattern-chart-layout`, waiting for your try. Website, webapp and Windows app (a rebuild picks up the shared code). Each screen keeps the look it had until you choose; your choice is remembered in this browser (or this machine), one choice for all the screens below. The Deep Dive's in-depth step keeps its own, separate choice. Under about 1000 px wide the charts stack whatever you chose.
1. **From your trades**: pick a strategy and an option trade (an underlying-only trade has one chart and no switch). Beside "Save as pattern chart" there is **Charts: Stacked | Side by side**; it opens side by side. Stacked puts the underlying above the contract chart, each tall enough to read; the window scrolls if it is short. Pick another trade: the choice stays.
2. **Practice review** (an options day): the same switch above the two charts, side by side at first.
3. **Annotate** (website and Windows app), with CE / PE strike panes: the switch is in the chart area (website) or in the Mark bar (Windows). Website: Stacked is the old look (the underlying above the option panes), Side by side puts every pane in one row. Windows: Side by side is the old look (every pane in a row), Stacked puts them in one column.
4. **Saved charts** opened from the website's View tab: the same switch.
5. Maximize on a chart still works in both layouts; Restore brings both back. Marks, drawings and picking a candle work as before.

## L. Drawing tools on the website's Pattern Library, Chart Structures and Fine Structures (issue #927)
Status: built on `feat/pattern-pages-drawing-tools`, waiting for your try. Website and webapp (the Windows app already has the tools on its KLine charts; the phone still shows saved drawings read-only, as agreed). These pages are Lightweight only: they have no KLine mode on the website.
1. **Pattern Library > Create and View** (Annotate and Saved charts): every chart (the underlying and each CE / PE pane) has **Indicators ▾** (EMA 9/21, VWAP and Volume when the day has volume) and **Draw ▾** (Horizontal Line, Trend Line, Fib Retracement, Rectangle, Text, Buy Marker, Sell Marker, Risk:Reward). The old Draw menu, whose drawings vanished on reload, is gone.
2. Draw a line on the CE chart, reload the page and open the same day: the line is there. Open the same CE contract in Browse, Analysis or on the desktop: the same line. A line on the underlying does not appear on the option chart.
3. While a Draw tool is chosen a click draws; it never adds an Entry / Exit mark. With no tool chosen a click marks a candle as before; a click on a drawing selects it and does not mark. In View mode the marks cannot be changed, the drawings can.
4. **Chart Structures > Broad**: open a day's chart: Indicators and Draw in the chart's bar (the old EMA button is now in Indicators). Drawings are kept per instrument, as above.
5. **Chart Structures > Fine**: Builder, equity: tools on the chart; the "Clear" for the transition marker is now **Clear marker** (the drawings have their own Clear). Builder, options: the underlying, CE and PE charts each have the tools; a CE line is saved against the CE contract. Search: the result chart has the tools (an options result is drawn on the ATM contract).
6. Settings > Analysis and Patterns chart set to KLine does not change these pages (they stay Lightweight).

## M. Start screen recording with the session (issue #929)
Status: built on `feat/auto-start-recording`, waiting for your try (the Windows app needs a rebuild). Details in `docs/recording-metadata.md` ("Start recording with the session").
1. Settings > Analytics > **Start screen recording when a session starts**: off by default; tick it on the website and open the Windows app (and the other way round): the same value, it is saved with your user settings.
2. With it on, press **Start** on a Replay session (website, then Windows app): the screen-share picker opens straight away; choose the screen. The recording runs without pressing REC, and ends by itself about 10 seconds after the session ends; the video and `.rec.json` download as usual.
3. Same for Stepwise, Paper and Real (use paper first). Press Start, answer the picker slowly (a few seconds): the recording still starts.
4. Dismiss the picker (Cancel): the session still starts and the record line says "Recording did not start with the session. Use the record button to start it."; the record button still works.
5. Make the start fail (for example Real with no broker session, or an invalid date): no recording is left running.
6. With a recording already running, press Start for another session, and add a session to a group: no second recording starts.
7. A companion screen of the Windows app does not start one; with the setting off nothing changes.
8. Not covered: Strategy Practice starts and re-attaching to a running session.

## N. Desktop live ticks slow down (issue #925)
Status: built on `fix/desktop-live-tick-stall` (needs a Windows rebuild). From the attached backend log the server was healthy (the paper start took 0.65 s, wallet polls steady every 2 s); the delay was on the desktop. Changes: the 15 s health snapshot no longer runs inside the one-second tick loop (a slow snapshot froze ticks), a snapshot GET times out after 10 s and the live requests share one HTTP client, the per-tick SQLite write, the stream read and the renderer diagnostics run off the main thread, and the cache schema is set up once (WAL) instead of on every tick.
1. Start a Browse live session on screen 1, then Paper on a second screen with the same symbol. Watch both for 10 minutes: the paper ticks should move about every second like Browse. Change a strike on the paper screen while it runs: ticks on the other tiles keep moving.
2. If it still lags, send `%LOCALAPPDATA%\Trade Matangi Charts\logs\desktop-live.ndjson` (and `.previous`): look for `renderer:live_health_snapshot_slow` (a snapshot over 2 s) and `renderer:live_tick_drain_gap` (a gap over 3 s between tick reads).

## O. Category and strategy together in stats
Status: built on `feat/pattern-name-in-stats` (the backend is live after a deploy; the desktop needs a rebuild and the phone a new APK, but an old client keeps working and shows the strategy alone). A trade's name is "<category> <strategy>", for example "Opening Breakout"; with no category it is the strategy alone.
1. **Stats > Behavior** (website, desktop, phone): "Your expected strategy labels" and "Your actual strategy labels" list "Opening Breakout", "Trading Range Breakout" and so on, one row per category + strategy pair. Open a row: the trades listed are only that pair's. "Expected setup" in the Entries tab does the same.
2. A trade's detail shows "Expected: Opening Breakout · Actual: …".
3. **Summary** day cards and the Deck: "Strategies of the day" shows the pair; "plan followed" counts a different category as not followed.
4. **Trade History** (website and desktop): the Strategy column shows the pair of the closing trade. Swing Stats shows the pair in the cycle list and in the "expected pattern" / "actual pattern" groups.
5. The practice badge (toolbar and Analysis card) shows "Practice: <category> <strategy>".
6. Day score: a repeat entry after a loss counts only when the category and the strategy are both the same (scores are recomputed once).
7. Stats of a user with many labels now read every page (the totals used to stop at the first 1 MB).
To shorten long names ("Opening Category") use the rename script (section P).

## P. Rename or merge a category / strategy (script)
Status: built on `feat/rename-pattern-names-script`; usage in `docs/ddb-maintenance.md`. Try it on a copy of your data first (the local DynamoDB copy), then on the real one with a full backup (`scripts/backup-ddb.py`).
1. Dry run: `python scripts/rename-pattern-names.py --email you@x.com --kind category --from "Opening Category" --to "Opening"`. It lists the rows per table and changes nothing.
2. Stop the backend, run it again with `--apply --backend-stopped`, start the backend. Stats, Label Trades, Pattern Library, Deep Dive and a Strategy Practice review show the new name; the name lists have the new name and not the old one.
3. Do the same for the strategy ("Opening Breakout Strategy" to "Breakout"); Stats then show "Opening Breakout" (section O).
4. Run the same command again: it reports nothing to change.
5. Merge: rename one strategy to the name of another; the Deep Dive for the target has the days of both (a day marked in both keeps the target's), the risk/reward of the target stays.
6. Undo: `python scripts/backup-ddb.py restore data/backups/<file>.json --backend-stopped`.

## Q. Actual setup and guess accuracy (Stats > Entries)
Status: built on `feat/stats-guess-accuracy` (the backend needs a deploy; the website a redeploy; the desktop a rebuild; the phone a new APK; an older backend simply hides the new cards). A **right guess** is a trade whose expected and actual setup, category and strategy together, are the same ("Opening Breakout" expected and "Trading Range Breakout" actual is a wrong guess). A trade with no expected or no actual strategy is **not compared**.
1. **Stats > Entries** (website and desktop): below "Expected setup" there is now an **Actual setup** table, one row per actual category + strategy pair.
2. **Guess accuracy**: one row per setup with Compared, Right and Wrong buttons, Right %, Net when right, Net when wrong and Net total, the worst Right % first. A "Small sample" badge marks fewer than 30 compared trades. Open "N right" or "N wrong": the trades listed are only that setup's right (or wrong) guesses, and their count matches the button.
3. The switch **By expected setup / By actual setup** regroups the same trades: by expected tells you which setup you call wrongly, by actual which real setup you miss.
4. **Right guess versus wrong guess**: the totals with win %, mean, median, R and fees for Right guess, Wrong guess and Not compared; the three counts add up to the closed trades in the selection.
5. Change the date range or the session type: the cards follow the filters.

## R. Day score of a card follows its symbol and type (bug fix)
Status: built on `feat/stats-guess-accuracy` (backend deploy; the website a redeploy; the desktop a rebuild; the phone is not affected). Found 2026-12-01: two Real sessions of one date, NIFTY labelled and SENSEX not, and the NIFTY card's Notes tab said the day score waits for labels (listing SENSEX).
1. Analysis, the date with the two Real sessions: open the **NIFTY** card > Notes: the Day score is worked out and its chip shows, although SENSEX has unlabelled trades.
2. Open the **SENSEX** card > Notes: it says to label the SENSEX trades ("The score covers the Real SENSEX sessions of the day. Still without a label: Real SENSEX N") and lists only SENSEX trades. Label them in Label Trades, return to Notes: the score appears.
3. A Replay or Paper card of the same date is scored on its own type (as before) and its own symbol.
4. Stats trend and the Summary chips still use the whole type of a date (every symbol); on this date they stay "waiting" until SENSEX is labelled too.
5. Collapsed cards show a chip only after their score was read once (a date with a single symbol keeps its chip at once).

## S. A card's Notes chart shows only its own symbol and session type (bug fix)
Status: built on `fix/notes-chart-own-symbol` (website redeploy, desktop rebuild; no backend change). Found 2026-12-01: the NIFTY Real card's Notes tab drew the SENSEX Real buy and sell markers.
1. The date with a Real NIFTY and a Real SENSEX session: open the **NIFTY** card > Notes. The chart box says "The day's chart: NIFTY, Real", has no symbol tabs and shows only the NIFTY Real markers. The **SENSEX** card shows only its own.
2. A Replay or Paper card of the same symbol and date shows only its own type's markers, not the Real ones.
3. Drawings and texts made there are still kept in the day's Notes namespace, per contract.
4. **Summary** cards and the Deck follow the same rule (section T).

## T. Summary: a card per date, session type and symbol
Status: built on `fix/notes-chart-own-symbol` (backend deploy; website redeploy; desktop rebuild). Asked 2026-12-01: a date with two Real sessions (NIFTY and SENSEX) must show both, and Real and Paper stay apart.
1. **Summary > List** on the date with Real NIFTY and Real SENSEX: two cards one after the other, each with its own Net P&L, Strategies, "Labelled n of m", best and worst, Day P&L journey and score chip ("no score yet" until that symbol's Notes tab was opened). The chip in the header reads "Real · NIFTY".
2. A Paper session of the same symbol on that date is a third card, listed after the Real ones; nothing is added across them. The date's note is shown on the first card only.
3. "Show charts" on a card draws that symbol's daily chart and its own Underlying / CE / PE chart with its own markers, no symbol tabs.
4. **Deck**: it steps card by card (oldest date first; "Real · NIFTY · 4 of 9"), the strip dot's tooltip names the type and symbol, and the arrow keys and Home / End work as before.
5. The headline still counts a date once ("3 days · 9 closed trades · …").

## U. Desktop: "Unable to display this window (reading 'timestamp')" (bug fix)
Status: built on `fix/desktop-window-crash` (desktop rebuild; no backend change). Cause: the first view of a chart tile called `chart.scrollToTimestamp` before the chart held any candles (a tile restored with an expired contract or an ended session, whose candles arrive after it is drawn), which KLineCharts cannot do; found by reproducing it in `frontend/tests/phase22/desktop-empty-tile.spec.ts`.
1. Start the Windows app with the workspace that has the 26-Nov ended session and the 3-Dec contracts open: the window stays up (no "Unable to display this window"), tiles with data open on the previous day from 14:00 to the selected date, tiles without data are empty with their message.
2. Reload the window and start a Replay: same result.
3. If a tile still cannot be drawn, only that tile shows "This chart could not be drawn" with the message and a Retry; the toolbar and the other tiles keep working. Send `desktop-live.ndjson`: the `tile_render_failed` line has the stack.

## V. Drawings show no price on the price scale (change)
Status: built on `fix/no-drawing-price-tag` (website redeploy; desktop rebuild). Asked 2026-12-02: no drawing highlights its price on the price scale, on KLine or Lightweight, website or desktop.
1. KLine (website, webapp, desktop): draw a horizontal line and a rectangle (also a trend line, ray, Fibonacci, Risk : Reward), click each to select it: no coloured tag appears on the right-hand price scale or on the bottom time axis. The drawing and its handles are as before.
2. Lightweight (website Day / Swing / Analysis / Patterns): draw a horizontal line and a rectangle: no price tag on the right scale, no time tag on the bottom axis and no price text on the line. (The first version of this change, #950, left the time tags; they were removed on 2026-12-02.)
3. Order, stop, target and position lines still show their price on the scale (they are not drawings).

## W. Errors and guardrail blocks as toasts (change)
Status: built on `feat/toast-notifications` (website redeploy; desktop rebuild). Asked 2026-12-02: errors and block notifications appear as a toast that vanishes by itself, no OK button; website first, desktop too. Top centre, 5 seconds; a BAN keeps its corner notice.
1. Website: cause an error (for example place an order with the backend stopped): a toast under the header shows the source and the whole message, no button, and is gone in about 5 s. Two errors at once stack (three at most). Hold the pointer over one: it stays until you move away. Click one: the message history opens on it. The header shows only the ⚠ history button.
2. Website, replay: press BLOCK. A toast "Trading Paused · …" appears and goes by itself; there is no dimmed dialog and no "Got it"; trading is blocked as before and the BLOCK button stays. A BAN still shows the corner notice with minimise.
3. Desktop: the same three checks (a trading error, BLOCK in a replay, a BAN). The red line at the top left no longer appears; the error is in the toast and in the message history.

## X. Guess accuracy: what a guessed setup really was (change)
Status: built on `feat/guess-breakdown` (backend deploy; website redeploy; desktop rebuild; phone gets it too). Asked 2026-12-02: click a setup in Guess accuracy and see the breakdown by the setup it actually was, to find the costliest confusion.
1. Stats > Entries > Guess accuracy: every setup name has a ▸. Click one (for example Opening Breakout): a sub-section opens right under it and the rows below move down. It says "Most costly mix-up: actually … (n% of the money lost on wrong guesses)" and lists "Was actually …" setups with trades, share of wrong, net, per trade and win %, costliest first, the right guess last.
2. The nets of the rows add up to the row's right net plus wrong net (for example +₹2,015 and −₹5,019 for 6 right and 9 wrong).
3. Click a trade count in the breakdown: "Trades behind “Opening Breakout → Opening Reversal”" lists exactly those trades. Click the name again: the sub-section closes. Several can be open.
4. Switch to "By actual setup": the rows list what the trade was expected as. Same on the desktop and the phone.

## Y. Desktop Analysis cleanup (issue #974; Windows app and website)
1. Windows app, Analysis > Sessions: a **☰** button at the left of the top row hides and shows the dates panel. Hide it, pick nothing, close and reopen the app: it stays hidden. The open day's date, symbol and P&L show beside the button while it is hidden. There is no text "Sessions" button in the filter row any more.
2. Open a day > **Notes** > the chart's **Maximize chart**: the chart fills the whole window below the top bar, with nothing below it. Esc or Restore returns. Do the same with the day card's own Maximize on, and in Label Trades and a Summary chart.
3. Summary (website and Windows app), List and Deck: the day's figures and the P&L Journey are in a top row, the charts full width below. The chart tabs are **Underlying & CE / PE** and **Daily scale**; the Daily scale is large, with a pale blue band on the day and no solid red or green slab. In the Deck the chosen tab stays when you press Previous / Next.
