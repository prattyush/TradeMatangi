# Phase 24 — Trading Video Maker: manual acceptance

Needs a Windows desktop build that includes Sprints 1-4 (the CI job `Desktop Windows installer` builds it). Record the videos in the app or website versions that save the `.rec.json` (Sprint 1, on `dev` and `preprod`).

## A. Record (Sprint 1)
1. Replay: start a replay session, record about 10 minutes, take two trades, pause the recording once for about 30 s, stop. You should get `.webm` and `.rec.json` with the same base name.
2. Stepwise: record, press Next Bar a few times, take a trade, stop.
3. Paper: record a live paper session with one trade.
4. Real (on `preprod`): record part of a real-trading session with at least one trade.
5. Open a `.rec.json`: `events` has start/pause/resume/stop, `samples` has about one entry per second, and `videoDurationMs` is the recording time minus the pause.

## B. Tools menu
1. The view selector (top left) lists Workspace, Analysis, Swing and **Tools**.
2. Tools shows "Trading Video Maker". Switching to Workspace and back keeps what you chose.
3. The Tools view is not offered in pop-out screen windows.

## C. Cut to trades
1. Choose the replay `.webm`. The `.rec.json` beside it is found; the session, trades and the "In this video" count appear. The trade table matches Trade Analysis for that session (numbers, contract, entry/exit time, P&L %).
2. The blue bar shows the kept parts. Check one cut against your example: with 3-minute candles, a trade 09:30-09:38 starts at 09:27 and ends at 09:42.
3. Make the video and play the mp4: it seeks with the bar; each trade starts one candle before the entry and ends one candle after the exit; two close trades are one continuous part; the paused 30 s is not a problem.
4. The description lists `0:00 Introduction` and one line per trade with its P&L %. Click a time in the YouTube player after uploading, or compare with the mp4: each chapter lands a few seconds before its entry.
5. A `_description.txt` is saved beside the mp4.
6. Repeat for the stepwise, paper and real recordings.
7. If the video is slightly out of step with the trades, set "Shift video" (for example -3) and check the plan changes.

## D. Other paths
1. "Convert the whole recording to mp4" gives a seekable mp4 of the full length.
2. A recording with several sessions: choose All, then one session; the table, numbering and chapters follow the selection.
3. A video that has no `.rec.json`: the tool asks for it; "Convert" still works.
4. Connected to a server that does not hold the session: a clear message is shown instead of an empty table.
5. Cancel in the middle of a long cut: the job stops, no mp4 or `.trade-matangi-work-*` folder is left behind.
6. Saving to a full or read-only folder shows an error.
7. Time check: note how long a 1-hour recording takes (progress should move steadily) and the CPU use. If the machine has an NVIDIA, Intel or AMD GPU, note which encoder the result reports (it should say so after "Finished").

## K. Milestones risk switch (added 2026-11-16; website, webapp and Windows app)
Set Settings > General > P&L Display Mode to **Milestones** and note your GuardRails **Capital loss limit (%)** (Max loss), for example 6%.
1. Start a replay or paper session. With a small loss (under 3% of capital) the Day P&L pill and the chart label show a step ("—", "Loss 1/3"), the header is normal.
2. Take the day loss to **50% of Max loss** (3% of capital for a 6% limit; it counts realized and unrealized): the Day P&L pill, the right pane and the chart labels switch to **a %** that moves with every tick, the **header turns red**, and a warning notification says the loss is past 50% of Max loss. Order labels and trade history now show P&L, as in % mode.
3. Let the loss recover a little, to between 40% and 50% of Max loss (2.4% to 3% here): it **stays** in % mode and red. Recover below 40%: it goes back to Milestones, the header is normal and a notification says Milestones are back. Check the same during an open trade, not only after closing.
4. With P&L Display Mode set to Monetary or % of Capital nothing changes at 50% (no switch, no red header from this). The older GuardRails halfway alert still works as before.
5. **Exit-line preview:** in Milestones, with a small loss and a position open, place a stoploss whose fill would take the day total **below 50% of Max loss**: the line reads `SL <qty>` only. Drag it (or place another) so the fill would take the day total **past 50% of Max loss**: the line shows the percent label with the total loss % at the end (as in % mode); drag it back: plain again. A limit or target exit does the same; the order panel's compact popup stays short.
5. Do this on the website, the Windows app and, if you use it, the webapp.

## E. Recording stops with the session, and YouTube (added 2026-11-09)
Recording auto-stop (needs the build with #790):
1. Start a recording, start a replay or paper session, then press Stop on the session. About 10 seconds later the recording stops by itself, `video.webm` and `video.rec.json` download, and a notice says why.
2. Start recording with no session running and wait over 10 seconds: it keeps recording.
3. Stop a session and start another one within 10 seconds: the recording keeps going.

YouTube (each step becomes available as its PR is merged):
4. **Connect (built):** Tools > Trading Video Maker > YouTube > Connect YouTube; sign in, tick the upload permission; the card says connected, and still does after restarting the app. Disconnect returns to Connect.
5. **Upload (Y2, built):** make a short video (a few minutes), then in the YouTube card click Upload to YouTube..., confirm. The progress bar moves, the result shows the link; Open on YouTube opens it and the video is in YouTube Studio with the chapter description. Also try Cancel part-way, and unplugging the network for ~20 s during an upload (it should resume). If YouTube forces Private, the app says so. Upload a longer video (a few hundred MB) once to see the speed.
6. **Saved links (Y3, built):** right after the upload the YouTube card says "Link saved with N sessions" and the "Saved videos" card at the bottom lists it (title, visibility, date). Restart the app, open the same recording: it is still listed. Log in as the same user on another computer: also listed. A different Trade Matangi user cannot see it. Analysis: open Analysis (website and desktop), expand that day's session: a "Videos (1)" row appears above the trades; Open on YouTube works. For a Private video it says so. Change the video to Unlisted in YouTube Studio, then Play here shows the player on the website; on the desktop it should too, but YouTube can refuse embeds in the desktop window (error 153): report it if you see it, Open on YouTube still works. A session without a link, and a real session shared with you by someone else, show no Videos row. Make Unlisted: the Saved videos card (and the upload result, when the upload ended Private) has Make Unlisted. If the YouTube card says to disconnect and connect again, do that and tick BOTH boxes on Google's screen (upload, and manage your videos). Confirm; the video should become Unlisted in YouTube Studio and the label should change. Report the exact message if YouTube refuses. Add a link: in Analysis expand a day, open "Videos — add a link" (website and desktop), paste a youtu.be or watch address of a video you uploaded by hand: the title should fill in (not for Private videos), Add link, and Play here should show it once it is Unlisted. Remove link asks first and removes only the saved link (the video stays on YouTube). To test the failure path, stop the backend before an upload finishes: the card says the link could not be saved and offers Save link; start the backend and click it.
7. **Player (Y4):** the finished mp4 plays in the app, the seek bar works, and clicking a chapter time jumps to it.

## F. More symbols and volume (added 2026-11-10; website and desktop)
New symbols (#800):
1. In the symbol box type `naukri`, `sail`, `igl`, `coforge`, `ubl`: each appears under Equities (search matches the name and the NSE symbol). Pick one and load a chart for a recent trading day; candles appear.
2. `UBL`, `IGL`, `MGL`, `ATGL` have no options: the Options toggle is off for them. `NAUKRI` and `SAIL` do offer options, with expiries and strikes.
3. Do this once in each of the website, the desktop and the webapp.

Volume (#801):
4. Open a stock chart (for example `NAUKRI`) on the website, choose Indicators > Volume: a volume pane appears under the candles. Open an option chart: same. Open `NIFTY`: choosing Volume or VWAP shows nothing (the index has no volume).
5. Start a replay or stepwise session on an option for a day you have cached. Volume bars appear for the earlier candles; as new candles form during the replay each gets a volume bar that grows second by second. Pause and resume: no bar doubles. Change the candle interval: volumes still add up (the 3-minute bar equals the sum of its three 1-minute bars).
6. Same replay on the desktop (Indicators > Volume); also check a Swing chart on a stock (Volume appears with the daily candles).
7. Live and real sessions show history volume only; the forming candle has no volume yet. **Update (live volume step 1, Kite, dev only):** the backend now subscribes Kite in QUOTE mode and puts a per-second `volume` on stock and option candles, but the charts do not show it yet (the frontend handoff is a later step). To check the backend: start a **paper** session on a Kite stock or option in market hours with the backend log at INFO; there must be no `broker_error` or queue overflow, ticks keep arriving about as often as before, and orders, stoplosses and square-offs behave as usual. Set `KITE_STREAM_MODE=ltp` and restart to compare. If a live candle shows a huge or zero-only volume, report it.

VWAP and Lightweight volume (added 2026-11-14, `feat/vwap-volume-charts`):
8. KLine, stock or option: Indicators > VWAP draws a line **over the candles** (not in a pane of its own); Volume still has its own pane. On a daily (1D) Swing chart VWAP draws nothing. `NIFTY` offers neither. Do this on the website, the desktop (trading and Swing) and the phone Browse.
9. Website Settings > Trading Chart = Lightweight: on a stock or option chart, Indicators lists **VWAP** and **Volume** (off by default; `NIFTY` lists neither). Turn both on: a purple VWAP line and volume bars in the bottom fifth of the pane. VWAP restarts at each day's 09:15 (look at a chart that shows two days). Switch to KLine and back: the choice is kept. In a replay or stepwise session the forming bar's volume bar grows and the VWAP point moves with it; pause, resume and interval change must not double a bar.
10. Analysis (Lightweight): Trade Analysis, Walkthrough, What If and Label Trades charts have the same two items in Indicators; the choice is shared across them and kept after a reload. The Snapshot viewer has no indicator menu.


## H. Browse on the website and webapp (added 2026-11-12)
1. Open the website (and the installed webapp) with no session running: it opens on **Browse**, two panes (NIFTY and SENSEX). With a paper or real session running it opens on Trading as before.
1b. Change Settings → Trading Chart between Lightweight and KLine: Browse follows it (Lightweight charts with the Indicators / Draw toolbar, or KLine charts with the shared drawing rail at the left).
1c. Every chart shows its time axis along the bottom (Lightweight and KLine, in every layout including 5 panes).
2. In a pane's header, the button (symbol, day, contract) opens its panel: change the **symbol**, the **day** (‹ › step over weekends; or open the calendar: the month arrows only move between months, nothing reloads until you click a day), **Spot | CE | PE**; for an option pick a **strike** or **Max price** with a premium cap. Two panes can show different symbols on different days side by side.
3. The header's layout box has the website's layouts (1, 2, 3, 4, 5 equal, 5 wide right, 4 as 1+3). **← Trading** goes to the session screen, **📈 Browse** returns.
4. An index or share pane at 3 minutes: scroll the chart to the left edge repeatedly: older days load back to about a year (1-minute stops at 90 days; move the pane's day to look further back). Option panes keep their few days.
5. Reload the page: the same panes, symbols, days, strikes and intervals are back.
6. Start a session from Trading: Browse is left; nothing in Browse starts or changes a session.

## I. Patterns and Structures on minute data, and Max Price in Patterns (added 2026-11-14)
Speed (website, webapp):
1. Pick a trading day whose option contracts you have **not** opened before (no cached files). In Patterns, Options, NIFTY, Load Chart: the underlying and the CE and PE panes appear within a few seconds, not after the minutes second-level downloads took. In the backend cache folder only `minute/<provider>/…` files appear for that day and contracts, no new `…-DD-MM-YYYY.parquet` second-level files.
2. Chart Structures (Underlying chart of a day) and Fine Structures (equity and an option contract) load the same way.
3. Replay or stepwise a session on that day afterwards: it still downloads and uses second-level data as before. Trade Analysis charts and Snapshots are unchanged.
4. Illiquid option days can show fewer early candles than before (no back-fill). Report a chart that looks wrong, not merely different.

Max Price in Patterns:
5. Settings, Option strike mode = OTM Offset: Patterns, Options shows the OTM box; Load Chart takes ATM from the 09:15 price (the open of the first minute) plus and minus the offset, as before.
6. Settings, Option strike mode = Max Price with CE and PE caps (for example 60 and 45): the OTM box is replaced by two dropdowns, "Max Price CE" and "PE", like the trading screen's (presets of the symbol, a Settings value that is not a preset shows as "₹60 (saved)"). Choose other values: Load Chart uses them, and Settings shows the new values afterwards (and the trading screen's Max Price dropdown too). Load Chart picks a CE and a PE strike that are usually different; check each strike's premium at 09:30 on the chart is at or below its cap and the next strike toward ATM is above it. A day where nothing within 50 strikes qualifies shows the server's message and loads no chart.
7. Save annotations, open the chart again from the gallery (Load): the CE pane and the PE pane use their own strikes. A chart saved before this change still opens, with its one strike on both sides.
8. Trade Analysis, pattern-vs-trade comparison of that day (website, Windows app, phone): the CE and PE pattern tabs show their own strikes.
9. A stock symbol (Reliance, Tata Motors, Tata Power) stays on the OTM box whatever the setting says.

## J. Browse scroll-back never jumps (added 2026-11-14)
1. Website Browse, a stock or index, any interval: scroll left past the first three days. The next day shown is the previous trading day (weekends and market holidays are the only gaps); keep scrolling a few pages and check the same at each seam.
2. With the Kite and Breeze sessions expired (or the backend offline for one provider), scroll left on a day range you have not browsed: you get the error banner ("The Kite session has expired. Sign in to Kite again." or "Historical provider failed. Try again.") and the chart does **not** jump to older cached days. Sign in again, scroll once more: the chart continues from where it stopped.

## G. Browse on minute-level data (added 2026-11-11; Windows app)
1. Mode **Browse**, a past day, NIFTY spot and an option of an expired expiry: the charts appear in seconds, with no long wait. Scroll left for older days: they load too.
2. In Browse, **Max price** for a strike: the search answers without a long wait.
2b. **A year back:** in a Browse spot tile at 3 minutes, scroll the chart to the left edge repeatedly: older pages load back to about a year (1-minute stops at 90 days; move the tile's date to look further back). Options tiles keep their few days.
3. Switch to **Replay** (or Stepwise) on the same day and start it: it replays normally (replay still uses second-level data; nothing from Browse changes it).
