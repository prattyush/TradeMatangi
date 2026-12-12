# Phase 28 manual acceptance

## A. Order timing (Sprint 1)
1. Settings > GuardRails > ORDER TIMING: tick Enabled, interval 3 min, save. Start a **replay** session at speed 1 (the guardrail is read when the session is created).
2. Mid-bar (for example 09:17:30 on a 3-min bar) place a limit order: refused with a "Outside Order Window · TIMING ..." toast. At 09:17:52 to 09:18:09 the same order is accepted.
3. Mid-bar: dragging an order line, editing a stoploss, converting an order, starting a strategy and changing its price or size are all refused; the line goes back.
4. Mid-bar: **Cancel** an order, cancel a strategy and **Flatten / Exit All** work. An existing stoploss or target still fills mid-bar.
5. A manual market sell that only closes a position is refused mid-bar and accepted in the window.
6. **Stepwise:** at the pause after a bar, orders are accepted; the Next Bar press runs the next bar and orders are refused until the next pause.
7. **Paper** (live market hours): the window follows the wall clock, not the replayed history.
8. Interval 5 min: the window is at xx:x4:50 to xx:x5:10 style 5-minute boundaries.
8b. **Window setting:** choose 30 seconds, save, start a new session: orders are accepted from 30 s before to 30 s after each bar close (a minute in all) and refused outside it; the refusal reads "30s before to 30s after". 10 is the default; the choices are 10, 15, 20, 25 and 30. A running session keeps the window it started with.
9. AI Helper order placed mid-bar goes through. Starting an **AutoStop** mid-bar works (it fires at the bar boundary); starting BreakEven, TargetProfit or any other strategy mid-bar is refused.
10. Windows app: same checks with the desktop GuardRails & Block form; the refusal shows as a toast.
11. Real trading: **dev only until tried in replay, paper, then real.**

## B. Dynamic guardrails (Sprint 2)
1. Start a replay session. The header shows **Guardrails (n) ▾** next to BLOCK (website) or the Block button (Windows app).
2. Tick **Order timing**: it applies at once; place an order mid-bar and it is refused. Untick it: a confirmation appears; **Turn off** lets the order through, **Keep on** leaves it.
3. Open Settings: the saved Order timing setting is unchanged. Start a new session: it starts from the saved settings, not the toggles.
4. Toggle Order timing on, refresh the page (or reopen the Windows app), resume the session: the toggle is still on.
5. (Changed 2026-12-03) Only Order timing is dynamic. Open the dropdown: Cooldown, Ban, Max size, Max per entry and Min gap show their state with a **locked** tag and their boxes cannot be ticked or unticked; hovering one says to change it in Settings > GuardRails for the next session. Change one of them in Settings and start a new session: it applies there.
6. Paper and Real: the same menu works; **dev only until tried in replay, paper, then real.**

## C. Block Rectangle (Sprint 3)
1. In a replay session open **Guardrails** > *Draw block rectangle*. A toast tells you to draw. Pick the Rectangle tool and draw a box around the current price on the CE chart (try the underlying and the PE too). The header button turns red and lists the limits.
2. Drawing a box that does not contain the current price is refused with a message and no block starts.
3. Place an order, edit a stoploss and start a strategy: all refused with "Trading Paused · RECTANGLE ...". Cancel, Flatten / Exit All and an AI Helper order still work.
4. Replay a bar whose **high** goes above the box but whose **close** is inside: still blocked. Replay a bar that **closes** outside: a "Block rectangle lifted" toast appears and orders work again.
5. Draw another box and press *Remove block*: orders work at once.
6. Stepwise with a 3-min bar and a 3-min chart: the block lifts at the pause when the bar closes outside the box.
7. Refresh the page or resume the session while a box is active: the block is still on.
8. Both chart types (Lightweight and KLine) and the Windows app: the same flow. **Dev only until tried in replay, paper, then real.**

## D. Label before restart guardrail (Sprint 4)
1. Settings > GuardRails > LABEL BEFORE RESTART: tick Replay, save. Run a replay with two closed trades, stop it **without labelling**. Start another Replay: refused with a toast that names the session ("GUARDRAIL:LABELS ..."). The same in the Windows app.
2. Label both trades in Analysis > Label Trades. Start a Replay again: it works.
3. A Stepwise or Paper start is unaffected while only Replay is ticked; tick Stepwise and the same rule applies to Stepwise sessions only (a Replay with unlabelled trades does not block a Stepwise start).
4. A session with only an open position, a session still running or paused, a Strategy Practice run, and anything created before you ticked the box never block. Resuming an unlabelled session works.
5. Real trading is never blocked and its unlabelled trades never count.
6. Untick and tick again: older sessions no longer count (the box remembers when it was switched on).

## E. Restart script (Sprint 5)
1. `python scripts/reset-sessions.py --email you@example.com --type sim --from 2026-11-01 --to 2026-11-30` lists the sessions and counts and deletes nothing (dates are market dates; `--type` repeats for stepwise and paper; `real` is refused).
2. Stop the backend, add `--backend-stopped`, type `reset N`: a backup file is written, the sessions disappear from Analysis, the simulation wallet for those days is rebuilt, other types, other dates, swing and real sessions are untouched.
3. `python scripts/backup-ddb.py restore <backup> --backend-stopped` brings them back.

## F. Scripts page and script review (Sprint 6)
1. Website: sign in as a normal user, open Settings: no **scripts** tab. Sign in as an admin: Settings > **scripts** lists every script by category with a safety badge; hovering a row shows what it does; clicking it shows details, what it needs and example commands with a Copy button. The page says it never runs a script, and has no Run button.
2. The search box narrows the list (try `reset`, `destructive`, `--backend-stopped`).
3. Webapp: the same as 1 and 2.
4. Windows app (after a rebuild): Settings as a normal user has no **Scripts** tab; as an admin there is one, with the same list and details as the website.
5. `GET /api/admin/scripts` and `GET /api/desktop/v1/settings/admin/scripts` return 403 for a normal user.
6. Skim `docs/scripts-review.md`: the 11 browser checks marked **needs update** are the follow-up list.

## E2. Wallet chain (Sprint 5b)
1. `python scripts/repair-sim-wallets.py --email you@example.com --from <first day after your last remaining Replay or Stepwise session>` lists the days whose balance would change (marked `*`) and changes nothing.
2. After checking the list, stop the backend and add `--apply --backend-stopped`, type `repair N`: a backup is written, the Wallet widget on those dates shows the new balances (a day you set by hand keeps its amount), and a second listing shows no `*`.
3. Open the next new Replay date: it opens at the closing balance of the day before it. Restore with `backup-ddb.py restore` undoes step 2.
4. A later `reset-sessions.py` over Replay or Stepwise dates ends with a "Replay / Stepwise wallets" section that lists and re-chains the days after the deleted sessions.

## E3. Fresh start (Sprint 5c)
1. `python scripts/reset-sessions.py --email you@example.com --type sim --type stepwise --from <date> --to <last date> --fresh-wallets` lists the sessions and the wallets that would be removed, and deletes nothing.
2. Stop the backend, add `--backend-stopped`, type `reset N`: sessions and later wallets are gone, two backups are written.
3. Start the backend, open `<date>` in simulation, set the capital in Settings > Wallet. Trade the day, move to the next date: it opens at the closing balance of the day before. Skip a date and move on: it opens at the last traded day's close.
4. Paper and Real wallets and sessions are unchanged.

## E4. Separate Replay and Stepwise wallets (Sprint 7)
1. Website, Replay: Settings > Wallet shows `REPLAY WALLET — <date>`; set 100,000 and start a Replay session, trade, stop. Switch the Stepwise button on: the wallet beside the controls and Settings > Wallet now show `STEPWISE WALLET` with its own amount (150,000 if it has none).
2. Start a Stepwise session on the same date, trade, stop: the Stepwise wallet changes and the Replay wallet does not (switch Stepwise off to check).
3. Move to the next date in each mode: it opens at the previous day's closing balance of the same mode only.
4. Windows app: Replay and Stepwise show `Replay wallet` and `Stepwise wallet`, each separate; a running Stepwise session locks only the Stepwise wallet reset.
5. A Stepwise session started before this change still resumes and trades on the Replay wallet.

## E5. Fresh start with no sessions left (Sprint 5d)
1. With no Replay or Stepwise sessions after the date, `python scripts/reset-sessions.py --email you@example.com --type sim --type stepwise --from <date> --to <last date> --fresh-wallets` lists the wallets it would remove (read-only).
2. Stop the backend, add `--backend-stopped`, type `fresh N`: a backup is written and the wallets after `<date>` are gone. `backup-ddb.py restore <backup> --backend-stopped` brings them back and reports "Restore complete and verified".

## E6. Desktop Settings look (Sprint 8; needs a Windows rebuild)
1. Open Settings > GuardRails: one card per guardrail, readable labels, hints under the titles. Switch Cooldown off: its fields grey out; switch it on again. In Max size, change "Limit as" between Percentage and Fixed amount: only the matching amount shows.
2. Change a few values (a switch, a number, a mode), press Save settings, reopen Settings: they are kept, and a new session obeys them (for example the Block duration).
3. Click through General, Trading, Analytics, Strategies, Desktop Options, Sharing, Drawing & Display, Admin, Scripts and Profile: nothing overlaps or runs off the window, also in a narrow window; Reset wallet, Connect Kotak Neo and Change password still work.

## G. Admin Holidays screen (Sprint 9; the Windows app needs a rebuild)
1. Sign in as an admin. Settings has a **Holidays** tab (website and Windows app); a normal user does not see it.
2. It opens on the current year: the NSE-list days (badge "NSE list", no Remove) and any days added earlier (badge "Added", an editable reason and Remove). ‹ › move between years; **This year** comes back. A year the NSE list has no dates for (2027 today) shows the "add each closure here" notice.
3. Pick a Saturday: the form explains that the market is closed anyway and the button stays disabled. Pick a day that is in the NSE list (for example 2026-11-24): it says it is already a holiday.
4. Pick a normal weekday, type a reason and press **Add holiday**: it appears in the list at once. Open Deep Dive > Mark days (or Browse) for that month: the day is struck through and cannot be marked.
5. Change the reason of an added day and press **Save note** (or Enter): the note is kept after closing and reopening Settings. Type the same date in the form again: the button says **Update note** and no second row appears.
6. **Remove** an added day and confirm: it disappears and the day is a trading day again (Mark days no longer strikes it through).
7. Sessions you already saved on a day that you then marked as a holiday are still there in Analysis.

## H. Day / Week candles and scroll-back in Analysis (Sprint 10; the Windows app needs a rebuild)
1. Analysis > a day card > **Notes** tab and Summary > **Show charts**: the Underlying chart's interval list ends with **Day** and **Week**; the CE / PE chart has minute intervals only.
2. Pick **Week**: about two years of weekly candles, each starting on a Monday; the selected day's week is the last bar when the day is in the past. Pick **Day**: daily candles up to the selected day; drag left and earlier days load (a short "loading" and the chart keeps its place).
3. On Day, add an EMA and an RSI: they follow the daily candles. VWAP is not offered. The header says "Day · IST" or "Week · IST".
4. Draw a line and a text on the 3m chart, switch to Day and Week: they are there (on the bar of their time); change one on Day, switch back to 3m: it is where it was drawn. Do this on the Lightweight and the KLine setting.
5. Open a chart of Trades, Label Trades, Walkthrough or What If (3m): drag left past the first loaded day: earlier days appear without a jump. The CE / PE chart does not scroll back. With Historical Days set to 0 nothing extra loads.
6. The buy and sell markers of the day sit on the right bar on Day and on Week (one bar per day or week).
7. The Summary card and the deck have no "Daily scale" tab any more.

## H2. Day / Week and scroll-back in Patterns (Sprint 11; the Windows app needs a rebuild)
1. **Analysis > Patterns** (Trades vs Pattern comparison): both Underlying charts have Day and Week; the CE / PE tabs do not. On Day, the pattern marks sit on their day's bar. Do this on the Lightweight and the KLine setting.
2. **Pattern Library** (website and Windows app): the Underlying pane's interval menu ends with Day and Week. Pick Day: clicking a candle marks nothing and the chart says to choose a minute interval; back on 3m, marking works as before and the saved interval of the chart is unchanged. Draw a line on Day and look for it on 3m.
3. Scroll the 3m Underlying pane to the left edge: earlier days load and the view does not jump. The option panes do not scroll back.
4. **Deep Dive**: the Mark days chart, the day workspace and Compare have Day and Week on the Underlying chart (marking only on minute intervals).
5. **Chart Structures**: the website's chart modal has a `3m / Day / Week` choice and scrolls back; the desktop chart has the full interval list with Day and Week. The desktop **Fine Builder** and **Fine Search** underlying charts have Day and Week too (the website's Fine Structures builder does not).
6. Switching Prev / Next in a modal keeps the chosen view; drawings stay on the instrument.

## H3. History tools setting (Sprint 12a; the Windows app needs a rebuild)
1. Settings > General (website and Windows app) has **History tools on trading charts**: Off by default (website: three buttons; Windows: a choice under Sessions). Nothing else changes yet; the Day / Week view and the extra scroll-back on trading charts arrive in 12b to 12d.
2. Pick **Replay, Stepwise and Paper only**, close and reopen Settings (and reload the page): the choice is kept. Pick **All sessions including Real** and **Off**: also kept. The Windows app shows the same value as the website for the same account.

## H4. History view on the website trading chart (Sprint 12b; real-trading screen, dev only)
Try it in this order: a **Replay** session first, then **Paper**, and Real only after that, with Settings > General > History tools set to match (Off, Replay + Stepwise + Paper only, All).
1. Setting **Off**: no History button on any pane in any session type; the chart behaves exactly as before.
2. Setting **Replay, Stepwise and Paper only**: Replay, Stepwise and Paper underlying panes show **History** (bottom left); a Real session and the CE / PE panes do not.
3. Click **History** during a running Replay: a yellow "not live" banner, Day candles (switch to Week), earlier days load as you scroll left, EMA and the drawing tools work. The last bar is the day before the session, never the replay day.
4. While the view is open the replay keeps running: close it with **Back to live** and the live chart is current (no jump, no missing candles), and orders, stops and the order ticket worked all along.
5. Draw a horizontal line at the previous week's high in the History view, go **Back to live**: the line is on the 3-minute chart too (if not, tell me: the drawing scope needs aligning).
6. Arm **Draw block rectangle** (Guardrails menu), open History and draw a rectangle there: no block is created (the arm stays on until a box is drawn on the live chart). Then draw one on the live chart: it blocks as before.
7. With the view open, switch the setting off in Settings: the view closes by itself and the button goes.
8. KLine and Lightweight trading charts, and both Analysis renderers, as far as you use them.

## H5. Scroll-back on the website trading chart (Sprint 12c; real-trading screen, dev only)
Same order as H4: Replay first, then Paper, Real last. Needs Settings > General > History tools to allow the session type.
1. Setting **Off**: dragging the underlying chart to the left edge loads nothing more, as before.
2. Setting on, a running **Replay**: drag the underlying chart left; earlier days load in pages (a short "loading" pause is fine) and the chart keeps its place. The ticks keep arriving while pages load and after, with no jump, flicker or missing bar, and orders, stops and the order ticket work as usual during a load.
3. CE / PE panes do not scroll back (they keep the Historical Days setting). The 3-minute underlying keeps EMA 9 / 21 across the older bars.
4. Change the interval, reload the chart (↻) or end the session while a page is loading: no stale bars, no error.
5. Order ticket Capital % / Risk % and the ratio indicators behave exactly as before scrolling back (they do not use the older bars).
6. KLine: the setting is read when the chart loads; after switching it on, change the interval once (or reload) to enable scroll-back. Lightweight: immediate.
7. **Paper** (and only then Real, with "All sessions including Real"): the same, watching the broker data load does not slow live ticks. Tell me if the chart ever stops updating: that is the failure to look for.

## H6. History view on the Windows tiles (Sprint 12d; real-trading screen, dev only; needs a Windows rebuild)
Same order: Replay first, then Stepwise, then Paper, Real last, with Settings > General > History tools set to match. The tiles' own scroll-back (Windows already had it) is not gated and is unchanged.
1. Setting **Off**: no History button on any tile in any session type.
2. Setting **Replay, Stepwise and Paper only**: the **underlying** tile of a Replay, Stepwise or Paper session shows **History** at its bottom left; CE / PE and futures tiles, a Browse tile and a Real session do not. **All sessions including Real** adds Real.
3. Click **History**: a yellow "not live" banner, Day candles (switch to Week), scroll-back, indicators and drawing tools; the last bar is the day before the session. Replay keeps running underneath; **Back to live** shows the live tile current, with orders, stops and the order ticket working all along.
4. Draw the previous week's high on the History view, go **Back to live**: the line is on the tile (drawings belong to the instrument; tell me if it does not show).
5. With the view open, switch the setting off in Settings: the view closes and the button goes.
6. Several tiles: open History on one; the others keep ticking.

## I. Max Price: jump search and closest strike (Sprint 13; session start is a real-trading path, dev only)
Replay first, then Stepwise and Paper, Real last.
1. NIFTY and SENSEX, CE and PE, Max Price 50 on a day you have used before (cached): the strikes picked are the ones the old search picked (the first strike from ATM at or below the cap).
2. A day not cached yet: session start is noticeably faster (fewer contracts are fetched; the backend log shows fewer `breeze_options_download` lines).
3. A cap below every premium (e.g. 1): no error and no ATM; the farthest strike of the 50-strike window with data is chosen, and a notice says "Max Price CE: no strike at or below 1; using the closest, <strike> at <premium>" (website: a message; Windows app: the trading notice). Re-selecting a strike in a running replay behaves the same.
4. Patterns / Fine Structures / Deep Dive with Max Price: same strikes as before; a cap nothing meets now shows the closest strike instead of an error.
5. The backend log (`backend.log`) has one line per search, `max_price search <symbol> <side> <date> cap=... : looked at N strikes, steps [0, 4, 6, 5]; picked step 6 premium ...; the one-by-one scan would look at M`. N should be well below M when the cap is far under the ATM premium (steps are in the order looked at; the last one or two are the verify probes). A cap nothing meets ends with `(ABOVE the cap, closest strike)`.
6. If a strike looks wrong (higher than the first one at or below the cap), tell me the symbol, date, time and cap and paste that log line.


## J. Shift a Text drawing (Sprint 14; Lightweight charts; the live chart is a real-trading screen, dev only)
Set the chart type to Lightweight first (KLine drags and is unchanged).
1. Analysis, Notes, Patterns, Pattern Library, Chart Structures, Fine Structures, Deep Dive, Browse and a live Replay chart: draw a Text, click it: the bar shows **Edit text**, **Shift** and **Delete**.
2. **Shift**, then click another candle: the text moves there (time and price of the click); reload the page: it is still there; the same text shows on the same instrument's other charts.
3. **Shift**, then Escape: nothing moves. **Shift**, then click past the last candle: nothing moves and the hint stays.
4. Shift, then straight away Edit text or Delete: no error (no stale-revision message).
5. On the live chart in Replay: the Shift click does not also select an order line or place a price pick.

## K. Shift a strategy target line and a pending order line (Sprint 15; website Lightweight trading chart; real-trading screen, dev only)
Replay first, Paper, then Real last.
1. Start a Target Profit strategy: its dashed line shows. Click the line: a bar with **Shift** and **Cancel**. **Shift**, then click a price: the line moves there (0.05 steps) and the left panel shows the new target.
2. A pending stoploss or target order line: click, Shift, click: the order price changes (Paper and Real: also at the broker); a stoploss placed on the wrong side of the last price is refused with a notice.
3. Escape or Cancel leaves everything as it was. A guardrail window (Order timing) refuses the move with the usual message.

## L. 3/4 exit (Sprint 16; real-trading code, dev only)
1. Target Profit, Underlying Target and Underlying Stoploss each offer **3/4** next to Half and Full (order panel and right-click; Windows menu too); the line label says 3/4.
2. With 1, 2, 3, 4 and 5 lots the exit is 1, 1, 2, 3 and 3 lots; the rest stays open as with Half. Editing the size of a running strategy works until the partial exit has started.

## M. Expected tab in the exit popup (Sprint 17; real-trading screen, dev only)
1. Take a trade, close it without labelling the entry, open the exit label button: the popup has **Actual** and **Expected** tabs; fill both, save: Analysis shows both on the trade.
2. A trade whose entry was labelled: the exit popup shows Actual only, as before.
3. Saving with Expected left blank saves Actual only and leaves Expected blank (no "right guess" in Stats). Windows app: the same.

## N. Risk-Free Target (Sprint 18; real-trading code, dev only)
Replay first, then Paper, Real last.
1. Right-click > Start strategy > **Risk-free target here** (Windows: Strategies); the line shows at the target. Start is refused when the target is not above breakeven + buffer.
2. When the price reaches the target: a stoploss appears at average price + charges + 0.20 (long; short: minus) and the strategy completes; closing at that stoploss never shows a loss. With a stoploss already placed lower, it moves up to that price; one placed higher is left alone. A limit target order is not touched.
3. Long and short, options and equity.

## O. Profit / Loss word and the strategy name on pending exits (Sprint 19; real-trading screen, dev only)
Website, webapp and Windows app. Replay first, then Paper, Real last.
1. Settings > P&L Display Mode = **Milestones**: close a winning and a losing trade; the **Pending exit** rows show **Profit** (green) and **Loss** (red) and no number; clicking a row, the popup shows the same word. A flat trade shows **Flat** (grey). The Trade History tables show the word instead of a dash.
2. Currency or percent mode: the rows show the amounts exactly as before. While the risk switch has turned the display into percent, the amounts show again.
3. Label an entry with an Expected category and strategy, then close it: the row's first line is `Category Strategy` (no CE / PE as its title), with the leg (`CE`, `PE`, `EQ`) and the minutes since the close in small text beneath; a long name takes two lines. The popup opened from the row shows the same name. An equity trade works the same.
4. A trade closed without an Expected: the row is as before (`CE` / `PE` / `EQ`, minutes ago).
5. Windows app: the same for 1, 3 and 4 (the title line is the strategy; `CE 24000` is the small line).

## P. Max Price presets, NIFTY 25 and SENSEX 30 (Sprint 20; the dropdown also starts Real sessions, dev only)
Website, Windows app and phone.
1. Session start with Max Price on NIFTY: the cap dropdown lists 25, 30, 50, 75, 100, 125, 150 in that order. On SENSEX: 30, 50, 100, 150, 200, 250.
2. Settings (Max Price caps), Browse (strike pick), the Pattern Library and Fine Structures show the new option for the symbol; the phone Browse Max price sheet shows 7 chips for NIFTY.
3. A saved cap that is not a preset still shows as "(saved)". With nothing saved the default is unchanged (NIFTY 30, SENSEX 50).
4. Replay start with NIFTY cap 25 and SENSEX cap 30: the CE and PE strikes are the first at or below the cap, or the closest above it, flagged (section I).

## Q. Trades table beside the journey on the desktop Day card (Sprint 21; Windows app; Analysis only)
1. Windows app > Analysis > a day with 10 or more trades > Trades: the trades table (Time, Side, Qty, Price, Right, Strike, Commission, Value) is on the left with "Stored order history" under it, and the Day journey is on the right, as on the website.
2. The table scrolls inside its own box at the height of the journey; the journey is complete without a scroll bar of its own; the charts fill the rest.
3. A day with two sessions shows both tables; a day with one trade still shows the table. Click a row: the execution opens.
4. Resize the window (narrow and wide, short): the table never disappears; below 1000 px wide the two stack.

## R. Deep Dive chart toolbar and Volume / VWAP (Sprint 22; website and webapp)
Settings > Trading Chart: try Lightweight, then KLine.
1. Deep Dive > Mark days, the In-depth step and Compare: on each chart the interval, **Indicators** and **Draw** (or the KLine tool buttons) sit right after the symbol name with a gap, not in the far right corner; Maximize / Restore is still at the far right. Narrow the window: the bar wraps, nothing overlaps.
2. On a CE or PE chart (or a stock symbol) **Indicators** lists EMA 9/21, **VWAP** and **Volume**; switch each on, a volume pane and VWAP line appear, and the choice is remembered after a reload.
3. On the NIFTY or SENSEX chart itself Indicators lists EMA only (an index has no volume); that is expected.
4. Pick Day or Week on a stock chart: VWAP is not offered; back on a minute interval it is.


## S. Order timing: allow exit actions (Sprints 23 and 34; real-trading order paths, dev only; the Windows app needs a rebuild)
Replay or Stepwise first, then Paper. Settings > GuardRails > ORDER TIMING: tick Enabled and **Allow exit actions outside the window**, save, start a session.
1. Buy, place a stoploss inside the window. Outside the window (mid bar) drag the stoploss line, or edit its price or quantity: it is accepted. Also the bulk stoploss move.
2. Outside the window (Sprint 34, every exit action is free): **Convert** a stoploss to limit or market, a target to limit; the bulk convert and the **Combine** (merge) of several exit orders; **Split** an exit order; place a new stoploss, target or exit limit that only reduces the position (not larger than it); **add** a TargetProfit, an UnderlyingTargetProfit, an UnderlyingStoploss, a BreakEven or another exit strategy; **shift** or resize one. All accepted.
3. Outside the window, still refused with "Outside Order Window": a buy or sell that opens or adds to a position, a new entry limit, an exit order larger than the position (it would reverse it), converting or editing a pending entry (buy) limit order, and shifting an AutoStop line. An AutoStop can still be armed (it fires at a bar boundary).
4. Untick the setting and start a new session: an exit edit outside the window is refused like everything else.
5. With a Block Rectangle active, an exit edit is refused too (the rectangle always applies).
6. Windows app (after a rebuild): Settings > GuardRails > Order timing has the switch; the same checks hold.

## T. Per-chart Guards dropdown and BAN Averaging (Sprint 24; real-trading order paths and screens, dev only; the Windows app needs a rebuild)
Replay or Stepwise first, then Paper. Use an options session with a CE and a PE chart.
1. Each live chart has a **Guards ▾** button just before Maximize (website Lightweight and KLine, and a Windows tile). It is not on Analysis, Browse or Deep Dive charts. The right-click menu has not grown.
2. On the **Underlying** chart of an options session there is no Guards button (nothing to guard). On an equity session's chart it is there.
3. CE chart > Guards > tick **BAN Averaging** (Refuse adds while in loss). Buy CE, let the price fall below your average, then buy more CE: refused with "BAN Averaging · no adding to a losing CE trade". The PE chart is not guarded unless you tick it there.
4. With the price above your average, adding to the CE position is allowed. Exits and stoplosses are always allowed.
5. Try to untick BAN Averaging while the CE position is open: refused ("cannot be switched off while a position is open on this chart"). Close the position (the PE one does not matter), then untick: it works.
6. Choose **Trim adds in loss to the first entry size**: buy CE 4 lots, let it fall, try to buy 10 more: 4 are bought (the order shows the reduced size). While in profit the full 10 is bought. Changing the mode with a position open is refused.
7. Reload the page / resume the session: the Guards button is red with (1) and the guardrail still applies.
8. Windows app (after a rebuild): the same on a tile.

## U. Bull / bear bar lock (Sprint 25; real-trading order paths and screens, dev only; the Windows app needs a rebuild)
Replay or Stepwise first, then Paper. An options session with CE, PE and the Underlying chart.
1. Underlying chart > Guards > **Wait for a bull or bear bar**: choose Bear, 5 min, **Lock**, confirm. The Guards button turns red. Try a CE entry and a PE entry: both are refused with "Waiting for a Bar · waiting for a bear bar on the 5-min Underlying chart". The CE and PE Guards menus show "Underlying locked: Waiting for a bear bar (5 min)".
2. Exits, a stoploss, Flatten and cancels still work while locked.
3. Let a bull bar and a doji (a small body, under 20% of its high to low) close on the Underlying: still locked. When a **bear** bar with a body of at least 20% of its range closes (judged when the next bar starts), you get "Bar lock lifted", the buttons go back to normal and entries are accepted.
4. The bar that was forming when you pressed Lock does not lift it, even if it ends up a bear bar.
5. Lock only the CE chart (Bull, 3 min): CE entries are refused, PE entries are accepted. There is no way to take the lock off; the menu only shows "Waiting for a bull bar (3 min)".
6. A second lock on the same chart is refused (it shows the existing one). Reload / resume the session: the lock is still on.
7. Stepwise: with 3-minute steps, a 15-minute lock is judged only at the step that ends the 15-minute bar.
8. Windows app (after a rebuild): the same from a tile's Guards button.

## V. Deep Dive: several setups on one day (Sprints 26 and 27; website, webapp and Windows app; the Windows app needs a rebuild)
Open a Deep Dive that already has marked days and tags. Everything marked before this change must look and count exactly as it did.
1. Mark days: on a marked day's **B** (or **S**) there is a small **+**. Click it: the button reads **B×2** and the Marked days list shows "Buy" and "Buy 2" for that date.
2. With two setups, clicking **B×2** does not remove anything (it explains how); remove one setup with its ✕ in the list. The other keeps its number.
3. In-depth: the day strip shows **B1 B2** for that day (single setups still show just **B**). **+ Add setup** adds the next setup of the same side, opens it, and it takes the day's strikes and candle interval.
4. Mark different tag values on setup 1 and setup 2 (for example Valid on one, Not valid on the other). The "Needs marking" list names each unmarked setup ("Buy 2").
5. Both charts show the current setup's marks normally and the day's other setups' marks dimmed (no text). Only the current setup's marks can be picked or removed.
6. Results: the summary says "1 day · 2 setups"; each tag's percentage and n count both setups (Valid on one and Not valid on the other is 50%, n=2). The days table has one row per setup ("Buy", "Buy 2"), and Save to Patterns of each row saves that setup's marks.
7. Group tab: a day with two setups appears as two rows (open one from the list).
8. Compare: the day picker lists "Buy" and "Buy 2" for that date; each pane's chart shows the day's other setups dimmed.
9. Strategy Practice (replay): the day offered starts before the earliest setup's entry. In the review, a day with two recorded Buy setups has two tabs ("Buy setup", "Buy setup 2") and each of your trades is under the setup whose entry is nearest in time.
10. Windows app (after a rebuild): the same.

## W. Deep Dive View (Sprint 28; website, webapp and Windows app; no new route, the Windows app needs a rebuild)
Pattern Library > Deep dive. Use a deep dive with several tags, both sides, a few outcomes and at least one day with two setups.
1. On the list of deep dives, each row has **View** next to **Open**. A deep dive with nothing marked has View disabled. A deep dive shared with you can be viewed too.
2. **View** opens a read-only screen: the header shows "← All", the name with "· View", Previous / Next and "1 / N · date · BUY". There are no steps, no mark tools, no outcome buttons, no tag buttons and no notes box. Nothing you click can change or save anything.
3. Each setup shows the underlying chart and the CE (Buy) or PE (Sell) chart with the day's marks (this setup's marks normal, the day's other setups dimmed), the setup's candle interval, its outcome and grade, Entry and Exit times from the marks, and its notes.
4. The Tags list shows, per tag, this setup's choice (**Valid**, **Not valid** or **Not marked**) beside how often the tag was valid over the whole strategy with its n (for example "75% (n=4)"). The All / Buy / Sell switch there changes which setups those percentages count; it does not change what Previous / Next walks.
5. Previous and Next (and the left and right arrow keys) step through the setups; the ends are disabled. A day with two setups shows both ("BUY" then "BUY #2").
6. Filters: Side, Symbol (only when the deep dive has several symbols), Outcome (any, success, Ideal, Average, Poor, Failed, no outcome) and Tag + Valid / Not valid / Not marked. The position reads "1 / 3" with "3 of 12". The setup on screen stays when the filter still includes it. A filter matching nothing says so, and **Clear filters** brings everything back.
7. **← All** returns to the list; opening a deep dive with **Open** still gives the three steps.
8. KLine and Lightweight chart renderers both work (Settings > Analysis & Patterns chart). Windows app (after a rebuild): the same.

## X. Trade Review themes (Sprints 29 to 33; website, webapp and Windows app; real-trading change near the session snapshot, dev only)

Sprint 29 is backend only, so there is nothing to click yet. Checks for now:
- [ ] Start a new Replay, Paper or Real session, then read its row in the `Sessions` table: `guardrail_limit_snapshot` has `ban_capital_pct`, `ban_enabled` **and `max_win_pct`** (the Max Win percent of your settings). Resume the session after changing the setting: the saved value stays.
- [ ] An older session has no `max_win_pct`; it still opens and trades normally.
- [ ] After `python scripts/setup-dynamodb-tables.py` the tables `TradeReviewThemes` and `TradeReviewLinks` (with `UserDateIndex`) exist on the real database copy.
- [ ] Deleting a session still works (the cascade now also removes that session's trade themes).

Sprint 30 (automatic themes, still no screen; read the `TradeReviewLinks` table or `GET /api/review/card?date=&mode=&symbol=`):
- [ ] Open the Analysis card of a day where one trade took the day from about +3% to about -6% (BAN 12%): `sys:bad_trade_swing` is on that card, with its text.
- [ ] A day with 6 or more trades and fewer than 25% winners has `sys:low_win_rate`; a day with 5 trades does not.
- [ ] A day whose P&L (even open, even if it recovered) reached your BAN limit has `sys:crossed_ban`; a day whose highest P&L reached Max Win has `sys:crossed_max_win`.
- [ ] The themes appear even when the day's trades are not all labelled yet.
- [ ] Remove one through `POST /api/review/day` (`remove`), then open the day again: it does not come back.
- [ ] `python scripts/backfill-review-themes.py --email you@example.com --from <date> --to <date>` lists the cards; with `--apply --backend-stopped` it writes them; a second run says "Nothing to do".
- [ ] Practice sessions never get automatic themes. `reset-sessions.py` leaves no theme of a deleted session behind.

Sprint 31 (editing themes; website and webapp; the Windows app shows nothing until Sprint 33):
- [ ] Open an Analysis day card of Paper, Real, Replay or Stepwise: the **Trades** tab starts with a **Themes** panel. Type a name in **Day themes** and press Enter: a new theme is made and shows as a chip; the collapsed card shows it under the date after a moment.
- [ ] A day the rules flagged shows the system theme with `auto`; hover shows why. Click its × : it goes and stays gone after reopening the card or reading the score again. Type its name (e.g. "Crossed the BAN limit") to put it back by hand (no `auto`).
- [ ] Open **Trades (n with themes)**: tick two trades, type a theme in the box next to "2 ticked": both get it. Remove it from one with its ×. Tick-all selects every trade.
- [ ] A system theme typed into a trade's box is refused with a message; a day accepts it.
- [ ] **Label Trades**: each trade's form has a **Themes** field; add and remove there; the same themes show in the Trades tab and the card header after reopening.
- [ ] A shared (someone else's) history card and a Swing card show no theme controls. With the backend older than Sprint 29 no theme control shows and the cards work as before.

Sprint 32 (the Review screen; website and webapp):
- [ ] Analysis header: **🏷 Review** opens a screen with every theme as a chip (with a count) and an **Any / All** switch; nothing is listed until you pick a theme.
- [ ] Pick a theme you put on some trades: the days that have them appear, with a table of those trades and their themes. Pick a theme you put on a day: the card says **Whole day**.
- [ ] Pick two themes: **Any** lists a day or trade with either, **All** only one with both (a trade counts its day's themes as its own). Reload the page: your Any / All choice is still there.
- [ ] Use From / Through, Mode and Symbol; List and Deck both show the same cards, the deck steps with the arrows.
- [ ] The system themes (BAN, Max Win, bad trade swing, low win rate) can be picked like the others; an automatic one shows `auto` with its reason on hover.
- [ ] Open a card's charts: they are the Summary's day chart.

Sprint 33 (the Windows app; **needs a rebuild**):
- [ ] Windows Analysis: a day card's **Trades** tab has the **Themes** panel (day themes, ticked trades) and Label Trades has a **Themes** field per trade, working as on the website; the header chips show on the collapsed cards.
- [ ] The Analysis navigation has a **Review** button beside Summary: the same theme chips, Any / All switch (kept after restarting the app), filters, List and Deck as the website.
- [ ] A theme added in the Windows app shows on the website and the other way round (the same database).
- [ ] Nothing else in the Windows Analysis changed: Sessions, Stats, Summary and the Notes tab still work.

## Y. Stats: single position in Addition context, and Minimize (Sprint 35; website, webapp, Windows app and phone; analysis only)

- [ ] Stats > Behavior > **addition context** has a row **single position (no addition)** besides "adding while losing" and "adding while profitable/flat". Its Closed N is the number of closed trades that had one entry only; click the row and the trades listed below are those trades.
- [ ] A trade you averaged into is in an addition row and not in the single-position row. The three rows together cover every closed trade, except that a trade that added both while losing and while profitable is in both addition rows.
- [ ] Every card on Stats (Overview, Entries, Exits, Sizing, Behavior and Habits) has a small ▾ button at the right of its title. Click it: the card shrinks to its title row (the text-only "Beyond the final P&L" card too); click ▸ and it opens again with its table and controls.
- [ ] Every card is open when you first open Stats. A card you minimized stays minimized when you move to another Stats tab and back; after reloading the page it is open again.
- [ ] Nothing else changed: sorting a table, picking a row, the trades list and Load more still work.

## Z. Pending exit stays until Expected and Actual are both entered (Sprint 36; website and Windows app; live trading screens, dev only)

- [ ] Trade in Replay or Paper without labelling the entry. Close it. The **Pending exit** row appears. Open it, enter only the **Actual** pattern and Save: the row **stays** in Pending exit.
- [ ] Open the row again: the Actual is already filled in; open the **Expected** tab, enter the Expected pattern and Save: the row goes.
- [ ] A trade labelled with an Expected at entry: one Save of the Actual clears the row, as before.
- [ ] A trade with only the Expected saved (Actual blank) also stays until the Actual is entered.
- [ ] Same on the Windows app (after a rebuild): the row stays after the Actual alone, and goes after both.

## AA. Deep Dive: Risk : Reward (Sprint 37; website, webapp and Windows app; analysis only)

- [ ] In the in-depth step, under **Outcome**, there is a **Risk : Reward** dropdown with 1 : 0.25 to 1 : 2.5. It is off until you pick an outcome. After Ideal, Average, Poor (or an older Success) it is on and shows an amber "not chosen on this day".
- [ ] A success with no ratio makes the day **incomplete** like an unmarked tag: its chip in the day strip is amber, "Needs marking" counts it and lists "Risk : Reward" beside the tags, and the "next unmarked" jump goes to it. Choosing a ratio clears all of those.
- [ ] Press **Failed**: the dropdown is off and reads "n/a (failed)"; a ratio chosen earlier is gone. Going back to a success starts with none chosen.
- [ ] Results > **Risk : Reward**: median, mean, most common (with its %), highest, lowest, expected per setup and break-even ratio, and a bar per value with "at least". Hand-count a few days: the figures cover the successes that have a ratio; the heading says how many failed and how many are not marked yet.
- [ ] Switching All / Buy / Sell changes the figures. The days table has an **R:R** column.
- [ ] The View (read only) shows the day's ratio and the summary line; the live label popups (Replay, Paper) show the same line under the success line.
- [ ] A shared deep dive shows everything but the dropdown cannot be changed.

## AB. BAN Averaging as a Guardrails setting (Sprint 38; website, webapp and Windows app; real-trading path, dev only)

- [ ] Settings > GuardRails has a **BAN Averaging** block (website) / card (Windows app): an Enabled switch and two choices, **Refuse adds while in loss** and **Trim adds in loss to the first entry size**. Save, reopen: both are remembered.
- [ ] Setting **on**, Replay options session: start it. On both the CE and PE charts, **Guards ▾** shows BAN Averaging on in the chosen mode, with no clicks needed. Buy, let the price fall below your average, add more: refused ("BAN Averaging" toast) in the first mode, trimmed to the first entry size in the second. An add in profit and a full exit are never touched.
- [ ] Equity session with the setting on: its one chart has BAN Averaging on.
- [ ] With a position open on CE, BAN Averaging cannot be switched off on CE (it says so); on PE, with no position, you can turn it off. Close CE and it can be turned off there too.
- [ ] Stop and resume the session: a chart you turned off stays off; the others are still on.
- [ ] Setting **off** (the default): a new session starts with BAN Averaging off on both charts, and the Guards dropdown switches it on per chart as before.
- [ ] Change the setting while a session is running: that session is unchanged; the next new session follows the new setting.
- [ ] Paper session: same as Replay. Real: try on a small position only after the above, since this is a real-trading order path.

## AC. Risk Reward Measurement (Sprints 39 to 42; the stoploss log is a real-trading order path, dev only)

### Stoploss log (Sprint 39; no screen yet: checked in the database)
- [ ] Replay options session: buy with **Use as SL** at a price. In DynamoDB, table `StopLossLog` has rows for the session: one `entry_sl` (the stop price) and, when the entry fills, one `placed` (same price). `ts` is the replay clock (the candle time), not today's time.
- [ ] Drag or edit the stop to a lower price (wider for a buy), then to a higher one: one `moved` row each, with `prev_price` and `price`. Editing only the size, or re-saving the same price, adds no row.
- [ ] Add a stop later with **SL · qty** (no Use as SL): a `placed` row. Convert it to a target: a `cancelled` row. Cancel a stop: a `cancelled` row. A normal limit or target order adds nothing.
- [ ] BreakEven / Risk-Free Target / Aggressive stoploss moving the stop: a `moved` row each time.
- [ ] Order speed: place, edit and cancel orders as fast as you can; nothing feels slower than before. Stop DynamoDB Local while trading: orders still work (the backend log shows "sl_log write failed" only).
- [ ] Delete the session in Analysis: its `StopLossLog` rows go with it.
- [ ] Paper, then Real (small position): the same rows. A stop you edit in the Kotak app itself is not logged (known limit).

### R:R in the data (Sprint 40; screens come in Sprints 41 and 42)
- [ ] `GET /api/analysis/performance` (the Stats call, e.g. in the browser network tab) has a `risk` block: `measured` counts the trades with a recorded stop and `unmeasured` the rest, with `unmeasured_reasons`.
- [ ] `GET /api/labels/round-trips?session_id=...` for a Replay session where you used **Use as SL**: each round trip has `risk` with `first_sl`, `risk_pts`, `rr_avg`, `rr_best`, `rr_worst_profit`, `realized_r`. Check one by hand: risk = first entry price minus the stop; `rr_avg` = (average exit minus first entry) / risk.
- [ ] A trade that widened its stop (moved it further away) shows `widen_factor` > 1, `widened_moves` 1 and the flag `widened`; moving it back toward the entry counts in `tightened_moves`.
- [ ] A trade you added to (two entries) uses the FIRST entry's price and stop; `size_multiple` is above 1.
- [ ] A losing trade stopped out at the stop shows `rr_worst` close to -1 and no breach; one that exited well beyond the stop shows `breach` and the flag `beyond_stop`.
- [ ] A trade from before Sprint 39 with no Use as SL has `has_stop: false` (nothing guessed).

### Stats > Risk (Sprint 41; website, webapp, Windows app and phone)
- [ ] Stats has a **Risk** tab between Behavior and Habits. With trades that used Use as SL it shows "Trades with a stop" (for example 9 / 12), the average, best and worst-profitable exit R:R, Realized R, and R:R against the widest stop, each with a median.
- [ ] **What did the winners pay for the risk?** adds up to the measured trades; a trade you know exited at about twice its risk is in "2R and more".
- [ ] **Stop discipline** lists the four habits with their counts and P&L. A trade where you moved the stop away shows under "Stop moved further away" and in "Stop moved away vs left alone".
- [ ] **Exits beyond the stop** lists a loss that was bigger than its stop with the loss in R; Open shows that trade.
- [ ] **Trades not measured** explains the older trades with no recorded stop. Changing the Run on / session type / date filters changes every card.
- [ ] On the phone (after a new APK) the Risk tab fits the strip and the cards scroll.

### R:R beside each trade (Sprint 42; website, webapp, Windows app, phone)
- [ ] **Label Trades**, one at a time: a trade that used Use as SL shows chips next to its P&L: "Risk 10.00 pts", "Avg exit 2.00R", Best, Worst win, "Realized 2.00R". Hover a chip for what it means. An older trade with no recorded stop shows "No stop recorded". The list view shows the same chips on each card.
- [ ] A trade where you moved the stop away shows "Stop ×N"; a loss past the stop shows "Beyond stop -x.xxR"; a small win for a wide stop shows "Small win, big risk".
- [ ] **Walkthrough**: the right panel has a **Risk : Reward** block with the same chips; a moved stop shows "Stop moved: 90.00 → 80.00".
- [ ] **Pattern Library > From your trades**: an R:R column per trade, the chips above the trade's chart, and the line "R:R of these trades: …" under the trade count.
- [ ] An older server (no risk figures) shows none of this and nothing breaks. The Analysis day card's fills table is unchanged.

## AD. Playbook (Sprints 43 to 47)

### Playbook backend (Sprint 43; no screen yet, check with the API)
- [ ] `GET /api/playbook` with nothing added returns `entries: []` and the Deep Dive strategies under `addable`.
- [ ] `POST /api/playbook` `{category, strategy}` adds a strategy at any time, even with no Deep Dive; adding twice changes nothing.
- [ ] `POST /api/playbook/notes` saves any of `notes_enter`, `notes_thesis_failed`, `notes_add`, `notes_trim`; a field left out keeps its text; more than 4000 characters is refused.
- [ ] `DELETE /api/playbook?category=…&strategy=…` removes it from the list; adding it again brings the notes back; the Deep Dive and your labels are untouched.
- [ ] A strategy with 20 examples that have an outcome and 2 failed is `ready: true`; 19 examples, or 20 with 1 failed, is not. 21 examples need 3 failed.
- [ ] `GET /api/playbook/strategy?category=…&strategy=…` lists the trades whose expected or actual strategy it is, with R, newest first; `created_from` / `created_to` filter by the day the session was run, `session_types=real,paper` by type, `include_practice=false` drops practice runs.
- [ ] After a Windows rebuild the same data comes through the Windows app (no screen until Sprint 47).

### Playbook home: the Quiver (Sprint 44; website and webapp)
- [ ] The header has a new **Playbook** icon (an X, a dashed route and an arrow into an O) beside Analysis, Patterns and Structures; hover shows "Playbook".
- [ ] With nothing added the page explains how a strategy becomes Ready (20 examples, at least 10% failed) and offers **Add your first strategy**.
- [ ] **Add strategy** lists your Deep Dive strategies with what each still needs; adding one makes a card. A strategy with no Deep Dive can be added by name.
- [ ] Each card shows a ring (examples against 20 outside, failed examples against the failed needed inside), the Ready or Developing badge, Buy / Sell, a sparkline of your R by run date, an arrow (up, flat, down) once you have 20 measured trades, Trades, Win, Avg R, Planned R and when you last practised (green up to 3 days, amber to 10, red beyond).
- [ ] A strategy with 20 examples that have an outcome and 2 failed turns **Ready** (green); one more example needs a third failed.
- [ ] The strip shows Ready, Developing, how many were not practised this week and the weakest strategy. Sort changes the order and is remembered after a reload.
- [ ] **Remove** asks first; the strategy leaves the Playbook, and adding it again brings back its notes. Your Deep Dive and labels are untouched.
- [ ] Open shows the strategy's numbers with a Back button (the full page comes in the next sprint). Reload while on the Playbook with a session running returns to it.

### Playbook: Define and expected against actual on the server (Sprint 45; website and webapp)
- [ ] Open a strategy from the Quiver: the page shows the Ready / Developing ring, your trade numbers, and the steps Define, Measure and Improve.
- [ ] **Define** shows how often the strategy worked, a bar of Ideal / Average / Poor, the planned Risk : Reward (with expected R and break-even) and how often each tag was valid, all matching its Deep Dive Results.
- [ ] Four notes: **When to enter**, **Where the thesis failed**, **Where to add**, **Where to trim**. Type in one and stop: after about a second it says **Saved**; reload and open the strategy again: the text is there. Leaving the box saves at once. With the server stopped it says "Not saved: try again", keeps the text and **Retry saving** works.
- [ ] Each note shows how many examples it is about (examples that worked, failed, ideal, average or poor) and **Show examples** opens the marked examples below on exactly those.
- [ ] The marked examples are the Deep Dive's read-only view: charts with your marks, tag choices, outcome, entry and exit times; Previous / Next and the arrow keys step through them. Nothing there can be changed.
- [ ] A strategy with no Deep Dive opens, with empty notes and no examples section.
- [ ] Check with the API: `GET /api/playbook/strategy?category=…&strategy=…` has a `bucket` on each trade (matched, misjudged, unexpected or unlabelled), `trades.buckets` with counts and P&L, and `trades.missed` listing worked Deep Dive days you did not trade. (The screens for them come in the next sprint.)

### Playbook: Measure and Improve (Sprint 46; website and webapp)
- [ ] Open a strategy you have traded, then **Measure**: trades, win rate, average Realized R and P&L agree with Stats filtered to the same strategy and run dates; the curve is the running total of Realized R.
- [ ] **Expected against actual** shows four rows (Matched, Misjudged, Unexpected, Not fully labelled). Pick a trade you labelled "expected this strategy, actual another" and check it is in Misjudged; one labelled the other way is in Unexpected. Clicking a row restricts the stepper below to those trades.
- [ ] **How the exits paid against your first stop** matches Stats > Risk for the same trades; trades with no recorded stop are counted as left out.
- [ ] **Filters:** Real / Paper / Stepwise / Replay chips, Run from / to, Side and Practice runs change every number; Clear resets; your notes on Define are not touched.
- [ ] **The stepper:** it opens on the newest trade; Next trade moves to an older trade, including on another day or session, and the chart, markers and panel are that trade's; Page Up / Page Down do the same; Left / Right still move within the day; the title says "Trade n of N of this strategy". A misjudged or unexpected trade has the banner. The Order switch puts the newest market day first.
- [ ] **Missed** lists Deep Dive examples that worked on a day you took no trade of the strategy (any session); a day you did trade on is not listed; clicking one opens that day in the Deep Dive's view and Close returns.
- [ ] **Improve:** the same list in What If (change an exit and see the P&L; nothing is saved unless you save a what-if as before). **What costs you most** lists the risk habits and wrong guesses with P&L, costliest first; clicking one limits the stepper to those trades and the chip above it clears that.
- [ ] **Drill this** opens the Pattern Library on Practice with the strategy chosen; Start practice begins a replay as before.

### Playbook on the Windows app (Sprint 47; needs the rebuilt Windows app)
- [ ] The view selector at the top lists **Playbook** between Analysis and Swing; choosing it shows the Quiver (a card per strategy with the Ready / Developing ring, sparkline and last practised). Switching to another view and back keeps where you were.
- [ ] Open a strategy: **Define** (four notes that save by themselves, the marked examples with their charts and marks on the KLine chart), **Measure** and **Improve** behave as on the website (section above), including the trade stepper (Previous / Next trade, Page Up / Page Down) opening the Walkthrough and What If on each trade's own day.
- [ ] **Missed** opens the day in the Deep Dive view; **Drill this** switches to Tools with the Pattern Library on Practice and the strategy already chosen; Start practice replays as before.
- [ ] Adding or removing a strategy, and saving a note, survive closing and reopening the app.

## AE. From your trades: modes, ordering, price-wise marks; Indicators on the Windows app (Sprint 49)
### Session modes
- [ ] Pattern Library > From your trades shows **Real, Paper, Stepwise, Replay** chips above the strategy filter. Ticking Paper and Real together lists only strategies with trades in those sessions, and the counts change with them. **All modes** clears them. Close and reopen: the chips are as you left them.
- [ ] With a strategy open, changing the chips re-reads its trades; a strategy with nothing in the chosen modes says so instead of an empty table.
### Ordering
- [ ] Click **Strategy as**: Actual rows first; click again: Expected and actual first. The same for Day, Instrument, Time, P&L, R:R (a trade with no stop stays last) and Session. The arrow shows the direction.
- [ ] The **Strategy as** select beside the trade count narrows the table to Expected only, Actual only or Expected and actual. The chart below follows the first listed trade.
- [ ] If the strategy has more than 50 trades, **Show more (up to 200)** appears and loads more.
### Price-wise marks
- [ ] Open a trade: the gold BUY and SELL flags sit at the price you were filled (compare with the price scale), a BUY below its price pointing up, a SELL above pointing down, with a thin dashed line between entry and exit. Check the website on **Lightweight** and **KLine**, and the Windows app. Pan and zoom: the flags stay on their prices. Pattern marks in Deep Dive and Create still sit on the bars.
### Indicators (ƒx) on the Windows app (needs the rebuilt Windows app)
- [ ] In Analysis > Sessions, open a day, click **ƒx** in a chart's header: the list of indicators (MA, EMA, BOLL, Volume, VWAP, …) appears below it, with Clear indicators; no scroll bar shows at the right edge of the header. Ticking one draws it.

## AF. Playbook: filters you apply, and the walkthrough of the strategy's own trades (Sprint 50)
### Filters in Measure and Improve
- [ ] Tick **Real** (and **Paper**), set "Sessions run from" and press **Apply**: the bar says "Updating…", the numbers below dim, then the line under the bar reads "Showing N trades · Real + Paper · sessions run from ...". Before you press Apply nothing below changes and the line says "Changes not applied yet".
- [ ] Enter in a date field applies; **Clear** applies at once. A start date after the end date disables Apply and says so.
- [ ] The first Apply after opening a strategy may take a few seconds; changing the filters again straight after is quick.
- [ ] Measure and Improve keep the same applied filters when you switch between them.
### The walkthrough of the strategy's own trades
- [ ] Measure > "Your trades, one after another": on a day with many trades, the Walkthrough steps only through the trades of this strategy (expected or actual), for example "Trade 1 of 1", not the whole day. "All markers" shows only those trades. The day's P&L figures still count the whole day.
- [ ] Improve > "Try the trades again": What If steps through the same trades only; the day result still includes the other trades.
- [ ] Analysis > Walkthrough and What If (outside the Playbook) still step through every trade of the day.

