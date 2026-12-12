# TODO (picked up on non-trading days)

Items the owner has not scheduled yet. Each is optional and independent. Update this file when one is done, started or added. Work lands on `dev` through feature branches (see `CLAUDE.md`).

## Games (Phase 25 follow-ups)
Phase 25 code is complete; these remain.

1. **Owner acceptance of the Games**: `docs/phase25-manual-acceptance.md`, sections G to T (Windows build and website). Section N needs `python scripts/build-games-index.py` on each machine that serves the backend (not in git; re-run after a data refresh).
2. **Tune the market games from play** (collect notes while playing, then one small PR per game):
   - Tick Reader `k` (0.4) and costs; Exit Discipline levels 50 and 20; Entry Sniper trap share.
   - Spot the Trap: breakout thresholds (2 and 0.5 volUnit, 12 bars), pattern thresholds, the label overlap of "level" and "fake if it falls back here" on the breakout chart.
   - No-Trade Day: size of 1 R, replay speed, and whether a scratch exit (about 0 R after costs) should count as a loss for the cooldown and revenge rules.
   - Level Recall study times, Strike Picker answers, Regime Switch change rate.
3. **Replay of market sessions by window id** (optional): Review keeps a round log (C42) but no replay. Needs every round source to accept a fixed list of window ids.
4. **Memory check on the Windows build** at level 15 to 20 over a long session (acceptance T5; budget 600 MB).
5. **Real-session tries on `dev`**: the P&L Milestones risk switch (#860), the GuardRails minimum-gap reset (#858) and the Deep Dive percentages in the live label popups (Phase 26 S9, `docs/phase26-manual-acceptance.md` section F). None goes to `preprod` without the owner's real-session try.

## Live volume (Track C, dev only)
Probe results are in `docs/spec-phase24.md`; Kite and Breeze are merged (#855, #856).

6. Run the **Fyers and Kotak volume probes** (the owner runs them), then build those two feeds.
7. Gap-fill ticks, the desktop live stream, the Swing live bar and the frontend handoff (`bar_volume`).

## Other
8. Windows acceptance of Track P (Patterns, Chart Structures and Fine Structures on the desktop): `docs/phase25-manual-acceptance.md`.
9. Phone app (`docs/phone-manual-acceptance.md`): the owner's try of phone swing trading, paper first, is pending.

## Phase 26 (Patterns Strategy Deep Dive)
10. **Owner acceptance of Phase 26**: `docs/phase26-manual-acceptance.md`, sections A to M and items 18 to 36 (desktop rebuild needed, new phone APK; the website and webapp from `dev`; section F covers the real-trading label popups, try replay or stepwise first and real last).
11a. **Strategy Practice** (Phase 26, S12 to S18): built. The owner's acceptance is section M of `docs/phase26-manual-acceptance.md` (rebuild the Windows app, install the new phone APK). Stepwise is built as a second practice mode (S19 to S21). Ideas for later, not planned: practice from days shared with you; per-strategy trend charts of capture % and entry timing.
11. Ideas the owner may want later (not planned): tag notes per day (for example the price level of a double top); a wider side-by-side column for the percentages panel in Label Trades; deep dive days shown on the Analysis day list.


## Phase 27 (Deep Dive and Analysis upgrades)
12. **Phase 27 is built and merged to `dev`** (PRs #905 to #911: S1 Lightweight drawings on `Chart.tsx`, S2 Analysis Maximize, S3 Group tab, S4 Compare tab, S5 Notes and TODOs, S6 and S7 day score with system habits). **Left for the owner:** the acceptance in `docs/phase27-manual-acceptance.md` (sections A to F), a Windows rebuild, and the replay, paper, then real try of the three real-trading items that stay on `dev` (S1 `Chart.tsx` drawings, the S3 live-popup Group view, the S6 guardrail snapshot at session create). Then tune the score weights in `CONFIG` (`day_score_service.py`) on real days. **Not built, if wanted:** a Notes tab and score chip on the phone, OR for Group, a history of past BAN % values.
13. Phase 26 "Other minor features" item 2 is still blank in `docs/spec-phase26.md`; it stays unbuilt unless the owner says what it is.

## Phase 28: Risk Reward measurement and the Playbook (built S39 to S47; what is left)
Both requirements are built on `dev` (S39 to S42 Risk Reward, S43 to S47 Playbook on the website, webapp and Windows app). Design and decisions: `docs/spec-phase28.md` (Sprints 39 to 47). Pick the items below up the next time a major change touches Analysis, Stats, the Playbook or the order paths.

14. **Owner actions before anything is relied on** (nothing to build):
    - **Real-trading gate for S39 (the stoploss log):** it hooks `order_service.place_order`, `update_order`, `convert_order` and `cancel_order`, so it is on the real order path. Dev only until the owner has tried **replay, then paper, then real** and checked that orders are not slower and the log fills (`docs/phase28-manual-acceptance.md` section AC). Only then promote to `preprod`.
    - **Acceptance:** sections AC (Risk Reward) and AD (Playbook: backend, Quiver, Define, Measure and Improve, Windows app) of `docs/phase28-manual-acceptance.md`.
    - **Rebuilds:** Windows app (Risk tab, the Playbook tab and its routes) and a new phone APK (the Stats Risk tab and the risk chips in Label Trades come from the shared code).
15. **First-stop line on the Walkthrough chart** (Risk Reward, left open by S42 and not picked up by S46): draw the first stoploss, and each later move of it, as price lines on the Walkthrough chart. The chart panes are shared with Label Trades, so it needs its own step; the data is already in `risk` (`first_sl`, `first_sl_ts`, and the moves from the `StopLossLog` events) and the right panel already prints "Stop moved: 90 → 80 → 95".
16. **Playbook items of the first plan that were not built** (the strategy trade stepper replaced the day strip):
    - A **run-date heat calendar** on Measure (a colour per run date by P&L or average R) and a **planned-R distribution** on Define (today only median / mean / expected R are shown).
    - The **Quiver "this week" strip** exists; a **default last-30-days filter** was not set: Measure opens on all run dates (decided so the page agrees with the card; the filters narrow it).
    - A **Where to add** view ordering the ideal examples by planned R:R.
    - The stepper reads a day's session once per session (cached while stepping); nothing is prefetched past the next trade.
17. **Phone Playbook (S48, optional, deferred by the owner's choice):** read-only Quiver, strategy summary and the four notes. The phone has no Patterns or Deep Dive screens, so it needs new screens that reuse `shared/playbook/model.ts`, `types.ts`, `source.ts`. The Playbook routes are owner-only GET / POST / DELETE; the phone already uses the analysis transport. Decide after the owner has used the website and Windows versions.
18. **Known limits to remember** (not planned work): stops edited in a broker's own app are seen only at reconcile; trades from before S39 have a first stop only if they used "Use as SL" (older `initial_stop`), otherwise "No stop recorded" and are left out of R:R, never guessed; real broker-recovery stops and Swing futures amends are not logged; the Analysis day card's trades table lists fills, so it has no R:R column; "Missed" matches a worked Deep Dive example to trades by day, symbol and side only (an entry at another time of that day counts as traded); a Playbook strategy's trades are those whose expected **or** actual strategy matches (the Pattern Library's rule), practice runs included by default.
