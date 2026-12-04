"""
Admin-only endpoints for broker token management, real-trading whitelist,
and live streaming source selection.
All routes return 403 when the requesting user does not have is_admin=True.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

logger = logging.getLogger(__name__)

from app.dependencies import get_request_user_id
from app.services import token_service
from app.services.user_service import get_user_info
from app.models.schemas import WhitelistAddRequest, WhitelistEntry

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _require_admin(user_id: str = Depends(get_request_user_id)) -> str:
    info = get_user_info(user_id)
    if not info or not info.get("is_admin"):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user_id


from app.services.futures_risk import RiskSettings


@router.get("/scripts")
async def get_scripts_catalogue(user_id: str = Depends(_require_admin)):
    """The scripts catalogue (read only; the page never runs a script)."""
    from app.services.scripts_catalogue import load_catalogue
    return load_catalogue()


@router.get("/futures-risk")
async def get_futures_risk(user_id: str = Depends(_require_admin)):
    import asyncio
    from app.services.futures_risk import settings
    return (await asyncio.to_thread(settings)).model_dump(mode="json")


@router.put("/futures-risk")
async def put_futures_risk(req: RiskSettings, user_id: str = Depends(_require_admin)):
    import asyncio
    from app.services.futures_risk import save
    try:
        return (await asyncio.to_thread(save, req)).model_dump(mode="json")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class TokensResponse(BaseModel):
    icici_session: str | None = None
    kite_access: str | None = None
    fyers_access: str | None = None
    fyers_refresh: str | None = None


class SetTokensRequest(BaseModel):
    icici_session: str | None = None
    kite_access: str | None = None
    fyers_access: str | None = None
    fyers_refresh: str | None = None


@router.get("/tokens", response_model=TokensResponse)
async def get_tokens(user_id: str = Depends(_require_admin)):
    """Return masked broker tokens (last 4 chars shown, rest redacted)."""
    masked = token_service.get_tokens_masked()
    return TokensResponse(
        icici_session=masked.get("icici_session"),
        kite_access=masked.get("kite_access"),
        fyers_access=masked.get("fyers_access"),
        fyers_refresh=masked.get("fyers_refresh"),
    )


@router.put("/tokens", response_model=TokensResponse)
async def set_tokens(req: SetTokensRequest, user_id: str = Depends(_require_admin)):
    """Set one or both broker tokens. Only provided (non-null) fields are updated."""
    if req.icici_session is not None:
        token_service.set_token("icici_session", req.icici_session)
    if req.kite_access is not None:
        token_service.set_token("kite_access", req.kite_access)
    if req.fyers_access is not None:
        token_service.set_token("fyers_access", req.fyers_access)
    if req.fyers_refresh is not None:
        token_service.set_token("fyers_refresh", req.fyers_refresh)
    masked = token_service.get_tokens_masked()
    return TokensResponse(
        icici_session=masked.get("icici_session"),
        kite_access=masked.get("kite_access"),
        fyers_access=masked.get("fyers_access"),
        fyers_refresh=masked.get("fyers_refresh"),
    )


# ── Holidays added by the operator ────────────────────────────────────────────

class HolidayRequest(BaseModel):
    date: str
    note: str = ""


def _holiday_list() -> dict:
    """`added` and `built_in` keep their original shape; `all` is the merged, dated list the admin screens show
    (`source` is `nse` for the built-in list, which is code and cannot be edited, or `added` for the operator's own)."""
    from app.utils import NSE_HOLIDAYS, extra_holidays
    extra = extra_holidays()
    merged = [{"date": d.isoformat(), "note": "", "source": "nse"} for d in NSE_HOLIDAYS if d not in extra]
    merged += [{"date": d.isoformat(), "note": note, "source": "added"} for d, note in extra.items()]
    return {
        "added": [{"date": d.isoformat(), "note": note} for d, note in sorted(extra.items())],
        "built_in": sorted(d.isoformat() for d in NSE_HOLIDAYS),
        "all": sorted(merged, key=lambda row: row["date"]),
    }


def _parse_holiday(value: str):
    import datetime
    try:
        return datetime.date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD") from exc


@router.get("/holidays")
async def get_holidays(user_id: str = Depends(_require_admin)):
    """Operator-added market holidays plus the built-in NSE list."""
    return _holiday_list()


@router.post("/holidays")
async def add_holiday(req: HolidayRequest, user_id: str = Depends(_require_admin)):
    """Mark a date as a market holiday (effective immediately, no restart). Adding a date that is already added changes its note."""
    import asyncio
    from app.utils import NSE_HOLIDAYS, add_extra_holiday
    day = _parse_holiday(req.date)
    if day.weekday() >= 5:
        raise HTTPException(status_code=422, detail="That date is a weekend: the market is closed anyway")
    if day in NSE_HOLIDAYS:
        raise HTTPException(status_code=409, detail="That date is already a holiday in the built-in NSE list")
    await asyncio.to_thread(add_extra_holiday, day, req.note)
    logger.info("Admin %s marked %s as a market holiday", user_id, day)
    return _holiday_list()


@router.delete("/holidays/{date}")
async def remove_holiday(date: str, user_id: str = Depends(_require_admin)):
    """Remove a date that was added with POST. Built-in holidays are not affected."""
    import asyncio
    from app.utils import remove_extra_holiday
    day = _parse_holiday(date)
    await asyncio.to_thread(remove_extra_holiday, day)
    logger.info("Admin %s removed the added holiday %s", user_id, day)
    return _holiday_list()


# ── Real Trading Whitelist ─────────────────────────────────────────────────────

@router.get("/real-trading/whitelist", response_model=list[WhitelistEntry])
async def get_real_trading_whitelist(user_id: str = Depends(_require_admin)):
    """Return all emails whitelisted for real trading."""
    from app.services import real_trading_service
    items = real_trading_service.get_whitelist()
    return [WhitelistEntry(**item) for item in items]


@router.post("/real-trading/whitelist", response_model=WhitelistEntry, status_code=201)
async def add_real_trading_whitelist(
    req: WhitelistAddRequest,
    user_id: str = Depends(_require_admin),
):
    """Add an email to the real trading whitelist."""
    from app.services import real_trading_service
    email = req.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=400, detail="Invalid email address")
    item = real_trading_service.add_to_whitelist(email)
    return WhitelistEntry(**item)


@router.delete("/real-trading/whitelist/{email}", status_code=204)
async def remove_real_trading_whitelist(
    email: str,
    user_id: str = Depends(_require_admin),
):
    """Remove an email from the real trading whitelist."""
    from app.services import real_trading_service
    real_trading_service.remove_from_whitelist(email)
    return None


# ── Live streaming source ──────────────────────────────────────────────────────

class StreamSourceRequest(BaseModel):
    source: str  # "kite" | "kotak" | "breeze"


class StreamSourceResponse(BaseModel):
    source: str


@router.get("/stream-source", response_model=StreamSourceResponse)
async def get_stream_source(user_id: str = Depends(_require_admin)):
    """Return the current live streaming source for paper/real sessions."""
    from app.services import token_service
    src = token_service.get_token("live_stream_source") or "kite"
    logger.info("Admin %s: GET stream-source → %s", user_id, src)
    return StreamSourceResponse(source=src)


@router.put("/stream-source", response_model=StreamSourceResponse)
async def set_stream_source(req: StreamSourceRequest, user_id: str = Depends(_require_admin)):
    """
    Set the live streaming source for all future paper/real sessions.
    Allowed values: "fyers", "kite", "kotak", "breeze".
    The new value takes effect immediately for newly started sessions;
    active sessions are unaffected.
    """
    if req.source not in ("kite", "kotak", "breeze", "fyers"):
        raise HTTPException(status_code=400, detail="source must be 'fyers', 'kite', 'kotak', or 'breeze'")
    from app.services import token_service
    token_service.set_token("live_stream_source", req.source)
    logger.info("Admin %s: SET stream-source → %s", user_id, req.source)
    return StreamSourceResponse(source=req.source)


class HistoricalSourceRequest(BaseModel):
    source: str = "breeze"
    allow_fallback: bool = False


@router.get("/historical-source", response_model=HistoricalSourceRequest)
async def get_historical_source(user_id: str = Depends(_require_admin)):
    from app.services.historical_data_service import get_policy
    policy = get_policy()
    return HistoricalSourceRequest(source=policy.source, allow_fallback=policy.allow_fallback)


@router.put("/historical-source", response_model=HistoricalSourceRequest)
async def set_historical_source(req: HistoricalSourceRequest, user_id: str = Depends(_require_admin)):
    from app.services.historical_data_service import HistoricalPolicy, set_policy
    if req.source not in ("breeze", "kite", "kotak"):
        raise HTTPException(status_code=400, detail="source must be 'breeze', 'kite', or 'kotak'")
    try:
        set_policy(HistoricalPolicy(req.source, req.allow_fallback))
    except Exception:
        logger.exception("Could not save live historical policy")
        raise HTTPException(status_code=503, detail="Could not save historical settings")
    return req


from app.services.real_broker_policy import Policy as RealBrokerPolicy


@router.get('/real-broker-restrictions', response_model=RealBrokerPolicy)
async def get_real_broker_restrictions(user_id: str = Depends(_require_admin)):
    import asyncio
    from app.services.real_broker_policy import refresh
    return await asyncio.to_thread(refresh)


@router.put('/real-broker-restrictions', response_model=RealBrokerPolicy)
async def set_real_broker_restrictions(req: RealBrokerPolicy, user_id: str = Depends(_require_admin)):
    import asyncio
    from app.services.real_broker_policy import save
    from app.services import real_broker_policy, real_sessions
    previously_enabled = real_broker_policy.enabled()
    result = await asyncio.to_thread(save,req)
    if req.enabled and not previously_enabled:
        await real_sessions.shutdown()
        real_sessions.startup()
    logger.info('real_broker_restrictions_changed enabled=%s admin_user_id=%s',req.enabled,user_id)
    return result
