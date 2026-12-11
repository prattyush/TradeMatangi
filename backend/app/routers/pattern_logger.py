"""
Pattern Logger API — REST endpoints for Trade Pattern Library (Phase XII).

Prefix: /api/pattern
"""
from __future__ import annotations

import logging
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.dependencies import get_request_user_id
from app.services.minute_ohlc import load_candle_records
from app.services import pattern_logger_service as svc

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/pattern", tags=["pattern_logger"])


# ── Request / Response models ─────────────────────────────────────────────────

class AnnotationItem(BaseModel):
    id: str
    time: int
    price: float
    type: str                      # "entry" | "exit"
    instrument: str                # "underlying" | "CE" | "PE"
    strategy_name: str
    category: str = ""
    text: str


class TopPatternItem(BaseModel):
    strategy_name: str
    category: str


class TopPatternsPayload(BaseModel):
    top_1: Optional[TopPatternItem] = None
    top_2: Optional[TopPatternItem] = None
    bottom_1: Optional[TopPatternItem] = None


class CreateChartRequest(BaseModel):
    symbol: str
    date: str
    instrument_type: str           # "equity" | "options"
    annotations: list[AnnotationItem] = []
    notes: str = ""
    right: Optional[str] = None    # "CE" | "PE" (options only)
    strike: Optional[int] = None   # options reference strike (the CE strike)
    strike_pe: Optional[int] = None  # options: the PE strike when it differs (Max Price); absent = same as strike
    top_patterns: Optional[TopPatternsPayload] = None
    risk_reward_ratios: Optional[dict] = None  # {"category::strategy": "1.5", ...}
    interval_minutes: int = 3      # candle interval used when creating this chart


class UpdateChartRequest(BaseModel):
    annotations: list[AnnotationItem]
    notes: str = ""
    top_patterns: Optional[TopPatternsPayload] = None
    risk_reward_ratios: Optional[dict] = None  # {"category::strategy": "1.5", ...}
    interval_minutes: Optional[int] = None     # update candle interval if provided
    strike: Optional[int] = None               # options: the CE strike shown when saving, if provided
    strike_pe: Optional[int] = None            # options: the PE strike shown when saving, if provided


class BulkDeleteRequest(BaseModel):
    chart_ids: list[str]


class NameRequest(BaseModel):
    name: str


# ── Strategy / Category names ──────────────────────────────────────────────────

@router.get("/strategies")
async def list_strategies(user_id: str = Depends(get_request_user_id)):
    """Return all strategy names available to the user (own and shared)."""
    try:
        names = svc.list_strategy_names(user_id)
        return {"strategies": names}
    except Exception as exc:
        logger.error("list_strategies error: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to list strategies")


@router.post("/strategies")
async def add_strategy(req: NameRequest, user_id: str = Depends(get_request_user_id)):
    """Register a strategy name; returns the updated list."""
    return {"strategies": _add_name(user_id, "strategy", req.name, svc.list_strategy_names)}


@router.get("/categories")
async def list_categories(user_id: str = Depends(get_request_user_id)):
    """Return all category names available to the user (own and shared)."""
    try:
        names = svc.list_category_names(user_id)
        return {"categories": names}
    except Exception as exc:
        logger.error("list_categories error: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to list categories")


@router.post("/categories")
async def add_category(req: NameRequest, user_id: str = Depends(get_request_user_id)):
    """Register a category name; returns the updated list."""
    return {"categories": _add_name(user_id, "category", req.name, svc.list_category_names)}


def _add_name(user_id: str, kind: str, name: str, list_names) -> list[str]:
    try:
        svc.add_name(user_id, kind, name)
        return list_names(user_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error("add %s error: %s", kind, exc)
        raise HTTPException(status_code=500, detail=f"Failed to add {kind}")


# ── Chart CRUD ────────────────────────────────────────────────────────────────

@router.get("/charts")
async def list_charts(
    strategy: Optional[str] = Query(None, description="Filter by strategy name"),
    category: Optional[str] = Query(None, description="Filter by category name"),
    top_only: bool = Query(False, description="Only show charts with top patterns"),
    user_id: str = Depends(get_request_user_id),
):
    """Return chart metadata list (no annotation payload). Optionally filtered by strategy, category, and/or top patterns."""
    try:
        charts = svc.list_charts_for_user(user_id, strategy=strategy, category=category, top_only=top_only)
        return {"charts": charts}
    except Exception as exc:
        logger.error("list_charts error: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to list charts")



@router.get("/chart/by-date")
async def get_chart_by_date(
    symbol: str = Query(...),
    date: str = Query(...),
    instrument_type: str = Query(...),
    right: Optional[str] = Query(None),
    user_id: str = Depends(get_request_user_id),
):
    """Find an existing chart record for a specific (symbol, date, instrument, right)."""
    try:
        chart = svc.find_chart_by_date(user_id, symbol, date, instrument_type, right)
        if not chart:
            raise HTTPException(status_code=404, detail="No saved chart for this date/symbol")
        return chart
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("get_chart_by_date error: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to fetch chart")


@router.get("/chart/{chart_id}")
async def get_chart(chart_id: str, user_id: str = Depends(get_request_user_id)):
    """Return full chart record including all annotations."""
    try:
        chart = svc.get_chart_for_user(user_id, chart_id)
        if not chart:
            raise HTTPException(status_code=404, detail="Chart not found")
        return chart
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("get_chart error for %s: %s", chart_id, exc)
        raise HTTPException(status_code=500, detail="Failed to fetch chart")


@router.post("/chart")
async def create_chart(req: CreateChartRequest, user_id: str = Depends(get_request_user_id)):
    """Save a new annotated chart."""
    try:
        top_patterns = req.top_patterns.model_dump(exclude_none=True) if req.top_patterns else None
        annotations = [a.model_dump() for a in req.annotations]
        svc.register_annotation_names(user_id, annotations)
        chart = svc.create_chart(
            user_id=user_id,
            symbol=req.symbol,
            date=req.date,
            instrument_type=req.instrument_type,
            annotations=annotations,
            notes=req.notes,
            right=req.right,
            strike=req.strike,
            strike_pe=req.strike_pe,
            top_patterns=top_patterns,
            risk_reward_ratios=req.risk_reward_ratios,
            interval_minutes=req.interval_minutes,
        )
        return chart
    except Exception as exc:
        logger.error("create_chart error: %s", exc)
        raise HTTPException(status_code=500, detail="Failed to save chart")


@router.put("/chart/{chart_id}")
async def update_chart(chart_id: str, req: UpdateChartRequest, user_id: str = Depends(get_request_user_id)):
    """Update annotations and notes for an existing chart."""
    existing = svc.get_chart_for_user(user_id, chart_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Chart not found")
    if not existing.get("can_delete"):
        raise HTTPException(status_code=403, detail="Not your chart")
    try:
        top_patterns = req.top_patterns.model_dump(exclude_none=True) if req.top_patterns else None
        annotations = [a.model_dump() for a in req.annotations]
        svc.register_annotation_names(user_id, annotations)
        updated = svc.update_chart(
            chart_id,
            annotations,
            req.notes,
            top_patterns=top_patterns,
            risk_reward_ratios=req.risk_reward_ratios,
            interval_minutes=req.interval_minutes,
            strike=req.strike,
            strike_pe=req.strike_pe,
        )
        if not updated:
            raise HTTPException(status_code=500, detail="Update failed")
        return updated
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("update_chart error for %s: %s", chart_id, exc)
        raise HTTPException(status_code=500, detail="Failed to update chart")


@router.delete("/chart/{chart_id}")
async def delete_chart(chart_id: str, user_id: str = Depends(get_request_user_id)):
    """Delete a chart record."""
    existing = svc.get_chart_for_user(user_id, chart_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Chart not found")
    if not existing.get("can_delete"):
        raise HTTPException(status_code=403, detail="Not your chart")
    try:
        svc.delete_chart(chart_id)
        return {"status": "deleted", "chart_id": chart_id}
    except Exception as exc:
        logger.error("delete_chart error for %s: %s", chart_id, exc)
        raise HTTPException(status_code=500, detail="Failed to delete chart")


@router.post("/charts/bulk-delete")
async def bulk_delete_charts(req: BulkDeleteRequest, user_id: str = Depends(get_request_user_id)):
    """Delete multiple chart records owned by the user."""
    deleted = []
    failed = []
    for chart_id in req.chart_ids:
        existing = svc.get_chart_for_user(user_id, chart_id)
        if not existing:
            failed.append({"chart_id": chart_id, "reason": "not found"})
            continue
        if not existing.get("can_delete"):
            failed.append({"chart_id": chart_id, "reason": "not owned"})
            continue
        try:
            svc.delete_chart(chart_id)
            deleted.append(chart_id)
        except Exception as exc:
            logger.error("bulk_delete error for %s: %s", chart_id, exc)
            failed.append({"chart_id": chart_id, "reason": "delete failed"})
    return {"deleted": deleted, "failed": failed}


# ── OHLC data (full day) ──────────────────────────────────────────────────────

@router.get("/ohlc/equity")
async def ohlc_equity(
    symbol: str = Query(...),
    date: str = Query(...),
    interval_minutes: int = Query(3, ge=1, le=60),
    days_back: int = Query(default=2, ge=1, le=5),
    _user_id: str = Depends(get_request_user_id),
):
    """Return OHLC candles for an equity symbol including up to days_back prior trading days.

    Candles of one minute or more are drawn from minute data (``minute_ohlc``), not Breeze second-level downloads.
    """
    try:
        records = await load_candle_records(symbol, date, interval_minutes, days_back)
        return {"symbol": symbol, "date": date, "interval_minutes": interval_minutes, "candles": records}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("ohlc_equity error %s %s: %s", symbol, date, exc)
        raise HTTPException(status_code=500, detail="Failed to load equity OHLC")


@router.get("/ohlc/options")
async def ohlc_options(
    symbol: str = Query(...),
    date: str = Query(...),
    strike: int | float = Query(...),
    expiry: str = Query(...),
    right: str = Query(...),
    interval_minutes: int = Query(3, ge=1, le=60),
    days_back: int = Query(default=2, ge=1, le=5),
    _user_id: str = Depends(get_request_user_id),
):
    """Return OHLC candles for an options contract including up to days_back prior trading days (minute data)."""
    if right.upper() not in ("CE", "PE"):
        raise HTTPException(status_code=400, detail="right must be CE or PE")
    try:
        records = await load_candle_records(
            symbol, date, interval_minutes, days_back, strike=strike, expiry=expiry, right=right.upper(),
            not_found=f"No options data for {symbol} {right} {strike} on {date}",
        )
        return {
            "symbol": symbol, "date": date, "strike": strike,
            "expiry": expiry, "right": right.upper(),
            "interval_minutes": interval_minutes, "candles": records,
        }
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("ohlc_options error %s %s %s %s: %s", symbol, date, strike, right, exc)
        raise HTTPException(status_code=500, detail="Failed to load options OHLC")


# ── Traded patterns (Phase 26, S10): the user's labelled trades as pattern material ──────────────

class SaveTradedRequest(BaseModel):
    session_id: str
    round_trip_index: int
    category: str
    strategy: str


async def _traded(fn, *args, **kwargs):
    import asyncio
    try:
        return await asyncio.to_thread(fn, *args, **kwargs)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]) if exc.args else str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc.args[0]) if exc.args else str(exc)) from exc
    except Exception as exc:
        logger.exception("traded patterns request failed")
        raise HTTPException(status_code=500, detail="Traded patterns request failed") from exc


@router.get("/traded/summary")
async def traded_summary(start_date: Optional[str] = Query(None), end_date: Optional[str] = Query(None),
                         session_types: Optional[str] = Query(None, description="Comma list of real, paper, stepwise, sim (Replay); none = all"),
                         user_id: str = Depends(get_request_user_id)):
    """Every strategy the user has labelled a trade with (expected or actual): counts and the last day. Reads labels only."""
    from app.services import traded_patterns_service
    return {"strategies": await _traded(traded_patterns_service.summary, user_id, start_date, end_date, session_types)}


@router.get("/traded")
async def traded_trades(category: str = Query(...), strategy: str = Query(...), start_date: Optional[str] = Query(None),
                        end_date: Optional[str] = Query(None), limit: int = Query(50, ge=1, le=200),
                        session_types: Optional[str] = Query(None, description="Comma list of real, paper, stepwise, sim (Replay); none = all"),
                        user_id: str = Depends(get_request_user_id)):
    """The user's trades labelled with one strategy, newest first, each with its entry and exit."""
    from app.services import traded_patterns_service
    return await _traded(traded_patterns_service.list_traded, user_id, category, strategy, start_date, end_date, limit, session_types)


@router.post("/traded/save")
async def traded_save(req: SaveTradedRequest, user_id: str = Depends(get_request_user_id)):
    """Copy one labelled trade's entry and exit into the pattern chart of its day (then edit it in Annotate)."""
    from app.services import traded_patterns_service
    return await _traded(traded_patterns_service.save_traded, user_id, req.session_id, req.round_trip_index, req.category, req.strategy)
