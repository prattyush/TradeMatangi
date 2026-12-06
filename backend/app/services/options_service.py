"""
Options data infrastructure: expiry calculation, ATM strike, data fetch, caching,
and margin utilities for naked short positions.
"""
from __future__ import annotations

from app.services.instrument_identity import strike_number
import datetime
import logging
import os
import threading
import time
from pathlib import Path
from typing import Iterator

import pandas as pd

from app.config import DATA_DIR, OHLCDATA_DIR, MARKET_OPEN, MARKET_CLOSE, get_market_close, LOT_SIZES, SUPPORTED_SYMBOLS
from app.utils import NSE_HOLIDAYS, is_trading_day as _is_trading_day

from app.services.breeze_history import CHUNK_SECONDS
from app.services.data_loader import clean_volume, _volume_field

logger = logging.getLogger(__name__)

_CHUNK_MINUTES = CHUNK_SECONDS / 60
_CUTOFF_DATE = datetime.date(2025, 9, 1)  # From this date: Tuesday expiry; before: Thursday
_BREEZE_RATE_LIMIT_BACKOFF_SECS = (5, 10, 20)

STRIKE_INTERVALS: dict[str, int] = {
    "NIFTY": 50,
    "BSESEN": 100,
    "RELIND": 5,
    "TATMOT": 5,
    "TATPOW": 5,
}
STRIKE_INTERVALS.update({key: value["strike_interval"] for key, value in SUPPORTED_SYMBOLS.items() if value.get("strike_interval")})

# Concurrent chart panes and indicator requests can ask for the same missing
# option contract at session start.  Keep one lock per on-disk daily cache key
# so only one caller downloads its 25 Breeze chunks; waiters re-check the cache
# once that download completes.
_options_fetch_locks: dict[tuple, threading.Lock] = {}
_options_fetch_locks_guard = threading.Lock()
_options_fetch_completed = {}
_options_fetch_failures: dict[tuple, tuple[float, type[Exception], str]] = {}
_OPTIONS_FAILURE_TTL = 60
_OPTIONS_EMPTY_TTL = 600


def _prev_trading_day(d: datetime.date) -> datetime.date:
    d -= datetime.timedelta(days=1)
    while not _is_trading_day(d):
        d -= datetime.timedelta(days=1)
    return d


def _expiry_weekday(trading_date: datetime.date, symbol: str = "NIFTY") -> int:
    """
    Target expiry weekday for a symbol.
    BSESEN: always Thursday (3) — BSE SENSEX expiry never changed.
    Others (NSE): Tuesday (1) from 2025-09-01, Thursday (3) before.
    """
    if symbol == "BSESEN":
        return 3
    return 1 if trading_date >= _CUTOFF_DATE else 3


def get_weekly_expiry(trading_date_str: str, symbol: str = "NIFTY") -> str:
    """
    Return the weekly expiry date at or after trading_date.
    If the computed expiry is a holiday, shifts to the previous trading day.
    """
    d = datetime.date.fromisoformat(trading_date_str)
    target_wd = _expiry_weekday(d, symbol)
    days_ahead = (target_wd - d.weekday()) % 7
    expiry = d + datetime.timedelta(days=days_ahead)
    if not _is_trading_day(expiry):
        expiry = _prev_trading_day(expiry)
    return expiry.isoformat()


def get_monthly_expiry(trading_date_str: str, symbol: str = "NIFTY") -> str:
    """
    Return the last expiry weekday of the month containing trading_date.
    If the computed expiry is a holiday, shifts to the previous trading day.
    """
    d = datetime.date.fromisoformat(trading_date_str)
    target_wd = _expiry_weekday(d, symbol)
    # Last day of the month
    if d.month == 12:
        last_day = datetime.date(d.year + 1, 1, 1) - datetime.timedelta(days=1)
    else:
        last_day = datetime.date(d.year, d.month + 1, 1) - datetime.timedelta(days=1)
    # Walk back to find last occurrence of target_wd
    days_back = (last_day.weekday() - target_wd) % 7
    monthly = last_day - datetime.timedelta(days=days_back)
    if not _is_trading_day(monthly):
        monthly = _prev_trading_day(monthly)
    return monthly.isoformat()


def get_expiry_date(symbol: str, trading_date_str: str) -> str:
    """
    Return the next valid expiry date for the given symbol.
    NIFTY / BSESEN: next weekly expiry (at or after trading_date).
    Equities: monthly expiry (last expiry weekday of the current month;
              if already past, uses next month's expiry).
    """
    if symbol in ("NIFTY", "BSESEN"):
        return get_weekly_expiry(trading_date_str, symbol)

    monthly = get_monthly_expiry(trading_date_str, symbol)
    if monthly < trading_date_str:
        # Current month's expiry already passed — advance to next month
        d = datetime.date.fromisoformat(trading_date_str)
        if d.month == 12:
            next_month = datetime.date(d.year + 1, 1, 1)
        else:
            next_month = datetime.date(d.year, d.month + 1, 1)
        monthly = get_monthly_expiry(next_month.isoformat(), symbol)
    return monthly


def is_expiry_day(symbol: str, trading_date_str: str) -> bool:
    """Whether the nearest expiry of the symbol falls on this very date (the day its contracts expire)."""
    return get_expiry_date(symbol, trading_date_str) == trading_date_str


def next_expiry_after(symbol: str, expiry: str) -> str:
    """The first expiry of the symbol later than ``expiry``.

    Asks from the day after the expiry onward until the answer moves past it: an expiry that was moved back for a holiday
    (a Tuesday holiday expires on the Monday) is returned again by the first ask, so a single step would not be enough.
    """
    day = datetime.date.fromisoformat(expiry)
    for _ in range(45):
        day += datetime.timedelta(days=1)
        candidate = get_expiry_date(symbol, day.isoformat())
        if candidate > expiry:
            return candidate
    raise ValueError(f"No expiry found after {expiry} for {symbol}")


def trading_expiry(symbol: str, trading_date_str: str, next_on_expiry_day: bool = False) -> str:
    """The expiry a trading session on this date uses.

    The nearest expiry (``get_expiry_date``), except that with ``next_on_expiry_day`` on, a date that is itself the expiry day uses the
    next expiry: expiry days are volatile. Only sessions that are started use this; Browse and the analysis tools keep the plain expiry.
    """
    expiry = get_expiry_date(symbol, trading_date_str)
    if next_on_expiry_day and expiry == trading_date_str:
        return next_expiry_after(symbol, expiry)
    return expiry


def trading_expiry_for_user(user_id: str | None, symbol: str, trading_date_str: str) -> str:
    """``trading_expiry`` with the user's saved "Next expiry on expiry days" setting."""
    from app.services.user_settings_service import wants_next_expiry
    return trading_expiry(symbol, trading_date_str, wants_next_expiry(user_id))


def get_atm_strike(symbol: str, price: float, offset: int = 0) -> int | float:
    """
    Compute the ATM strike for the given underlying price.
    offset: number of strike intervals above (+OTM call / -OTM put) or below.
    """
    interval = STRIKE_INTERVALS.get(symbol, 5)
    atm = round(price / interval) * interval
    return strike_number(atm + offset * interval)


def options_parquet_path(
    symbol: str, date: str, strike: int | float, expiry: str, right: str, *, force_refresh: bool = False
) -> Path:
    """
    Cache path for one options contract's daily data.
    Format: data/ohlcdata/{SYMBOL}-{CE|PE}-{STRIKE}-{ED}-{EM}-{EY}-{DD}-{MM}-{YYYY}.parquet
    where expiry is in DD-MM-YYYY and date is in DD-MM-YYYY.
    """
    y, m, d = date.split("-")
    ey, em, ed = expiry.split("-")
    right_str = "CE" if right.upper() in ("CE", "CALL") else "PE"
    OHLCDATA_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{symbol}-{right_str}-{strike}-{ed}-{em}-{ey}-{d}-{m}-{y}.parquet"
    return OHLCDATA_DIR / filename


def _breeze_expiry_format(expiry: str) -> str:
    """Convert YYYY-MM-DD to the Breeze API ISO format."""
    return f"{expiry}T06:00:00.000Z"


def _is_breeze_rate_limit_error(error: object) -> bool:
    return "rate limit" in str(error or "").lower()


def _fetch_options_day_paginated(
    breeze, symbol: str, date: str, strike: int | float, expiry: str, right: str, *, cached=None
) -> list[dict]:
    """
    Fetch a full trading day of options OHLC data in 16.5-minute chunks
    to stay under the Breeze API ~1000-record cap.
    right: "CE"/"CALL" or "PE"/"PUT"
    """
    from app.services.broker_service import BreezeTokenError

    from app.services.history_tail import fetch_window
    from_ts, to_ts = fetch_window(date, cached)
    logger.info("breeze_options_window symbol=%s right=%s strike=%s date=%s from=%s to=%s reused_rows=%d",
                symbol, right, strike, date, from_ts, to_ts, 0 if cached is None else len(cached))
    chunk_delta = pd.Timedelta(minutes=_CHUNK_MINUTES)
    right_str = "call" if right.upper() in ("CE", "CALL") else "put"
    expiry_iso = _breeze_expiry_format(expiry)
    sym_info = SUPPORTED_SYMBOLS.get(symbol, {})
    stock_code = sym_info.get("breeze_stock_code", symbol)
    options_exchange = sym_info.get("options_exchange_code", "NFO")

    windows = []
    current = from_ts
    while current < to_ts:
        chunk_end = min(current + chunk_delta, to_ts)
        windows.append((current, chunk_end))
        current = chunk_end

    def fetch_chunk(window, cancelled):
        current, chunk_end = window
        from app.services.breeze_history import request_history
        response = request_history(
            breeze,
            _cancelled=cancelled, interval="1second",
            from_date=current.strftime("%Y-%m-%d %H:%M:%S"),
            to_date=chunk_end.strftime("%Y-%m-%d %H:%M:%S"),
            stock_code=stock_code,
            exchange_code=options_exchange,
            product_type="options",
            expiry_date=expiry_iso,
            strike_price=str(strike),
            right=right_str,
        )
        if response is None:
            raise BreezeTokenError(
                "Breeze returned no response. Your session_token may be expired. "
                "Please refresh it in data/accesskeys.ini."
            )
        status = response.get("Status")
        error = response.get("Error")
        if status == 401 or (error and "session" in str(error).lower()):
            raise BreezeTokenError(
                f"Breeze session expired or invalid: {error}. "
                "Please refresh session_token in data/accesskeys.ini."
            )
        if error or status not in (200, None):
            raise RuntimeError(
                f"Breeze API error for {symbol} options "
                f"{current.strftime('%H:%M')}–{chunk_end.strftime('%H:%M')}: {error}"
            )
        return response.get("Success") or []

    from app.services.breeze_history import fetch_chunks
    all_records = fetch_chunks(windows, fetch_chunk)
    chunks = len(windows)
    logger.info("breeze_options_download symbol=%s right=%s strike=%s date=%s chunks=%d rows=%d",
                symbol, right, strike, date, chunks, len(all_records))
    return all_records


def _validate_options_gaps(df: pd.DataFrame, date: str, partial: bool = False) -> pd.DataFrame:
    """
    Fill options data to cover the full trading day (or up to last actual row when partial).
    Options may not trade from exact market open (far-OTM contracts), so we
    forward-fill from the first available tick and backward-fill any leading gap.
    No strict gap limit — options data is inherently sparser than equity.

    partial=True (today's live data): reindex only from market_open to the last actual row.
    This prevents fake flat bars from being written into the parquet for future hours
    that haven't happened yet (paper trading / intraday fetch).
    """
    if df.empty:
        raise RuntimeError(f"No options data for {date}.")
    # Strip tz-awareness so we can reindex with a tz-naive full-day index.
    # The tz-as-UTC label is re-applied in load_options_dataframe at read time.
    if df.index.tzinfo is not None:
        df.index = df.index.tz_localize(None)
    market_open = pd.Timestamp(f"{date} {MARKET_OPEN}")
    if partial:
        # Stop at the last actual data row — no fake future bars for incomplete days.
        end_ts = df.index[-1]
    else:
        end_ts = pd.Timestamp(f"{date} {get_market_close(date)}") - pd.Timedelta(seconds=1)
    full_index = pd.date_range(start=market_open, end=end_ts, freq="1s")
    observed = df["observed"].reindex(full_index).astype("boolean").fillna(False).astype(bool) if "observed" in df else None
    provider_rows = pd.Series(True, index=df.index[~df.index.duplicated()]).reindex(full_index, fill_value=False)
    df = df.drop(columns=["observed"],errors="ignore").reindex(full_index).ffill().bfill()
    if "volume" in df.columns:
        df["volume"] = df["volume"].where(provider_rows, 0.0)  # filled seconds traded nothing
    if observed is not None:
        df["observed"] = observed
    return df


_OPTIONS_TODAY_CACHE_TTL = 600  # 10 min — re-fetch today's partial options data
_MIN_OPTIONS_DAY_ROWS = 20000  # complete day ≈ 22,500 rows; below → partial session file


def _fetch_options_historical_unlocked(
    symbol: str, date: str, strike: int | float, expiry: str, right: str, *, force_refresh: bool = False
) -> Path:
    """
    Ensure options OHLC data for the given contract and date is cached as Parquet.
    Returns the cache path. Fetches from Breeze if not cached.
    Raises RuntimeError when Breeze returns no data (holiday / contract inactive).

    For today's date (paper trading): parquet is re-fetched after _OPTIONS_TODAY_CACHE_TTL
    seconds so the chart always shows near-current Breeze data. Gap-fill stops at the last
    actual row (partial mode) — no fake flat bars for hours that haven't happened yet.
    """
    import time as _time

    from app.services.broker_service import _get_breeze, _breeze_to_dataframe

    from app.services.historical_data_service import is_today as _is_today
    is_today = _is_today(date)
    pq = options_parquet_path(symbol, date, strike, expiry, right)
    cached_df = None
    partial_pq: Path | None = None  # fallback if Breeze unavailable for today

    if pq.exists():
        try:
            cached_df = pd.read_parquet(pq)
            if not cached_df.empty:
                if is_today:
                    age_secs = _time.time() - pq.stat().st_mtime
                    if age_secs < _OPTIONS_TODAY_CACHE_TTL and not force_refresh:
                        logger.info(
                            "Options parquet cache hit (partial today): %s (age %.0fs)",
                            pq.name, age_secs,
                        )
                        return pq
                    partial_pq = pq
                    logger.info(
                        "Today's options parquet %s refresh_reason=%s (%.0fs) — fetching tail",
                        pq.name, "explicit_refresh" if force_refresh else "stale", age_secs,
                    )
                else:
                    if len(cached_df) >= _MIN_OPTIONS_DAY_ROWS:
                        logger.info(
                            "Options parquet cache hit: %s (%d rows)", pq.name, len(cached_df)
                        )
                        return pq
                    logger.warning(
                        "Cached options parquet %s has only %d rows (< %d) — "
                        "partial session file, deleting and re-fetching",
                        pq.name, len(cached_df), _MIN_OPTIONS_DAY_ROWS,
                    )
                    pq.unlink()
            else:
                pq.unlink()
        except Exception as e:
            logger.warning("Could not read cached options parquet %s: %s — re-fetching", pq.name, e)
            pq.unlink(missing_ok=True)

    logger.info(
        "Fetching options data: %s %s strike=%s expiry=%s right=%s",
        symbol, date, strike, expiry, right,
    )
    try:
        breeze = _get_breeze()
        records = _fetch_options_day_paginated(breeze, symbol, date, strike, expiry, right, cached=cached_df if is_today else None)
    except Exception as exc:
        if partial_pq is not None:
            logger.warning(
                "Breeze unavailable for options %s %s %s on %s (%s); using partial cache",
                symbol, right, strike, date, exc,
            )
            return partial_pq
        raise

    if not records:
        if partial_pq is not None:
            logger.warning(
                "Breeze returned no options records for %s %s %s on %s; using partial cache",
                symbol, right, strike, date,
            )
            return partial_pq
        raise RuntimeError(
            f"Breeze returned no options data for {symbol} {right} {strike} "
            f"expiry={expiry} on {date}. "
            "This may be a holiday or the contract did not trade on this date."
        )

    df = _breeze_to_dataframe(records)
    if df.empty:
        raise RuntimeError(
            f"Could not parse Breeze options data for {symbol} {right} {strike} on {date}."
        )

    from app.services.data_loader import attach_observation_provenance
    df=attach_observation_provenance(df)
    native_interval=df.attrs['native_interval_seconds']
    if is_today and partial_pq is not None:
        from app.services.history_tail import merge_tail
        df = merge_tail(cached_df, df)
    df.attrs['native_interval_seconds']=native_interval

    from app.services.data_loader import has_native_second_cadence
    # Do not manufacture second OHLC from a current-day minute source.
    if not is_today or has_native_second_cadence(df):
        df = _validate_options_gaps(df, date, partial=is_today)

    tmp = pq.with_name(pq.name + ".tmp")
    try:
        df.to_parquet(tmp)
        os.replace(tmp, pq)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise

    logger.info("Saved %d rows to %s", len(df), pq)
    return pq


def _fetch_breeze_options_historical(
    symbol: str, date: str, strike: int | float, expiry: str, right: str, *, force_refresh: bool = False
) -> Path:
    """Fetch one contract/day, coalescing simultaneous cache-miss requests."""
    right_key = "CE" if right.upper() in ("CE", "CALL") else "PE"
    requested = time.monotonic()
    key = (symbol, date, strike_number(strike), expiry, right_key, str(options_parquet_path(symbol, date, strike, expiry, right).resolve()))
    with _options_fetch_locks_guard:
        lock = _options_fetch_locks.setdefault(key, threading.Lock())
    with lock:
        completed = _options_fetch_completed.get(key)
        if completed and completed[0] >= requested and completed[1].exists():
            return completed[1]
        with _options_fetch_locks_guard:
            failure = _options_fetch_failures.get(key)
            if failure and time.monotonic() < failure[0]:
                raise failure[1](failure[2])
            _options_fetch_failures.pop(key, None)
        try:
            result = _fetch_options_historical_unlocked(symbol, date, strike, expiry, right, force_refresh=force_refresh)
            with _options_fetch_locks_guard:
                if len(_options_fetch_completed) >= 256:
                    _options_fetch_completed.pop(next(iter(_options_fetch_completed)))
                _options_fetch_completed[key] = (time.monotonic(), result)
            return result
        except Exception as exc:
            from app.services.broker_service import BreezeTokenError
            message = str(exc)
            ttl = _OPTIONS_EMPTY_TTL if "no options data" in message.lower() else _OPTIONS_FAILURE_TTL
            error_type = BreezeTokenError if isinstance(exc, BreezeTokenError) else RuntimeError
            with _options_fetch_locks_guard:
                now = time.monotonic()
                for old in [old for old, failure in _options_fetch_failures.items() if failure[0] <= now]:
                    _options_fetch_failures.pop(old, None)
                if len(_options_fetch_failures) >= 256:
                    _options_fetch_failures.pop(next(iter(_options_fetch_failures)))
                _options_fetch_failures[key] = (now + ttl, error_type, message)
            raise


def _load_breeze_options_dataframe(
    symbol: str, date: str, strike: int | float, expiry: str, right: str
) -> pd.DataFrame:
    """
    Load options OHLC data from Parquet cache.
    Applies the same IST-as-UTC label convention as equity data so that
    Lightweight Charts displays correct IST market times.
    """
    pq = options_parquet_path(symbol, date, strike, expiry, right)
    if not pq.exists():
        raise FileNotFoundError(
            f"No options data for {symbol} {right} {strike} expiry={expiry} on {date}. "
            "Start a session to trigger a Breeze fetch."
        )
    df = pd.read_parquet(pq)
    df = df.rename(columns=str.lower)
    # Contracts (including index options) trade, so volume is kept; filled seconds carry none.
    df = clean_volume(df)[["open", "high", "low", "close"] + (["volume"] if "volume" in df.columns else [])]
    if df.index.tzinfo is None:
        df.index = df.index.tz_localize("UTC")
    else:
        df.index = df.index.tz_convert("UTC")
    # Trim post-close data from stale cached parquets (SEBI 15:15 effective 03 Aug 2026)
    from app.config import get_market_close
    close = get_market_close(date)
    cutoff = pd.Timestamp(f"{date} {close}", tz="UTC")
    df = df[df.index < cutoff]
    return df


def options_iter_ticks(
    symbol: str,
    date: str,
    strike: int | float,
    expiry: str,
    right: str,
    start_time: str = "09:15:00",
) -> Iterator[dict]:
    """Yield one tick dict per second for the options contract starting from start_time."""
    df = load_options_dataframe(symbol, date, strike, expiry, right)
    from app.services.historical_data_service import _require_replay_cadence, history_mode
    _require_replay_cadence(df, history_mode())
    start_ts = pd.Timestamp(f"{date} {start_time}", tz="UTC")
    df = df[df.index >= start_ts]
    for ts, row in df.iterrows():
        yield {
            "type": "tick",
            "time": int(ts.timestamp()),
            "open": round(float(row["open"]), 2),
            "high": round(float(row["high"]), 2),
            "low": round(float(row["low"]), 2),
            "close": round(float(row["close"]), 2),
            **_volume_field(row),
        }


def compute_short_margin(symbol: str, underlying_price: float) -> float:
    """
    Minimum margin required for a naked short options position.
    = underlying_price × lot_size × 20%
    """
    lot_size = LOT_SIZES.get(symbol, 1)
    return underlying_price * lot_size * 0.20


def get_underlying_price_at(symbol: str, date: str, unix_ts: int) -> float | None:
    """
    Read the underlying equity price at the given Unix timestamp from the cached parquet.
    Returns None if equity data is unavailable. Used for margin checks during options sessions.
    """
    try:
        from app.services.data_loader import load_dataframe
        df = load_dataframe(symbol, date)
        target_ts = pd.Timestamp(unix_ts, unit="s", tz="UTC")
        from app.services.historical_data_service import history_mode
        if history_mode() == "live":
            rows = df[df.index <= target_ts]
            return round(float(rows.iloc[-1]["close"]), 2) if not rows.empty else None
        rows = df[df.index >= target_ts]
        if rows.empty:
            return None
        return round(float(rows.iloc[0]["close"]), 2)
    except Exception:
        return None


_MAX_SCAN_INTERVALS = 50  # max strikes to scan outward from ATM (30 before Phase 26; keep equal to desktop_preparation.MAX_PRICE_SCAN_STRIKES)


def find_strike_by_max_price(
    symbol: str,
    date: str,
    expiry: str,
    right: str,
    max_price: float,
    reference_time: str,  # "HH:MM:SS" IST
) -> dict:
    """
    Scan outward from ATM strike and return the first strike whose option price
    at the given reference time is ≤ max_price. Used for "Max Price Threshold"
    strike selection mode (indices only).

    For sim/stepwise: reads from cached parquet.
    For paper/real (today): uses Breeze narrow-window fetch for live prices.

    CE scans upward (higher strikes → lower premiums).
    PE scans downward (lower strikes → lower premiums).

    Strikes that cannot qualify are jumped over (``strike_search``). When no strike within the scan range is at or below max_price,
    the closest one (the lowest premium seen) is returned with ``above_cap`` true; ATM with price 0 only when no strike has a price.

    Returns {"strike": int, "price": float, "above_cap": bool}
    """
    import time as _time
    from app.config import MARKET_OPEN
    from app.services.broker_service import _get_breeze, _breeze_to_dataframe

    right_upper = right.upper()
    is_ce = right_upper == "CE"

    try:
        ref_dt = pd.Timestamp(f"{date} {reference_time}")
    except Exception:
        ref_dt = pd.Timestamp(f"{date} {MARKET_OPEN}")

    ref_ts = int(ref_dt.timestamp())  # IST-as-UTC: matches dataframe convention

    underlying_price = get_underlying_price_at(symbol, date, ref_ts)
    if underlying_price is None or underlying_price <= 0:
        # Fallback: use the first available close in the equity parquet for this day
        from app.services.data_loader import load_dataframe
        try:
            eq_df = load_dataframe(symbol, date)
            if not eq_df.empty:
                underlying_price = float(eq_df.iloc[0]["close"])
        except Exception:
            pass
    if underlying_price is None or underlying_price <= 0:
        return {"strike": 0, "price": 0}

    atm_strike = get_atm_strike(symbol, underlying_price)
    gap = STRIKE_INTERVALS[symbol]
    sign = 1 if is_ce else -1
    window = _MAX_SCAN_INTERVALS if is_ce else min(_MAX_SCAN_INTERVALS, max(0, (int(atm_strike) - 1) // gap + 1))  # a put strike stays above zero

    def probe(step: int) -> float | None:
        try:
            price = _get_option_price_at(symbol, date, atm_strike + step * gap * sign, expiry, right_upper, ref_ts)
        except Exception:
            return None
        return price if price is not None and price > 0 else None

    from app.services.strike_search import search_max_price
    pick = search_max_price(probe, gap, max_price, window, label=f"{symbol} {right_upper} {date}")
    if pick is not None:
        if pick.above_cap:
            logger.warning(
                "find_strike_by_max_price: no strike at or below max_price=%.2f within %d intervals for %s %s ref_ts=%d; using the closest, %s at %.2f",
                max_price, window, symbol, right_upper, ref_ts, atm_strike + pick.step * gap * sign, pick.premium,
            )
        return {"strike": atm_strike + pick.step * gap * sign, "price": round(pick.premium, 2), "above_cap": pick.above_cap}

    logger.warning(
        "find_strike_by_max_price: no price found for any of %d strikes for %s %s max_price=%.2f ref_ts=%d atm=%d",
        window, symbol, right_upper, max_price, ref_ts, atm_strike,
    )
    return {"strike": atm_strike, "price": 0, "above_cap": False}


def _get_option_price_at(
    symbol: str, date: str, strike: int | float, expiry: str, right: str, ref_ts: int
) -> float | None:
    """
    Return the option contract close price at a specific Unix timestamp.

    Fast-path for today (paper/real): fetches only a 15-second window around
    the reference time from Breeze, avoiding a full-day paginated fetch.
    For historical dates: falls back to full parquet cache (already cached).

    Also handles the case where parquet exists for the full day.
    """
    from app.services.historical_data_service import is_today as _is_today
    is_today = _is_today(date)
    from app.services.historical_data_service import get_policy, load_history, history_mode
    if history_mode() == "replay":
        try:
            _fetch_breeze_options_historical(symbol, date, strike, expiry, right)
            df = _load_breeze_options_dataframe(symbol, date, strike, expiry, right)
            rows = df[df.index <= pd.Timestamp(ref_ts, unit="s", tz="UTC")]
            return float(rows.iloc[-1]["close"]) if not rows.empty else None
        except Exception as exc:
            logger.debug("Replay option price unavailable: %s", exc)
            return None
    if history_mode() == "live":
        if get_policy().source in ("kite", "kotak"):
            try:
                df = load_history(symbol, date, strike, expiry, right).frame
                rows = df[df.index <= pd.Timestamp(ref_ts, unit="s", tz="UTC")]
                return float(rows.iloc[-1]["close"]) if not rows.empty else None
            except Exception as exc:
                logger.debug("Historical option price unavailable: %s", exc)
                return None
    pq = options_parquet_path(symbol, date, strike, expiry, right)

    # Parquet cache hit — fast
    if pq.exists():
        try:
            df = pd.read_parquet(pq)
            if not df.empty:
                target = pd.Timestamp(ref_ts, unit="s", tz="UTC")
                rows = df[df.index >= target]
                if not rows.empty:
                    candle_start = int(rows.index[0].timestamp())
                    # The candle's start may be earlier than ref_ts (e.g., 09:30 candle for 09:42 query).
                    # Warn if the candle starts > 5 min before the reference time (stale approximation).
                    gap_secs = ref_ts - candle_start
                    if gap_secs > 300:
                        logger.warning(
                            "_get_option_price_at: stale parquet data for %s %s %s — candle starts %d secs before ref_ts",
                            symbol, right, strike, gap_secs,
                        )
                    return float(rows.iloc[0]["close"])
        except Exception:
            pass

    # For today: use breeze.get_quotes for instant LTP (single API call)
    if is_today:
        try:
            from app.services.broker_service import _get_breeze
            from app.config import SUPPORTED_SYMBOLS
            breeze = _get_breeze()
            sym_info = SUPPORTED_SYMBOLS.get(symbol, {})
            stock_code = sym_info.get("breeze_stock_code", symbol)
            options_exchange = sym_info.get("options_exchange_code", "NFO")
            right_str = "call" if right.upper() in ("CE", "CALL") else "put"
            expiry_iso = _breeze_expiry_format(expiry)

            resp = breeze.get_quotes(
                stock_code=stock_code,
                exchange_code=options_exchange,
                expiry_date=expiry_iso,
                product_type="options",
                right=right_str,
                strike_price=str(strike),
            )
            if resp and resp.get("Status") == 200 and resp.get("Success"):
                data = resp["Success"]
                if isinstance(data, list):
                    data = data[0] if data else {}
                ltp = float(data.get("ltp", data.get("last_price", data.get("last", 0))))
                if ltp > 0:
                    return ltp
        except Exception as exc:
            msg = str(exc)
            if "503" in msg or "Expecting value" in msg or _is_breeze_rate_limit_error(msg):
                waits = _BREEZE_RATE_LIMIT_BACKOFF_SECS if _is_breeze_rate_limit_error(msg) else (1,)
                for wait_secs in waits:
                    if _is_breeze_rate_limit_error(msg):
                        logger.warning(
                            "Breeze rate limit for quote %s options %s %s; retrying in %ss",
                            symbol, right, strike, wait_secs,
                        )
                    time.sleep(wait_secs)
                    try:
                        resp = breeze.get_quotes(
                            stock_code=stock_code, exchange_code=options_exchange,
                            expiry_date=expiry_iso, product_type="options",
                            right=right_str, strike_price=str(strike),
                        )
                        if resp and resp.get("Status") == 200 and resp.get("Success"):
                            data = resp["Success"]
                            if isinstance(data, list):
                                data = data[0] if data else {}
                            ltp = float(data.get("ltp", data.get("last_price", data.get("last", 0))))
                            if ltp > 0:
                                return ltp
                        if not _is_breeze_rate_limit_error(resp.get("Error") if resp else None):
                            break
                    except Exception as retry_exc:
                        if not _is_breeze_rate_limit_error(retry_exc):
                            break
            logger.debug("Breeze get_quotes failed for %s %s %s: %s",
                         symbol, right, strike, exc)

    # Fallback: full parquet fetch (historical dates that aren't cached)
    try:
        fetch_options_historical(symbol, date, strike, expiry, right)
        df = load_options_dataframe(symbol, date, strike, expiry, right)
        if df is not None and not df.empty:
            target = pd.Timestamp(ref_ts, unit="s", tz="UTC")
            rows = df[df.index >= target]
            if not rows.empty:
                return float(rows.iloc[0]["close"])
    except Exception as exc:
        logger.debug("_get_option_price_at: fallback fetch failed for %s %s %s: %s",
                     symbol, right, strike, exc)

    return None


def fetch_options_historical(symbol: str, date: str, strike: int | float, expiry: str, right: str) -> Path:
    from app.services.historical_data_service import history_mode, load_history
    if history_mode() == "live":
        return load_history(symbol, date, strike, expiry, right).path
    from app.services.historical_data_service import refresh_requested
    if refresh_requested():
        return _fetch_breeze_options_historical(symbol, date, strike, expiry, right, force_refresh=True)
    return _fetch_breeze_options_historical(symbol, date, strike, expiry, right)


def load_options_dataframe(symbol: str, date: str, strike: int | float, expiry: str, right: str) -> pd.DataFrame:
    from app.services.historical_data_service import history_mode, load_history
    if history_mode() == "live":
        return load_history(symbol, date, strike, expiry, right).frame
    return _load_breeze_options_dataframe(symbol, date, strike, expiry, right)
