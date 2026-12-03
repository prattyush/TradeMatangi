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

---

## Decisions and status (2026-12-03)

Plan: `docs/spec-phase28.md` sprints below. All of Phase 28 stays on `dev`; the order paths are real-trading code, so nothing goes to `preprod` without the owner's real-session try.

Decisions from the owner:
- The window after the bar close is **10 seconds** ("10 mins" above is a typo): orders are allowed from 10 s before to 10 s after each bar close, 20 s per bar.
- **Never held back:** Flatten / Exit All, cancel order, cancel strategy, and AIHelper / hotword orders. Targets, stoplosses and strategy exits already placed always execute.
- **Everything else manual is held back outside the window**, including a market or limit order that only closes a position (the guardrail exists to stop panic exits too), a stoploss placement or edit, order convert and split, bulk SL / convert, and strategy start, price and size changes.
- **Stepwise:** the pause at a bar end counts as inside the window; orders are held back only while a bar is running.
- "Triangle" in Block Rectangle means rectangle.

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
### Sprint 3 — Block Rectangle: not started
