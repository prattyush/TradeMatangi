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
9. AI Helper order placed mid-bar goes through.
10. Windows app: same checks with the desktop GuardRails & Block form; the refusal shows as a toast.
11. Real trading: **dev only until tried in replay, paper, then real.**
