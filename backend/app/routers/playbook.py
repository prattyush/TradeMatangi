"""
Playbook API — the researched strategies a trader practises (Phase 28, S43).

Prefix: /api/playbook

Owner only (the notes are the trader's own words and the trades are read from their own sessions). Nothing here touches a session,
a trade, an order, a label or the Deep Dive.

Every path is exact (no path parameters) and every write is a POST or a DELETE with the strategy in the body or the query, so the
desktop native command, which supports only GET, POST and DELETE on a fixed list of paths, can carry all of it.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import get_request_user_id
from app.services import playbook_service as svc

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/playbook", tags=["playbook"])


class StrategyIn(BaseModel):
    category: str = Field(min_length=1, max_length=80)
    strategy: str = Field(min_length=1, max_length=80)


class NotesIn(StrategyIn):
    notes_enter: Optional[str] = Field(default=None, max_length=svc.NOTE_MAX_CHARS)
    notes_thesis_failed: Optional[str] = Field(default=None, max_length=svc.NOTE_MAX_CHARS)
    notes_add: Optional[str] = Field(default=None, max_length=svc.NOTE_MAX_CHARS)
    notes_trim: Optional[str] = Field(default=None, max_length=svc.NOTE_MAX_CHARS)


async def _run(fn, *args):
    try:
        return await asyncio.to_thread(fn, *args)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _filters(created_from, created_to, session_types, include_practice, side) -> dict:
    return {"created_from": created_from, "created_to": created_to, "include_practice": include_practice, "side": side or None,
            "session_types": [t for t in (session_types or "").split(",") if t] or None}


@router.get("")
async def get_overview(created_from: Optional[str] = None, created_to: Optional[str] = None, session_types: Optional[str] = None,
                       include_practice: bool = True, user_id: str = Depends(get_request_user_id)):
    """The Quiver: every strategy in the Playbook with its readiness and headline numbers, and the ones that could be added."""
    return await _run(svc.overview, user_id, _filters(created_from, created_to, session_types, include_practice, None))


@router.get("/strategy")
async def get_strategy(category: str = Query(...), strategy: str = Query(...), created_from: Optional[str] = None,
                       created_to: Optional[str] = None, session_types: Optional[str] = None, include_practice: bool = True,
                       side: Optional[str] = None, user_id: str = Depends(get_request_user_id)):
    """One strategy: notes, Deep Dive stats and examples, its trades with R, their stats by run date, and the R:R summary."""
    return await _run(svc.strategy_detail, user_id, category, strategy,
                      _filters(created_from, created_to, session_types, include_practice, side))


@router.post("")
async def add_strategy(body: StrategyIn, user_id: str = Depends(get_request_user_id)):
    return await _run(svc.add_entry, user_id, body.category, body.strategy)


@router.post("/notes")
async def save_notes(body: NotesIn, user_id: str = Depends(get_request_user_id)):
    notes = {k: v for k, v in body.model_dump().items() if k in svc.NOTE_FIELDS and v is not None}
    return await _run(svc.save_notes, user_id, body.category, body.strategy, notes)


@router.delete("")
async def remove_strategy(category: str = Query(...), strategy: str = Query(...), user_id: str = Depends(get_request_user_id)):
    return await _run(svc.retire_entry, user_id, category, strategy)
