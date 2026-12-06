### Desktop Tools

This contains tools which will be created to support trading.

#### Trading Video Maker

##### Context
So, when we click on recording in the website, it records the screen and then it saved it as webm file. First, the webm files don't have a way to skip or go forward, I mean it doesn't have a bar that I can drag to fast forward or reverses. The 2nd problem is trading much of the time is idle, and so most of the time the video is present is of targing chart moving ohlc data, so, while reviewing through video, I have to wait to see where the trades were taken place.

##### Requirement
The requirement is to have a tools section in desktop for now, which will have this trading video editor tool. In summary it should produce a video output, which will be limited only to the trading windows, that is the time between actual entries and exits were done, and probably with a lag and lead time like 1 bar. For example we recorded video from 09:20 to 10:10 and took 3 trades, one at 09:30 to 09:38, then another at 09:39 to 09:45 and last one at 09:57 to 10:02, then at the video should have only the timings, 09:27 to 09:48 and then from 09:54 to 10:06, when candle interval chooses is 3 mins, then before each trade, previouos bar should be in video, so starts at 09:27, and so, as 2 trades were taken simulatenously closeby so due to lead and lag overlap, we have continuous video.

Also. it should be able to do following things:-
1. Firstly, it will be only in desktop as it needs to use the RAM and processor of the host computer to do the computation and work, website can't support this, doing it in server will cause
bigger issues with sharing resources for other tasks.
2. It would take input the webm file and then convert it into a format where we can go ahead and back in the video, is it possible to convert to mp4.
3. Then it can take the webm file of mp4 file and the type of trading this video is for, which date, and if this date has multiple sessions, it will ask for which session. For all is also a valid value.
4. For paper trading and real trading videos, it would take a sync second time, I mean to notify when is videos 01:00 (1 minute) time correspond to real world time is it 09:15, 09:19:32 what. User can choose video sync time and actual trading time, then the system should be able to co-related with trades taken that date or session with video times, and cut the videos.
5. For replay trading, it would take 2 sync times, because it also needs to calculate the speed of replay, or may be it can get the replay speed from somewhere else.
6. It woudl query backend to get the trades taken for that session, for paper and real it is whole day and then cut the video at required time. 
7. If the video finishes, and more trades are present after that, then fine.

These videos would be uploaded to youtube, so it would also need, 
a) The description so that the video has those bars, where user can jump to extract trade. Similar to this:- 
0:00 Introduction
2:15 Unboxing the Product
5:40 How to Setup
9:12 Performance Review 
The description should say trade id (1,2,3 ..) and P&L % of that round trip trade.

b) These details would be provided along with the finished video to the user to be uploaded to youtube.

Choose Ui as you wish, on professional side and matching desktop styling. Add the tools options in the dropdown menu same as analysis etc.

##### Additions (2026-11-09, requested after the first release)
The sections above are the original requirements. These were added later, in chat, and are tracked in `docs/spec-phase24-youtube-plan.md`.
1. **Upload to YouTube from the desktop.** The user signs in with Google; the app asks only for the permission to upload (`youtube.upload`). The finished mp4 is uploaded with its title and the chapter description. Default visibility is Private. The token stays on the PC (Windows Credential Manager).
2. **Keep the links.** Each uploaded video's link is saved on the server against the trading session(s) it covers, so it can be found again and shown on other devices.
3. **Play in the desktop.** The finished mp4 plays inside the desktop app, with the chapters as clickable seek points. Playback is of the local file; the YouTube copy opens in the browser.
4. **Recording stops with the session.** A screen recording stops by itself 10 seconds after the trading session ends (website and desktop; dev only for now).

Status of these: Connect YouTube (#789), recording auto-stop (#790) and upload (#791) are merged; saved links, with the videos shown in Analysis on website and desktop, are in review; the player is planned as the last PR (see the implementation plan status table).


#### GuardRails: Max per entry and Minimum gap between orders

##### Requirement (2026-11-09)
Two guardrails are added to the GuardRails settings (website Settings window and desktop Settings). Both apply to simulated, replay, stepwise, paper and real sessions, to day trading only, and are off by default.

1. **Max per entry** (in the MAX SIZE section). A cap on how large one new entry may be. It is set as a % of capital or an exact rupee value, with its own Enabled checkbox. An entry larger than the cap is **reduced** to it, not rejected: with 24% selected as the order size and a 12% cap, the order is placed at 12%. The cap is measured the way MAX SIZE measures capital in use (full premium for options, 20% margin for intraday equity) and rounds down to whole lots. It applies to every new entry whatever the sizing mode (funds %, risk %, typed quantity, target-profit sizing, AutoStop, desktop orders). Exits are never reduced, and a reversal only has its new part reduced. If even one lot or share costs more than the cap, the entry is rejected with a `MAXSIZE: one lot costs ...` message. The total MAX SIZE limit still applies afterwards. The original quantity is kept in the order analytics as `entry_cap_requested_qty`.
2. **Minimum gap between orders** (new section). A number input in whole minutes (1 to 390) with an Enabled checkbox. A new entry placed sooner than that many minutes after the previous entry was **filled** is refused with a `MINGAP: next entry allowed in N min` message. It covers entries only (a new position, an add, or a reversal); exits, stoplosses and square-offs are never held back. The clock is the session clock, so replay and stepwise sessions follow simulated time. The check runs when the order is placed, not when a pending limit or target order later fills, so a fill is never refused. Because the clock is the fill, several pending entries can be placed before the first one fills.

   **Change (2026-11-16, `dev`): the gap resets when the whole book is flat.** The gap is about entering again too soon while a position is still open, so once **every** contract is closed (CE and PE, every strike and expiry) the next entry is allowed at once; the timer then starts again from that entry's fill. With a CE and a PE both open, both must be closed; closing one of them does not reset it. Partial exits do not reset it, and a reversal (long to short on one contract) is still an entry. `guardrail_service._last_entry_fill_time` returns None when the book is flat, which is the one place the rule lives (website, desktop, direct trade routes and AutoStop all call `check_min_gap`). Tests: `backend/tests/test_guardrail_maxentry_mingap.py`.

Both are settings keys on the user's settings record (`guardrail_maxentry_*`, `guardrail_mingap_*`), copied onto the session when it is created like the other guardrails, and enforced on the server so the website, the desktop and AutoStop behave the same.

Status: built on `dev` (backend `guardrail_service.py`, orders and direct trade routes, AutoStop; website and desktop settings); tests in `backend/tests/test_guardrail_maxentry_mingap.py` and `windowsapp/src/guardrailSettings.test.ts`.


#### More symbols: Midcap 50 and sectoral index constituents

##### Requirement (2026-11-10)
Add the stocks in NIFTY MIDCAP 50, NIFTY AUTO, NIFTY FMCG, NIFTY IT, NIFTY BANK, NIFTY METAL and NIFTY OIL & GAS to the symbol list on the website, the desktop and the webapp. A company already in the catalogue (the pinned Nifty 100, `backend/app/resources/nifty100.json`) is left alone. The three clients read one list (`/api/data/symbols`, the desktop catalogue), so one server change covers all of them.

1. **Scope: 72 new stocks.** Constituents were taken from the official `niftyindices.com` `ind_nifty*list.csv` files (2026-11-10) and compared by ISIN with the Nifty 100: all 50 of Midcap 50; Auto +2 (SONACOMS, UNOMINDA); FMCG +5 (COLPAL, GODFRYPHLP, PATANJALI, RADICO, UBL); IT +3 (COFORGE, MPHASIS, OFSS); Bank +0; Metal +4 (HINDCOPPER, JSL, LLOYDSME, SAIL); Oil & Gas +8 (ATGL, AEGISLOG, AEGISVOPAK, CASTROLIND, CHENNPETRO, IGL, MGL, PETRONET). The index symbols themselves (NIFTY BANK and so on) are not added; only their companies.
2. **Where they live.** A second pinned snapshot, `backend/app/resources/index_extras.json` (same row shape as `nifty100.json`, plus the indices a stock belongs to), loaded by `config.py` next to the Nifty 100. `nifty100.json` is not edited, so its test (exactly 100) stays valid. Kite and Kotak name maps are built from the same rows. Rows are produced by a manual script (`scripts/update_index_extras.py`); there is no automatic refresh from NSE.
3. **Options.** A stock gets options only if the current Kite/Breeze derivative masters list it; lot size and strike step come from them. Nothing is guessed. The cached Kite list showed no F&O for UBL, HINDCOPPER, JSL, LLOYDSME, ATGL, AEGISLOG, AEGISVOPAK, CASTROLIND, CHENNPETRO, IGL and MGL; the script re-downloads the masters before deciding.
4. **Broker validation (read-only, no orders).** Kite and ICICI Breeze: instrument mapping, a quote and one day of 1-minute history for the new symbols (tokens from DDB Local). Kotak Neo: the same check for every symbol in the list (the five originals, the Nifty 100 and the 72 new ones) against Kotak's `nse_cm` master. Anything Kotak lacks is recorded below as a limitation (Kotak trading or streaming is not offered for it; Kite and Breeze still work); it is never left to fail silently.

##### Broker validation results (2026-11-10, market open, read-only)
Run with `scripts/check-nifty100-providers.py --catalogue extras|all` (mapping and live quote) and `scripts/check-history-volume-probe.py` (one day of 1-minute candles, 2026-11-09). Raw output is in `.cache/index-extras/`.

| Check | Kite | ICICI Breeze | Kotak Neo |
|---|---|---|---|
| Instrument mapping, 72 new stocks | 72 / 72 | 72 / 72 (matched by ISIN) | covered by the quote check |
| Live quote, 72 new stocks | 72 / 72 | 72 / 72 | 72 / 72 |
| Live quote or token, **every** symbol in the list (2 indices, Nifty 100, 72 new = 174) | - | - | 174 / 174 |
| 1-minute history, sample of 9 (NIFTY, NAUKRI, UBL, SAIL, IGL, SONACOMS, COFORGE, AUBANK, RELIND) | 9 / 9 | 8 / 9 verified, 1 not completed (see below) | 8 / 9 (NIFTY not supported) |

- **Kotak supports every symbol in the list** for instrument lookup and quotes. No symbol had to be removed or remapped.
- **Kotak history does not support the NIFTY index** (`Invalid neosymbol` for `nse_cm|26000`). This is how Kotak's history API behaves for indices, not a catalogue problem; the history policy already falls back from Kotak to Kite and Breeze. Stocks work (NAUKRI, UBL, SAIL, IGL, SONACOMS, COFORGE, AUBANK, RELIND all returned about 352 to 360 candles). Kotak throttles history at roughly one request every few seconds (HTTP 429); the production pacer handles it.
- **Breeze history:** IGL, NAUKRI, UBL, SAIL, SONACOMS, COFORGE, AUBANK, RELIND and NIFTY returned candles. Connections from this machine to `breezeapi.icicidirect.com` timed out intermittently during the run; MGL's history call did not complete for that reason (its mapping and quote passed).
- **Volume is returned by all three providers** for stocks (non-zero in 351 to 361 of about 360 candles) and is zero for the NIFTY index, which is what the volume work below relies on.
- **Options:** 61 of the 72 have options (Kite lists a stock option and Breeze lists the same stock code). Without options: UBL, HINDCOPPER, JSL, LLOYDSME, ATGL, AEGISLOG, AEGISVOPAK, CASTROLIND, CHENNPETRO, IGL, MGL (none was listed by Kite's current F&O master).
- **Symbol picker:** the shared `SymbolSearch` (website, desktop, webapp) already searches by name and NSE symbol, so about 177 entries need no UI change.

Status: merged to `dev` (#800: `index_extras.json`, `scripts/update_index_extras.py`, `config.py`, tests in `backend/tests/test_index_extras_catalogue.py`). Re-run the update script to refresh; there is no automatic refresh. Not yet promoted to `preprod` (it comes with the `dev` promotion). Manual check: `docs/phase24-manual-acceptance.md` section F.


#### Volume in OHLC data

##### Requirement (2026-11-10)
Evaluate and add volume to the historical data fetched from Kite and ICICI Breeze (and Kotak), stored with it, and served to day trading and swing; and evaluate it for real-trading candles. Display is a `VOL` indicator on the KLine chart (website, desktop, webapp); the older Lightweight chart is unchanged.

##### Evaluation
- **Fetched and stored already.** Kite, Breeze and Kotak history all return volume and the history frames keep it. Every cached day file on this machine (255 parquet files and the legacy pickle) already has a `volume` column; no refetch or backfill is needed. Indices carry no volume (zero); options and equities do.
- **Lost on read.** The day-trading loaders (`data_loader._load_breeze_dataframe`, `options_service._load_breeze_options_dataframe`, `historical_data_service._normalize`) keep only open/high/low/close, `resample_to_candles` does not sum volume, and the API candle models (`OHLCCandle`, `DesktopCandle`, `OHLCItem`) have no volume field.
- **Swing already carries volume** in history (`swing_charts`), summed per bucket. Its live bar and the quote merge do not.
- **Gap-fill would invent volume.** The second-level gap-fill forward/back-fills every column, so a filled second would show traded volume. Rows with `observed = false` must have volume 0.
- **Real trading has none today.** Every live adapter (Kite, Kotak, Breeze, Fyers) turns ticks into 1-second OHLC and discards everything else; Kite is subscribed in LTP mode. Providers report a cumulative day total, so a bar's volume is a difference, not a sum of ticks. Reconnects, provider failover and option strike changes can create a false spike, and indices have no volume at all. No live candles are stored on the server; the desktop's local `desktop_live_ticks.volume` column exists but is never written.

##### Decision
1. **B1 (this work):** keep volume through history, replay, stepwise, the website and desktop APIs and swing; add the `VOL` indicator (and make VWAP usable) for instruments that have volume. Volume is the sum per bar; indices report no volume (null, not 0); gap-filled seconds are 0; older cached files without the column still load.
2. **B2 (later, gated):** live volume for real and paper trading. First a read-only probe of the real Kite (quote mode), Breeze, Kotak and Fyers payloads during market hours; findings are written here before any code. Real-trading orders, stoplosses and square-offs never depend on volume. Not promoted to `preprod` without the user's real-session test.

##### B1 as built (2026-11-10)
- **Stored data was cleaned up on read, not rewritten.** The stored volume column also held forward-filled copies on filled seconds (about 1.7 to 2.4% too much on the option files checked), so `clean_volume` zeroes them when a file is loaded and the gap fill zeroes them when a file is written. OHLC values are unchanged; no cache file was touched.
- Backend: loaders, `_normalize`, `resample_to_candles`, `candles_to_records`, replay/stepwise ticks, the historical and desktop APIs (`volume` is `null` for indices), desktop live history and replay snapshot (summed per bar). Tests: `backend/tests/test_ohlc_volume.py`.
- Website and desktop: `VOL` ("Volume") in the shared indicator list; `VOL` and `VWAP` appear only when the data has volume. Replay and stepwise bars built from ticks sum the seconds' volume. Tests: `windowsapp/src/liveCandles.test.ts`, `phase22Charts.test.ts`.
- Not done in B1: live volume, the older Lightweight Chart, and volume on the paper-session gap-fill ticks (`simulation._historical_gap_ticks`).

Status: B1 merged to `dev` (#801). Still to do by hand: the `VOL` pane and a replay or stepwise session on a stock and an option (`docs/phase24-manual-acceptance.md` section F). B2 waits for the live probe and is not started.

##### Test housekeeping (2026-11-10)
Three Swing tests (`test_swing_api::test_exact_contract_lot_validation...`, `test_swing_paper_runtime::test_expiry_quote_closes...`, `test_swing_stream_valuation::...[True]`) had started failing on every branch once the real date passed their hardcoded option expiry (2026-11-03): the Swing portfolio date came from the wall clock and Swing correctly refused the entry. They now pin `swing_market.today` as `test_swing_futures.py` does (#802, tests only). Rule for new Swing tests: pin `swing_market.today`; never rely on the real date next to a hardcoded expiry.


#### Android phone app

##### Requirement (2026-11-10)
An Android phone app for leisure-time analysis. Day trading stays on the desktop, website or a tablet; the phone is for reviewing and learning.

1. **Platform.** Android phones, landscape only. Built with Capacitor around a new phone-first React entry (`mobile/`) that reuses `shared/` and the Tauri-free desktop modules, so changes to shared code reach the phone, the website, the webapp and the desktop. Installed as an APK (sideload first; Play Store later). Why Capacitor and not a Tauri Android build of the desktop app: `docs/architecture-phone.md`.
2. **First version (read and review).**
   - Sessions and the **whole Analysis section** (as on the website and desktop): session list with filters; session chart with trade markers, Underlying and option contracts (strikes); trades and stored orders; **event snapshots** (the captured chart at each order event, with a searchable event list); **Compare** (trades against saved pattern annotations); the day journey chart; and execution details.
   - One-at-a-time trade labeling, including behavior questions and tags.
   - Stats and Habits.
   - Session videos with an embedded player, chapters, and Open in YouTube.
   - Browse: search a symbol, pick a day, interval, spot or CE/PE, and read the chart (read-only).
   - *Phase 2 (later PR):* read-only open positions for swing and day trading, and Google sign-in with optional app lock.
3. **Later.** Alerts (push), swing trading actions, exit scenarios, deeper setup review. The navigation and API layer leave room for them.
4. **Sign-in.** Email and password, and Google (native Android sign-in using the existing Web client ID). The same Bearer token flow as the desktop (`/api/auth/desktop/*`), never the website's `X-User-Id`. Optional app lock (fingerprint or PIN), off by default.
5. **Server.** All data comes from the server over HTTPS (default `https://tradematangi.co.in`). The server URL can be changed in the app. The app must work against `dev`, `preprod` and the phone branch: a feature the server does not have shows a clear "not available on this server" message, never a crash.
6. **UI.** Designed for a landscape phone (about 740 to 960 by 340 to 440 px): a left navigation rail, list-and-detail panes instead of modals, filters in sheets, one chart per screen page, 44 px touch targets, and the Android back button steps back one level. It is not the website layout shrunk down. Sessions, trade labeling, Stats, Videos and Browse each have their own phone layout (see `docs/architecture-phone.md`).
7. **Safety.** Read-only for trading in the first version: labels and behavior marks are the only writes. No order could be placed from the phone. *Phase 2 exception (user decision 2026-11-11): the phone trades the **Swing portfolio** (see below); Day trading stays off the phone.* Real swing appears only for users with real-trading access.
8. **Production quality.** Signed release builds, tokens in the Android Keystore, no cleartext traffic, no tokens in logs, request timeouts and offline handling, date-bounded queries, tests for the token flow and each screen, and a manual acceptance list on a real phone (`docs/phone-manual-acceptance.md`).
9. **Delivery.** One feature branch (`feat/android-phone-app`) and one pull request into `dev`; the server URL decides which backend is tested.

Status: phase 1 in progress (Sessions, Snapshots, Day journey, Label trades accepted on a phone; Compare, Stats and Habits, Videos, Browse and hardening remain). Google sign-in and Positions are phase 2. Sprints, decisions and risks: `docs/spec-phase24-android-plan.md`.


### TRADE WALKTHROUGH
This will be another tab in the analysis section, very similar to label trades in UI, but just read only.

It will on left panel the charts similar to label trades but on the right side it will show the entries and exits and before and after P&L for that roundtrip trade. Basically, it will going through each trade entries and exits if possible there details like risk% entry or capital % entry and exits are stoploss or stop limit or take profit strategy exits or likewise. And also what effect that trade had on the P&L Story before and after.

For UI, you can create efficient way to show entry and exit order details, the right panel space if it is becoming a concern.

When adding this same feature in phone app, again you can creative in UI. Major important points to be necessary displayed at front.
1. Before and After P&L Story
2. Capital % and size entry and time.
3. Capital % and size exit and time.
4. Total Peak Capital of the trade.

For phone you can show the exact entry details or exit details as a color or short cut or More Info button. Coloring like Stoploss exit, and SELL LImit or (Sell Target exit) or Take Profit Strategy Exit. You can use accronyms as well like , BL (Buy limit), BUy Target, SELL LIMIT (SL) or SELL stoploss (SS) or Take Profit Strategy (TP). Your wish, UI is not my forte these all are just suggestions.


##### Decisions (2026-11-10, planning)
1. **Where.** A new **Walkthrough** tab in the Analysis section next to Label Trades, in the website (Lightweight and KLine), the desktop app, the webapp and the phone app (a **Walkthrough** entry in the day's view menu, full screen like Label trades). Intraday sessions, like Label Trades.
2. **All session types.** Real, paper, replay (sim) and stepwise. Real sessions also show how the charges were counted (estimated or allocated actual).
3. **Contents (per round trip).** Entries (time, size, price, capital %, risk %, sizing method), exits (time, size, price, capital %, how it happened), the trade's peak capital %, and the **P&L story before and after**: the day's realised P&L (money and % of capital) before this trade and after it, with the trade's own P&L between. Realised only; trades that overlap in time are noted.
4. **How an exit happened** is shown with a colour and a short code (details in `docs/spec-phase24-walkthrough-whatif-plan.md`): stoploss, limit, target, take-profit strategy, other strategy exits, market, session close.
5. **Order.** Trades are walked in time order by their **first entry**: with overlapping trades, the one opened first comes first, then the next one opened, and so on (not by exit time or label number).
6. **Read-only.** Nothing is saved or sent. It reuses the Label Trades layout (charts left, one round trip right, Prev / Next).

Status: merged to `dev` (#808; website, desktop, webapp, phone). Seen on the phone and the website; the Windows app is still to be checked. Sprints W0 to W4 in `docs/spec-phase24-walkthrough-whatif-plan.md`. Since the first try-out, the option-chart markers carry no text in Walkthrough (KLine charts, every host; the Lightweight renderer is unchanged), see What If below.

### WHAT IF

This is a interesting requirement. This requirement is another tab in analysis section, it also shows left panel and right panel, left panel are the charts and the right panel is the rountrip trade entry and exits and P&L before and after. Trick is here we can calculate WHAT IF.

What if the exit was at this price, What if quantity waas less. What if only one entry.

So, this section will allow for each entry, changes in price, changes in quantity.
And for exit changes in price and changes in quantity. Now, the system should showthing to notify the user, if the entries and exits don't match.


The restrictions are:-
1. Entry and exit quantities should match in What-If at the end of the day. I mean it cannot happen that user adds a buy and doesn't give a sell. If the does, the net P&L would be negative. So, maybe this can just a notification, as it will show as net P&L would be uneven. 

Another restriction what if the user, extends the price till next 2 bars and we already had trades there. I would suggest leave it, they are only for evaluation, open playground for user to evaluate all possibilities, It can or can not be stored, so suggestions. If stored I think it would be better to have separate table. 

Some  of the ways What If can used:-
1. The user has a habit of exiting trades in between a bar before its closed. What if they started taking exits at close of each bar, the same bar they exited. User just changes the exit prices, what happens at days P&L. 
2. The user always averages their entries when in loss, what if the user stops doing it, what happens to end of day P&L.
3. What if the user exited at end of the move, instead of taking 3 trades in teh same move. Swing instead of scalp.

Allow the user to choose the price from chart by clicking or enter directly. Quantity when changed should show the %capital change.

For UI in phone app, feel free to innovate. I am not good in UI.

##### Decisions (2026-11-10, planning)
1. **Where.** A new **What If** tab beside Walkthrough, in the website, desktop, webapp and phone app, for real, paper, replay (sim) and stepwise sessions. Intraday sessions only.
2. **What can be changed.** The price and quantity of each **existing** entry and exit (not new legs). Quantity 0 removes a leg ("what if only one entry", "what if I stopped averaging"). The price is typed or **clicked on the chart** (KLine charts: desktop, webapp, phone, website with the KLine renderer; the website's Lightweight renderer can type values only). A quantity change shows the change in % of capital.
3. **Result.** The trade's and the **day's** P&L, actual against what-if, recalculated for every trade with an edit. P&L is cash flow (sells minus buys minus charges, by direction). When the entry and exit quantities of a trade do not match, a notice says the P&L is uneven; it is not blocked. Edits that reach into the next bars or overlap other trades are allowed: it is an open playground for evaluation. Charges are recalculated with the platform's fee formula; for real sessions they are an estimate (actual broker charges cannot be reproduced).
4. **Saved per day.** A what-if is saved (so a refresh does not erase it, the day can be revisited or undone, and days can be compared): named scenarios, several per day (for example "exit at bar close", "no averaging"), each holding the edits of every trade of that day, in a separate table (`WhatIfScenarios`, owner only). **Revert day** clears all edits; a scenario can be deleted. A **Compare days** view lists saved scenarios over a date range with actual against what-if per day and the total, grouped by scenario name.
5. **Never trades.** What If sends no order and changes no trade, label or session; it only reads the day and writes its own scenarios.

Status: merged to `dev` (#809; website, desktop, webapp, phone). Tried by the user on the website and the phone; the Windows app is still to be checked. The server needs the `WhatIfScenarios` table (`scripts/setup-dynamodb-tables.py`). Sprints F0 to F5 in `docs/spec-phase24-walkthrough-whatif-plan.md`.
Decisions taken after the first try-out: the option (CE/PE) chart's markers carry **no text** in Walkthrough and What If (one trade is shown and the colour says buy or sell), on every host with KLine charts; on the **phone** that holds for Label trades too. Label Trades on the website, desktop and webapp keeps its round-trip numbers there. On the phone, What If sets **Entries** and **Exits** apart with a coloured title band, a thick bar on each fill row and a thick line between the blocks.

### PHONE BROWSE: SEPARATE CE / PE STRIKES AND MAX PRICE
Status: merged to `dev` (#811). In the phone's Browse, CE and PE each keep their own strike (switching side no longer moves the other one). The strike menu's pinned first command **Max price…** opens a sheet (the symbol's premium presets or a typed cap); the server picks, for that side and day, the strike closest to the money whose premium at 9:30 is at or below the cap (the desktop picker's `prepare-session` search, mode `browse`), asked again for each day. A failed search offers Try again or Manual strike; an older server says it is not available. Checks in `docs/phone-manual-acceptance.md` section F.

### PHONE SWING TRADING (PHASE 2)
User decision 2026-11-11: the phone trades the **Swing portfolio**, full-fledged: see positions and pending orders, **enter and exit** (equity, options **and futures**; futures are required because in India a stock can only be shorted over several days through futures), edit and cancel orders, start a portfolio, pause entries, close the portfolio. Paper and real; real is shown only to users with real-trading access. Day-trading positions are out of scope.
- **Decisions.** The phone uses the existing Bearer swing API (`/api/desktop/v1/swing/portfolios/*`, same handlers as the website): no new trading endpoints; the only server change is the order tag `client: "phone"`. Orders are confirmed in a **summary sheet** (what will be sent, PAPER or REAL in large type). **Real** needs the phone **App lock turned on**, and the phone's own lock (fingerprint / screen lock) is asked when a real portfolio is started or attached and when it is closed; there is no custom PIN. An email OTP as a second factor is a later server-side step. Real funding, import, allocation and reconcile controls stay on the website and desktop.
- **Data.** Position charts use minute candles (`swing/portfolios/{id}/charts/history`, the same minute data as Browse).
- **Not in this version.** Day positions, alerts, email OTP.
- Plan, sprints and safety rules: `docs/spec-phase24-phone-swing-plan.md`.

### BROWSE ON MINUTE-LEVEL DATA (PHONE AND WINDOWS APP)
Browse only draws candles of one minute or more, so it no longer waits for Breeze second-level downloads (slow, sometimes timing out on the phone). With `granularity=minute` the server answers from a complete second-level cache if one exists, else Kite minute candles, else Breeze `1minute` (the only source for expired options: Kite has none), cached in a separate `minute/` folder that replay and stepwise never read. The phone sends it on its three history routes; the Windows app sends it for tiles in **Browse** mode (history pages, scroll-back and the Browse date check); Max price in Browse scans minute candles. Replay, stepwise, paper and real are unchanged. Details: `docs/live-history-providers.md`, `docs/backend-technical-constraints.md`.

### BROWSE ON THE WEBSITE, AND ONE YEAR OF HISTORY IN BROWSE (requirement 2026-11-12)
User requirement. **Status:** PR 1 built (paged history route `browse/history`, `prepare-session` header for Browse, desktop and phone scroll-back to a year); Both merged to `dev` (#819 paged route + desktop and phone scroll-back, #820 website and webapp Browse); acceptance checks pending: `docs/phase24-manual-acceptance.md` §H (website), §G (desktop), `docs/phone-manual-acceptance.md` §F (phone).
- **Website Browse, the default mode.** The website gets the Browse the Windows app and the phone have: read-only charts, **each pane with its own symbol and its own date**, spot or option (CE/PE) with the strike chosen by hand or by **max price** at that date, as on the desktop. It is for exploration, so a user compares symbols and days side by side. The website's **existing pane layouts are kept unchanged** (1, 2, 3, 4, 5 equal, 5 wide-right, 4 as 1+3). Browse is the landing mode; **if a paper or real session is already running the website still opens on Trading** (a live session is never hidden). The pane set (symbols, dates, strikes, intervals, layout) is **saved per user and restored** on the next visit. The webapp is the same code and gets it too. **Browse uses the website's Trading Chart setting**: Lightweight charts when it is Lightweight, KLine when it is KLine.
- **History.** Equity and index panes open as today (3-minute candles, the last few days) and **page back to about one year** as the user scrolls; **option panes keep about 3 days**. The same one-year scroll-back applies to Browse on the **desktop** and the **phone**. Data is fetched efficiently (1-minute data in large windows from Kite, Breeze as fallback, cached per day; coarser intervals derived from it; daily candles for the far past) and the user can still dig into minutes: switch the interval, or move the pane's date to any day. Horizon back from the pane's date: 1-minute 90 days, 3 and 5 minutes 365 days, 15 minutes and up 550 days (bounds memory and indicator cost).
- **UI rule.** No new rows that take chart space. Each chart gets one compact button in its existing header (symbol, date, Spot | CE | PE, strike or max price in one popover); interval, indicators and drawings stay the chart's own controls; the Browse/Trading switch is a button in the existing website header.
- **Server.** One portfolio-free paged route `GET /api/browse/history` (website) and `GET /api/desktop/v1/browse/history` (desktop and phone); `prepare-session` accepts the website's `X-User-Id` for `mode=browse` only (max price on the website). Replay, stepwise, paper and real are untouched.
- **Not in scope.** Option history beyond about 3 days, Live ticks on year views, saving the website's Browse panes on the server (browser storage per user for now).

### MARKET HOLIDAYS ADDED AT RUN TIME
Status: merged to `dev` (#810). The built-in `NSE_HOLIDAYS` list is still edited by hand each year; an admin can also add a closure without a deploy: `POST /api/admin/holidays {date, note}` (`DELETE /api/admin/holidays/{date}`, `GET` lists both), stored in `DATA_DIR/holidays.json` and re-read when the file changes. Nothing fetches the NSE calendar automatically. Since 2026-12-04 an admin does this from **Settings > Holidays** (list of the year, add, edit the note, remove) instead of `curl`: see `docs/spec-phase28.md` Sprint 9. See `docs/architecture-backend.md`.

### ANDROID PHONE APP: PHASE 2 (TODO, next after Walkthrough and What If)
Google sign-in with optional app lock (needs an Android OAuth client in Google Cloud for package `in.co.tradematangi.phone` and the debug key's SHA-1), then read-only Positions for swing and day. Not started; see `docs/spec-phase24-android-plan.md`.

### ORDER TICKET: QUANTITY AS A THIRD SIZING CHOICE (requirement 2026-11-12)
**Status:** merged to `dev` (#824); waiting for the user's try on the website and Windows app. Website, webapp and Windows app. The Windows ticket's quantity buttons now use the saved Low/Medium/High quantities (they were fixed 1, 2, 3); the typed quantity box stays.
- **Today (before this change).** Settings already holds all three modes (Quantity | Capital % | Risk %, each with Low/Medium/High tiers; `desktop_order_size_mode`, `quantity_{l,m,h}`, `funds_ratio_*_pct`, `risk_ratio_*_pct`). The chart right-click ticket (`ChartEntryTicket.tsx` on the website and webapp; the inline ticket plus `ticketSizing.ts` on the Windows app) only has a one-order **Risk / Capital %** switch, hidden when Settings is in Quantity mode. So Quantity cannot be chosen per order, and in Quantity mode there is no switch at all.
- **Requirement.** The ticket gets a **3-way segmented control `Qty | Capital % | Risk %`**, always shown, defaulting to the Settings mode and changing the mode **for that one order only** (Settings is not changed).
- **Values shown.** The Low/Medium/High buttons show their values for the chosen mode, e.g. `L 1 · M 2 · H 5` (quantity: units, lots for options), `L 3% · M 6% · H 12%` (capital), `L 1% · M 2% · H 4%` (risk), so the user sees what each button will do.
- **Rules kept.** Target % orders still force Risk (the control shows Risk selected and disabled). Strictly increasing L < M < H is already enforced by Settings. Quantity goes through the existing `quantity` field (website `POST /api/orders`; desktop `chart-orders`; `entryQuantity` multiplies units by lot size), so **no backend change**; Max-size / Max-per-entry GuardRails caps still apply.
- **Files (when built).** Website/webapp: `frontend/src/components/ChartEntryTicket.tsx` (mode state, `submit` mapping), `services/dayChartContextMenu.ts` (ticket carries `sizingMode`), `App.tsx` `submitContextMenuEntry`. Desktop: `windowsapp/src/ticketSizing.ts` (`switchTicketSizing`, `ticketSizingPayload`, `ticketSizingLabel`) and the ticket UI in `windowsapp/src/App.tsx`. Reuse the existing mode-name conversions (website `fundsRatio`/`riskRatio` vs desktop `funds_ratio`/`risk_ratio`).
- **Tests (when built).** Extend `windowsapp/src/ticketSizing.test.ts` (quantity payload, switch from each mode, Target % forced Risk); add a unit test for the website ticket's L/M/H to payload mapping (none exists); extend the Playwright ticket checks in `frontend/tests/phase22/charts.spec.ts` and `webapp/tests/gestures.spec.ts`.

### P&L DISPLAY MODE "MILESTONES", AND HIDING THE POSITION P&L ABOVE THE BAR (requirement 2026-11-12)
**Status:** merged to `dev` (#825); waiting for the user's try in replay/paper on the website and Windows app. Website, webapp and Windows app (trading only; the phone app is review-only and unaffected). Settings: `desktop_pnl_display_mode` = `milestones`, `pnl_max_win_pct` (default 10, range 1-100), `show_bar_pnl_label` (default on); the desktop snapshot also carries `guardrail_ban_capital_pct` as the max loss. On the website all of it lives in `useTradingDisplaySettings` (`pnl`), and the shared helper is `shared/pnlMilestone.ts`. Analysis keeps Monetary / % (a Milestones user sees Monetary there). On the Windows app the numbers hidden or replaced are the header pill, the chart labels and the Trade History P&L % column; its tool panel has no P&L. Checked by tests only so far, not yet by hand in the browser or the Windows build.
- **Purpose.** Stops the trader reacting to position size and the P&L %. Instead of a number, every live P&L shows only **how far the day is towards a Max Win or Max Loss**, in three steps.
- **Setting.** The existing General setting **P&L Display Mode** (today `currency` | `percent`, field `desktop_pnl_display_mode`) gets a third value, **Milestones** (`milestones`). Options: Monetary / % of Capital / Milestones.
- **Inputs.** **Max Loss %** reuses the GuardRails **Capital loss limit (%)** (`guardrail_ban_capital_pct`, default 10; the value is always present even when the Ban toggle is off). **Max Win %** is a **new** setting (new `UserSettings` field, default fixed at build, range 1-100), edited **under the P&L Display Mode setting in General**, shown beside a read-only copy of the loss limit so the mode is self-contained. Max Win is display-only and enforces nothing. Both are % of session capital, the same basis as today's % view.
- **Steps (of the day P&L, realized + unrealized, net of fees, against session capital).** Neutral `—` while |P&L| is under 33% of the max. Profit side: `Win 1/3` at 33% of Max Win or more, `Win 2/3` at 66%, `Max win` at 100%. Loss side: `Loss 1/3`, `Loss 2/3`, `Max loss` at the same fractions of Max Loss. Green for wins, red for losses; no numbers are shown. Thresholds are inclusive. If capital is 0 or missing, show `—`.
- **Day P&L everywhere.** Every live P&L display shows the **day** level, including the per-position ones, so position size never leaks through: website header Day P&L pill (and its "prev" part), right pane `TradePanel` (Pos P&L, Session P&L), the "Combined P&L" box, the label above the bar on both renderers (Lightweight `Chart.tsx`, KLine `shared/charts/KLineChart.tsx`), and the Windows header pill and chart tiles. One shared pure helper `pnlMilestone(dayPnl, capital, maxLossPct, maxWinPct)` in `shared/` serves the website and the desktop.
- **Hidden in this mode (everything in trading).** Order and target line labels (`orderLineLabel.ts` in `frontend/src` and `shared/charts`, `targetProfitLabel.ts`) show only price and quantity, with no P&L text; trade-history P&L columns (`TradeHistory.tsx`, the desktop Trade History modal "P&L %" and close rows) show `—`; the P&L target lines (`pnl_target_levels`) are not drawn. **Unchanged:** post-session Analysis (Label Trades, Walkthrough, What If) keeps its Monetary / % view and treats an unknown mode as Monetary.
- **Hide the position P&L above the bar.** A separate on/off setting in General next to P&L Display Mode: **Show position P&L above the bar** (default on; new `UserSettings` boolean, name fixed at build, e.g. `show_bar_pnl_label`). When off, the floating label showing the **live position's** P&L above the current bar is not drawn. It is independent of the P&L Display Mode (Monetary, % of Capital or Milestones), applies on every host and both chart renderers (Lightweight `Chart.tsx`, KLine `shared/charts/KLineChart.tsx`; the website wrapper `WebsiteKLineChart.tsx` passes it down), and to **all trading types** (replay, stepwise, paper, real). The header Day P&L, right-pane P&L, Combined P&L box and trade history are not affected by it.
- **Plumbing (when built).** Backend: widen the `Literal` for `desktop_pnl_display_mode` in `schemas.py` (response and update), add the Max Win and bar-label fields to `DEFAULT_SETTINGS`, both schemas and the explicit snapshot dict in `desktop_trading.py`. Frontend/desktop types: `api.ts`, `windowsapp/src/contracts.ts`, `windowsapp/src/settingsFields.ts`. Website: the boolean `pnlPctMode` (`App.tsx`, localStorage key `pnlPctMode`, read by `analysisPnlModePreference.ts`) cannot hold three values, so replace it with a string mode while keeping the legacy key readable, and thread it through `Chart.tsx`, `TradePanel.tsx`, `TradeHistory.tsx` and `WebsiteKLineChart.tsx`. Desktop: the header pill in `windowsapp/src/App.tsx` and the `=== 'percent'` checks in `KLineChart.tsx`. Follow `website_chart_renderer` as the pattern for a server-backed setting.
- **Tests (when built).** Unit tests for `pnlMilestone` (33/66/100 boundaries, both sides, zero capital); extend `frontend/src/pnlFormat.test.mjs` and the windowsapp vitest label helpers; backend `test_user_settings.py`, `test_shared_desktop_settings.py`, `test_desktop_trading.py` (new fields and mode in the snapshot); Playwright bar-label check in `frontend/tests/phase22/charts.spec.ts` (label absent when the toggle is off, in each renderer).
- **Risk switch (requirement 2026-11-16, `dev`).** In Milestones mode the thirds hide how deep a loss is, so when the **day loss reaches 50% of Max loss** (the GuardRails Capital loss limit, the same number the steps use; day P&L = realized + unrealized) the whole display **switches to P&L %** (a number that moves with every tick), the **header turns red** (the same red as the GuardRails halfway alert, on the website header and the desktop header) and a **warning notification** says how deep the loss is. It goes back to Milestones, with an "Milestones are back" notification, when the loss has **recovered below 40% of Max loss** (a deliberate band: a P&L hovering around the 50% line would otherwise flip the screen on every tick). It happens while the trade is still open; it does not wait for the trade to close. Only Milestones is affected (Monetary and % users see no change and no red header from this), and there is no new setting. Because the switch replaces the mode itself, everything that is hidden in Milestones is shown while it is on (order line labels, trade history P&L, P&L target lines, the position P&L above the bar), exactly as in % mode. Built in `shared/pnlMilestone.ts` (`lossShare`, `riskSwitchActive`, `effectiveDisplayMode`, `RISK_SWITCH_ENTER` 0.5, `RISK_SWITCH_EXIT` 0.4) and the hook `shared/useRiskSwitch.ts` (derived during render so it flips in the same frame as the tick; one notification per change). Website: `App.tsx` derives `pnlDisplay` from the configured one and the hook; desktop: `trading` is the server snapshot with `desktop_pnl_display_mode` replaced by `percent` while the switch is on (`tradingRaw` is the unchanged snapshot). The state is derived from the current P&L, so after a reload between 40% and 50% it starts off. Tests: `windowsapp/src/pnlMilestone.test.ts` (15). The existing GuardRails halfway alert (closed trades only, its own setting) is unchanged and still works.
  - **Exit-line preview (2026-12-05, `dev`).** Before the switch, a stoploss or exit order of the running position (stop, limit or target exit) whose fill would take the day's **total** P&L to 50% of Max loss shows the same label as P&L % mode (`SL 40 -3.0% | -7.5% | -7.6%`: this order, the whole position, the day total after the fill). Lines that stay under it keep `SL 40`. `exitCrossesRiskSwitch` in `shared/pnlMilestone.ts` is the threshold; `orderLineLabel` (KLine, all hosts) and `exitOrderLineLabel` / `milestoneExitCrossesRisk` with `Chart.tsx` (Lightweight) use it. A pure threshold on the line price, no hysteresis. Like the P&L % label, it assumes the whole position exits at the line. Real-trading chart: dev only until the owner's real-session try.

### LIVE VOLUME ON TICKS AND A VWAP INDICATOR IN BOTH CHARTS (requirement 2026-11-14)
**Status:** Track B (charts, #828) and Track A (probe script, #829) merged to `dev`; Track C (live volume) waits for the user to run the probe. Updated at every step below ("As built" notes).

#### Requirement
- **Live volume on ticks** in every session type (replay, stepwise, paper, real, and the Swing live bar) and from every live broker feed (Kite, Fyers, Breeze, Kotak).
- **VWAP as an indicator on both chart renderers**, KLine and Lightweight, on every host (website, webapp, Windows app, phone) and in every chart context (trading, Browse, Swing, Analysis, Walkthrough, What If, Label trades, Snapshots). Lightweight exists only on the website and webapp; the Windows app and phone use KLine only.

#### Evaluation (2026-11-14, from the code)
- **Already there (B1, #801).** History, replay and stepwise ticks carry volume (`data_loader.iter_ticks`, `options_iter_ticks`); the API models, desktop snapshot and Swing history carry it; KLine has `VOL` and `VWAP` in `shared/charts/catalogue.ts`, shown only when the data has volume; the library VWAP resets per UTC day, which is the IST trading date under the IST-as-UTC timestamps. The hub, `_emit_tick_and_check_orders*` and SSE pass the whole tick dict through, so an extra `volume` key reaches the browser unchanged. The desktop `desktop_live_ticks.volume` column and Rust commands exist but are never written.
- **Live volume missing.** All four adapters (`_OHLCAccumulator` copies in `kite_service.py`, `fyers_service.py`, `breeze_service.py`, `kotak_service.py`; Kotak also strips it in `kotak_stream.py`) build 1-second OHLC and drop volume; Kite is subscribed in LTP mode. Providers report a cumulative day total, so a second's volume is a difference. The paper and real gap-fill ticks (`simulation._historical_gap_ticks`, `_historical_gap_options_ticks`) have no volume. The desktop live stream (`desktop_live_service._consume`) and the Swing live bar (`swing_charts.Viewer.record`, `SwingWorkspace` quote merge) drop it. Stepwise `bar_paused` carries no volume, and the stepwise correction in `useKLineCandles` overwrites the row with `volume: undefined`.
- **Frontend handoff.** `mergeKLineTick` (website) and `aggregateLiveCandles` (desktop) add tick volume only to bars the stream started. A live bar seeded from history never grows. The website passes one `latestTick` per type, so React batching can drop seconds and undercount at fast replay speeds.
- **KLine VWAP.** `VWAP` is created without `paneId`, so it very likely draws in its own sub-pane, not over the candles as MA and EMA do (`shared/charts/KLineChart.tsx` ~L1086-1089, `shared/charts/useKLineIndicators.ts` ~L34-45). To be confirmed in the running app.
- **Lightweight has no volume and no VWAP.** No histogram series; `Chart.tsx` `toCandle` and the live window drop volume; EMA only moves when a bar completes. Five components need the change: `Chart.tsx`, `analysis/AnalysisCharts.tsx`, `SnapshotCharts.tsx`, `ComparisonCharts.tsx`, plus the menu in `analysis/LightweightChartTools.tsx`.
- **Payload field names are unverified.** No broker SDK is installed in this environment; the names (`volume_traded`, `vol_traded_today`, `ttq`/`ltq`, Kotak `volume`) come from the SDKs as known, and the Breeze option fixture in `test_breeze_service.py`. The probe settles them.

#### Decisions (2026-11-14)
1. **Indices hide VOL and VWAP.** Spot indices (NIFTY, BANKNIFTY) have no volume; the same rule on both renderers (hide, or disabled with a hint). No futures volume is borrowed for an index.
2. **Probe first, then build live volume.** Track B proceeds in parallel since it does not need the live feed.
3. Orders, stoplosses and square-offs never depend on volume. Live volume is not promoted to `preprod` without the user's real-session test.

#### Proposed approach
- **Track A, probe.** `scripts/probe-live-volume.py` (like `scripts/check-history-volume-probe.py`), run by the user in market hours: raw payloads for a stock, a CE/PE and an index on Kite (LTP vs QUOTE), Fyers (does `MODE_LTP` strip `vol_traded_today`?), Breeze (`ttq`/`ltq` on equity vs options) and Kotak (SFeed scrip volume), plus a future for Swing. Findings go into this section before Track C code.
- **Track B, charts.** (1) Put KLine VWAP on `candle_pane` stacked, in both creation sites; hide it on 1D. (2) A shared helper `frontend/src/indicators/vwap.ts` (running `sum(HLC/3 x vol) / sum(vol)`, reset on `floor(time/86400)`, typical price while cumulative volume is 0) and a volume-histogram mapper. (3) Lightweight: carry volume through `Chart.tsx` (`toCandle`, `mergeRecentTicksIntoHistory`, `toIndicatorCandle`, the three `setData` sites, the live window), add a VWAP line and an overlay histogram, update the forming bar on every tick, and add menu items and saved state (`LightweightChartState`, the `:indicators` object, `analysis-lw-*` keys) next to "EMA 9/21"; the same in the four analysis chart files. (4) The no-volume gate mirrors KLine's `hasVolume`.
- **Track C, live volume (after the probe).** (1) Each adapter keeps the previous cumulative value and emits the difference; Kite moves to QUOTE mode. (2) One shared pure guard: the first tick after a subscribe or reconnect is a baseline only; a lower cumulative value means a reset (volume 0 for that second); a strike change or provider failover resets the baseline; indices stay `null`, never 0. (3) `TickEvent` documents `volume`; hub and session code unchanged. (4) The desktop live stream carries volume into the existing SQLite column. (5) The gap-fill ticks get volume (a minute-cadence Kite or Kotak frame puts its volume on the minute's last second). (6) The Swing live bar and quote merge carry it. (7) The frontend handoff rule: a history-seeded bar gets live deltas only after the history watermark, in `mergeKLineTick` and `aggregateLiveCandles`, keeping `tickedThrough` de-duplication. (8) Stepwise `bar_paused` carries `bar_volume` so the completed bar corrects tick batching.
- **Tests.** Backend: `test_ohlc_volume.py` plus a guard test (baseline, reset, reconnect, strike change, failover, index null), adapter fixtures (Fyers has no unit tests today), gap-fill volume, desktop live stream; check exact-dict assertions in the Breeze, Kite, hub and Kotak tests. Frontend: `phase22Charts.test.ts`, `liveCandles.test.ts`, `analysisVolumeIndicators.test.ts`, a unit test for `vwap.ts`, Playwright in `frontend/tests/phase22/charts.spec.ts` and `analysis-tools.spec.ts` (Lightweight toggle, persistence, no-volume gate); the webapp reruns the same harness.
- **Order of work.** Track B (one or two PRs) alongside Track A (probe script PR); Track C after the user runs the probe, one broker per PR, starting with the broker used most in live sessions.

#### As built
**Track B, charts (2026-11-14, branch `feat/vwap-volume-charts`, PR into `dev`).**
- KLine: VWAP is created on the candle pane, stacked like MA/EMA (the library gave it a sub-pane of its own; confirmed in the library source and in the running chart). `overlayIndicators` and `indicatorUnavailable()` live in `shared/charts/catalogue.ts` and both creation sites use them (`KLineChart.tsx`, `useKLineIndicators.ts`); VWAP is hidden on `1D` and, with VOL, on instruments with no volume.
- Lightweight: `frontend/src/indicators/vwap.ts` (pure maths, daily reset on the IST date) and `volumeStudies.ts` (histogram + VWAP line, `setData` / `update`). Wired into `Chart.tsx` (equity, options and external/Swing/Browse history, the forming bar with the KLine volume rule, the stepwise correction, a menu with VWAP and Volume that appears only when the data has volume) and into the Analysis charts through `useLightweightTools` (`AnalysisCharts.tsx` underlying and option charts, `ComparisonCharts.tsx` trades and pattern charts; menu in `LightweightChartTools.tsx`). Preferences: VWAP and Volume default to off; `analysis-lw-vwap` / `analysis-lw-volume`, and `showVwap` / `showVolume` in `LightweightChartState`.
- Not changed: the Snapshot viewer's Lightweight charts (`SnapshotCharts.tsx`) have no indicator menu at all (EMA is always on), so they get no VWAP. The desktop and phone have no Lightweight chart.
- Not done here (Track C): live ticks still carry no volume, so on a live session the forming bar keeps its history volume and VWAP is flat inside it.
- Tests: `frontend/src/indicators/vwap.test.mjs` (7, node), `windowsapp/src/analysisVolumeIndicators.test.ts` (5: overlay pane, daily skip), Playwright `analysis-tools.spec.ts` and `charts.spec.ts` (VWAP/Volume offered only with volume, persistence, renderer switch, maximize); full frontend Playwright 48 passed, windowsapp, mobile and webapp typechecks clean. Manual steps: `docs/phase24-manual-acceptance.md` section F, steps 8-10.
- Other KLine indicators that draw over price (BOLL, SuperTrend, Ichimoku, MA Ribbon, HMA, Pivot Points) are still created without a `paneId`, so they too get a sub-pane. Left as is (not asked for); check whether that is intended.

**Track A, probe (2026-11-14, #829).** `scripts/probe-live-volume.py` is built and merged: it subscribes to the Kite, Fyers, Breeze and Kotak market-data websockets, keeps the raw payloads and prints which fields carry volume and whether each is a cumulative day total. It places no orders. It was first run on 2026-11-16 for Kite and Breeze (findings below). To run it: market hours, backend stopped, usage in the script header; the Kotak probe needs `--kotak-totp` and ends the app's Kotak session.

**Track A, probe findings (run 2026-11-16 by the owner, Kite and Breeze only; raw payloads in `DATA_DIR/../adhoc/live-volume-probe_kite.json` and `_breeze.json`, 40 s per mode).** Fyers and Kotak were not run, so their feeds are still unknown.

| Feed | Index (NIFTY 50) | Option (NIFTY 17-Nov 25500 CE) | Stock (NAUKRI) |
|---|---|---|---|
| Kite **LTP** (what the app subscribes today, `kite_service.py` `MODE_LTP`) | `last_price` only, about 4 ticks/s | `last_price` only, about 1.3 ticks/s | `last_price` only, about 0.9 ticks/s |
| Kite **QUOTE** | no volume field | `volume_traded` (cumulative day total, only ever rose), `last_traded_quantity`, `total_buy_quantity`, `total_sell_quantity`, `average_traded_price` | the same fields |
| Kite **FULL** | no volume field | QUOTE plus `oi` (cumulative), `oi_day_high/low`, `last_trade_time`, 5-level `depth` | the same (`oi` is 0 for a cash stock) |
| Breeze exchange quotes | no volume field, about 10 ticks/s | `ttq` (cumulative total traded quantity, only ever rose), `ltq`, `totalBuyQt`, `totalSellQ`, `OI`, `ttv` (text, ignore) | `ttq`, `ltq`, buy/sell totals |

What it means for Track C:
- **Volume per second is the difference of a cumulative total**: `volume_traded` on Kite, `ttq` on Breeze. In every sample the total only rose (no decreases), so a negative difference means a reset or a bad tick and must be dropped, not subtracted. **`last_traded_quantity` / `ltq` goes up and down and is the size of one trade; the feed is a snapshot stream (about 1 to 1.5 ticks a second on this option), not every trade, so summing it would undercount.** Do not use it for bar volume.
- **The app must change its Kite subscription from LTP to QUOTE** for stocks and options (LTP carries no volume at all). FULL adds depth and OI that nothing needs; QUOTE is enough. The index stays on LTP: **indices carry no volume on either broker** (consistent with the decision that indices hide VOL and VWAP).
- Ticks are sparse on options and stocks (under 2 a second), so most seconds have no tick; a second's volume is the total at its last tick minus the total at the last tick before it, and a second with no tick has volume 0 (the next tick carries the catch-up, which lands in the second it arrives in, the same rule the history cache uses for filled seconds).
- The first tick of a session has no previous total: use it only as the baseline (the day's volume before the subscription is not a bar's volume).
- The probe ran at a time of day when the WSL clock read 08:20 to 08:30 (UTC, the markets were open); timestamps in the JSON are the host's, not IST.
- Not yet known: Fyers (does `MODE_LTP` strip `vol_traded_today`?) and Kotak SFeed volume, and whether Kite `volume_traded` resets for a contract that is re-subscribed mid-day (assume it does not, and keep the negative-difference guard).

**Track C, step 1: shared guard and Kite (2026-11-16, branch `feat/live-volume-kite`, PR into `dev`; the owner decided volume changes go on `dev` only, no `preprod`).**
- `backend/app/services/volume_delta.py` (`VolumeDelta`, `clean_total`): baseline on the first usable total, reset on a lower total, ignore unusable values; per-trade quantities are never summed. Details in `docs/backend-technical-constraints.md`, "Live volume".
- Kite: QUOTE mode for every subscription (`KITE_STREAM_MODE`, default `quote`, `ltp` as the switch back), `_OHLCAccumulator` gains `volume` / `volume_seen` and `candle()`, per-token guards cleared on (re)connect and dropped with the token. Indices get no `volume` key. Hub and session code are unchanged (the hub spreads the tick dict).
- Tests: `backend/tests/test_live_volume_kite.py` (27): the guard (baseline, reset, bad values, strings), the accumulator (sum within a second, no key without volume, zero is not missing), the adapter on real-shaped packets (cumulative to per-second, index no key, `last_traded_quantity` ignored, backwards total, late tick keeps its volume, reconnect baseline, unregister, flush), the stream mode and both subscription sites.
**Track C, step 2: Breeze (2026-11-16, branch `feat/live-volume-breeze`, PR into `dev`).** `ttq` through the shared guard in `BreezeStreamManager._tick_volume` (a zero total is "no volume", so the index and an untraded contract carry no `volume` key); the accumulator moved to `services/ohlc_accumulator.py` and is shared by Kite and Breeze. Tests: `backend/tests/test_live_volume_breeze.py` (8; probe-shaped packets, text totals, `ltq` ignored, index, reset, independent feeds, candles on the queue). Existing Breeze and Kite tests pass unchanged.
- Next steps, in order: Fyers and Kotak once probed, gap-fill ticks, the desktop live stream, the Swing live bar, the frontend handoff rule (`mergeKLineTick`, `aggregateLiveCandles`), `bar_volume` on `bar_paused`.

**Track C.** Nothing built yet; the Kite and Breeze probe findings above unblock it (Fyers and Kotak are still to be probed). Add a dated note and the test counts here after each PR, and record the probe findings under Track A when the user has run it. Also refresh the Phase 24 row in `CLAUDE.md`, `docs/frontend-technical-constraints.md` (Volume), `docs/backend-technical-constraints.md` and `docs/phase24-manual-acceptance.md` section F as each track lands.

### PATTERNS AND STRUCTURES ON MINUTE DATA, AND MAX PRICE IN PATTERNS (requirement 2026-11-14)
**Status:** requirement and approach written; nothing built. Branch `feat/patterns-minute-maxprice`, PR into `dev`. "As built" below is updated at every step.

#### Requirement
1. Patterns, Structures (Chart Structures and Fine Structures) draw candles of 1m to 60m, so fetch **minute-level** data like Browse does (#814) instead of Breeze second-level data, so they load fast. Cross-check every flow that downloads OHLC data and switch every one that is not replay, stepwise or an Analysis section.
2. Patterns picks its strikes with an OTM offset only. When Settings has **Max Price** selected (`max_price_mode = threshold`, caps `max_price_threshold_ce` / `_pe`), Patterns uses it too.

#### Evaluation (2026-11-14, from the code)
- **Today.** `pattern_logger.py` `ohlc_equity` / `ohlc_options`, `chart_structures.py` `get_ohlc`, `fine_structures.py` `get_ohlc` / `get_ohlc_options` call `fetch_historical` / `fetch_options_historical` (Breeze 1-second candles, about 25 paced requests per option day) then `load_*`, `resample_to_candles`, `candles_to_records`. They run their blocking I/O on the event loop and are always in `replay` history mode. `GET /api/data/price-at` (Patterns' 09:15 ATM) and `GET /api/data/options/find-strike-by-price` (Fine Structures' Max Price, a full second-level option day per scanned strike, up to 30) are second-level too, which would defeat a faster chart route.
- **Minute path to reuse.** `minute_history.load` (frame `open/high/low/close/volume/observed`, UTC-labelled IST, no gap fill; sources: complete Breeze second-level cache read-only, minute cache, Kite minute, Breeze `1minute`; cache `OHLCDATA_DIR/minute/<provider>/<id>/<date>.parquet`, never a replay file name). `routers/data.py::_load_minute` has the error contract (503 token, 404 other, `FileNotFoundError` passes). `resample_to_candles` and `candles_to_records` work on a minute frame with the same timestamps.
- **Max Price today.** Patterns ignores `max_price_mode`: one OTM pair from the 09:15 price (`PatternLibrary.tsx` `handleLoadChart`), only the CE strike is stored (`PatternAnnotations.strike`), and on reload (`handleGalleryLoad`) and in the pattern-vs-trade comparison (`shared/analysis/PatternVsTradeComparison.tsx`) that CE strike is used for the PE side too. The Max Price resolvers: the legacy `options_service.find_strike_by_max_price` (second-level, ATM fallback) and `desktop_preparation.prepare()` (strict, no look-ahead, minute data in Browse mode).

#### Flow classification
| Flow | Entry | Second-level needed? | Decision |
|---|---|---|---|
| Pattern Library equity and options OHLC | `pattern_logger.py` | No | **Minute** |
| Chart Structures OHLC and sparkline | `chart_structures.py` | No | **Minute** |
| Fine Structures equity and options OHLC | `fine_structures.py` | No | **Minute** |
| ATM price for Patterns (09:15) | `data.py` `price-at` | No for Patterns | **Minute**, new optional `granularity=minute` |
| Max Price strike for Patterns and Fine Structures | `data.py` `find-strike-by-price` | No for them | **Minute**, new optional `granularity=minute` |
| Pattern side of the comparison charts | pattern routes | No | follows the pattern routes |
| Trade side of the comparison; Trade Analysis, Walkthrough, What If, Label trades, Snapshot charts | `data/*` | Yes (exact marker and as-of candles) | unchanged |
| AI helper `ohlc-context`, snapshot candle, excursion | `analysis.py`, services | Yes (exact entry/exit bars, `observed` seconds) | unchanged |
| Replay, stepwise, paper and real history and gap fill, paper EOD quote, session-start strike pick | simulation, desktop services | Yes | unchanged |
| Offline scripts | `scripts/` | n/a | unchanged |

#### Decisions (2026-11-14)
1. The Max Price cap is checked at **09:30** (like Browse and Fine Structures). The ATM price for OTM stays at 09:15.
2. Max Price applies to **indices only** (NIFTY, BSESEN), as everywhere else; stocks stay OTM.
3. A Max Price miss is an error message, never a silent ATM fallback (the strict resolver of `prepare()`).
4. `price-at` and `find-strike-by-price` keep their current second-level behaviour unless `granularity=minute` is sent, so session start, replay and paper are unaffected.

#### Proposed approach
- **Backend.** The five OHLC routes read `minute_history.load` (through `_load_minute`), keep the `days_back` prior-day loop (a day with no data is skipped), the concat, `resample_to_candles` and `candles_to_records`; blocking I/O moves off the event loop; index responses omit volume as before; an unsupported symbol is a 422, not a 500. `price-at?granularity=minute` returns the open of the minute bar starting at `HH:MM:00` (the exact price at that instant, no look-ahead), else the last close of a finished bar. The strike scan in `desktop_preparation.prepare()` is extracted into `find_max_price_strike(...)` and also serves `find-strike-by-price?granularity=minute`.
- **Two strikes saved.** `strike_pe` is added to a pattern chart (create, update, meta); `strike` stays the CE strike; every reader falls back to `strike` for older charts.
- **Frontend.** `patternStrikes.ts` (pure) decides OTM or Max Price from the Settings values. `PatternLibrary.tsx` gets the ATM through `getPriceAt(..., minute)` and, for Max Price, both strikes through `findStrikeByPrice(..., '09:30:00', minute)`; the OTM input is replaced by a read-only "Max price CE / PE" line in that mode; save sends both strikes; the gallery and `PatternVsTradeComparison` use `strike_pe ?? strike` for PE.
- **Known differences from second-level data.** Illiquid option days lose the back-filled flat early candles (no gap fill); provider minute OHLC can differ slightly from Breeze seconds aggregated; today's minute cache lives 60 s; a past day already cached at second level is reused read-only.
- **Tests.** Backend: pattern, chart-structures and fine-structures `ohlc` routes with `minute_history.load` patched and `fetch_*` asserted not called; index volume; 503 and 404; skipped prior day; `price-at` and `find-strike-by-price` minute; the extracted scan agrees with `prepare()`; `strike_pe` round trip and fallback. Frontend: `patternStrikes.test.mjs`.

#### As built
**2026-11-14, branch `feat/patterns-minute-maxprice`.**
- **Minute data.** New `backend/app/services/minute_ohlc.py` (`candle_records`, `load_candle_records`): prior days plus the selected day from `minute_history.load`, resampled with the existing `resample_to_candles` / `candles_to_records`, off the event loop, index volume omitted (its option contracts keep volume), errors as in the other minute routes (503 token, 404 no data or failed provider, 422 unsupported symbol passes through instead of the old 500). The five OHLC routes use it: `pattern_logger.py` `ohlc/equity` and `ohlc/options`, `chart_structures.py` `get_ohlc`, `fine_structures.py` `get_ohlc` and `get_ohlc_options` (their 404 messages are unchanged). Nothing else was switched: replay, stepwise, paper/real, all Analysis sections, `ohlc-context`, snapshots and excursions stay second-level.
- **Data routes.** `GET /api/data/price-at` and `GET /api/data/options/find-strike-by-price` accept `granularity=minute` (default behaviour unchanged). `desktop_preparation.price_at` returns the open of the minute bar that starts at the time (else `price_before`); the strike scan inside `prepare()` is now `find_max_price_strike(...)`, shared by `prepare()` and `find_max_price_strike_minute(...)` (route: miss is 404 with the reason, provider failure 503, bad cap 422, unknown symbol 400).
- **Two strikes.** `strike_pe` added to a pattern chart (create, update, list meta; `strike` stays the CE strike; update also accepts `strike`). `shared/analysis/PatternVsTradeComparison.tsx` uses `strike_pe ?? strike` for the PE side, which also corrects the Windows app and phone views.
- **Patterns page.** `frontend/src/patternStrikes.ts` (pure): index + Settings `threshold` gives Max Price with the per-side caps, anything else OTM. `PatternLibrary.tsx`: ATM through `getPriceAt(..., '09:15', 'replay', 'minute')`; Max Price through `findStrikeByPrice(..., '09:30:00', 'replay', 'minute')` per side; the OTM box is replaced by a read-only "Max price: CE up to ₹x, PE up to ₹y (Settings)" line in that mode; save sends both strikes (update too); the gallery reload and the comparison use each side's own strike. A failed pick shows the server message and loads nothing.
- **Tests.** Full backend suite with DynamoDB Local up: 3322 passed. Backend: `test_minute_ohlc.py` (24: stitching, timestamps, skipped prior day, index vs option volume, the five routes with `minute_history.load` faked and second-level loaders forbidden, 404/503/422 mapping, `price-at` and `find-strike-by-price` with and without `granularity`), `test_desktop_preparation.py` (+5: `price_at`, the extracted scan agrees with `prepare()`, no ATM fallback, the minute scan never asks for seconds), `test_pattern_logger.py` (+5: strikes saved, listed, updated, round trip through the routes, older charts; its two old OHLC tests now fake the minute path). Frontend: `patternStrikes.test.mjs` (7), Playwright `pattern-library.spec.ts` (7, against a mocked backend: OTM calls, Max Price calls and strikes, failed pick, the real Save sends both strikes, a stock stays OTM, a saved chart reopens with its own PE strike and an older one with one strike). Manual steps: `docs/phase24-manual-acceptance.md` section I; behaviour notes: `docs/live-history-providers.md`.
- **Follow-up (2026-11-14).** The read-only "Max price: CE up to ₹x, PE up to ₹y" line was replaced by Max Price dropdowns like the trading screen's, one for CE and one for PE: presets of the symbol (`shared/optionPremiumPresets.ts`), starting from Settings, a change saved to Settings (`max_price_threshold_ce` / `_pe`) like trading does; Settings still decides OTM or Max Price. Tests: `pattern-library.spec.ts` now 10 (dropdown values and presets, another value drives the pick and is saved, Sensex presets, OTM setting shows the OTM box); `patternStrikes.test.mjs` 6.
- **Not done / left as is.** `find-strike-by-price` without `granularity` (session start, Add pane) keeps its second-level scan and ATM fallback. `price-at` and the strike picker used by session start stay second-level. A test that tried a stock symbol on the new route reached the real minute provider before it was replaced (read-only history request, nothing written); the new tests fake `minute_history.load` everywhere.

#### Browse scroll-back jumped over days (bug, 2026-11-14)
Website Browse showed 13, 12 and 11 Nov and then jumped to 22 July when scrolling back. **Cause:** `browse_history.page` fetches the days it does not have from Kite, then Breeze; when those failed (an expired token is the usual reason) it still returned the days that happened to be cached from earlier browsing, with no error, and the client continues from the oldest candle it holds, so the days between were never asked for again. Reproduced in `backend/tests/test_browse_history.py` before the fix. **Fix:** `_fill_days` also returns the days that failed (as opposed to days no source has data for); `page()` returns only the contiguous run next to the seam and raises a 503 with the reason when the day next to the seam failed; a real gap (nothing failed) is still skipped. A provider answering a window with no rows at all no longer crashes the request (`rows.index.date` on an empty frame). Tests: `test_browse_history.py` (+3). Manual steps: `docs/phase24-manual-acceptance.md` section J. The initial three-day view (`/api/data/historical`) still skips a prior day that returns 404 or 503; not changed here.


### Browse: changing the interval no longer leaves a hole (2026-11-22)
Found from the owner's `BROWSE-DIAG` log: after a switch from 3m to 5m the chart asked for older candles with the **3m** data's oldest time (27 Oct) as the cursor, and the server correctly answered for 5m (26 Oct and before); merged with the new 5m first load (18 Nov), the chart showed 18 Nov, then 26 Oct (and, after 15m, May). The render that carries a new interval still held the old interval's candles, and the chart scrolls back from their oldest one. Fix (website `useBrowseCandles`, desktop Browse tile): the held candles carry the pane and interval they were loaded for and are not given to the chart for another one; a scroll-back is answered only for those candles and a cursor that is not older than their oldest (`acceptCursor` in `shared/browse/browseModel.ts`), and the same page asked twice at once is fetched once. The server's pages were correct and are unchanged. Tests: `frontend/tests/phase22/browse-candles.*` (fails on the old hook), `windowsapp/src/browseCursor.test.ts`.
