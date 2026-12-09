"""Desktop trading facade for the chart cockpit.

This router keeps the desktop app on a versioned API while reusing the
existing simulation, order, strategy, wallet, and trade services as the source
of truth for Stepwise and desktop Replay trading.
"""
from __future__ import annotations
from app.services.practice_wallets import ledger_kind_of as _ledger_kind_of
from app.services import performance_diagnostics as diagnostics
from app.routers.execution_brokers import AllocationRequest as RealAllocationRequest
from app.services.real_recovery import CloseRequest
from app.models.schemas import ContractModel
from app.services.instrument_identity import strike_number
from app.models.schemas import SplitOrderRequest

import asyncio
import json
import logging
import math
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from typing import Literal
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.routers.orders import MissingStoplossRequest
from app.dependencies import get_desktop_user_id
from app.config import EQUITY_MIS_MARGIN_RATE, LOT_SIZES
from app.models.schemas import (
    GuardRailSettingsResponse,
    GuardRailSettingsUpdateRequest,
    SessionGuardrailToggleRequest,
    BlockRectRequest,
    ChartAveragingRequest,
    BarLockRequest,
    CancelAllStrategiesRequest,
    ConvertOrderRequest,
    Order,
    OrderType,
    PlaceOrderRequest,
    SimulationStartRequest,
    SimulationStartResponse,
    StartStrategyRequest,
    StrategyResponse,
    TradeSide,
    UpdateOrderRequest,
    UpdateStrategyPriceRequest,
    UpdateTargetProfitRequest,
    UpdateTargetProfitSizeRequest,
    WalletResetRequest,
    UserSettingsUpdateRequest,
)
from app.routers import simulation as simulation_router
from app.routers import behavior as behavior_api
from app.services import behavior_service as behavior_svc
from app.services import order_service, options_service, paper_wallet, simulation as sim_svc, strategy_service, trading as trading_service, wallet_service
from app.services.user_settings_service import get_settings, update_settings

async def require_real_bearer(request: Request, authorization: str | None = Header(default=None)):
    sid = request.path_params.get('session_id')
    session = sim_svc.get_session(sid) if sid else None
    real = session is not None and session.session_type == 'real'
    real = real or request.query_params.get('desktop_mode') == 'real'
    if request.method in ('POST', 'PUT'):
        try:
            body = await request.json()
        except Exception:
            body = {}
        if isinstance(body, dict):
            real = real or body.get('desktop_mode') == 'real' or body.get('mode') == 'real' or (isinstance(body.get('settings'), dict) and 'real_execution_broker' in body['settings'])
    if real:
        from app.dependencies import require_real_trading_access
        user = get_desktop_user_id(authorization=authorization, x_user_id=None)
        require_real_trading_access(user)


router = APIRouter(prefix="/api/desktop/v1/trading", tags=["desktop"], dependencies=[Depends(require_real_bearer)])
logger = logging.getLogger(__name__)
HEARTBEAT_INTERVAL = 15
_start_locks = WeakValueDictionary()
_saved_snapshot_cache: dict[str, tuple[tuple, "DesktopTradingSnapshot"]] = {}


class DesktopTradingSnapshot(ContractModel):
    broker_state_version: int | None = None
    broker_state_generation: str | None = None
    broker_orders: list[dict] | None = None
    broker_snapshot_revision: str | None = None
    version: int = 1
    created_for_request: bool | None = None
    event_cursor: int = 0
    desktop_mode: str = "stepwise"
    source: str = "desktop_stepwise"
    session: SimulationStartResponse
    current_time: int = 0
    current_bar_index: int = 0
    current_price: float
    current_price_ce: float
    current_price_pe: float
    contract_quotes: dict[str, dict] = {}
    trades: list[dict]
    open_orders: list[Order]
    strategies: list[StrategyResponse]
    positions: dict
    contracts: list[dict] = []
    positions_by_contract: dict[str, dict] = {}
    wallet_balance: float
    broker_funds_updated_at: int | None = None
    pnl: dict
    settings: dict
    option_lot_size: int = 1
    owned: bool = False
    wallet_locked: bool = False
    guardrails: dict = {}
    paper_status: str | None = None
    cleanup_pending: bool = False
    settlement_pending: bool = False
    engine_generation: int | None = None


class DesktopTradingCandidate(ContractModel):
    status: str
    active: DesktopTradingSnapshot | None = None
    checkpoint: dict | None = None
    existing_session_id: str | None = None
    stopped: DesktopTradingSnapshot | None = None


class DesktopOptionContract(ContractModel):
    symbol: str
    expiry: str
    strike: int | float
    right: str


class AttachContractRequest(DesktopOptionContract):
    pass


class ChartOrderIntent(ContractModel):
    """An entry selected from a specific option chart.

    Market orders deliberately carry no renderer-computed price.  The server
    resolves the chart contract's quote and records the resulting proxy limit.
    """
    symbol: str
    expiry: str | None = None
    strike: int | float | None = None
    right: str | None = None
    side: TradeSide
    intent: str = Field(pattern="^(market|limit|target)$")
    price: float | None = Field(default=None, gt=0)
    quantity: int | None = Field(default=None, ge=1)
    funds_ratio_pct: float | None = None
    risk_pct: float | None = None
    target_profit_pct: float | None = Field(default=None, gt=0, le=100, allow_inf_nan=False)
    sizing_target_price: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    entry_sl_price: float | None = Field(default=None, gt=0)
    group_id: str | None = None
    target_deviation_pct: float = 0.01
    live_stream_id: str | None = None
    live_tile_id: str | None = None


class LinkPaperLiveStreamRequest(ContractModel):
    live_stream_id: str


class DesktopStopRequest(ContractModel):
    engine_generation: int | None = None


class DesktopStartStrategyRequest(StartStrategyRequest):
    strike: int | float | None = None
    expiry: str | None = None


class FlattenRequest(ContractModel):
    right: str | None = None
    strike: int | float | None = None
    expiry: str | None = None
    emergency_offset_pct: float = Field(default=0.03, ge=0.001, le=0.25)


class BulkChartConvertRequest(ContractModel):
    new_order_type: OrderType
    right: str | None = None
    strike: int | float | None = None
    expiry: str | None = None
    price: float = Field(gt=0)
    merge: bool = False


class BulkChartUpdateSLRequest(ContractModel):
    trigger_price: float = Field(gt=0)
    right: str | None = None
    strike: int | float | None = None
    expiry: str | None = None
    merge: bool = False


class DesktopSettingsUpdateRequest(ContractModel):
    settings: UserSettingsUpdateRequest


class DesktopLabelMetadata(ContractModel):
    categories: list[str] = []
    strategies: list[str] = []
    entry_tags: list[str] = []
    exit_tags: list[str] = []
    # Phase 26: the Deep Dive percentages (`stats_all`) of every strategy with marked days, for the Expected Pattern popup.
    deep_dive: list[dict] = []


class DesktopTradeLabelRequest(ContractModel):
    round_trip_index: int = Field(ge=0)
    expected_category: str = ""
    expected_strategy: str = ""
    actual_category: str = ""
    actual_strategy: str = ""
    entry_tag: str = "AS_PER_PATTERN"
    exit_tag: str = "AS_PER_PATTERN"


class DesktopTradingStartRequest(SimulationStartRequest):
    desktop_mode: str = Field(default="stepwise", pattern="^(stepwise|replay|paper|real)$")
    resume_bar_index: int | None = Field(default=None, ge=0)


class PreparationPane(ContractModel):
    id: str = Field(min_length=1, max_length=100)
    kind: Literal["spot", "option"]
    symbol: str
    interval: str = Field(pattern="^(1|3|5|15|30|60)$")
    tradingDate: str
    expiry: str = ""
    strike: str = ""
    right: Literal["CE", "PE"] = "CE"
    selection_mode: Literal["manual", "max_price"] = "manual"
    max_price: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class PreparationRequest(ContractModel):
    mode: Literal["paper", "real", "replay", "stepwise", "browse"]
    date: str
    reference_time: str = "09:15:00"
    session_id: str | None = None
    panes: list[PreparationPane] = Field(min_length=1, max_length=5)


def preparation_user_id(authorization: str | None = Header(default=None)) -> str:
    return get_desktop_user_id(authorization=authorization, x_user_id=None)


def prepare_identity(request: Request, authorization: str | None = Header(default=None), x_user_id: str | None = Header(default=None)) -> str:
    """Bearer for everything; the website's X-User-Id header only gets through for Browse (checked in the handler)."""
    request.state.header_identity = not authorization
    return get_desktop_user_id(authorization=authorization, x_user_id=x_user_id)


@router.post("/prepare-session")
async def prepare_session(req: PreparationRequest, user_id: str = Depends(prepare_identity), http: Request = None):
    from app.services.desktop_preparation import prepare
    from app.services.history_workers import run_history
    # Browse only reads candles, so the website may ask with its legacy header; sessions of any kind need a Bearer token.
    if http is not None and getattr(http.state, "header_identity", False) and req.mode != "browse":
        raise HTTPException(status_code=401, detail="A Bearer token is required for this mode")
    if len({pane.id for pane in req.panes}) != len(req.panes):
        raise HTTPException(status_code=422, detail="Every pane must have a unique id")
    try:
        datetime.strptime(req.date, "%Y-%m-%d")
        datetime.strptime(req.reference_time, "%H:%M:%S")
        for pane in req.panes:
            if pane.kind == "option":
                if pane.selection_mode == "max_price" and pane.max_price is None:
                    raise ValueError("Max Price requires a positive premium cap")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if req.session_id:
        session = _readable_session(req.session_id, user_id) if req.mode == "paper" else _require_session(req.session_id, user_id)
        if _desktop_mode(session) != req.mode:
            raise HTTPException(status_code=409, detail="Session mode changed; reopen the picker")
        req.date = session.date
        req.reference_time = datetime.fromtimestamp(int(session.current_time), timezone.utc).strftime("%H:%M:%S") if session.current_time else session.start_time
    if req.mode in ("paper", "real"):
        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        req.date, req.reference_time = now.date().isoformat(), now.strftime("%H:%M:%S")
    try:
        from app.services.user_settings_service import wants_next_expiry
        next_expiry = await asyncio.to_thread(wants_next_expiry, user_id) if req.mode != "browse" else False
        return await run_history(prepare, req.mode, req.date, req.reference_time, [pane.model_dump() for pane in req.panes], next_expiry, bool(req.session_id))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _active_desktop_session_for_date(user_id: str, date: str, desktop_mode: str | None = None):
    """Return an active desktop Replay/Stepwise session for a date, if any."""
    for session in sim_svc._sessions.values():
        if session.user_id != user_id or session.date != date:
            continue
        if session.state == sim_svc.SimulationState.ENDED or getattr(session,"trading_style","intraday") == "swing":
            continue
        if _desktop_mode(session) in ("paper", "real", "replay", "stepwise") and (desktop_mode is None or _desktop_mode(session) == desktop_mode):
            return session
    return None


def _desktop_mode(session) -> str:
    return str(getattr(session, "desktop_mode", "") or ("stepwise" if session.session_type == "stepwise" else "replay" if getattr(session, "desktop_origin", None) == "desktop_replay" else session.session_type))


def _desktop_source(session) -> str:
    mode = _desktop_mode(session)
    if mode == "real":
        return "desktop_real"
    if mode == "paper":
        return "desktop_paper"
    return "desktop_replay" if mode == "replay" else "desktop_stepwise"


def _require_session(session_id: str, user_id: str):
    session = sim_svc.get_session(session_id)
    if session and getattr(session, "trading_style", "intraday") == "swing":
        raise HTTPException(409, "Use portfolio actions for a Swing book")
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


def _saved_desktop_paper(session_id: str, user_id: str) -> tuple[dict, dict]:
    from app.services.db import get_dynamodb_resource
    record = get_dynamodb_resource().Table("Sessions").get_item(
        Key={"session_id": session_id}, ConsistentRead=True).get("Item")
    if not record or record.get("user_id") != user_id or record.get("desktop_origin") != "desktop_paper":
        raise HTTPException(status_code=404, detail="Desktop Paper session not found")
    claim = paper_wallet.session_claim(user_id, record["date"], record["symbol"])
    if claim and claim.get("session_id") == session_id and not claim.get("desktop_owned"):
        claim = paper_wallet.ensure_desktop_claim(user_id, record["date"], record["symbol"], session_id)
    if not claim or claim.get("session_id") != session_id or not claim.get("desktop_owned"):
        raise HTTPException(status_code=404, detail="Desktop Paper session not found")
    return record, claim


def _reconcile_saved_paper(record: dict, claim: dict) -> dict:
    """Recover a dead engine and finish idempotent Stop cleanup."""
    import time
    session_id = record["session_id"]
    user_id, date, symbol = record["user_id"], record["date"], record["symbol"]
    if claim.get("session_status") == "running" and int(claim.get("engine_until") or 0) < int(time.time()):
        claim = paper_wallet.stop_desktop_session(user_id, date, symbol, session_id)
    if claim.get("session_status") != "stopped" or not claim.get("cleanup_pending"):
        return claim
    try:
        sim_svc.rebuild_session_from_db(record, user_id, read_only=True)
        order_service.cancel_all_pending_orders(session_id, date)
        strategy_service.cancel_persisted_for_session(session_id)
        paper_wallet.complete_desktop_cleanup(user_id, date, symbol, session_id)
    except Exception:
        # The engine is already fenced. Keep cleanup_pending so the next saved
        # snapshot or Stop can retry without turning a successful Stop into 500.
        logger.exception("desktop_paper_cleanup_failed session_id=%s", session_id)
        current = paper_wallet.session_claim(user_id, date, symbol)
        if current and current.get("session_id") == session_id and current.get("session_status") == "stopped":
            return current
        raise
    logger.info("desktop_paper_cleanup_complete session_id=%s", session_id)
    return paper_wallet.session_claim(user_id, date, symbol)


def _saved_paper_snapshot(record: dict, user_id: str) -> DesktopTradingSnapshot:
    """A stopped session's snapshot cannot change until something resumes,
    resets, or settles it -- all of which show up in these claim fields.
    Skip the EOD check, full session rebuild and cross-session historical-
    trades query entirely when nothing has moved since the last poll; the
    independent desktop_paper_eod.reconciliation_loop() background task
    already drives EOD settlement on its own schedule regardless of whether
    anyone polls this snapshot.
    """
    session_id = record["session_id"]
    claim = paper_wallet.session_claim(user_id, record["date"], record["symbol"])
    cache_key = (
        claim.get("session_status") if claim else None,
        claim.get("engine_generation") if claim else None,
        bool(claim and claim.get("cleanup_pending")),
        bool(claim and claim.get("settlement_pending")),
    )
    cached = _saved_snapshot_cache.get(session_id)
    if cached and cached[0] == cache_key:
        return cached[1]
    from app.services import desktop_paper_eod
    if desktop_paper_eod._due(record["date"]):
        desktop_paper_eod.reconcile_session(record)
        claim = paper_wallet.session_claim(user_id, record["date"], record["symbol"])
        cache_key = (
            claim.get("session_status") if claim else None,
            claim.get("engine_generation") if claim else None,
            bool(claim and claim.get("cleanup_pending")),
            bool(claim and claim.get("settlement_pending")),
        )
    session = sim_svc.rebuild_session_from_db(record, user_id, read_only=True,
        repair_fills=not claim or claim.get("session_status") != "running")
    session.state = sim_svc.SimulationState.ENDED
    snapshot = _snapshot(session, user_id)
    snapshot.paper_status = claim.get("session_status") if claim else "stopped"
    snapshot.cleanup_pending = bool(claim and claim.get("cleanup_pending"))
    snapshot.settlement_pending = bool(claim and claim.get("settlement_pending"))
    snapshot.engine_generation = int(claim.get("engine_generation") or 0) if claim else None
    _saved_snapshot_cache[session_id] = (cache_key, snapshot)
    return snapshot


def _readable_session(session_id: str, user_id: str):
    active = sim_svc.get_session(session_id)
    if active and active.user_id == user_id:
        return active
    record, claim = _saved_desktop_paper(session_id, user_id)
    claim = _reconcile_saved_paper(record, claim)
    return sim_svc.rebuild_session_from_db(record, user_id, read_only=True,
        repair_fills=claim.get("session_status") != "running")


def _parse_event_id(raw: str | None) -> int | None:
    if raw in (None, ""):
        return None
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return None


def _session_response(session) -> SimulationStartResponse:
    return simulation_router._session_response(session)


def _contract_key(symbol: str, expiry: str | None, strike: int | float | None, right: str | None) -> str:
    return f"{symbol}:{expiry or ''}:{strike or ''}:{(right or '').upper()}"


def _desktop_contracts(session) -> list[dict]:
    contracts = getattr(session, "desktop_contracts", None)
    if contracts is None:
        contracts = []
        setattr(session, "desktop_contracts", contracts)
    return contracts


def _normalise_contract(req: DesktopOptionContract) -> dict:
    right = req.right.upper()
    if right not in ("CE", "PE"):
        raise HTTPException(status_code=400, detail="right must be CE or PE")
    return {
        "symbol": req.symbol,
        "expiry": req.expiry,
        "strike": strike_number(req.strike),
        "right": right,
        "contract_key": _contract_key(req.symbol, req.expiry, strike_number(req.strike), right),
    }


def _get_registered_contract(session, right: str | None, strike: int | float | None, expiry: str | None) -> dict | None:
    if not right or strike is None or not expiry:
        return None
    key = _contract_key(session.symbol, expiry, strike_number(strike), right)
    return next((item for item in _desktop_contracts(session) if item.get("contract_key") == key), None)


def _require_registered_contract(session, right: str | None, strike: int | float | None, expiry: str | None) -> dict:
    contract = _get_registered_contract(session, right, strike, expiry)
    if not contract:
        raise HTTPException(status_code=400, detail="Option contract is not attached to this Stepwise session")
    return contract


def _register_contract(session, contract: dict) -> dict:
    contracts = _desktop_contracts(session)
    existing = next((item for item in contracts if item.get("contract_key") == contract["contract_key"]), None)
    if existing:
        return existing
    contracts.append(contract)
    return contract


def _quote_registry(session) -> dict[str, dict]:
    registry = getattr(session, "desktop_contract_quotes", None)
    if registry is None:
        registry = {}
        setattr(session, "desktop_contract_quotes", registry)
    return registry


def _historical_contract_quote(session, contract: dict) -> dict | None:
    """Resolve the quote at the shared simulation clock, caching a contract's ticks.

    This makes attached strikes first-class even though the legacy simulator
    only maintains CE/PE convenience prices for its primary streams.
    """
    current_time = int(session.current_time or 0)
    if current_time <= 0:
        return None
    cache = getattr(session, "desktop_contract_quote_ticks", None)
    if cache is None:
        cache = {}
        setattr(session, "desktop_contract_quote_ticks", cache)
    key = contract["contract_key"]
    ticks = cache.get(key)
    if ticks is None:
        try:
            from app.services.desktop_preparation import desktop_option_ticks
            ticks = list(desktop_option_ticks(session.symbol, session.date, contract["strike"], contract["expiry"], contract["right"], session.start_time))
        except Exception:
            ticks = []
        cache[key] = ticks
    eligible = [tick for tick in ticks if int(tick.get("time", 0)) <= current_time]
    if eligible:
        tick = eligible[-1]
        return {"price": float(tick["close"]), "timestamp": int(tick["time"]), "source": "historical_stepwise"}
    from app.services.options_service import options_parquet_path
    if options_parquet_path(session.symbol, session.date, contract["strike"], contract["expiry"], contract["right"]).exists():
        return None
    # Existing sessions/tests that have not loaded source data retain the
    # historic CE/PE values as a compatibility fallback only for that exact
    # active contract.
    active_strike = session.strike_ce if contract["right"] == "CE" else session.strike_pe
    if strike_number(active_strike or 0) == strike_number(contract["strike"]):
        price = session.last_price_ce if contract["right"] == "CE" else session.last_price_pe
        if price:
            return {"price": float(price), "timestamp": current_time, "source": "historical_stepwise"}
    return None


def _refresh_contract_quotes(session) -> dict[str, dict]:
    registry = _quote_registry(session)
    linked_stream_id = getattr(session, "desktop_live_stream_id", None) if session.session_type == "paper" else None
    for contract in _desktop_contracts(session):
        if linked_stream_id:
            from app.services import desktop_live_service
            quote = desktop_live_service.option_quote(session.user_id, linked_stream_id, contract["symbol"], contract["expiry"], contract["strike"], contract["right"])
            if not quote and registry.get(contract["contract_key"], {}).get("source") != "desktop_live_chart":
                registry.pop(contract["contract_key"], None)
        else:
            quote = _historical_contract_quote(session, contract) if session.session_type in ("stepwise", "sim") else registry.get(contract["contract_key"])
        if quote:
            registry[contract["contract_key"]] = {**contract, **quote}
            if linked_stream_id and contract["strike"] == (session.strike_ce if contract["right"] == "CE" else session.strike_pe):
                if contract["right"] == "CE":
                    session.last_price_ce = float(quote["price"])
                else:
                    session.last_price_pe = float(quote["price"])
        elif session.session_type in ("sim", "stepwise"):
            registry.pop(contract["contract_key"], None)
    return registry


def _paper_chart_quote(session, intent: ChartOrderIntent, contract: dict, user_id: str) -> dict | None:
    """Read the quote from the exact live chart that initiated a Paper order."""
    from app.services import desktop_live_service

    if not intent.live_stream_id or not intent.live_tile_id:
        raise HTTPException(status_code=409, detail="Reconnect the live option chart before placing a Paper order")
    stream = desktop_live_service.get(user_id, intent.live_stream_id)
    if not stream or stream.stopped:
        raise HTTPException(status_code=409, detail="Live option chart is unavailable; refresh it before trading")
    tile = next((item for item in stream.tiles if item.get("tile_id") == intent.live_tile_id), None)
    instrument = tile.get("instrument", {}) if tile else {}
    if not tile or (
        instrument.get("kind") != "option"
        or instrument.get("underlying") != contract["symbol"]
        or instrument.get("expiry") != contract["expiry"]
        or strike_number(instrument.get("strike") or 0) != contract["strike"]
        or instrument.get("right") != contract["right"]
    ):
        raise HTTPException(status_code=409, detail="Live chart no longer matches the selected option contract")
    if not tile.get("subscribed"):
        raise HTTPException(status_code=409, detail="Live option chart is not subscribed; refresh it before trading")
    quote = desktop_live_service.option_quote(user_id, intent.live_stream_id, contract["symbol"], contract["expiry"], contract["strike"], contract["right"], intent.live_tile_id)
    session.desktop_live_stream_id = intent.live_stream_id
    if not quote:
        if intent.intent != "market":
            return None
        raise HTTPException(status_code=409, detail="No live premium is available for this option chart yet")
    quote = {**contract, **quote}
    logger.info("paper_chart_quote session_id=%s contract=%s stream_id=%s tile_id=%s provider_token=%s price=%.2f timestamp=%s source=%s", session.session_id, contract["contract_key"], intent.live_stream_id, intent.live_tile_id, quote.get("provider_token"), quote["price"], quote["timestamp"], quote["source"])
    return quote


def _has_open_contract_risk(session, contract: dict) -> bool:
    position = _position_for(session, contract["right"], contract["strike"], contract["expiry"])
    if position.side != "FLAT" and position.quantity > 0:
        return True
    for order in order_service.get_open_orders(session.session_id):
        if (
            order.symbol == contract["symbol"]
            and (order.right or "").upper() == contract["right"]
            and strike_number(order.strike or 0) == strike_number(contract["strike"])
            and (order.expiry or "") == contract["expiry"]
        ):
            return True
    return False


def _assert_can_switch_active_right(session, contract: dict) -> None:
    for existing in _desktop_contracts(session):
        if existing["right"] != contract["right"] or existing["contract_key"] == contract["contract_key"]:
            continue
        if _has_open_contract_risk(session, existing):
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Close open {existing['symbol']} {existing['strike']} {existing['right']} "
                    "orders/position before switching this right to another strike"
                ),
            )
    for strategy in strategy_service.list_running(session.session_id):
        if strategy.right == contract["right"] and strategy.metadata.get("desktop_contract_key") != contract["contract_key"]:
            raise HTTPException(
                status_code=409,
                detail=f"Cancel the active {contract['right']} strategy before switching this right to another strike",
            )


def _seed_underlying_options_request(req: SimulationStartRequest, user_id: str | None = None) -> None:
    from app.services.historical_data_service import historical_operation
    with historical_operation(mode="live" if req.session_type in ("paper", "real") else "replay"):
        _seed_underlying_options_request_impl(req, user_id)


def _seed_underlying_options_request_impl(req: SimulationStartRequest, user_id: str | None = None) -> None:
    """Resolve expiry/ATM for desktop sessions that start from only the underlying chart."""
    if req.instrument_type != "options" or (req.strike is not None and req.expiry):
        return
    expiry = req.expiry or options_service.trading_expiry_for_user(user_id, req.symbol, req.date)
    start_time = req.start_time if len(req.start_time) == 8 else f"{req.start_time}:00"
    ts = int(datetime.strptime(f"{req.date} {start_time}", "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
    underlying = options_service.get_underlying_price_at(req.symbol, req.date, ts)
    if underlying is None or underlying <= 0:
        simulation_router._ensure_session_data(req.symbol, req.date)
        underlying = options_service.get_underlying_price_at(req.symbol, req.date, ts)
    if underlying is None or underlying <= 0:
        raise HTTPException(status_code=400, detail="Could not resolve ATM strike from the underlying chart for this date/start time")
    atm = options_service.get_atm_strike(req.symbol, underlying)
    req.expiry = expiry
    req.strike = atm
    req.strike_ce = req.strike_ce if req.strike_ce is not None else atm
    req.strike_pe = req.strike_pe if req.strike_pe is not None else atm
    req.right = None


def _strategy_response(instance) -> StrategyResponse:
    metadata = instance.metadata
    from app.services.strategy_presentation import strategy_line_price
    price = strategy_line_price(instance)
    return StrategyResponse(
        strategy_id=instance.strategy_id,
        strategy_type=instance.strategy_type,
        symbol=instance.symbol,
        right=instance.right,
        status=instance.status.value,
        triggered=bool(instance.metadata.get("triggered", False)),
        price=price,
        target_profit_value=(float(metadata["target_profit_value"])
                             if instance.strategy_type == "TargetProfit" and metadata.get("target_profit_value") is not None
                             else None),
        target_profit_size=metadata.get("underlying_stoploss_size" if instance.strategy_type == "UnderlyingStoploss" else "target_profit_size", "full"),
        target_profit_is_pct=(bool(metadata.get("target_profit_is_pct", False))
                              if instance.strategy_type == "TargetProfit" else False),
        strike=instance.metadata.get("desktop_strike"),
        expiry=instance.metadata.get("desktop_expiry"),
        contract_key=instance.metadata.get("desktop_contract_key"),
    )


def _last_price_for_right(session, right: str | None, strike: int | float | None = None, expiry: str | None = None) -> float:
    if right is not None:
        contract = _get_registered_contract(session, right, strike, expiry)
        if contract:
            quote = _refresh_contract_quotes(session).get(contract["contract_key"])
            if quote:
                return float(quote["price"])
        if session.session_type == "paper" and getattr(session, "desktop_live_stream_id", None):
            return 0.0
        active_strike = session.strike_ce if right == "CE" else session.strike_pe if right == "PE" else None
        if (strike is not None and strike_number(strike) != strike_number(active_strike or 0)) or (expiry is not None and expiry != session.expiry):
            return 0.0
        if right == "CE":
            return float(session.last_price_ce or 0)
        if right == "PE":
            return float(session.last_price_pe or 0)
        return 0.0
    return float(session.last_price or 0)


def _position_for(session, right: str | None, strike: int | float | None = None, expiry: str | None = None):
    return trading_service.get_position(session.session_id, session.symbol, right=right, strike=strike, expiry=expiry)


def _estimate_exit_commission(session, side: TradeSide, price: float, quantity: int) -> float:
    if price <= 0 or quantity <= 0:
        return 0.0
    return trading_service.compute_commission(side, price, quantity, session.brokerage_per_order)


def _position_pnl(session, right: str | None, strike: int | float | None = None, expiry: str | None = None) -> float:
    position = _position_for(session, right, strike, expiry)
    price = _last_price_for_right(session, right, strike, expiry)
    if position.side == "FLAT" or price <= 0:
        return 0.0
    direction = 1 if position.side == "LONG" else -1
    exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
    return round(
        direction * position.quantity * (price - position.avg_entry_price)
        - position.entry_commission
        - _estimate_exit_commission(session, exit_side, price, position.quantity),
        2,
    )


def _day_pnl(session) -> float:
    """Return realised cash flow plus the market value of still-open lots.

    Trade cash flow already includes the original entry debit/credit.  Adding
    `_position_pnl` to it therefore subtracts an open entry a second time.
    Marking each remaining lot at its contract quote produces the proper
    realised + unrealised session P&L instead.
    """
    trades = trading_service.get_trades(session.session_id)
    net = 0.0
    for trade in trades:
        net += trade.quantity * trade.price if trade.side == TradeSide.SELL else -trade.quantity * trade.price
        net -= trade.commission or 0

    for item in _position_targets(session):
        position = _position_for(session, item["right"], item["strike"], item["expiry"])
        price = _last_price_for_right(session, item["right"], item["strike"], item["expiry"])
        if position.side != "FLAT":
            # An unquoted contract stays at its entry value until its own quote arrives.
            # Marking it at zero would turn an open buy into a full loss (or an
            # open short into a windfall) when another contract still has ticks.
            mark_price = price if price > 0 else position.avg_entry_price
            net += position.quantity * mark_price if position.side == "LONG" else -position.quantity * mark_price
    return round(net, 2)


def _mark_open_trades(trades: list[dict]) -> list[dict]:
    """Annotate trades whose remaining quantity belongs to an open lot.

    FIFO matching is done per contract so historical closed round trips do not
    remain visible as active-position markers after a later re-entry.
    """
    lots_by_contract: dict[tuple, list[dict]] = {}
    ordered = sorted(trades, key=lambda item: int(item.get("timestamp", 0)))
    for trade in ordered:
        key = (
            trade.get("symbol"), trade.get("expiry"), trade.get("strike"),
            trade.get("right"),
        )
        side = trade.get("side")
        remaining = int(trade.get("quantity", 0) or 0)
        lots = lots_by_contract.setdefault(key, [])
        while remaining > 0 and lots and lots[0]["side"] != side:
            matched = min(remaining, lots[0]["remaining"])
            remaining -= matched
            lots[0]["remaining"] -= matched
            if lots[0]["remaining"] == 0:
                lots.pop(0)
        if remaining > 0:
            lots.append({"trade_id": trade.get("trade_id"), "side": side, "remaining": remaining})

    open_ids = {
        lot["trade_id"]
        for lots in lots_by_contract.values()
        for lot in lots
        if lot["remaining"] > 0
    }
    return [{**trade, "is_open": trade.get("trade_id") in open_ids} for trade in trades]


_SIZING_DEFAULTS = {
    "desktop_order_size_mode": "quantity",
    "funds_ratio_l_pct": 0.03, "funds_ratio_m_pct": 0.06, "funds_ratio_h_pct": 0.12,
    "risk_ratio_l_pct": 1.0, "risk_ratio_m_pct": 2.0, "risk_ratio_h_pct": 4.0,
    "quantity_l": 1, "quantity_m": 2, "quantity_h": 5,
}


def _session_sizing_settings(session, settings: dict) -> dict:
    if session.desktop_sizing_settings is None:
        session.desktop_sizing_settings = {
            key: settings.get(key, default) for key, default in _SIZING_DEFAULTS.items()
        }
        try:
            if getattr(session, "desktop_read_only", False):
                return session.desktop_sizing_settings
            sim_svc._upsert_session_to_db(session, strict=True)
        except Exception as exc:
            session.desktop_sizing_settings = None
            raise HTTPException(status_code=503, detail="Unable to save session sizing settings; retry session attachment") from exc
    return session.desktop_sizing_settings


def _snapshot(session, user_id: str) -> DesktopTradingSnapshot:
    if session.session_type == "real":
        funds = wallet_service.get_real_wallet_snapshot(user_id, session.date, session.wallet_ledger_id)
        wallet = funds["balance"]
    else:
        wallet = wallet_service.get_ledger_balance(user_id, session.date, session.wallet_ledger_id)
    strategies = [_strategy_response(item) for item in strategy_service.list_running(session.session_id)]
    day_pnl = _day_pnl(session)
    session_capital = float(session.session_capital or 0)
    pnl_pct = round((day_pnl / session_capital) * 100, 2) if session_capital > 0 else 0.0
    settings = dict(get_settings(user_id))
    settings.update(_session_sizing_settings(session, settings))
    contracts = _desktop_contracts(session)
    required = list(getattr(session, 'broker_positions', []) or []) + [o.model_dump() for o in order_service.get_open_orders(session.session_id)]
    for item in required:
        if item.get('right') in ('CE', 'PE') and item.get('strike') and item.get('expiry') and item.get('quantity', 0):
            contract = _normalise_contract(DesktopOptionContract(symbol=session.symbol, expiry=item['expiry'], strike=item['strike'], right=item['right']))
            _register_contract(session, contract)
            if session.session_type in ('paper', 'real') and session.paper_stream_source:
                sim_svc.subscribe_desktop_option_contract(session, contract)
    quotes = _refresh_contract_quotes(session)
    positions_by_contract = {
        item["contract_key"]: _position_for(session, item["right"], item["strike"], item["expiry"]).model_dump(mode="json")
        for item in contracts
    }
    session_trades = _mark_open_trades([
        trade.model_dump(mode="json") for trade in trading_service.get_trades(session.session_id)
    ])
    historical_trades = _historical_context_trades(session, user_id)
    known_trade_ids = {str(item.get("trade_id")) for item in session_trades}
    display_trades = session_trades + [item for item in historical_trades if str(item.get("trade_id")) not in known_trade_ids]
    display_trades.sort(key=lambda item: int(item.get("timestamp", 0)))
    return DesktopTradingSnapshot(
        option_lot_size=LOT_SIZES.get(session.symbol, 1),
        owned=bool(getattr(session, "desktop_origin", None)),
        wallet_locked=session.session_type in ("paper", "real"),
        engine_generation=getattr(session, "paper_engine_generation", None),
        event_cursor=session.queue.latest_id(),
        desktop_mode=_desktop_mode(session),
        source=_desktop_source(session),
        session=_session_response(session),
        current_time=int(session.current_time or 0),
        current_bar_index=int(session.current_bar_index or 0),
        current_price=float(session.last_price or 0),
        current_price_ce=float(session.last_price_ce or 0),
        current_price_pe=float(session.last_price_pe or 0),
        contract_quotes=quotes,
        trades=display_trades,
        open_orders=order_service.get_open_orders(session.session_id),
        strategies=strategies,
        positions={
            "equity": _position_for(session, None).model_dump(mode="json"),
            "CE": _position_for(session, "CE", session.strike_ce, session.expiry).model_dump(mode="json"),
            "PE": _position_for(session, "PE", session.strike_pe, session.expiry).model_dump(mode="json"),
        },
        contracts=contracts,
        positions_by_contract=positions_by_contract,
        wallet_balance=wallet,
        broker_funds_updated_at=funds["broker_funds_updated_at"] if session.session_type == "real" else None,
        pnl={
            "equity": _position_pnl(session, None),
            "ce": _position_pnl(session, "CE", session.strike_ce, session.expiry),
            "pe": _position_pnl(session, "PE", session.strike_pe, session.expiry),
            "contracts": {
                item["contract_key"]: _position_pnl(session, item["right"], item["strike"], item["expiry"])
                for item in contracts
            },
            "day": day_pnl,
            "day_pct": pnl_pct,
        },
        guardrails=_guardrail_snapshot(session),
        settings={
            "desktop_hide_chart_labels": settings.get("desktop_hide_chart_labels", False),
            "desktop_order_size_mode": settings.get("desktop_order_size_mode", "quantity"),
            "desktop_pnl_display_mode": settings.get("desktop_pnl_display_mode", "currency"),
            "pnl_max_win_pct": settings.get("pnl_max_win_pct", 10.0),
            "show_bar_pnl_label": settings.get("show_bar_pnl_label", True),
            # Max loss for the Milestones P&L display is the GuardRails capital loss limit.
            "guardrail_ban_capital_pct": settings.get("guardrail_ban_capital_pct", 10.0),
            "pnl_target_levels": settings.get("pnl_target_levels", ""),
            "desktop_confirm_flatten": settings.get("desktop_confirm_flatten", True),
            "context_menu_sl_mode": settings.get("context_menu_sl_mode", "longOnly"),
            "target_deviation_pct": settings.get("target_deviation_pct", 0.01),
            "stoploss_limit_gap_pct": settings.get("stoploss_limit_gap_pct", 0.015),
            "funds_ratio_l_pct": settings.get("funds_ratio_l_pct", 0.03),
            "funds_ratio_m_pct": settings.get("funds_ratio_m_pct", 0.06),
            "funds_ratio_h_pct": settings.get("funds_ratio_h_pct", 0.12),
            "risk_ratio_l_pct": settings.get("risk_ratio_l_pct", 1.0),
            "risk_ratio_m_pct": settings.get("risk_ratio_m_pct", 2.0),
            "risk_ratio_h_pct": settings.get("risk_ratio_h_pct", 4.0),
            "quantity_l": settings.get("quantity_l", 1),
            "quantity_m": settings.get("quantity_m", 2),
            "quantity_h": settings.get("quantity_h", 5),
            "merge_exit_orders_on_consolidate": settings.get("merge_exit_orders_on_consolidate", False),
            "default_sl_pct": settings.get("default_sl_pct", 0.20),
        },
    )


def _historical_context_trades(session, user_id: str) -> list[dict]:
    try:
        from app.services.analysis_service import get_sessions_for_user, get_trades_for_session
        sessions = get_sessions_for_user(
            user_id=user_id,
            symbol=session.symbol,
            start_date=session.date,
            end_date=session.date,
            instrument_type=session.instrument_type,
            session_type=session.session_type,
        )
        trades: list[dict] = []
        from app.services.simulation import load_practice
        for record in sessions:
            # A practice run starts clean, and a normal run does not show practice runs as that day's history.
            if session.practice or load_practice(record):
                continue
            if session.session_type == 'real':
                from app.services.execution_broker import name
                if name(record.get('execution_broker')) != name(session):
                    continue
            sid = record.get("session_id")
            if sid and sid != session.session_id:
                trades.extend(get_trades_for_session(sid))
        return trades
    except Exception as exc:
        logger.warning("desktop historical context trades failed for session=%s: %s", session.session_id, exc)
        return []


def _checkpoint_from_record(record: dict) -> dict:
    return {
        "session_id": record.get("session_id"),
        "symbol": record.get("symbol"),
        "date": record.get("date"),
        "instrument_type": record.get("instrument_type"),
        "session_type": record.get("session_type"),
        "desktop_mode": record.get("desktop_checkpoint_mode") or record.get("desktop_mode"),
        "current_time": int(record.get("desktop_checkpoint_time") or record.get("current_time") or 0),
        "current_bar_index": int(record.get("desktop_checkpoint_bar_index") or 0),
        "contracts": record.get("desktop_checkpoint_contracts") or [],
    }


def _position_targets(session) -> list[dict]:
    targets = list(_desktop_contracts(session))
    if session.instrument_type == "equity":
        targets.insert(0, {"right": None, "strike": None, "expiry": None})
    elif not targets:
        targets = [{"right": right, "strike": session.strike_ce if right == "CE" else session.strike_pe, "expiry": session.expiry} for right in ("CE", "PE")]
    return targets


def _flatten_positions_for_stop(session, user_id: str) -> None:
    targets = _position_targets(session)
    timestamp = int(session.current_time or 0)
    if timestamp <= 0:
        raise HTTPException(status_code=409, detail="Cannot stop cleanly before the trading clock has a valid time")
    for target in targets:
        right = target.get("right")
        strike = target.get("strike")
        expiry = target.get("expiry")
        position = _position_for(session, right, strike, expiry)
        if position.side == "FLAT" or position.quantity <= 0:
            continue
        price = _last_price_for_right(session, right, strike, expiry)
        if price <= 0:
            raise HTTPException(status_code=409, detail=f"Cannot close {right or session.symbol} before a valid price is available")
        side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
        trading_service.settle_wallet_for_trade(session, side, price, position.quantity, right=right, strike=strike, expiry=expiry)
        from app.services.execution_analytics import snapshot
        trading_service.record_trade(
            session.session_id,
            side,
            price=price,
            timestamp=timestamp,
            analytics=snapshot(session, quantity=position.quantity, price=price, side=side.value, exit_method="SESSION_CLOSE"),
            symbol=session.symbol,
            instrument_type="options" if right else session.instrument_type,
            strike=strike,
            expiry=expiry,
            right=right,
            quantity=position.quantity,
            brokerage_per_order=session.brokerage_per_order,
            user_id=user_id,
            session_type=session.session_type,
            source=_desktop_source(session),
        )


def _mark_desktop_checkpoint(session) -> None:
    setattr(session, "desktop_checkpointed", True)
    setattr(session, "desktop_checkpoint_time", int(session.current_time or 0))
    setattr(session, "desktop_checkpoint_bar_index", int(session.current_bar_index or 0))
    setattr(session, "desktop_checkpoint_mode", _desktop_mode(session))


def _desktop_label_state(session) -> dict:
    """Expose in-session, contract-aware label slots for desktop trading sessions."""
    if session.session_type not in ("stepwise", "sim", "paper", "real"):
        raise HTTPException(status_code=409, detail="Trade labels are unavailable for this desktop session")
    from app.services import trade_label_service
    if session.session_type == "real":
        # Real books are cycle-based and read from the committed broker projection.
        try:
            completed, open_trips = trade_label_service.real_round_trip_state(session.session_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail="Real-session round trips are updating; retry shortly") from exc
    else:
        trades = [trade.model_dump(mode="json") for trade in trading_service.get_trades(session.session_id)]
        completed, open_trips = trade_label_service.compute_round_trip_state(trades)
    return {
        "completed": completed,
        "open": open_trips,
        "labels": trade_label_service.get_labels_for_session(session.session_id),
    }


def _emit_order_event(session, event: dict) -> None:
    try:
        import json
        session.queue.put_nowait(json.dumps(event))
    except Exception:
        pass


def _event_type(payload: str) -> str:
    try:
        event = json.loads(payload)
        value = event.get("type")
        if isinstance(value, str) and value:
            return value
    except Exception:
        pass
    return "message"


def _snapshot_event_payload(session, user_id: str) -> str:
    return _snapshot(session, user_id).model_dump_json()


async def _desktop_trading_event_source(session, user_id: str, last_event_id: int | None):
    queue = session.queue
    cursor = last_event_id
    sent = 0

    oldest_id = queue.oldest_id() if hasattr(queue, "oldest_id") else None
    latest_id = queue.latest_id() if hasattr(queue, "latest_id") else 0
    if cursor is not None and oldest_id is not None and cursor + 1 < oldest_id:
        cursor = latest_id
        yield (
            f"id: {latest_id}\n"
            "event: stream_reset\n"
            f"data: {_snapshot_event_payload(session, user_id)}\n\n"
        )
    elif cursor is None:
        cursor = latest_id
        yield (
            f"id: {latest_id}\n"
            "event: snapshot\n"
            f"data: {_snapshot_event_payload(session, user_id)}\n\n"
        )

    while True:
        try:
            next_event = await asyncio.wait_for(queue.get_after(cursor), timeout=HEARTBEAT_INTERVAL)
            if next_event is None:
                break
            event_id, payload = next_event
            if cursor is not None and event_id > cursor + 1:
                cursor = queue.latest_id() if hasattr(queue, "latest_id") else event_id
                yield (
                    f"id: {cursor}\n"
                    "event: stream_reset\n"
                    f"data: {_snapshot_event_payload(session, user_id)}\n\n"
                )
                continue
            cursor = event_id
            sent += 1
            event_payload = json.dumps({**json.loads(payload), "event_id": event_id})
            outgoing = diagnostics.sample_sse(event_payload, event_id, f"desktop-trading:{session.session_id}")
            yield f"id: {event_id}\nevent: {_event_type(payload)}\ndata: {outgoing}\n\n"
            if '"type": "session_ended"' in payload or '"type":"session_ended"' in payload:
                break
        except asyncio.TimeoutError:
            yield ": heartbeat\n\n"
        except asyncio.CancelledError:
            logger.info("desktop_trading_events_disconnected session_id=%s events_sent=%d", session.session_id, sent)
            break


def _emit_order_converted(session, order: Order) -> None:
    _emit_order_event(session, {
        "type": "order_converted",
        "order_id": order.order_id,
        "new_order_type": order.order_type.value,
        "trigger_price": order.trigger_price,
        "limit_price": order.limit_price,
        "is_stoploss": order.is_stoploss,
    })


def _is_closing_order(order: Order, position) -> bool:
    return (
        position.side != "FLAT"
        and (
            (position.side == "LONG" and order.side == TradeSide.SELL)
            or (position.side == "SHORT" and order.side == TradeSide.BUY)
        )
    )


def _closing_orders(session, right: str | None, strike: int | float | None = None, expiry: str | None = None) -> list[Order]:
    position = _position_for(session, right, strike, expiry)
    if position.side == "FLAT":
        return []
    return [
        order for order in order_service.get_open_orders(session.session_id)
        if (order.right or None) == right
        and (strike is None or order.strike == strike)
        and (expiry is None or order.expiry == expiry)
        and _is_closing_order(order, position)
    ]


def _target_scope(session, right: str | None, strike: int | float | None, expiry: str | None) -> tuple[str | None, int | None, str | None]:
    scoped_right = right.upper() if right else None
    if scoped_right and strike is not None and expiry:
        contract = _require_registered_contract(session, scoped_right, strike, expiry)
        return contract["right"], contract["strike"], contract["expiry"]
    return scoped_right, strike, expiry


@router.post("/start", response_model=DesktopTradingSnapshot, status_code=201)
async def start_desktop_trading(req: DesktopTradingStartRequest, user_id: str = Depends(get_desktop_user_id)):
    if req.desktop_mode == "paper":
        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        if req.date != now.date().isoformat():
            raise HTTPException(status_code=400, detail="Paper trading requires today's market date (IST)")
        if now.strftime("%H:%M:%S") >= sim_svc._AUTO_CLOSE_TIME:
            raise HTTPException(status_code=409, detail="Paper trading has closed for this date")
    key = (user_id, req.date, req.symbol, req.instrument_type, req.desktop_mode)
    lock = _start_locks.setdefault(key, asyncio.Lock())
    async with lock:
        active_before = {session.session_id for session in sim_svc._sessions.values()
                         if session.user_id == user_id and session.state != sim_svc.SimulationState.ENDED}
        if not req.override:
            for session in sim_svc._sessions.values():
                if (session.session_id in active_before and session.date == req.date
                        and session.symbol == req.symbol and session.instrument_type == req.instrument_type
                        and _desktop_mode(session) == req.desktop_mode):
                    if req.practice:
                        # A practice run is never attached to another screen's session (the marker would be dropped, and its trades
                        # would join that session): stop that one first.
                        raise HTTPException(status_code=409, detail=f"Another screen already has a {req.desktop_mode} session on this day and symbol. Stop it before you start a practice run.")
                    snapshot = _snapshot(session, user_id)
                    snapshot.created_for_request = False
                    return snapshot
        snapshot = await _start_desktop_trading(req, user_id)
        snapshot.created_for_request = snapshot.session.session_id not in active_before and snapshot.owned
        return snapshot


async def _start_desktop_trading(req: DesktopTradingStartRequest, user_id: str):
    if req.desktop_mode == "paper":
        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        if req.date != now.date().isoformat():
            raise HTTPException(status_code=400, detail="Paper trading requires today's market date (IST)")
        if now.strftime("%H:%M:%S") >= sim_svc._AUTO_CLOSE_TIME:
            raise HTTPException(status_code=409, detail="Paper trading has closed for this date")
        req.session_type = "paper"
        req.stepwise = False
    elif req.desktop_mode == "real":
        from app.dependencies import require_real_trading_access
        require_real_trading_access(user_id)
        if req.date != datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat():
            raise HTTPException(400, "Real trading requires today IST")
        req.session_type = "real"
        req.stepwise = False
    elif req.desktop_mode == "replay":
        req.session_type = "sim"
        req.stepwise = False
        req.speed = max(0.01, 1 / max(float(req.speed), 0.05))
    else:
        req.session_type = "stepwise"
        req.stepwise = True
    from app.services.history_workers import run_history
    await run_history(_seed_underlying_options_request, req, user_id)
    session_response = await simulation_router.start_with_paper_claim(req, user_id, desktop_independent=True)
    session = _require_session(session_response.session_id, user_id)
    setattr(session, "desktop_mode", req.desktop_mode)
    if getattr(session, "desktop_created", False):
        setattr(session, "desktop_origin", _desktop_source(session))
        sim_svc._upsert_session_to_db(session)
    if req.resume_bar_index is not None:
        session.current_bar_index = req.resume_bar_index
    if session.instrument_type == "options" and req.expiry:
        if req.strike_ce is not None:
            _register_contract(session, _normalise_contract(DesktopOptionContract(symbol=session.symbol, expiry=req.expiry, strike=req.strike_ce, right="CE")))
        if req.strike_pe is not None:
            _register_contract(session, _normalise_contract(DesktopOptionContract(symbol=session.symbol, expiry=req.expiry, strike=req.strike_pe, right="PE")))
    logger.info("desktop_trading_started session_id=%s user_id=%s mode=%s state=%s", session.session_id, user_id, req.desktop_mode, session.state)
    return _snapshot(session, user_id)


@router.post("/{session_id}/resume", response_model=DesktopTradingSnapshot)
async def resume_desktop_paper(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    record, claim = _saved_desktop_paper(session_id, user_id)
    now = datetime.now(ZoneInfo("Asia/Kolkata"))
    # Multi-day Paper sessions can be supported later with a separate day rollover.
    if record["date"] != now.date().isoformat() or now.strftime("%H:%M:%S") >= sim_svc._AUTO_CLOSE_TIME:
        raise HTTPException(status_code=409, detail="Paper session can only resume before 15:09 IST on its trading date")
    claim = _reconcile_saved_paper(record, claim)
    if claim.get("session_status") != "stopped" or claim.get("cleanup_pending"):
        raise HTTPException(status_code=409, detail="Paper session is active or Stop cleanup is incomplete")
    request = DesktopTradingStartRequest(
        symbol=record["symbol"], date=record["date"], start_time=record.get("start_time", "09:15:00"),
        instrument_type=record.get("instrument_type", "equity"),
        strike=strike_number(record["strike"]) if record.get("strike") is not None else None,
        strike_ce=strike_number(record["strike_ce"]) if record.get("strike_ce") is not None else None,
        strike_pe=strike_number(record["strike_pe"]) if record.get("strike_pe") is not None else None,
        expiry=record.get("expiry"), right=record.get("right"), desktop_mode="paper",
        session_type="paper", stepwise=False,
    )
    result = await simulation_router.start_with_paper_claim(request, user_id,
        desktop_independent=True, resume_session_id=session_id)
    session = _require_session(result.session_id, user_id)
    session.desktop_mode = "paper"
    session.desktop_origin = "desktop_paper"
    return _snapshot(session, user_id)


@router.post("/{session_id}/live-stream")
async def link_paper_live_stream(session_id: str, req: LinkPaperLiveStreamRequest, user_id: str = Depends(get_desktop_user_id)):
    from app.services import desktop_live_service
    session = _require_session(session_id, user_id)
    if session.session_type != "paper" or session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=409, detail="An active Paper session is required")
    stream = desktop_live_service.get(user_id, req.live_stream_id)
    if not stream or stream.stopped:
        raise HTTPException(status_code=409, detail="Live chart stream is unavailable")
    if not any((tile.get("instrument") or {}).get("underlying", (tile.get("instrument") or {}).get("symbol")) == session.symbol for tile in stream.tiles):
        raise HTTPException(status_code=409, detail="Live charts do not match this Paper session")
    from app.services.market_data import get_hub
    group = getattr(session, "market_feed_group", None)
    if group and stream.feed_group and group is not stream.feed_group:
        if group.actual and group.actual != stream.feed_group.actual:
            await get_hub().rebind(stream.feed_group, target=group.actual)
            if stream.feed_group.actual != group.actual:
                raise HTTPException(status_code=503, detail="Unable to align chart and Paper providers")
        for handle in stream.feed_handles.values():
            handle.group = group
        stream.feed_group = group
    elif stream.feed_group:
        session.market_feed_group = stream.feed_group
    session.desktop_live_stream_id = req.live_stream_id
    logger.info("paper_live_stream_linked session_id=%s stream_id=%s", session_id, req.live_stream_id)
    return {"session_id": session_id, "live_stream_id": req.live_stream_id}


@router.get("/candidate", response_model=DesktopTradingCandidate)
async def candidate(
    symbol: str,
    date: str,
    instrument_type: str,
    desktop_mode: str = Query(pattern="^(stepwise|replay|paper|real)$"),
    user_id: str = Depends(get_desktop_user_id),
):
    if desktop_mode == "paper":
        claim = paper_wallet.session_claim(user_id, date, symbol)
        if claim and claim.get("session_id"):
            try:
                record, claim = _saved_desktop_paper(claim["session_id"], user_id)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                record = None
            if record is None:
                claim = None
        if claim and claim.get("desktop_owned") and claim.get("session_id"):
            if record.get("instrument_type") != instrument_type:
                raise HTTPException(status_code=409, detail="Saved Paper session uses a different anchor instrument")
            claim = _reconcile_saved_paper(record, claim)
            if claim.get("session_status") in ("stopped", "settled"):
                return DesktopTradingCandidate(status="stopped", existing_session_id=record["session_id"],
                    stopped=_saved_paper_snapshot(record, user_id))
            if claim.get("session_status") == "running" and sim_svc.get_session(record["session_id"]) is None:
                return DesktopTradingCandidate(status="remote", existing_session_id=record["session_id"],
                    stopped=_saved_paper_snapshot(record, user_id))
    session_type = "real" if desktop_mode == "real" else "paper" if desktop_mode == "paper" else "stepwise" if desktop_mode == "stepwise" else "sim"
    selected_broker = None
    if desktop_mode == "real":
        from app.services.execution_broker import name
        selected_broker = name((await asyncio.to_thread(get_settings, user_id, strict=True))["real_execution_broker"])
    for session in list(sim_svc._sessions.values()):
        if session.user_id != user_id or session.state == sim_svc.SimulationState.ENDED:
            continue
        if selected_broker and (getattr(session, "trading_style", "intraday") == "swing" or name(session) != selected_broker):
            continue
        if session.symbol == symbol and session.date == date and _desktop_mode(session) == desktop_mode:
            if session.instrument_type != instrument_type:
                raise HTTPException(status_code=409, detail=f"Existing session {session.session_id} uses a different anchor instrument")
            return DesktopTradingCandidate(status="active", active=_snapshot(session, user_id))
    records = sim_svc.find_all_sessions_by_context(user_id, symbol, date, session_type, instrument_type)
    if selected_broker:
        records = [r for r in records if name(r.get("execution_broker")) == selected_broker and r.get("trading_style", "intraday") != "swing"]
    if not records:
        return DesktopTradingCandidate(status="none")
    checkpoints = [
        record for record in records
        if record.get("desktop_checkpointed") and (record.get("desktop_checkpoint_mode") or record.get("desktop_mode")) == desktop_mode
    ]
    if checkpoints:
        record = max(checkpoints, key=lambda item: int(item.get("desktop_checkpoint_time") or item.get("current_time") or item.get("created_at") or 0))
        return DesktopTradingCandidate(status="checkpoint", checkpoint=_checkpoint_from_record(record), existing_session_id=record.get("session_id"))
    record = max(records, key=lambda item: int(item.get("created_at", 0)))
    return DesktopTradingCandidate(status="existing", existing_session_id=record.get("session_id"))


CONTRACT_SUBSCRIBE_TIMEOUT = 15


async def _await_contract_subscription(session, contract: dict, task) -> None:
    """Wait for a desktop option-contract feed subscription; raise 503 (leaving nothing registered) if it fails."""
    key = contract["contract_key"]
    try:
        await asyncio.wait_for(asyncio.shield(task), timeout=CONTRACT_SUBSCRIBE_TIMEOUT)
    except asyncio.TimeoutError:
        task.cancel()
        session.desktop_option_subscriptions.pop(key, None)
        raise HTTPException(status_code=503, detail="Timed out subscribing to option contract") from None
    except Exception as exc:
        session.desktop_option_subscriptions.pop(key, None)
        raise HTTPException(status_code=503, detail=f"Could not subscribe to option contract: {exc}") from exc
    entry = session.desktop_option_subscriptions.get(key)
    if (entry is None or entry[0] != "hub") and session.state != sim_svc.SimulationState.ENDED:
        # The task reports its own failure by dropping the entry (and emitting a broker_error event).
        session.desktop_option_subscriptions.pop(key, None)
        raise HTTPException(status_code=503, detail="Could not subscribe to option contract: live data unavailable")


@router.post("/{session_id}/contracts", response_model=DesktopTradingSnapshot)
async def attach_contract(session_id: str, req: AttachContractRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    contract = _normalise_contract(req)
    _desktop_contracts(session)
    if contract["symbol"] != session.symbol:
        raise HTTPException(status_code=400, detail=f"This desktop trading session is locked to {session.symbol}. Open another screen to use {contract['symbol']}.")
    ensure = lambda: simulation_router._ensure_options_data(session.symbol, session.date, contract["strike"], contract["expiry"], contract["right"])
    from app.services.historical_data_service import historical_operation
    from app.services.history_workers import run_history
    with historical_operation(mode="live" if session.session_type in ("paper", "real") else "replay"):
        if session.session_type in ("paper", "real"):
            await run_history(simulation_router._soft_ensure, ensure)
        else:
            await run_history(ensure)
    if session.session_type in ("paper", "real") and getattr(session, "paper_stream_source", None):
        try:
            task = sim_svc.subscribe_desktop_option_contract(session, contract)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=f"Could not subscribe to option contract: {exc}") from exc
        # The subscribe runs as a background task that swallows its own errors. Wait for it so a failed feed is
        # reported to the caller instead of leaving a registered contract that never receives ticks.
        if asyncio.isfuture(task):
            await _await_contract_subscription(session, contract, task)
    if contract["right"] == "CE" and session.strike_ce is None:
        session.strike_ce = contract["strike"]
    elif contract["right"] == "PE" and session.strike_pe is None:
        session.strike_pe = contract["strike"]
    if not session.expiry:
        session.expiry = contract["expiry"]
    _register_contract(session, contract)
    sim_svc._upsert_session_to_db(session)
    return _snapshot(session, user_id)


@router.get("/active", response_model=DesktopTradingSnapshot | None)
async def active_stepwise(
    symbol: str | None = Query(default=None),
    date: str | None = Query(default=None),
    instrument_type: str | None = Query(default=None),
    desktop_mode: str | None = Query(default=None, pattern="^(stepwise|replay|paper|real)$"),
    user_id: str = Depends(get_desktop_user_id),
):
    for session in list(sim_svc._sessions.values()):
        if session.user_id != user_id or session.state == sim_svc.SimulationState.ENDED:
            continue
        mode = _desktop_mode(session)
        if desktop_mode and mode != desktop_mode:
            continue
        if not desktop_mode and session.session_type not in ("paper", "stepwise"):
            continue
        if symbol and session.symbol != symbol:
            continue
        if date and session.date != date:
            continue
        if instrument_type and session.instrument_type != instrument_type:
            continue
        return _snapshot(session, user_id)
    return None


@router.get("/{session_id}/snapshot", response_model=DesktopTradingSnapshot)
async def snapshot(session_id: str, user_id: str = Depends(get_desktop_user_id), authorization: str | None = Header(default=None)):
    session = sim_svc.get_session(session_id)
    if session and session.user_id == user_id and session.state != sim_svc.SimulationState.ENDED:
        _require_session(session_id, user_id)
        return _snapshot(session, user_id)
    from app.services.db import get_dynamodb_resource
    record = await asyncio.to_thread(lambda: get_dynamodb_resource().Table('Sessions').get_item(Key={'session_id': session_id}, ConsistentRead=True).get('Item'))
    if record and record.get('user_id') == user_id and record.get('session_type') == 'real':
        verified = get_desktop_user_id(authorization=authorization if isinstance(authorization, str) else None, x_user_id=None)
        if verified != user_id:
            raise HTTPException(404, 'Session not found')
        session = await asyncio.to_thread(sim_svc.rebuild_session_from_db, record, user_id, read_only=True)
        return _snapshot(session, user_id)

    def _load_paper_snapshot():
        record, claim = _saved_desktop_paper(session_id, user_id)
        _reconcile_saved_paper(record, claim)
        return _saved_paper_snapshot(record, user_id)
    return await asyncio.to_thread(_load_paper_snapshot)


@router.get("/{session_id}/events")
async def trading_events(
    session_id: str,
    last_event_id: int | None = Query(default=None),
    last_event_id_header: str | None = Header(default=None, alias="Last-Event-ID"),
    user_id: str = Depends(get_desktop_user_id),
):
    session = _require_session(session_id, user_id)
    cursor = last_event_id if last_event_id is not None else _parse_event_id(last_event_id_header)
    logger.info(
        "desktop_trading_events_connected session_id=%s user_id=%s mode=%s last_event_id=%s",
        session_id, user_id, _desktop_mode(session), cursor if cursor is not None else "-",
    )
    return StreamingResponse(
        _desktop_trading_event_source(session, user_id, cursor),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.post("/{session_id}/stop")
async def stop_stepwise(session_id: str, req: DesktopStopRequest | None = None, user_id: str = Depends(get_desktop_user_id), authorization: str | None = Header(default=None)):
    logger.info("desktop_trading_stop_requested session_id=%s user_id=%s", session_id, user_id)
    session = sim_svc.get_session(session_id)
    if not session:
        from app.services.db import get_dynamodb_resource
        record = await asyncio.to_thread(lambda: get_dynamodb_resource().Table('Sessions').get_item(Key={'session_id': session_id}, ConsistentRead=True).get('Item'))
        if record and record.get('user_id') == user_id and record.get('session_type') == 'real':
            verified = get_desktop_user_id(authorization=authorization if isinstance(authorization, str) else None, x_user_id=None)
            if verified != user_id:
                raise HTTPException(404, 'Session not found')
            from app.services import real_sessions, real_close
            session = await real_sessions.restore_for_close(record, user_id)
            return await real_close.close(session)
    if not session or session.user_id != user_id:
        record, claim = _saved_desktop_paper(session_id, user_id)
        paper_wallet.stop_desktop_session(user_id, record["date"], record["symbol"], session_id,
            expected_generation=req.engine_generation if req else None)
        _reconcile_saved_paper(record, paper_wallet.session_claim(user_id, record["date"], record["symbol"]))
        return {"status": "stopped"}
    if session.session_type == "real":
        from app.services.real_close import close
        return await close(session)
    if _desktop_mode(session) == "paper" and not getattr(session, "desktop_origin", None):
        raise HTTPException(status_code=409, detail="Attached Paper sessions cannot be stopped from desktop; detach this screen instead")
    if getattr(session, "desktop_origin", None) == "desktop_paper":
        _saved_desktop_paper(session_id, user_id)
        paper_wallet.stop_desktop_session(user_id, session.date, session.symbol, session_id,
            expected_generation=req.engine_generation if req else None)
        sim_svc.stop_session(session)
        record, claim = _saved_desktop_paper(session_id, user_id)
        _reconcile_saved_paper(record, claim)
        return {"status": "stopped"}
    if session.session_type == "real":
        from app.services.real_close import close
        return await close(session)
    _flatten_positions_for_stop(session, user_id)
    _mark_desktop_checkpoint(session)
    sim_svc.stop_session(session)
    logger.info("desktop_trading_stopped session_id=%s user_id=%s", session_id, user_id)
    return {"status": "stopped"}


@router.post("/{session_id}/next-bar", response_model=DesktopTradingSnapshot)
async def next_bar(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    if not session.stepwise:
        raise HTTPException(status_code=400, detail="Session is not in stepwise mode")
    if session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=409, detail="Stepwise session has ended")
    previous_index = session.current_bar_index
    session.bar_paused_event.clear()
    session.step_event.set()
    try:
        await asyncio.wait_for(session.bar_paused_event.wait(), timeout=3)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=409, detail="Stepwise trading session did not complete the next bar")
    if session.current_bar_index <= previous_index:
        raise HTTPException(status_code=409, detail="Stepwise trading session did not advance")
    return _snapshot(session, user_id)


@router.post("/{session_id}/orders", response_model=Order)
async def place_order(session_id: str, req: PlaceOrderRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    req.session_id = session_id
    if session.instrument_type == "options" or req.right:
        right = req.right.upper() if req.right else None
        expiry = req.expiry or session.expiry
        strike = req.strike if req.strike is not None else (session.strike_ce if right == "CE" else session.strike_pe if right == "PE" else None)
        contract = _require_registered_contract(session, right, strike, expiry)
        req.right = contract["right"]
        req.strike = contract["strike"]
        req.expiry = contract["expiry"]
    from app.routers.orders import place_order as web_place_order
    return await web_place_order(req)


@router.post("/{session_id}/fill-missing-stoploss")
async def fill_missing_stoploss(session_id: str, req: MissingStoplossRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    req.session_id = session_id
    if req.right:
        contract = _require_registered_contract(session, req.right.upper(), req.strike, req.expiry)
        req.right, req.strike, req.expiry = contract["right"], contract["strike"], contract["expiry"]
        _refresh_contract_quotes(session)
    from app.routers.orders import fill_missing_stoploss as shared_fill
    return await shared_fill(req, user_id)


@router.post("/{session_id}/chart-orders", response_model=Order)
async def place_chart_order(session_id: str, intent: ChartOrderIntent, user_id: str = Depends(get_desktop_user_id)):
    """Place a chart entry without trusting a frontend market price."""
    session = _require_session(session_id, user_id)
    if session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=409, detail="Trading session has ended")
    contract = None
    quote = None
    if intent.right:
        contract = _require_registered_contract(session, intent.right.upper(), intent.strike, intent.expiry)
        if intent.symbol != contract["symbol"]:
            raise HTTPException(status_code=400, detail="Chart contract symbol does not match the attached contract")
        quote = _paper_chart_quote(session, intent, contract, user_id) if session.session_type == "paper" else _refresh_contract_quotes(session).get(contract["contract_key"])
    elif intent.symbol != session.symbol:
        raise HTTPException(status_code=400, detail=f"This desktop trading session is locked to {session.symbol}. Open another screen to use {intent.symbol}.")
    else:
        quote = {"price": float(session.last_price or 0), "timestamp": int(session.current_time or 0), "source": "session_equity"}
    if intent.intent == "market":
        if (not quote or not math.isfinite(float(quote.get("price", 0)))
                or float(quote.get("price", 0)) <= 0 or int(quote.get("timestamp", 0)) <= 0):
            raise HTTPException(status_code=409, detail="No authoritative quote is available for this chart contract")
        if session.session_type in ("sim", "stepwise") and int(quote["timestamp"]) > int(session.current_time or 0):
            raise HTTPException(status_code=409, detail="The chart quote is ahead of the replay clock")
        quote_price = float(quote["price"])
        from app.services.execution_price_service import limit_price
        entry_price = limit_price(intent.side, quote_price, float(get_settings(user_id).get("target_deviation_pct", 0.01)))
        order_type = OrderType.LIMIT
    else:
        if intent.price is None:
            raise HTTPException(status_code=422, detail="A chart-selected price is required for limit and target orders")
        quote_price = float(intent.price)
        entry_price = float(intent.price)
        order_type = OrderType.LIMIT if intent.intent == "limit" else OrderType.TARGET

    if intent.entry_sl_price is not None and (
        (intent.side == TradeSide.BUY and intent.entry_sl_price >= quote_price)
        or (intent.side == TradeSide.SELL and intent.entry_sl_price <= quote_price)
    ):
        raise HTTPException(status_code=400, detail="Long stop must be below chart entry; short stop must be above chart entry")

    req = PlaceOrderRequest(
        market_order=intent.intent == "market",
        execute_immediately=intent.intent == "market" and session.session_type == "real",
        session_id=session_id,
        side=intent.side,
        order_type=order_type,
        limit_price=entry_price if order_type == OrderType.LIMIT else None,
        trigger_price=entry_price if order_type == OrderType.TARGET else None,
        quantity=intent.quantity,
        funds_ratio_pct=intent.funds_ratio_pct,
        risk_pct=intent.risk_pct,
        target_profit_pct=intent.target_profit_pct,
        sizing_target_price=intent.sizing_target_price,
        entry_sl_price=intent.entry_sl_price,
        group_id=intent.group_id,
        target_deviation_pct=intent.target_deviation_pct,
        quote_price=quote_price,
        quote_timestamp=int(quote["timestamp"]) if quote else int(session.current_time or 0),
        quote_source=str(quote["source"]) if quote else "chart_selected",
        right=contract["right"] if contract else None,
        strike=contract["strike"] if contract else None,
        expiry=contract["expiry"] if contract else None,
    )
    if contract:
        req.right = contract["right"]
        req.strike = contract["strike"]
        req.expiry = contract["expiry"]
    from app.routers.orders import place_order as web_place_order
    logger.info("desktop_chart_order session_id=%s contract=%s intent=%s side=%s entry_price=%.2f quote_price=%.2f quote_source=%s quote_timestamp=%s", session_id, contract["contract_key"] if contract else session.symbol, intent.intent, intent.side.value, entry_price, quote_price, req.quote_source, req.quote_timestamp)
    if intent.target_profit_pct is not None and contract and session.session_type == 'paper':
        # Publish the server-validated chart quote for shared sizing; never use
        # the legacy active strike's premium for another attached chart.
        _quote_registry(session)[contract['contract_key']] = quote
    order = await web_place_order(req)
    if session.session_type in ("paper", "sim", "stepwise") and intent.intent == "market":
        # The placement quote is authoritative for this chart order. Restrict the
        # immediate check to the new order so unrelated limits and stops still
        # execute only on their own incoming ticks.
        # A historical quote can precede the current cursor. Execution happens
        # now; retain the observation time in quote_timestamp without rewinding
        # the replay/group clock or backdating the trade.
        timestamp = int(quote["timestamp"]) if session.session_type == "paper" else int(session.current_time)
        tick = {
            "type": "tick", "time": timestamp, "close": quote_price,
            "open": quote_price, "high": quote_price, "low": quote_price,
            "source": quote["source"], "right": contract["right"] if contract else None,
            **(contract or {}),
        }
        for event in sim_svc._emit_tick_and_check_orders(session, tick, contract["right"] if contract else None, only_order_id=order.order_id):
            session.queue.put_nowait(json.dumps(event))
        logger.info("desktop_market_checked session_id=%s mode=%s order_id=%s status=%s execution_time=%s quote_timestamp=%s", session_id, session.session_type, order.order_id, order.status.value, timestamp, quote["timestamp"])
    return order


@router.patch("/{session_id}/orders/bulk-convert")
async def bulk_convert(session_id: str, req: BulkChartConvertRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing
    enforce_order_timing(session, exit_edit=True)  # closing orders only, with or without merge
    right, strike, expiry = _target_scope(session, req.right, req.strike, req.expiry)
    closing_orders = _closing_orders(session, right, strike, expiry)
    if not closing_orders:
        return {"converted": 0, "orders": []}
    from app.routers.orders import _bulk_convert_merge_aware
    result = await _bulk_convert_merge_aware(session, closing_orders, req.new_order_type, req.price, merge=req.merge)
    cancelled_ids = set(result.get("cancelled_order_ids") or [])
    for order in result["orders"]:
        if order.order_id in cancelled_ids:
            continue
        if not order.broker_conversion:
            _emit_order_converted(session, order)
    return result


@router.patch("/{session_id}/orders/bulk-update-sl")
async def bulk_update_sl(session_id: str, req: BulkChartUpdateSLRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing
    enforce_order_timing(session, exit_edit=True)  # only pending closing stoplosses are touched
    right, strike, expiry = _target_scope(session, req.right, req.strike, req.expiry)
    closing_orders = [order for order in _closing_orders(session, right, strike, expiry) if order.is_stoploss]
    if not closing_orders:
        return {"updated": 0, "orders": []}
    from app.routers.orders import _bulk_update_sl_merge_aware
    result = await _bulk_update_sl_merge_aware(session, closing_orders, req.trigger_price, merge=req.merge)
    cancelled_ids = set(result.get("cancelled_order_ids") or [])
    for order in result["orders"]:
        if order.order_id in cancelled_ids:
            continue
        _emit_order_event(session, {
            "type": "order_updated",
            "order_id": order.order_id,
            "trigger_price": order.trigger_price,
            "limit_price": order.limit_price,
            "is_stoploss": order.is_stoploss,
        })
    return result


@router.patch("/{session_id}/orders/{order_id}", response_model=Order)
async def update_order(session_id: str, order_id: str, req: UpdateOrderRequest, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    from app.routers.orders import update_order as web_update_order
    return await web_update_order(order_id, req, session_id=session_id)


@router.delete("/{session_id}/orders/{order_id}", response_model=Order | None)
async def cancel_order(session_id: str, order_id: str, force: bool = False, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    from app.routers.orders import cancel_order as web_cancel_order
    return await web_cancel_order(order_id, session_id=session_id, force=force)


@router.post("/{session_id}/orders/{order_id}/convert", response_model=Order)
async def convert_order(session_id: str, order_id: str, req: ConvertOrderRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    req.session_id = session_id
    from app.routers.orders import convert_order as web_convert_order
    return await web_convert_order(order_id, req)


@router.post("/{session_id}/strategies/start", response_model=StrategyResponse)
async def start_strategy(session_id: str, req: DesktopStartStrategyRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    req.session_id = session_id
    if req.strategy_type.value in ("UnderlyingTargetProfit", "UnderlyingStoploss"):
        req.contract_scope = "all_right"
    contract = None
    if req.right:
        right = req.right.upper()
        requested_strike = getattr(req, "strike", None)
        requested_expiry = getattr(req, "expiry", None)
        strike = requested_strike if requested_strike is not None else session.strike_ce if right == "CE" else session.strike_pe if right == "PE" else None
        if req.contract_scope == 'all_right' and requested_strike is None:
            opened = [c for c in trading_service.get_open_option_contracts(session_id, session.symbol) if c['right'] == right]
            if opened and _position_for(session, right, strike, req.expiry or session.expiry).side == 'FLAT':
                chosen = sorted(opened, key=lambda c: (c['expiry'], c['strike']))[0]
                strike, req.expiry = chosen['strike'], chosen['expiry']
        contract = _require_registered_contract(session, right, strike, req.expiry or session.expiry)
        if requested_strike is not None and req.strategy_type.value in ("BreakEven", "AggressiveStoploss", "TargetProfit", "LockProfit", "RiskFreeTarget", "UnderlyingTargetProfit", "UnderlyingStoploss"):
            position = _position_for(session, right, contract["strike"], contract["expiry"])
            if position.side == "FLAT":
                raise HTTPException(status_code=400, detail=f"{req.strategy_type.value} requires an open position in {right} {contract['strike']}")
    if contract:
        req.strike, req.expiry = contract["strike"], contract["expiry"]
    from app.routers.strategies import start_strategy as web_start_strategy
    response = web_start_strategy(req, user_id=user_id)
    replaced = (response.replaced_strategy_ids if isinstance(response, StrategyResponse) else response.get("replaced_strategy_ids")) or []
    if contract:
        strategy_id = response.strategy_id if isinstance(response, StrategyResponse) else response.get("strategy_id")
        instance = next((item for item in strategy_service.list_running(session_id) if item.strategy_id == strategy_id), None)
        if instance:
            instance.metadata.update({
                "desktop_contract_key": contract["contract_key"],
                "desktop_strike": contract["strike"],
                "desktop_expiry": contract["expiry"],
            })
            strategy_service._write_strategy_to_db(instance)
            return _strategy_response(instance).model_copy(update={"replaced_strategy_ids": list(replaced)})
    return response


@router.post("/{session_id}/strategies/cancel-all")
async def cancel_all_strategies(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    from app.routers.strategies import cancel_all_strategies as web_cancel_all
    return web_cancel_all(CancelAllStrategiesRequest(session_id=session_id), user_id=user_id)


@router.post("/{session_id}/strategies/{strategy_id}/cancel")
async def cancel_strategy(session_id: str, strategy_id: str, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    from app.routers.strategies import cancel_strategy as web_cancel_strategy
    return web_cancel_strategy(strategy_id, CancelAllStrategiesRequest(session_id=session_id), user_id=user_id)


@router.patch("/{session_id}/strategies/{strategy_id}/price")
async def update_strategy_price(session_id: str, strategy_id: str, req: UpdateStrategyPriceRequest, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    req.session_id = session_id
    from app.routers.strategies import update_strategy_price as web_update_price
    return web_update_price(strategy_id, req, user_id=user_id)


@router.patch("/{session_id}/strategies/{strategy_id}/size")
async def update_strategy_size(session_id: str, strategy_id: str, req: UpdateTargetProfitSizeRequest, user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    req.session_id = session_id
    from app.routers.strategies import update_target_profit_size
    return update_target_profit_size(strategy_id, req, user_id=user_id)


@router.patch("/{session_id}/strategies/{strategy_id}/target-profit")
async def update_target_profit(session_id: str, strategy_id: str, req: UpdateTargetProfitRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.services.guardrail_service import enforce_order_timing, is_exit_strategy
    enforce_order_timing(session, exit_edit=is_exit_strategy(session_id, strategy_id))
    req.session_id = session_id
    found = strategy_service.update_target_profit(
        session_id, strategy_id, req.target_profit_value, req.target_profit_is_pct
    )
    if not found:
        raise HTTPException(status_code=404, detail="TargetProfit strategy not found or not running")
    return {
        "updated": strategy_id,
        "target_profit_value": req.target_profit_value,
        "target_profit_is_pct": req.target_profit_is_pct,
    }


@router.post("/{session_id}/flatten")
async def flatten(session_id: str, req: FlattenRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    if req.right and req.strike is not None and req.expiry:
        targets = [_require_registered_contract(session, req.right.upper(), req.strike, req.expiry)]
    elif req.right is None:
        targets = _position_targets(session)
    else:
        targets = [{"right": right, "strike": None, "expiry": None} for right in (["CE", "PE"] if session.instrument_type == "options" and req.right is None else [req.right])]
    result = {"converted": [], "created": [], "cancelled": []}
    for target in targets:
        right = target.get("right")
        strike = target.get("strike")
        expiry = target.get("expiry")
        position = _position_for(session, right, strike, expiry)
        if position.side == "FLAT" or position.quantity <= 0:
            continue
        exit_side = TradeSide.SELL if position.side == "LONG" else TradeSide.BUY
        price = _last_price_for_right(session, right, strike, expiry)
        if price <= 0:
            continue
        from app.services.execution_price_service import gap_for, limit_price
        market_gap = gap_for(user_id) if session.session_type == "real" else req.emergency_offset_pct
        emergency_price = limit_price(exit_side, price, market_gap) if session.session_type == "real" else round(price * (1 - market_gap if exit_side == TradeSide.SELL else 1 + market_gap), 2)
        closers = _closing_orders(session, right, strike, expiry)
        if closers:
            for order in closers:
                from app.routers.orders import _convert_with_broker_async
                converted = await _convert_with_broker_async(session, order, OrderType.LIMIT, emergency_price)
                if converted:
                    if session.session_type == "real":
                        converted.market_order = True
                        converted.execution_gap_pct = market_gap
                        converted.quote_price = price
                        order_service._write_order_to_db(converted)
                    result["converted"].append(converted.model_dump(mode="json"))
                    if not converted.broker_conversion:
                        _emit_order_converted(session, converted)
        else:
            created = order_service.place_order(
                session_id=session_id,
                symbol=session.symbol,
                side=exit_side,
                order_type=OrderType.LIMIT,
                quantity=position.quantity,
                created_at=int(session.current_time) if session.current_time else 0,
                trading_date=session.date,
                limit_price=emergency_price,
                market_order=session.session_type == "real",
                quote_price=price,
                right=right,
                strike=strike if strike is not None else session.strike_ce if right == "CE" else session.strike_pe if right == "PE" else None,
                expiry=expiry if expiry is not None else session.expiry,
                user_id=user_id,
                source=_desktop_source(session),
                is_stoploss=True,
                margin_rate=EQUITY_MIS_MARGIN_RATE if right is None and session.instrument_type == "equity" else 1.0,
                wallet_ledger_id=session.wallet_ledger_id,
                wallet_ledger_kind="paper" if session.session_type == "paper" else "real" if session.session_type == "real" else _ledger_kind_of(session.wallet_ledger_id),
            )
            if session.session_type == "real":
                try:
                    sim_svc._register_kotak_sl_for_order(session, created, asyncio.get_running_loop())
                except Exception as exc:
                    order_service.cancel_order(session_id, created.order_id, session.date)
                    raise HTTPException(status_code=502, detail=f"Broker exit placement failed: {exc}") from exc
            result["created"].append(created.model_dump(mode="json"))
            _emit_order_event(session, {
                "type": "order_placed",
                "order_id": created.order_id,
                "session_id": created.session_id,
                "user_id": created.user_id,
                "symbol": created.symbol,
                "side": created.side.value,
                "order_type": created.order_type.value,
                "quantity": created.quantity,
                "trigger_price": created.trigger_price,
                "limit_price": created.limit_price,
                "status": created.status.value,
                "created_at": created.created_at,
                "filled_at": created.filled_at,
                "filled_price": created.filled_price,
                "is_stoploss": created.is_stoploss,
                "right": created.right,
                "strike": created.strike,
                "expiry": created.expiry,
            })
    result["snapshot"] = _snapshot(session, user_id).model_dump(mode="json")
    return result


@router.get("/{session_id}/wallet")
def wallet(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    return {"user_id": user_id, "date": session.date, "balance": wallet_service.get_ledger_balance(user_id, session.date, session.wallet_ledger_id)}


@router.get("/wallet")
async def pre_session_wallet(
    date: str = Query(...),
    desktop_mode: str = Query(default="replay", pattern="^(paper|replay|stepwise|real)$"),
    user_id: str = Depends(get_desktop_user_id),
):
    """Return the wallet balance that the next desktop run will use."""
    if desktop_mode == "real":
        from app.dependencies import require_real_trading_access
        from app.services import execution_broker
        require_real_trading_access(user_id)
        try:
            settings = await asyncio.to_thread(get_settings, user_id, strict=True)
            broker = execution_broker.get_service(settings["real_execution_broker"])
            balance = await asyncio.to_thread(broker.get_funds)
        except Exception as exc:
            logger.warning("desktop real wallet read failed user_id=%s error=%s", user_id, exc)
            raise HTTPException(status_code=502, detail=f"Could not read broker funds: {exc}") from exc
        return {"user_id": user_id, "date": date, "balance": balance, "locked": True, "reset_reason": "Real broker funds are read-only"}
    from app.services.practice_wallets import read, blocked, kind_for
    ledger_kind = kind_for(date, desktop_mode)
    balance = float((await asyncio.to_thread(read, user_id, date, ledger_kind))["current_balance"])
    reason = await asyncio.to_thread(blocked, user_id, date, ledger_kind)
    return {"user_id": user_id, "date": date, "balance": balance, "locked": bool(reason), "reset_reason": reason}


@router.post("/wallet/reset")
async def reset_pre_session_wallet(
    req: WalletResetRequest,
    date: str = Query(...),
    desktop_mode: str = Query(default="replay", pattern="^(paper|replay|stepwise|real)$"),
    user_id: str = Depends(get_desktop_user_id),
):
    """Set the wallet for the next desktop trading run."""
    if desktop_mode == "real":
        raise HTTPException(status_code=403, detail="Real broker funds cannot be reset")
    from app.services.practice_wallets import reset
    from app.services.practice_wallets import kind_for
    kind = kind_for(date, desktop_mode)
    balance = await asyncio.to_thread(reset, user_id, date, kind, req.amount)
    return {"user_id": user_id, "date": date, "balance": balance, "locked": False}



@router.post("/{session_id}/wallet/reset")
async def reset_wallet(session_id: str, req: WalletResetRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    if session.session_type == "real":
        raise HTTPException(403, "Real broker funds cannot be reset")
    if session.state != sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=409, detail="Wallet cannot be changed during an active desktop session")
    from app.services.practice_wallets import reset, ledger_kind_of
    balance = await asyncio.to_thread(reset, user_id, session.date, "paper" if session.session_type == "paper" else ledger_kind_of(session.wallet_ledger_id), req.amount)
    return {"user_id": user_id, "date": session.date, "balance": balance}


@router.get("/{session_id}/trade-labels")
async def trade_labels(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    return _desktop_label_state(_readable_session(session_id, user_id))


DEEP_DIVE_STATS_TIMEOUT_SECONDS = 2.0


async def _deep_dive_stats(user_id: str) -> list[dict]:
    """The Deep Dive percentages beside the Expected Pattern. Optional and bounded: a slow or failing read gives an empty
    list and never delays or fails the label values (or a save, which does not use this route)."""
    try:
        from app.services import deep_dive_service
        return await asyncio.wait_for(asyncio.to_thread(deep_dive_service.stats_all, user_id), DEEP_DIVE_STATS_TIMEOUT_SECONDS)
    except Exception:
        logger.warning("desktop trade-label deep dive stats unavailable user_id=%s", user_id, exc_info=True)
        return []


@router.get("/trade-labels/metadata", response_model=DesktopLabelMetadata)
async def trade_label_metadata(user_id: str = Depends(get_desktop_user_id)):
    from app.services import pattern_logger_service, trade_label_service
    metadata = DesktopLabelMetadata(
        categories=pattern_logger_service.list_category_names(user_id),
        strategies=pattern_logger_service.list_strategy_names(user_id),
        entry_tags=trade_label_service.list_entry_tags(user_id),
        exit_tags=trade_label_service.list_exit_tags(user_id),
        deep_dive=await _deep_dive_stats(user_id),
    )
    logger.info(
        "desktop trade-label metadata loaded user_id=%s categories=%d strategies=%d entry_tags=%d exit_tags=%d",
        user_id,
        len(metadata.categories),
        len(metadata.strategies),
        len(metadata.entry_tags),
        len(metadata.exit_tags),
    )
    return metadata


@router.post("/{session_id}/trade-labels")
async def save_trade_label(session_id: str, req: DesktopTradeLabelRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _readable_session(session_id, user_id)
    _desktop_label_state(session)  # validates the session before writing
    from app.services import trade_label_service
    saved = trade_label_service.save_labels(session_id, [req.model_dump()], user_id)
    return {"label": saved[0] if saved else None, **_desktop_label_state(session)}


# ── Phase 23 behavior questions / marks (in-session + Settings) ───────────────
# Same service as /api/behavior; desktop uses the bearer identity and the
# in-session ownership rules of the label routes above.

class DesktopBehaviorMarksRequest(ContractModel):
    round_trip_index: int = Field(ge=0)
    answers: dict[str, bool]


@router.get("/behavior/questions", response_model=behavior_api.QuestionsResponse)
async def desktop_behavior_questions(include_archived: bool = False, user_id: str = Depends(get_desktop_user_id)):
    return {"questions": await behavior_api._run(behavior_svc.list_questions, user_id, include_archived)}


@router.post("/behavior/questions", response_model=behavior_api.QuestionOut)
async def desktop_add_behavior_question(req: behavior_api.QuestionIn, user_id: str = Depends(get_desktop_user_id)):
    return await behavior_api._run(behavior_svc.add_question, user_id, req.text, req.kind)


@router.post("/behavior/questions/{question_id}/update", response_model=behavior_api.QuestionOut)
async def desktop_update_behavior_question(question_id: str, req: behavior_api.QuestionUpdateIn, user_id: str = Depends(get_desktop_user_id)):
    return await behavior_api._run(behavior_svc.update_question, user_id, question_id, req.text)


@router.post("/behavior/questions/{question_id}/archive", response_model=behavior_api.QuestionOut)
async def desktop_archive_behavior_question(question_id: str, user_id: str = Depends(get_desktop_user_id)):
    return await behavior_api._run(behavior_svc.archive_question, user_id, question_id)


@router.post("/behavior/questions/{question_id}/restore", response_model=behavior_api.QuestionOut)
async def desktop_restore_behavior_question(question_id: str, user_id: str = Depends(get_desktop_user_id)):
    return await behavior_api._run(behavior_svc.restore_question, user_id, question_id)


@router.get("/{session_id}/behavior-marks", response_model=behavior_api.MarksResponse)
async def desktop_behavior_marks(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    _readable_session(session_id, user_id)
    return {"marks": await behavior_api._run(behavior_svc.get_marks, session_id)}


@router.post("/{session_id}/behavior-marks", response_model=behavior_api.MarksResponse)
async def desktop_save_behavior_marks(session_id: str, req: DesktopBehaviorMarksRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _readable_session(session_id, user_id)
    if session.session_type not in ("stepwise", "sim", "paper", "real"):
        raise HTTPException(status_code=409, detail="Behavior labels are unavailable for this desktop session")
    from app.services import trade_label_service
    record = await asyncio.to_thread(trade_label_service._load_session, session_id)
    if not record or record.get("user_id") != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"marks": await behavior_api._run(behavior_svc.set_marks, user_id, record, req.round_trip_index, req.answers)}


@router.get("/settings/current")
async def get_desktop_settings(user_id: str = Depends(get_desktop_user_id)):
    return get_settings(user_id, strict=True)


@router.put("/settings/current")
async def update_desktop_settings(req: DesktopSettingsUpdateRequest, user_id: str = Depends(get_desktop_user_id)):
    try:
        return update_settings(user_id, req.settings.model_dump(exclude_none=True))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _guardrail_snapshot(session):
    from app.services.guardrail_service import check_guardrails, guardrail_flags, timing_window_status
    blocked, reason = check_guardrails(session)
    if blocked:
        reason = getattr(session, "guardrail_last_reason", reason)
    timing_enabled = getattr(session, "guardrail_timing_enabled", False) is True
    allowed_now, opens_in = timing_window_status(session) if timing_enabled else (True, 0)
    rect = getattr(session, "block_rect", None)
    from app.services.guardrail_service import chart_guardrails_state
    return {"blocked": blocked, "reason": reason, "active": guardrail_flags(session),
            "block_rect": rect if isinstance(rect, dict) else None,
            "chart_guardrails": chart_guardrails_state(session),
            "timing": {"enabled": timing_enabled, "interval_min": int(getattr(session, "guardrail_timing_interval_min", 3)),
                       "window_secs": int(getattr(session, "guardrail_timing_window_secs", 10)),
                       "exit_edits": getattr(session, "guardrail_timing_exit_edits_enabled", False) is True,
                       "allowed_now": allowed_now, "seconds_to_window": opens_in},
            "type": "BAN" if session.guardrail_ban_active else getattr(session, "guardrail_last_type", "BLOCK"),
            "ban_active": session.guardrail_ban_active,
            "block_until_bar": session.guardrail_block_until_bar,
            "settings": GuardRailSettingsResponse(**{
                key: getattr(session, key, field.default) for key, field in GuardRailSettingsResponse.model_fields.items()
            }).model_dump()}


@router.get("/guardrails/settings")
async def desktop_guardrail_settings(user_id: str = Depends(get_desktop_user_id)):
    from app.routers.guardrails import get_settings as shared_settings
    return shared_settings(user_id)


@router.put("/guardrails/settings")
async def desktop_save_guardrails(req: GuardRailSettingsUpdateRequest, user_id: str = Depends(get_desktop_user_id)):
    from app.routers.guardrails import update_settings as shared_update
    return shared_update(req, user_id)


@router.put("/{session_id}/guardrails/active")
async def desktop_set_guardrails(session_id: str, req: SessionGuardrailToggleRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.routers.guardrails import toggle_session_guardrails
    toggle_session_guardrails(session, req.guardrails)
    return {"snapshot": _snapshot(session, user_id)}


@router.put("/{session_id}/guardrails/averaging")
async def desktop_set_averaging(session_id: str, req: ChartAveragingRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.routers.guardrails import set_chart_averaging
    set_chart_averaging(session, req)
    return {"snapshot": _snapshot(session, user_id)}


@router.put("/{session_id}/guardrails/bar-lock")
async def desktop_arm_bar_lock(session_id: str, req: BarLockRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.routers.guardrails import set_bar_lock
    set_bar_lock(session, req)
    return {"snapshot": _snapshot(session, user_id)}


@router.put("/{session_id}/guardrails/block-rect")
async def desktop_draw_block_rect(session_id: str, req: BlockRectRequest, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.routers.guardrails import draw_block_rect
    draw_block_rect(session, req)
    return {"snapshot": _snapshot(session, user_id)}


@router.delete("/{session_id}/guardrails/block-rect")
async def desktop_clear_block_rect(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    from app.routers.guardrails import remove_block_rect
    remove_block_rect(session)
    return {"snapshot": _snapshot(session, user_id)}


@router.post("/{session_id}/guardrails/block")
async def desktop_block(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    session = _require_session(session_id, user_id)
    if session.guardrail_ban_active:
        raise HTTPException(status_code=409, detail="BAN guardrail is already active")
    from app.services.guardrail_service import trigger_block
    reason, until_bar = trigger_block(session)
    return {"reason": reason, "until_bar": until_bar, "snapshot": _snapshot(session, user_id)}


@router.post("/{session_id}/orders/{order_id}/split", response_model=list[Order])
async def split_order(session_id: str, order_id: str,
                      req: SplitOrderRequest,
                      user_id: str = Depends(get_desktop_user_id)):
    _require_session(session_id, user_id)
    from app.routers.orders import split_order as web_split_order
    return await web_split_order(order_id, req, session_id=session_id, user_id=user_id)


@router.get("/broker/status")
async def real_broker_status(user_id: str = Depends(preparation_user_id)):
    from app.dependencies import require_real_trading_access
    from app.routers.execution_brokers import status_for
    require_real_trading_access(user_id)
    return await status_for(user_id)

@router.post("/{session_id}/broker-refresh")
async def refresh_real(session_id: str, user_id: str = Depends(preparation_user_id)):
    from app.services import real_broker_state, execution_broker
    session = _require_session(session_id, user_id)
    if session.session_type != 'real':
        raise HTTPException(400, 'Real session required')
    evidence = await real_broker_state.refresh(session, execution_broker.get_service(session))
    snapshot = _snapshot(session, user_id)
    snapshot.broker_state_version = evidence.get("state_version")
    snapshot.broker_state_generation = evidence.get("state_generation")
    snapshot.broker_orders = evidence["orders"]
    snapshot.broker_snapshot_revision = evidence["snapshot_revision"]
    return snapshot

@router.get("/{session_id}/close-summary")
async def real_summary(session_id: str, user_id: str = Depends(preparation_user_id)):
    from app.services import real_close
    session = sim_svc.get_session(session_id)
    if session:
        return real_close.summary(_require_session(session_id, user_id))
    from app.services.db import get_dynamodb_resource
    record = await asyncio.to_thread(lambda: get_dynamodb_resource().Table('Sessions').get_item(Key={'session_id': session_id}, ConsistentRead=True).get('Item'))
    if not record or record.get('user_id') != user_id or record.get('session_type') != 'real':
        raise HTTPException(404, 'Real session not found')
    return real_close.summary(sim_svc.rebuild_session_from_db(record, user_id, read_only=True))

@router.post("/{session_id}/done-for-day")
async def done_real_day(session_id: str, user_id: str = Depends(preparation_user_id)):
    from app.services import real_trading_day
    session = _require_session(session_id, user_id)
    if session.session_type != 'real':
        raise HTTPException(400, 'Real session required')
    if session.date != real_trading_day.market_date():
        raise HTTPException(409, 'Close the previous-day session before finishing today')
    return await real_trading_day.done_for_day(user_id)


class DesktopEventSnapshot(ContractModel):
    event_id: str = Field(min_length=1, max_length=150)
    event: dict


def _snapshot_summary(session, state: DesktopTradingSnapshot) -> dict:
    """Summary-bar fields the shared snapshot viewer reads, defined exactly as on the website."""
    from app.services.snapshot_legacy import summarize_positions
    legs = []
    for item in _position_targets(session):
        position = _position_for(session, item["right"], item["strike"], item["expiry"])
        if position.side == "FLAT":
            continue
        price = _last_price_for_right(session, item["right"], item["strike"], item["expiry"])
        mark = price if price > 0 else position.avg_entry_price  # unquoted contract stays at entry
        direction = 1 if position.side == "LONG" else -1
        legs.append({"side": position.side, "quantity": position.quantity, "avg_entry_price": position.avg_entry_price,
                     "pnl": direction * (mark - position.avg_entry_price) * position.quantity})
    capital = float(session.session_capital or 0)
    summary = summarize_positions(capital, legs)
    keys = ("trade_id", "expiry", "commission", "side", "price", "timestamp", "right", "strike", "underlying_price", "quantity")
    session_trades = [trade.model_dump(mode="json") for trade in trading_service.get_trades(session.session_id)]
    return {**summary, "cash_balance": state.wallet_balance,
            "filled_trades": [{k: t.get(k) for k in keys if k in t} for t in session_trades]}


def _snapshot_moment(req_event: dict, current_time: int) -> tuple[int, int]:
    """(timestamp, seq): pin to the event's own fill time and stream cursor when it carries them."""
    details = req_event.get("details") if isinstance(req_event.get("details"), dict) else {}
    filled_at = details.get("filled_at")
    timestamp = int(filled_at) if isinstance(filled_at, (int, float)) and 0 < filled_at <= current_time else current_time
    cursor = details.get("event_id")
    return timestamp, int(cursor) if isinstance(cursor, (int, float)) else 0


def _snapshot_description(event: dict) -> str | None:
    """Website-style wording for a raw stream event, so a snapshot reads the same from either app."""
    from app.services.snapshot_legacy import describe_event
    details = event.get("details") if isinstance(event.get("details"), dict) else {}
    return describe_event({"type": event.get("type"), **details})


@router.post('/{session_id}/event-snapshots')
async def capture_event_snapshot(session_id: str, req: DesktopEventSnapshot, user_id: str = Depends(preparation_user_id)):
    from app.routers.snapshots import SnapshotPayload, store_snapshot
    session = _require_session(session_id, user_id)
    state = _snapshot(session, user_id)
    if state.current_time <= 0:
        raise HTTPException(409, 'No observed trading clock is available for a snapshot')
    timestamp, seq = _snapshot_moment(req.event, state.current_time)
    summary = _snapshot_summary(session, state)
    event = {**req.event, "description": _snapshot_description(req.event) or req.event.get("description")}
    return await store_snapshot(SnapshotPayload(event_id=req.event_id, session_id=session_id, user_id=user_id,
        symbol=session.symbol, date=session.date, instrument_type=session.instrument_type, session_type=session.session_type,
        timestamp=timestamp, event=event, snapshot={
            'current_price': state.current_price, 'current_price_ce': state.current_price_ce, 'current_price_pe': state.current_price_pe,
            'bar_time': timestamp // 180 * 180, 'bar_ohlc': None,
            'position': state.positions['equity'], 'position_ce': state.positions['CE'], 'position_pe': state.positions['PE'],
            'positions_by_contract': state.positions_by_contract, 'contract_quotes': state.contract_quotes,
            'session_capital': session.session_capital,
            'session_pnl': state.pnl['day'], 'session_pnl_pct': state.pnl['day_pct'],
            'open_orders': [o.model_dump(mode='json') for o in state.open_orders],
            'execution_broker': session.execution_broker if session.session_type == 'real' else None,
            # Fields the shared viewer and candle reconstruction need to render CE/PE tabs and charts.
            'strike_ce': session.strike_ce, 'strike_pe': session.strike_pe, 'expiry': session.expiry,
            'quantity_mode': 'quantity', 'event_timestamp': int(time.time()),
            'seq': seq, 'capture_v': 2,
            **summary,
        }), user_id=user_id)


@router.get('/real-day-status')
async def real_day_status(user_id: str = Depends(preparation_user_id)):
    from app.dependencies import require_real_trading_access
    from app.services.real_trading_day import state, monitor
    require_real_trading_access(user_id)
    status = await asyncio.to_thread(state, user_id)
    if status['state'] in ('closing', 'done'):
        monitor(user_id)
    return status


@router.post("/broker/{session_id}/allocation")
async def change_real_allocation(session_id: str, req: RealAllocationRequest, user_id: str = Depends(get_desktop_user_id)):
    from app.dependencies import require_real_trading_access
    from app.routers.execution_brokers import change_allocation
    require_real_trading_access(user_id)
    return await change_allocation(session_id, req, user_id)


@router.post("/broker/{session_id}/reconcile")
async def reconcile_real_book(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    from app.dependencies import require_real_trading_access
    require_real_trading_access(user_id)
    from app.routers.execution_brokers import reconcile
    return await reconcile(session_id, user_id)


@router.post("/broker/{session_id}/stop")
async def close_real_book(session_id: str, user_id: str = Depends(get_desktop_user_id), req: CloseRequest | None = None):
    from app.dependencies import require_real_trading_access
    require_real_trading_access(user_id)
    from app.routers.execution_brokers import stop
    return await stop(session_id, user_id, req)


@router.post("/broker/{session_id}/heartbeat")
async def real_day_heartbeat(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    from app.services.real_day_recovery import heartbeat
    return await heartbeat(user_id, session_id)


@router.post("/broker/{session_id}/recover")
async def recover_real_day(session_id: str, user_id: str = Depends(get_desktop_user_id)):
    from app.services.real_day_recovery import recover
    response = await recover(user_id, session_id)
    return _snapshot(_require_session(response.session_id, user_id), user_id)
