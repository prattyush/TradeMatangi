# Backend Technical Constraints

## Development Environment

- **Python venv must live outside `/mnt/d/`** — use `~/venvs/tradematangi`. The Windows filesystem does not support the `lib → lib64` symlink that `python -m venv` creates inside the repo.
- **`OHLCDATA_DIR` and `LOG_DIR` from `config.py`**: `config.py` reads `[paths]` section from `data/accesskeys.ini` at startup. `ohlcdata` key → `OHLCDATA_DIR`; `logs` key → `LOG_DIR`. Both fall back to `DATA_DIR/ohlcdata` and `DATA_DIR/logs` when the section is absent. All services (`data_loader`, `options_service`, `kite_service`) import `OHLCDATA_DIR` directly. `main.py` imports `LOG_DIR` for the log file. Do not reconstruct `DATA_DIR / "ohlcdata"` inline in new code.
- **Daily rotating logs**: `main.py` uses `TimedRotatingFileHandler(when='midnight', backupCount=30)`. Rotated files are named `backend.log.YYYY-MM-DD` automatically. Do not use `RotatingFileHandler` (size-based).

## Timezone & Timestamp Handling

- **IST timestamps**: data files (pickle and parquet) have tz-naive IST DatetimeIndex. The backend uses `df.index.tz_localize("UTC")` (NOT `tz_localize("Asia/Kolkata").tz_convert("UTC")`). This makes Unix timestamps encode IST wall-clock values so Lightweight Charts shows 09:15, not 03:45. Do not change this without updating all timestamp comparisons in `data_loader.py` and the frontend `CANDLE_INTERVAL_SECONDS` window math.
- **3-min candle boundaries**: backend uses `pandas resample("3min")` with epoch-aligned formula. Must stay in sync with frontend `Math.floor(time / 180) * 180`.
- **tz_localize guard**: always check `df.index.tzinfo` before applying timezone. Use `df.index.tz_localize("UTC")` only when `tzinfo is None`; use `df.index.tz_convert("UTC")` when already tz-aware. Applies to both `data_loader.load_dataframe` and `options_service.load_options_dataframe`.

## Data Storage & File I/O

- **Data file lookup order**: `data_loader.load_dataframe` checks `data/ohlcdata/<symbol>-DD-MM-YYYY.parquet` first, then falls back to legacy `data/<symbol>-DD-MM-YYYY.pickle`. New Breeze-fetched data is always saved as parquet in `data/ohlcdata/`. Legacy pickles are auto-migrated to parquet on first access.
- **pyarrow required**: parquet support needs `pyarrow` installed (`pip install pyarrow`). It is in `requirements.txt`. The venv must have it.
- **Options cache path**: options parquet files are stored as `data/ohlcdata/{SYMBOL}-{CE|PE}-{STRIKE}-{EXPIRY}-{DD-MM-YYYY}.parquet`. Equity files remain `data/ohlcdata/{SYMBOL}-{DD-MM-YYYY}.parquet`.
- **Live/replay historical modes**: paper/real and desktop live chart history use the configured Breeze/Kite/Kotak provider, preferring complete Breeze caches only for prior dates. Today keeps provider caches separate. Replay/stepwise always use Breeze; minute frames cannot become replay ticks. Preserve mode and request policy through worker threads and include mode in coalescing keys. See [live history providers](live-history-providers.md).
- **Kotak historical caches**: use `-kotak1m.parquet` names alongside separate `-kite1m` files. A read-only consumer-key client handles history/master lookup without TOTP or trading-client mutation. Atomic writes, per-key pacing and 429 cooldown are independent of order/live-feed paths. Past minute files written intraday require a complete-day refresh.
- **Minute history for read-only screens (Browse)**: `app/services/minute_history.py` serves candles of one minute or more to the phone's Browse and the Windows app's Browse (`granularity=minute` on `/api/data/{historical,pre-session,options-historical}`, `/api/desktop/v1/historical/pages`, `/options/historical/pages`, `/historical/underlying-pages`, and `prepare-session` with `mode: browse`). Order: a *complete* existing second-level cache (read-only, resampled to minutes) → its own cache `OHLCDATA_DIR/minute/<provider>/<contract id>/<date>.parquet` (final once written after that day's close, 60 s for today) → Kite minute (not for expired options: Kite's instrument list only holds live contracts) → Breeze `1minute` (one request per day, also for expired options). It never writes the second-level names and replay/stepwise still reject minute frames, so nothing downloaded for Browse can reach a replay. Default requests (no `granularity`) are unchanged for every other client and mode.
- **Browse history (`browse_history.py`, `routers/browse.py`)**: portfolio-free paged candles of an index or equity (see `docs/live-history-providers.md`). Fixed source order, window-per-call fetching into the shared per-day minute files, clock-boundary buckets, horizons by interval; never touches second-level files; runs on the bounded `run_history` pool. `prepare-session` accepts the website's `X-User-Id` for `mode=browse` only (max price on the website); every other mode needs a Bearer token.
- **Kite 1-min cache naming**: `data/ohlcdata/{SYMBOL}-{DD-MM-YYYY}-kite1m.parquet` for equity; `{SYMBOL}-{CE|PE}-{STRIKE}-{EXPIRY_COMPACT}-{DD-MM-YYYY}-kite1m.parquet` for options. The `-kite1m` suffix prevents sim mode from picking up 1-min data instead of Breeze 1-second data.
- **Breeze incremental refresh**: today's stale/explicit refresh reuses the daily parquet and downloads from the 990-second boundary containing its final timestamp minus one chunk, through current IST capped at close. Provider rows replace matching cached timestamps. Keep original bytes on failure, never mix native minute and second cadence, and coalesce overlapping explicit requests. Past dates still fetch the full day.
- **Breeze history HTTP timeout**: the authenticated client's SDK history GET uses a 10-second connect / 30-second read timeout. The narrow SDK transport wrapper preserves request validation, authentication, login, other HTTP endpoints and WebSocket behavior; it does not change the global Requests module. Three history workers and one-second request spacing remain process-wide.
- **Swing streams and valuation**: portfolio and chart-watch SSE replace UI snapshot/quote polling. Reuse the market-data hub with independent Day/Swing/viewer subscriptions; cancelling a Swing stream must not cancel a Day feed. Paper last-known valuation marks are checkpointed in Sessions once/minute and at shutdown, off the event loop. Restored/history prices value the book only; they must never execute orders, settle Futures MTM or overwrite fresher live marks. History marks come only from already loaded current-view data, not scans or extra provider downloads.
- **Today's parquet TTL**: `_TODAY_CACHE_TTL = 600` (10 min). Use `pq.stat().st_mtime` age check instead of `_MIN_DAY_ROWS` row-count — today's day is never complete so row-count always triggers re-fetch. Past dates still use the row-count gate.
- **`validate_and_fill_gaps(partial=True)`**: skips the trailing gap check (today's data always stops before MARKET_CLOSE) and reindexes only from MARKET_OPEN to `sorted_idx[-1]`. Use `partial=is_today` when calling from broker_service.
- **Test parquet isolation — patch `OHLCDATA_DIR`, not `DATA_DIR`**: Tests that need isolated parquet paths must patch `app.services.data_loader.OHLCDATA_DIR` (or `app.services.options_service.OHLCDATA_DIR`) to `tmp_path / "ohlcdata"`. Patching `DATA_DIR` alone no longer affects the parquet lookup. Keep the `DATA_DIR` patch alongside for pickle-fallback tests.
- **Kotak instrument master cache**: `data/kotak_instruments.json`, refreshed every 24 h. Downloaded via `client.scrip_master(exchange_segment=seg)` called once per segment (`nse_cm`, `nse_fo`, `bse_cm`, `bse_fo`) — returns a CSV URL string; downloaded with `urllib.request` and parsed with `csv.DictReader`. CSV column names: `pSymbol` (numeric instrument token; indices subscribe by name in v3, then map back to this identity), `pTrdSymbol` (trading symbol used in `place_order`), `pExchSeg` (exchange segment), `pSymbolName` (name). `fetch_kotak_equity_instrument_token(symbol)` and `fetch_kotak_options_instrument_token(symbol, expiry, strike, right)` resolve scrip tokens from this cache.

## Database (DynamoDB)

- **DynamoDB Local credentials**: when `USE_DYNAMODB_LOCAL=true`, always use hardcoded dummy credentials (`fakeKey`/`fakeSecret`). Never pass real AWS credentials (ASIA* keys) to DynamoDB Local — it will reject them with `UnrecognizedClientException`.
- **DynamoDB `list_tables()` returns `list[str]`**: `list_tables()["TableNames"]` is already a plain list of table name strings. Use `set(dynamodb.list_tables()["TableNames"])` — do not iterate with `t["TableName"]`.
- **DynamoDB lazy-import patch targets**: services import `get_dynamodb_resource` inside helper functions. In tests, patch `app.services.db.get_dynamodb_resource`, not the module that calls it.

## Symbol & Instrument Configuration

- **ICICI Direct symbol codes**: The canonical symbol keys in `SUPPORTED_SYMBOLS` match ICICI Direct / Breeze API codes exactly: `NIFTY`, `BSESEN`, `TATPOW`, `RELIND`. Exception: the `TATMOT` key uses `breeze_stock_code="TATCOV"` — in Breeze, `TATMOT` is the PV (passenger vehicles) entity and `TATCOV` is the CV (commercial vehicles) entity. Do not use NSE display names (TATAPOWER, TATAMOTORS, RELIANCE) as symbol keys.
- **`TATMOT` always refers to Tata Motors CV (Commercial Vehicles)**: After the April 2025 demerger, the original TATAMOTORS on NSE became the CV entity (NSE ticker: TMCV). Breeze uses a **different** code for CV vs PV: `TATCOV` = CV (Commercial Vehicles), `TATMOT` = PV (Passenger Vehicles). Our `SUPPORTED_SYMBOLS["TATMOT"]["breeze_stock_code"]` is `"TATCOV"`. Kite uses `TATAMOTORS→TMCV`; Kotak uses `TMCV-EQ`. The `display_name` is "Tata Motors CV". Tata Motors PV is not currently supported.
- **Options lot sizes (hardcoded, current)**: NIFTY=65, BSESEN=20, RELIND=250, TATMOT=1400, TATPOW=2700. No historical lot size tracking — always use current values.
- **`options_only` symbols**: `NIFTY` and `BSESEN` have `options_only: True` in `SUPPORTED_SYMBOLS`. Starting an equity session for these returns HTTP 400.
- **`options_exchange_code` in SUPPORTED_SYMBOLS**: each symbol carries `options_exchange_code` (`"NFO"` for NSE symbols, `"BFO"` for BSESEN). `_fetch_options_day_paginated` reads this instead of hardcoding `"NFO"`.
- **SENSEX strike interval**: 100 points (vs NIFTY 50). Configured in both `options_service.STRIKE_INTERVALS` and frontend `SessionControls.STRIKE_INTERVALS`.

## Options Data & Expiry

- **Desktop history worker isolation**: Browse pages, preflight and live-chart history run through `history_workers.run_history`, a dedicated two-worker executor. Preserve context variables so historical provider/refresh policy survives the thread boundary. Do not use the website's default executor for these downloads.
- **Breeze history pacing**: equity and options historical chunks share `breeze_history.request_history`, with one request slot per second per backend process. A returned HTTP-status field of 429, rate-limit error or rate-limit exception stops the download and starts a 60-second history cooldown; do not retry individual chunks during that cooldown. Live feeds and Kotak account/order requests use their existing independent paths.
- **Options failure cooldown**: per-contract/day locks share download failures as well as successful caches. Empty-contract failures suppress further downloads for 10 minutes; other failures suppress them for 60 seconds. Explicit refresh cannot bypass a recent failure. The bounded, in-memory failure cache expires naturally and is cleared on backend restart; no fake candles or empty parquets are written.
- **Strike scanning must leave the event loop**: the async find-strike endpoint awaits its synchronous scan in a worker thread, including any Breeze calls and backoff sleeps.
- **Live tile configuration is idempotent**: compare instrument field values, not JSON field order. A repeated same-interval configuration preserves candles, generations and subscriptions without reseeding. INFO seed diagnostics are only emitted when history actually needs loading.

- **Market holidays**: `app/utils.py` has the built-in `NSE_HOLIDAYS` (typed in from the NSE calendar; **2023 to 2026, none for 2027 yet**) and run-time extras in `DATA_DIR/holidays.json` (`{"holidays": {"YYYY-MM-DD": "note"}}`, re-read when its size or modified time changes, so no restart; also written by `POST/DELETE /api/admin/holidays`, which the admin Settings > Holidays screen calls; the POST refuses weekends and days already in `NSE_HOLIDAYS`). `is_trading_day` = weekday and in neither list. Each machine (laptop, server) has its own file. Add the next year's list in December.
- **Expiry for a trading session** (`options_service.trading_expiry`, `trading_expiry_for_user`): the nearest expiry, except that with the user's "Next expiry on expiry days" setting on (`next_expiry_on_expiry_day`, default off) a date that is itself the expiry day gets the **next** expiry (found with `next_expiry_after`, which keeps asking until the answer moves past a holiday-shifted expiry). It applies where a session is started or set up: `_normalise_option_contract_request` (website, all four session types, the server overrides the client's expiry), `GET /api/data/expiry?purpose=trading`, `GET /api/desktop/v1/option-metadata?purpose=trading`, `prepare-session` for the session modes (Browse mode and an already open session also accept the nearest expiry) and `_seed_underlying_options_request_impl`. Browse, Patterns, Deep Dive, Fine Structures, Analysis and Strategy Practice keep `get_expiry_date`. A resumed session is rebuilt from its saved contracts.
- **NSE options expiry**: date-aware helper required. From 2025-09-01: weekly and monthly expiry on Tuesday (Monday if holiday). Before 2025-09-01: Thursday (Wednesday if holiday). Monthly = last occurrence of that weekday in the month. Holiday shift uses `NSE_HOLIDAYS` in `options_service.py` — update this set annually. Current coverage: 2023–2026 (55 holidays). Weekend dates (e.g. Aug 15 when it falls on Saturday) are intentionally excluded — `_is_trading_day` already rejects weekends via `weekday() >= 5`.
- **BSE SENSEX expiry**: always weekly Thursday regardless of the NSE cutoff date. `_expiry_weekday(date, symbol)` returns 3 unconditionally for `BSESEN`. Options fetched via `exchange_code="BFO"` (not NFO). Equity index data via `exchange_code="BSE"`.
- **Breeze API record limit**: `get_historical_data_v2(interval="1second")` silently truncates to ~1000 records per call (~16 min). A full trading day (22 500 rows) requires pagination. Use `broker_service._fetch_day_paginated` which splits the day into 15-min chunks. Never make a single full-day call for 1-second data.
- **Breeze options expiry format**: `expiry_date` parameter must be `"YYYY-MM-DDTHH:MM:SS.000Z"` with fixed `T06:00:00.000Z` suffix. Use `f"{expiry}T06:00:00.000Z"`.
- **Options gap-fill is lenient**: `_validate_options_gaps` uses bfill+ffill with no gap limit — far-OTM options may not trade from 09:15. Do NOT apply equity's 15-minute gap limit to options data. `partial=True` stops the reindex at the last actual row (not `market_close`) — use for today's date to avoid fake flat bars. `fetch_options_historical` passes `partial=is_today` and re-fetches stale today-parquets after `_OPTIONS_TODAY_CACHE_TTL=600s`, mirroring equity's TTL behaviour.
- **Options gap-fill tz strip**: `_validate_options_gaps` must strip tz from `df.index` (set `df.index = df.index.tz_localize(None)`) before building tz-naive `pd.date_range` for `reindex`. Mismatched tz causes empty DataFrame after reindex.
- **Options historical includes trading date**: `GET /api/data/options-historical` fetches `prior_trading_days(date, n=2) + [date]` (3 dates). The trading date's candles represent the pre-session window; the frontend filters to `c.time < startWindowTs`. Never use `prior_trading_days(n=2)` alone for options — that drops the trading day's pre-session candles.
- **Options service lazy-import patch target**: `fetch_options_historical` imports `_get_breeze` and `_breeze_to_dataframe` from `broker_service` at call time. In tests, patch `app.services.broker_service._get_breeze`, NOT `app.services.options_service._get_breeze` (which doesn't exist as a module-level attribute).

## Session & Simulation Engine

- **`SimulationSession` carries `strike_ce` and `strike_pe`**: both default to `strike` when not provided (ATM sessions, backward compat). `_run_session` dual-stream loads CE ticks from `strike_ce`, PE ticks from `strike_pe`. `routers/trading.py` `_strike_for_right()` returns the correct per-right strike for trade recording.
- **Dual-stream master-clock refactor**: `_run_session` iterates equity ticks as the master clock. CE and PE ticks are looked up by timestamp from `ce_by_time`/`pe_by_time` dicts (built via `_load_by_time`). On every equity tick, the loop checks if `session.strike_ce/pe` has changed since last tick and reloads the affected dict from that timestamp forward. This enables mid-session strike changes without restarting the session.
- **Dual-stream options queue**: `SimulationSession.queue` maxsize is 3000 (not 500). `queue.put_nowait` must be wrapped in try/except `asyncio.QueueFull` — raises at high replay speeds otherwise crashing the session.
- **Options session also caches equity data**: `POST /api/simulation/start` with `instrument_type=options` calls both `_ensure_session_data` (equity parquet) and `_ensure_options_data` (options parquet). Both must be cached for margin checks and historical chart display.
- **Mid-session pane strike update endpoint**: `PUT /api/simulation/{session_id}/update-pane-strike` with body `{right, strike}` must be called before `sim.updateSessionStrike` (frontend state). The endpoint calls `_ensure_options_data` to cache the new strike's parquet before updating `session.strike_ce` or `session.strike_pe`. The frontend calls it async after adding the pane so the pane renders immediately. The swap is refused (409) when it would strand an open position, order or strategy on that side (`_strand_risk` in `routers/simulation.py`); open items on the contract being switched *to* do not block, because the paper-resume repair swaps the session onto the open position's own contract. The check runs in the endpoint and again right before the strike is assigned in `_apply_session_strike` (no `await` in between); if it fails it refuses only the swap (503). The frontend removes a just-added pane and shows the reason when the call fails.
- **`_soft_ensure` for paper session data**: in `routers/simulation.py`, paper sessions use `_soft_ensure(lambda: fn())` instead of bare `fn()`. Breeze data unavailable (expired token, holiday) → warning log, session starts anyway. Sim sessions still fail hard.
- **`stop_session()` cancels strategies**: `simulation.py:stop_session` calls `strategy_service.cancel_all()` + `clear_session()` so the registry doesn't leak across sessions that share a process.

## Wallet & Orders

- **FundsRatio capital base**: snapshotted from wallet at `POST /api/simulation/start`. Mid-session wallet changes do not affect l/m/h amounts for that session. Ratios: l=3%, m=6%, h=12% (user-overridable in settings).
- **Wallet carry-forward**: keyed per user + calendar date of the replay. Replaying an earlier date uses that date's prior end-of-day balance. DynamoDB `query` with `Key("date").lt(target_date), ScanIndexForward=False, Limit=1` — O(1) because `date` is the sort key.
- **Dated practice wallets**: `WalletLedgers` holds user/date `paper:<date>` and `sim:<date>` (Replay/Stepwise), separate from Real and legacy `Wallet`. DB reads select the exact date, then same-kind prior/default ₹1,50,000. Paper movements remain atomic/idempotent; Replay caches its ledger during execution. Idle wallet displays read DB. Reset only after matching sessions stop and refunds/cleanup/settlement complete; future starts/resumes use the saved amount. Reset metadata supplies the Replay erase/recalculation baseline; pre-reset runs must not be charged to it. Conditional revisions and Paper claim checks fence reset/start races. `started_at` is audit metadata, not a permanent lock.
- **Fixed user UUID**: `FIXED_USER_ID = "abc12300-0000-0000-0000-000000000001"` in `config.py`. Used by all services. Do not use `PLACEHOLDER_USER_ID` — that constant was removed in Phase III Sprint 1.
- **Wallet debit/credit coverage**: BUY order placement debits `qty × actual_limit`; BUY cancel credits back `order.reserved_amount`; SELL order fill credits `qty × filled_price` (for ALL sell types: LIMIT, TARGET, and STOPLOSS); direct TradePanel BUY debits `price × lot_size`, direct SELL credits `price × lot_size` (lot_size = `LOT_SIZES[symbol]` for options, 1 for equity). SL placement has **no debit** (BUY SL) and **no credit on cancel**, but SELL SL fill DOES credit the wallet — the BUY already debited; skipping the credit would permanently remove funds from the wallet.
- **`compute_funds_ratio_quantity` lot_size parameter**: takes explicit `lot_size: int = 1`, NOT auto-derived from `LOT_SIZES`. The router controls whether equity (lot_size=1) or options (lot_size from `LOT_SIZES`) semantics apply. Sprint 3 orders router passes `LOT_SIZES[symbol]` for options sessions, 1 for equity.
- **`PlaceOrderRequest.quantity` is now optional**: `int | None = None`. Required when `funds_ratio_pct` is None; computed server-side from `session_capital × funds_ratio_pct` when provided. Never send both.
- **STOPLOSS trigger logic**: identical to TARGET in `check_orders` — BUY fires when `price >= trigger`, SELL fires when `price <= trigger`. Difference from TARGET: `limit_price = trigger_price` (no 1% deviation). No debit on placement; SELL SL fill credits the wallet (same as any SELL fill).
- **`InsufficientFundsError` constructor**: takes two positional floats `(balance: float, required: float)`, not a string. Use `InsufficientFundsError(current_wallet, unit_cost)`.
- **Naked short margin**: checked in `routers/orders.py` for SELL orders in options sessions when position is not LONG. Uses `get_underlying_price_at(symbol, date, unix_ts)` to read equity price from parquet (not `session.last_price` which is the options price). Margin = `underlying_price × lot_size × 0.20`.
- **Market tab routes as LIMIT with 1% deviation**: The Mkt tab places a LIMIT order at `currentPrice × 1.01` (BUY) or `currentPrice × 0.99` (SELL). The backend never sees `order_type='MARKET'`.
- **Brokerage is backend-computed per trade**: `brokeragePerOrder` (localStorage key `brokeragePerOrder`, default ₹1) is passed as `brokerage_per_order` in `POST /api/simulation/start`. `record_trade()` calls `compute_commission(side, price, qty, brokerage_per_order)` and stores the result in `Trade.commission`. `netDayPnl = sim.dayPnl - sum(t.commission for t in trades)`. Do not use a flat `commission × trades.length` formula — commissions differ per trade because value-based charges scale with price and quantity.
- **Commission formula (Indian markets, NSE options)**: BUY side: `stamp duty = value × 0.003%`. SELL side: `STT = value × 0.15%` (on premium). Both sides: `exchange_txn_charge = value × 0.03553%`, `SEBI turnover fee = value × 0.0001%`, `GST = 18% × (brokerage + txn charge + SEBI fee)`. Plus flat `brokerage_per_order`. Implemented in `trading.py:compute_commission`.
- **Simulation wallet_service lazy import**: `create_session` imports `wallet_service` inside the function. In tests, patch `app.services.wallet_service.get_balance` directly, NOT `app.services.simulation.wallet_service`.
- **`Order.strike` null backward-compat**: Old DDB records have no `strike` attribute. Ensure new orders always write a `strike` field to DDB so the null case shrinks over time.

## SSE Event Contracts

- **`order_filled` SSE event carries `right`**: The event dict includes `"right": order.right` (string or null). SSE event payloads must be self-contained; never rely on the frontend reconstructing fields from client-side state lookups. Strategy-placed orders (AutoStop) are never in `openOrders` before they fill, so a lookup returns `undefined` and the wrong position type gets refreshed.
- **`order_placed` SSE event for strategy orders**: `_emit_tick_and_check_orders` snapshots open order IDs before calling `strategy_service.on_tick`, then emits an `order_placed` event for every new order ID not in the snapshot. Strategy-placed orders appear in the open orders panel before the eventual `order_filled` fires.
- **`order_cancelled` SSE event for Kotak-rejected orders**: When a triggered limit/target order fails to forward to Kotak (`KotakError`), revert `order.status` to `CANCELLED`, credit back any `reserved_amount`, and emit `order_cancelled` + `broker_error` SSE events. Never call `record_trade()` without actual broker fill confirmation.

## Strategies

- **Strategy registry is in-memory, DynamoDB for cross-process cancel**: `strategy_service._registry[session_id]` is the fast path checked on every tick. DynamoDB Strategies table (with `SessionIdIndex` GSI) is written on start/cancel/complete. Cross-process cancellation works because each strategy checks its DB status once on the first bar-close after being cancelled in-memory — not on every tick.
- **Bar-close detection per strategy instance**: Each `StrategyInstance` carries `_last_bar_slot` (epoch-aligned slot int) and its own OHLC accumulators. Bar close fires when `current_slot != _last_bar_slot` AND `_last_bar_slot is not None`. Slot formula: `(tick_time // interval_secs) * interval_secs` — same alignment as frontend candles.
- **`strategy_interval_secs` is session-level, not per-strategy**: Set once in `POST /api/simulation/start` from the Settings Modal; stored on `SimulationSession.strategy_interval_secs`. All strategies in a session share the same interval. Changing it requires a new session.
- **AutoStop trigger and deviation are per-strategy-start, not session-level**: `autostop_trigger_type` (`"bar"` or `"deviation"`) and `autostop_deviation_pct` are passed in `POST /api/strategies/start` body and stored in `StrategyInstance.metadata`. This lets different AutoStop instances on the same session have different trigger modes if needed.
- **BreakEven is trade-management, not immediate exit**: When `price >= avg_entry` (LONG) or `price <= avg_entry` (SHORT), BreakEven finds open exit-direction orders (SELL if LONG, BUY if SHORT) matching `right` and `quantity == position.quantity`, then moves their trigger/limit to `avg_entry`. If no matching order exists, places a TARGET order at `avg_entry` (fires if price falls back to breakeven). Never places a second exit order when one already exists — that risks double-exiting the position.
- **Strategy right-matching for dual-stream options**: `strategy_service.on_tick` only evaluates a strategy when `tick_right == strategy.right`. CE strategies only fire on CE ticks, PE on PE, equity strategies (right=None) on equity ticks. This prevents CE bar closes from triggering a PE AutoStop.
- **Exit-order search filter (BreakEven + AggressiveStoploss)**: `_find_open_exit_orders` matches by `side == exit_side AND right == tick_right AND quantity == position.quantity`. Do NOT filter by `is_stoploss` — that misses regular TARGET/LIMIT orders the user placed as their stoploss. `_update_exit_order_price` dispatches by `order.order_type`: TARGET/STOPLOSS orders get `trigger_price`; LIMIT orders get `limit_price`. Fallback creation uses `OrderType.TARGET` (not STOPLOSS) so fills correctly credit the wallet.

## Paper Trading

- **Paper trading auto-detection**: frontend sets `session_type = "paper"` when `currentDate === todayIST()`. Backend stores `session_type` on `SimulationSession` and `Trade`.
- **Paper session phases (Phase 19)**: subscribe through MarketDataHub before historical loading, replay the baseline without live order evaluation, then consume buffered live seconds newer than the exact contract history watermark. Historical loads run off the asyncio loop.
- **Kite WebSocket IST offset**: LTP packets lack exchange timestamps; use receipt epoch plus 19800 to preserve IST-as-UTC. Finalize observed seconds on a timer; never synthesize empty candles or re-emit finalized seconds.
- **Kite REST pacing**: `kite_requests.request` shares endpoint pacing by API key (historical 350 ms, general 110 ms, instruments/quotes 1.05 s). HTTP 429 uses bounded backoff and retains slower pacing for 60 s; it is not a token-expiry error. REST clients are reused by credentials, and instrument cache replacements are atomic.
- **Kite socket readiness**: `kite_reactor.call` starts Twisted once and marshals socket operations onto its reactor thread. Registration waits up to 15 s for handshake plus successful subscription; failures release ownership and follow configured fallback restrictions. Never stop the reactor when releasing a ticker. Socket reconnect/error/exhaustion events reach both website and desktop consumers.
- **KiteBroadcaster singleton**: one `KiteTicker` WebSocket per API key. Fan-out to per-session queues via `loop.call_soon_threadsafe(queue.put_nowait, payload)` to bridge WS thread → asyncio event loop. Multiple paper sessions share one connection; each has its own `paper_tick_queue`.
- **Paper session `paper_tick_queue`**: `asyncio.Queue(maxsize=3000)` separate from the SSE `session.queue`. KiteBroadcaster writes 1-second OHLC dicts here; `_run_paper_session` Phase 3 reads from it, calls `_emit_tick_and_check_orders`, and writes results to `session.queue` for SSE delivery.

## Kotak Neo Integration

- **`KotakBroadcaster` singleton**: `_kotak_broadcaster` in `kotak_service.py`, mirrors `KiteBroadcaster`. One NeoWebSocket shared by all live sessions; `_KotakOHLCAccumulator` aggregates LTP → 1-second OHLC; fan-out via `loop.call_soon_threadsafe`. `get_kotak_broadcaster()` is the factory. `KotakNeoService._on_message` dispatches `stock_feed` type messages to a registered `_market_data_callback` (set by `KotakBroadcaster.register()` via `_service.register_market_data_callback()`). Order-feed handling is untouched.
- **Live subscription cleanup (Phase 19)**: sessions release SessionFeed/MarketDataHub handles; desktop tiles release their own handles. Releasing a chart does not remove an engine or another user subscription. Legacy kotak_streaming helpers remain for compatibility.
- **`live_stream_source` admin setting (Phase 19)**: captured in a MarketDataHub FeedGroup for new sessions/chart streams. Attached Paper charts use their engine group. Centralized source/fallback matrix is in docs/spec-phase19.md; do not duplicate provider selection in client adapters.
- **Kotak async order rejection via WebSocket**: `_on_message` in `KotakNeoService` handles both `"complete"`/`"filled"` (fill path) and `"rejected"`/`"cancelled"` (reject path). A `_reject_callbacks` dict mirrors `_fill_callbacks`; when either fires, both are cleaned up. Reject callbacks are registered in `simulation.py` (LIMIT/TARGET), `orders.py` (SL), and `trading.py` (TradePanel direct) alongside fill callbacks. On rejection: revert order to CANCELLED, credit back `reserved_amount` for BUY orders, emit `order_cancelled` + `broker_error` SSE. The rejection reason field may be `"rejRsn"`, `"rjRsn"`, or `"rejectionReason"` — check all three.
- **Kotak nse_cm equity symbols require `-EQ` suffix**: `_SYMBOL_MAP` in `kotak_service.py` must use `SYMBOL-EQ` for `nse_cm` entries (e.g. `TMCV-EQ`, `TATPOWER-EQ`, `RELIANCE-EQ`). Index/options symbols on `nse_fo`/`bse_fo` do not use this suffix.
- **Kotak order prices must be tick-aligned (₹0.05)**: All prices sent to Kotak's `place_order` API must be multiples of ₹0.05 (NSE/BSE minimum tick). Use `_round_to_tick(price)` in `kotak_service.py` (`round(round(price / 0.05) * 0.05, 2)`) on all three price fields (limit, SL trigger, SL limit) before submission. Do not use plain `round(price, 2)` — that allows 1-paise precision which Kotak rejects.
- **Kotak order-feed v3 startup**: use `create_order_feed()` and its async iterator; `NeoAPI.on_*` assignments and `subscribe_to_orderfeed()` do not start a usable socket. The application bridge owns lifecycle/reconnects and dispatches typed `OrderUpdate` payloads to existing callbacks.
- **Kotak order-feed payloads**: typed v3 `OrderUpdate.data` is one optional-field model; convert with `model_dump(by_alias=True)` to retain wire fields and extra rejection reasons. Raw/legacy fixture envelopes may contain data arrays; iterate all records. Cumulative partial fills retain callbacks until terminal state; early fills/rejections are buffered and duplicate terminal replay is ignored.
- **Kotak `_normalize_order()` — use normalized field names everywhere**: `KotakNeoService._normalize_order(raw)` converts Kotak's raw field names to stable keys: `nOrdNo→kotak_order_id`, `ordSt|stat→status`, `trnsTp→side(BUY/SELL)`, `fldQty|flQty→filled_quantity`, `avgPrc|flPrc→filled_price`, `prc→limit_price`, `trgPrc→trigger_price`, `rejRsn|rjRsn→reject_reason`. `get_order_history()` applies this to every row. All callers (reconcile, any future UI endpoint) must use normalized keys — never access raw Kotak field names outside the service.
- **Kotak fill reconciliation via `POST /api/kotak/reconcile`**: Called by the 🔄 refresh button to recover fills the order-feed WebSocket may have missed. Fetches `get_order_history()` (already normalized), inverts `session.kotak_order_map`, and processes PENDING-but-filled orders (record_trade + wallet + order_filled SSE). A normalized order is "filled" when `status in ("complete", "filled")` — both `ordSt` and `stat` are folded into `status` by `_normalize_order`.
- **Kotak SDK v3 feeds**: pin `kotakneoapi==3.0.7`. Legacy `subscribe`, `un_subscribe` and `subscribe_to_orderfeed` are unusable stubs. `KotakFeedBridge` owns separate async SFeed/order sockets on one lazy background loop per process; SDK retries are disabled and application supervisors reconnect. Never synchronously wait on that loop from its own callbacks. SFeed prices are already scaled. Indices use `subscribe_index` with `Nifty 50` / `SENSEX`; equities/options use `subscribe_scrips`. Use the matching unsubscribe intent.
- **Kotak normalized tick identity**: the bridge supplies numeric `tk`, exchange `e`, scaled `ltp` and exchange timestamp to the broadcaster. Registry/accumulator keys are `(exchange, token)`; index names map to master identities. Add 19800 once to real Unix seconds for chart IST wall time. Ignore control/CAS/position messages as chart prices.
- **Kotak order modification**: v3 `modify_order(order_id, price, order_type, quantity, validity, ...)` still requires `quantity`; pass `qty` explicitly. Placement no longer accepts `pf` or `market_protection` (SDK sends protection zero). Returned errors and malformed modify/cancel acknowledgements must raise before local success.
- **Kotak environment migration**: both startup scripts invoke `scripts/install-backend-dependencies.sh`. Uninstall legacy `neo-api-client` before installing requirements; if both distributions exist, remove both because they share `neo_api_client/`. Keep venvs outside `/mnt/d/`. See `docs/kotak-sdk-migration.md` for the API audit and rollback.
- **Manual SL price edit forwards to Kotak for real sessions**: `PATCH /api/orders/{order_id}` calls `order_service.update_order()` (local) then, if `session_type == "real"` AND `order.kotak_order_id` is set AND `order_type == STOPLOSS`, calls `kotak_service.modify_sl_order()` to keep the broker-side SL in sync. TARGET and LIMIT orders are held locally until triggered and never need a Kotak modify call.
- **Kotak index/scrip intent separation**: the v3 bridge batches `subscribe_index` and `subscribe_scrips` separately, with matching unsubscribe methods. NIFTY/BSESEN underlying registrations carry `is_indices=True`; CE/PE and equity registrations carry False. Desired subscriptions survive socket replacement, and removed subscriptions cannot reappear after an outage.

- **Kotak cancelled-exit recovery**: cancellations and rejections have separate callbacks. Record cancellation intent before broker requests and preserve wire evidence via `on_raw`. Real MIS recovery uses broker-confirmed remaining quantities, a fresh exact-contract quote, and the user's `default_sl_pct` when the old trigger is crossed. Unconfirmed submissions must never be evaluated by local ticks or blindly retried. See [Kotak protection recovery](kotak-protection-recovery.md) for journal provisioning, policy, logs and failure handling.

## User Isolation

- **User isolation via `X-User-Id` header**: `app/dependencies.py` exports `get_request_user_id` — a FastAPI dependency that reads the `X-User-Id` request header, defaulting to `FIXED_USER_ID` when absent (backward compat for tests). Use `Depends(get_request_user_id)` in routers; never import FastAPI's `Header` inside service modules.
- **`SimulationSession.user_id` carries the owner**: Set at `create_session()` time. All session-scoped DB writes (session upsert, trade record, order place/cancel/fill) use `session.user_id` or `order.user_id` — they do NOT call `get_user_id()` or use `FIXED_USER_ID` directly. Non-session endpoints (wallet, analysis) use the header dependency.
- **Default admin credentials**: `admin@tradematangi.com` / `admin123`, user_id = `FIXED_USER_ID = "abc12300-0000-0000-0000-000000000001"`. Seeded on startup by `seed_user()`. All sessions created before Phase V user isolation are stored under this UUID — log in with these credentials to access historical data.

## SEBI Regulations

- **SEBI IP whitelisting for broker order APIs**: SEBI regulations require all brokers to accept API-based order placement only from pre-registered IP addresses. This applies to **every** broker (Kotak Neo, Zerodha, ICICI Direct, etc.). Fund/balance read APIs are typically exempt. Always register the server's public IP in the broker's developer portal before testing any order flow. For EC2, use an Elastic IP. For local dev, register your current public IP. TOTP/credential login succeeds regardless of IP — the rejection only occurs on `place_order` / `modify_order` / `cancel_order` calls.

## Manual real-trading day lock

- `real_trading_day` owns the persistent user/IST-date closing/done state in a
  dedicated WalletLedgers namespace. Do not reset it through session restart,
  settings edits, whitelist changes or wallet reset; there is no public unlock.
- New real entries are checked at order creation and actual broker forwarding,
  including AutoStop/ASL and direct marketable orders. Paper/sim/stepwise skip the
  check. Closing allows protective exits to finish; done rejects new execution.
- Emergency exits reuse broker-confirmed conversions and only place uncovered
  quantity at exact-contract quotes. An uncertain acknowledgement is a reservation,
  not proof of rejection, and must not trigger another full-position order. Positions
  change on confirmed fills. Day completion requires coherent broker verification,
  not just HTTP acknowledgements or local counters. Real aliases exit once per book.

- **Analytics numeric metadata after JSON serialization**: Order/Trade analytics
  dictionaries can contain DynamoDB Decimals; Pydantic JSON mode emits those as
  strings. Use `execution_analytics.normalize_metadata` before arithmetic and
  controller-time filtering. Only recognized numeric fields are cast; digit-only
  action/order/strategy IDs remain strings. Broker snapshot encoding canonicalizes
  analytics back to DynamoDB numbers. Readers also handle existing numeric-string
  records, so a bulk migration is unnecessary.


## Real Day/Swing ownership and funding

- Broker/style slot ownership persists through pause, detach, outages and engine
  lease expiry. Only verified closure atomically ends the book/funding participant
  and releases its slot. Swing roots own slots; execution children never compete
  for another slot. Missing parents/children and genuine conflicts remain pending.
- Day slots carry an IST `trading_date` plus opened/updated/closed timestamps and
  the engine lease. A previous-day Start may release the old Day row only after
  fresh broker verification of a flat scope with no pending orders or closure-blocking submissions,
  using the existing transactional closure. Timestamp age never deletes exposure
  or expires Swing ownership. Session-link repairs require authenticated account
  evidence and conditional ownership/funding checks; they never reset balances.
- Claim/renew execution authority during restoration, but do not reconcile as empty,
  submit orders or verify closure until all persisted portfolio contexts are loaded.
  Do not expose an unregistered or unsuccessfully restored child in usable runtime.
- Funding snapshots must derive their balance from the current participant baseline
  inside conditional-write retries. Reservations represent unfilled opening units;
  confirmed investment and pending order commitment cannot both debit the same fill.
- Persist broker-attempt time before new placements. `broker_submission_at` uses
  actual UTC milliseconds; intention/tick timestamps retain IST wall-clock encoding.
  Intention age cannot prove an unknown submission occurred on an earlier day.
- Undated unknown attempts require explicit owned-order acknowledgement and fresh
  scope-flat/no-pending verification. Known current-day uncertainty still blocks
  closure. Preserve the history warning and acknowledgement; never invent fills.

Full decisions, exclusions and acceptance gates:
[Phase 21 Swing plan](spec-phase21-swing-trading-plan.md#code-review-and-fix-checkpoint--2026-10-11).


## Finalized Real Day analytics charges

- Corrections are owner/date/broker/account scoped; missing broker in legacy
  requests/rows means Kotak. Use broker-neutral order identities for Kite.
- Legacy Kotak correction records may be read as a fallback; Kite must never
  read that fallback. Reverting removes both legacy/current Kotak metadata
  atomically, so a prior bill cannot reappear after a failed partial deletion.
- Exclude Swing from both finalized-charge discovery and application. Its books
  span execution dates; per-day Swing correction is deferred. Corrections apply
  to analytics copies only, never Trades, execution journals, wallet/funding
  balances, live sizing capital or guardrails.
- Event-snapshot candle reconstruction must retain exact fractional strikes
  and existing IST wall-clock timestamps; only observed cached seconds qualify.


### Real Day presence and cross-release recovery

Day renews every 180 seconds with 900-second durable/890-second local authority;
shared slot helpers must retain Swing's existing lease cadence. Client presence
is separate from engine health. Expiry never releases ownership or proves broker
exposure flat. Dead tasks must not renew. Stale handoff fences execution before
fresh verification and transactional closure; pending orders and uncertain
current submissions block release.

Legacy main Real Stop persisted Ended without verified closure. Recover its
original identity/capital and require durable account/projection evidence before
binding a missing account. Never reuse an ended UI group or apply a new allocation
percentage to legacy capital. Old main must not execute concurrently against the
same broker account because it lacks the new fence.


### Real broker restrictions are Admin opt-in

Default `enabled=false` in the shared Admin policy applies to Real Day and Swing.
Off means observation only: retain DDB book records and 180-second heartbeats, but
never gate Start/restore/order persistence or stop engines because canonical book
relationships or lease/presence deadlines disagree. No mandatory shared-funding
reconciliation is required at startup. Keep authentication, session ownership,
uncertain-submission protection. Verified closure belongs to enforcement-on
flows; unrestricted Stop preserves broker exposure and stops only the app runtime. New/resumed sessions adopt enforcement only when Admin opts in. Policy
reads on execution hot paths must remain in-memory; persistence/refresh runs off-loop.

Unrestricted Day Stop must never call the canonical `_finish`/slot update path.
Persist the same Day identity and original capital for restart. Swing Stop uses
`stopped`, retains its active portfolio pointer, and restores read-only display
until explicit Resume. Neither Stop action implies flat positions or cancelled
broker orders. Broker history refresh must return a full broker snapshot; closure
verification reports must never replace client trading state.

Swing order amendments/cancellations must resolve the authenticated portfolio and
child order. Reuse its session edit lock and broker-first edit path; futures quote
processing already owns this lock, so do not acquire it twice. Paper attempt
windows retain their original instructions after amendment. Combined price/quantity
entry amendments reserve the final amount once. Cancel means cancel the pending
order, never delete executions or flatten a position. Keep Day quantity rules
separate from portfolio-scoped Swing amendments.

- **AutoStop is one waiting instance per contract, direction and entry type.** `strategy_service.cancel_replaced_autostops` (called from `routers/strategies.start_strategy`, which desktop also uses) cancels older RUNNING AutoStops with the same right, strike, expiry, direction and `autostop_order_type` when a new one starts; AS (TARGET) and ASL (LIMIT) keep separate slots and can coexist. A fired (COMPLETED) AutoStop is never touched. The start response lists `replaced_strategy_ids` so clients can drop them.

## Volume in historical OHLC data (Phase 24)

- Volume comes from the history providers (Kite `volume`, Breeze `volume`, Kotak column 6) and is stored in the day parquet files next to open/high/low/close. A bar's volume is the **sum** of its rows' volume (`resample_to_candles`); API candles (`/api/data/historical`, `options-historical`, desktop history, replay snapshots) carry an integer `volume`.
- **Filled seconds carry no volume.** Gap filling forward/back-fills every column, so `validate_and_fill_gaps` and `_validate_options_gaps` set volume to 0 on rows the provider did not return. `data_loader.clean_volume` applies the same rule on read: rows with `observed = false`, or, in older files with no `observed` column, rows identical to the previous row in open/high/low/close/volume (and the leading back-filled run). Real zero-volume seconds stay 0; negative or missing values become 0. Sums on pre-existing option files therefore drop 1 to 3% against the raw column.
- **Indices have no volume.** `load_dataframe` drops the column for `options_only` symbols (NIFTY, BSESEN), so their candles and ticks have no volume (`null` in the response models). Contracts, including index options, keep it.
- Files saved without a `volume` column still load (OHLC only); loaders must never assume the column.
- Replay and stepwise ticks (`iter_ticks`, `options_iter_ticks`) carry the second's `volume` when present. **Live** ticks: **Kite and Breeze carry volume** (Track C steps 1 and 2, below); Kotak and Fyers do not yet.

### Live volume (Phase 24, Track C; dev only, never promoted to `preprod` without the owner's real-session test)

- **One guard for every adapter:** `services/volume_delta.py` (`VolumeDelta`). A broker reports a cumulative day total; the volume of a second is the difference. The first usable total after a subscribe or reconnect is a baseline (0), a lower total is a reset (0, never negative), and a missing, non-numeric, non-finite or negative value is ignored without touching the baseline. **Never sum a per-trade quantity** (Kite `last_traded_quantity`, Breeze `ltq`): the feeds are snapshot streams, so that undercounts (2026-11-16 probe, `spec-phase24.md`).
- **Indices carry no volume** on either feed: the candle has no `volume` key at all (never 0). The accumulator only adds the key once a volume has been seen for the instrument.
- **Kite:** the stream is subscribed in **QUOTE mode** (`config.KITE_STREAM_MODE`, default `quote`; `ltp` goes back to the old price-only mode and then no candle has volume). LTP packets have no volume at all. Quote packets still carry no exchange timestamp, so the receipt-time convention is unchanged. `_OHLCAccumulator` sums the second's deltas and `candle()` builds the candle (also used by `flush_completed`); `_volume_guards` is per token, computed only for a tick that is actually applied (a late or duplicate tick is dropped before the guard, so its volume lands in the next second instead of being lost), cleared on every (re)connect, and dropped when the last session leaves a token. The hub spreads the whole tick dict (`{**tick, ...}`), so `volume` reaches session consumers and SSE unchanged.
- **Breeze (step 2):** `BreezeStreamManager._tick_volume(key, tick)` feeds the cumulative `ttq` (number or text) to a per-feed `VolumeDelta`; `ltq` is ignored. The index packet and a contract that has not traded report `ttq` 0, which means "no volume": no guard exists until a total above 0 is seen, so those candles have no `volume` key. Guards are cleared in `start()` (a new manager or a client change means fresh baselines; Breeze has no separate reconnect hook).
- **Shared accumulator:** `services/ohlc_accumulator.py` (`OHLCAccumulator`) replaces the per-adapter copies as they get volume (Kite and Breeze now import it as `_OHLCAccumulator`; Fyers and Kotak keep their own until their steps).
- **Not yet built:** Fyers and Kotak (not probed), gap-fill ticks, the desktop live stream, the Swing live bar, and the frontend handoff rule (a bar seeded from history gets live volume only after the history watermark), so a live chart does not yet show the new volume.

## Minute data for read-only screens (Phase 24)

- Pattern Library, Chart Structures and Fine Structures OHLC routes read minute data through `app/services/minute_ohlc.py` (`minute_history.load`), never `fetch_historical` / `fetch_options_historical` (Breeze second-level downloads, about 25 paced requests per option day). Do not add second-level calls to them: a screen that only draws candles of one minute or more does not need seconds. Replay, stepwise, paper/real history and the Analysis sections (trade charts, snapshots, `ohlc-context`, excursions) need seconds and stay as they are.
- `GET /api/data/price-at` and `GET /api/data/options/find-strike-by-price` take an optional `granularity=minute` for read-only screens. The minute `price-at` is the open of the bar that starts at the time (the price at that instant); the minute strike pick is `desktop_preparation.find_max_price_strike`, the single resolver shared with `prepare()` (last observed prices before the reference time, no ATM fallback). A minute bar is only known once it has finished, so never read a minute bar's close for a time inside it.
- A pattern chart stores the CE strike in `strike` and the PE strike in `strike_pe` (absent on charts saved before Max Price in Patterns: readers use `strike`).

## Games progress storage (Phase 25)

- `GameProfiles` holds compact progress only (about 0.67 MB per user at steady state). Never store rounds, answers, market windows, per-trade records, review sessions or brain-game trial logs there.
- Writes are one transaction per finished session with per-record `revision` and `mutation_id`; do not add per-round writes.
- **DynamoDB Local does not enforce TTL**, so `expires_at` is asserted in tests but expiry only happens on real AWS. Do not rely on expiry in local tests.
- Tests for this table use moto, which supports `transact_write_items` and TTL; the DynamoDB getters are patched in the fixture (`app.services.db.get_dynamodb_resource` and `get_dynamodb_client`) and `games_persistence_service._ENSURED` is reset.
- The Games routes must not import order, session, broker, stream, guardrail or strategy modules.
- **Games data routes are cache-only.** `/games/availability` and `/games/window` read existing parquet files; a miss is a 404, never a download, never a broker call. They are plain `def` routes (thread pool), return observed rows only, integer paise, seconds of the IST day (`t`), and compress in the route (no global gzip middleware). `scripts/build-games-index.py` builds the index by hand; the endpoint returns `index_missing: true` instead of scanning. A file's `observed` column is the only reliable provenance: the cache has no `native_interval_seconds` metadata and `has_native_second_cadence` is true on any gap-filled frame.
- Tests of these routes point `config.OHLCDATA_DIR` and `config.GAMES_INDEX_PATH` at a temporary directory (`games_index.ohlc_dir()` reads the config at call time) and call `games_data_service.clear_caches()`.
- **Max Price strike search** (`strike_search.search_max_price`, used by `desktop_preparation.find_max_price_pick` and `options_service.find_strike_by_max_price`): jumps over strikes that cannot be at or below the cap (`floor((P - cap) / (0.75 x gap))`, plus the slope seen between the last two strikes), then tests the strike before the landing and bisects back, so the result is the first qualifying strike; with no qualifying strike in the 50-strike window it returns the closest one (lowest premium, `above_cap` true), never ATM. A strike with no observed price is skipped and never a bound. Do not reintroduce a one-by-one scan: each probe on an uncached day is a full-day broker fetch.

