"""
Trade Review API — themes on day cards and on trades (Phase 28, Sprint 29).

Prefix: /api/review

Owner only, for reads as well as writes (the themes are the trader's own judgement, like Notes). Nothing here touches a session, a
trade, an order or a label. Every path is exact (no path parameters) and uses GET or POST only, so the desktop native command, which
carries a fixed list of paths, can carry all of it.
"""
from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import get_request_user_id
from app.services import review_theme_service as svc
from app.services import review_view_service as view

router = APIRouter(prefix="/api/review", tags=["review"])

Mode = Literal["sim", "stepwise", "paper", "real"]


class ThemeIn(BaseModel):
    name: str = Field(max_length=svc.NAME_MAX * 2)


class ThemeRef(BaseModel):
    theme_id: str = Field(max_length=80)


class ThemeRename(ThemeRef):
    name: str = Field(max_length=svc.NAME_MAX * 2)


class CardRef(BaseModel):
    date: str
    mode: Mode
    symbol: str = Field(max_length=40)


class DayChange(CardRef):
    add: list[str] = Field(default_factory=list, max_length=svc.MAX_THEMES_PER_CALL)
    remove: list[str] = Field(default_factory=list, max_length=svc.MAX_THEMES_PER_CALL)


class TradeRef(BaseModel):
    session_id: str = Field(max_length=80)
    round_trip_index: int = Field(ge=0, le=100000)


class TradesChange(DayChange):
    trades: list[TradeRef] = Field(max_length=svc.MAX_TRADES_PER_CALL)


async def _run(fn, *args, **kwargs):
    try:
        return await asyncio.to_thread(fn, *args, **kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/themes")
async def get_themes(include_archived: bool = Query(True), user_id: str = Depends(get_request_user_id)):
    """The four system themes and the user's own, each with how many days and trades carry it."""
    return {"themes": await _run(svc.list_themes, user_id, include_archived)}


@router.post("/themes")
async def create_theme(body: ThemeIn, user_id: str = Depends(get_request_user_id)):
    return await _run(svc.create_theme, user_id, body.name)


@router.post("/themes/rename")
async def rename_theme(body: ThemeRename, user_id: str = Depends(get_request_user_id)):
    return await _run(svc.rename_theme, user_id, body.theme_id, body.name)


@router.post("/themes/archive")
async def archive_theme(body: ThemeRef, user_id: str = Depends(get_request_user_id)):
    return await _run(svc.archive_theme, user_id, body.theme_id)


@router.post("/themes/restore")
async def restore_theme(body: ThemeRef, user_id: str = Depends(get_request_user_id)):
    return await _run(svc.restore_theme, user_id, body.theme_id)


@router.post("/day")
async def change_day(body: DayChange, user_id: str = Depends(get_request_user_id)):
    """Add and remove themes on a day card. Removing a system theme leaves it suppressed, so a recalculation does not bring it back."""
    await _run(svc.change_day, user_id, body.date, body.mode, body.symbol, body.add, body.remove)
    return await _run(svc.card_themes, user_id, body.date, body.mode, body.symbol)


@router.post("/trades")
async def change_trades(body: TradesChange, user_id: str = Depends(get_request_user_id)):
    """Add the themes in ``add`` to, and remove those in ``remove`` from, the trades of one day card."""
    await _run(svc.change_trades, user_id, body.date, body.mode, body.symbol,
               [{"session_id": t.session_id, "round_trip_index": t.round_trip_index} for t in body.trades], body.add, body.remove)
    return await _run(svc.card_themes, user_id, body.date, body.mode, body.symbol)


@router.get("/card")
async def get_card(date: str = Query(...), mode: Mode = Query(...), symbol: str = Query(..., max_length=40), user_id: str = Depends(get_request_user_id)):
    """The themes of one day card and of its trades."""
    return await _run(svc.card_themes, user_id, date, mode, symbol)


@router.get("/cards")
async def get_cards(start_date: str | None = Query(None), end_date: str | None = Query(None), mode: Mode | None = Query(None),
                    symbol: str | None = Query(None, max_length=40), user_id: str = Depends(get_request_user_id)):
    """Every day card with a theme in a date range, newest first (for the chips on the Analysis and Review cards)."""
    return {"cards": await _run(svc.cards_in_range, user_id, start_date, end_date, mode, symbol)}


@router.get("/items")
async def get_items(themes: str = Query(..., description="comma separated theme ids"), match: Literal["any", "all"] = Query("any"),
                    start_date: str | None = Query(None), end_date: str | None = Query(None), mode: Mode | None = Query(None),
                    symbol: str | None = Query(None, max_length=40), user_id: str = Depends(get_request_user_id)):
    """The day cards and trades that carry the chosen themes (``match`` any or all), newest first."""
    ids = [t for t in themes.split(",") if t.strip()]
    return await _run(svc.search, user_id, [t.strip() for t in ids], match, start_date, end_date, mode, symbol)


@router.get("/days")
async def get_days(themes: str = Query(..., description="comma separated theme ids"), match: Literal["any", "all"] = Query("any"),
                   start_date: str | None = Query(None), end_date: str | None = Query(None), mode: Mode | None = Query(None),
                   symbol: str | None = Query(None, max_length=40), user_id: str = Depends(get_request_user_id)):
    """The Summary cards of the day cards that carry the chosen themes, each with the themes and trades that matched (the Review screen)."""
    ids = [t.strip() for t in themes.split(",") if t.strip()]
    return await _run(view.review_days, user_id, ids, match, start_date, end_date, mode, symbol)
