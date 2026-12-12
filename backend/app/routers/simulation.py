from app.services.instrument_identity import strike_number
import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Callable
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from app.models.schemas import (
    SimulationStartRequest,
    SimulationStartResponse,
    SimulationControlRequest,
    SimulationStatusResponse,
    SimulationState,
    UpdatePaneStrikeRequest,
    ReselectStrikeRequest,
    SessionGroupResponse,
    SessionGroupMember,
    RenameSessionGroupMemberRequest,
)
from app.services import simulation as sim_svc
from app.config import SUPPORTED_SYMBOLS
from app.dependencies import get_request_user_id
from app.config import LOT_SIZES

logger = logging.getLogger(__name__)

from app.services.historical_data_service import historical_request_scope

router = APIRouter(prefix="/api/simulation", tags=["simulation"], dependencies=[Depends(historical_request_scope)])


def _session_response(session, group=None) -> SimulationStartResponse:
    group = group or (session.group_id and __import__("app.services.session_group_service", fromlist=["get_group"]).get_group(session.group_id, session.user_id))
    return SimulationStartResponse(
        real_closing=bool(getattr(session, "real_closing", False)),
        session_id=session.session_id, symbol=session.symbol, date=session.date,
        start_time=session.start_time, speed=session.speed, session_capital=session.session_capital,
        instrument_type=session.instrument_type, strike=session.strike, expiry=session.expiry,
        right=session.right, strike_ce=session.strike_ce, strike_pe=session.strike_pe,
        brokerage_per_order=session.brokerage_per_order, session_type=session.session_type,
        state=session.state, stepwise=session.stepwise,
        execution_broker=session.execution_broker if session.session_type == "real" else None,
        broker_account_id=getattr(session, "broker_account_id", None),
        trading_style=getattr(session, "trading_style", "intraday"), portfolio_id=getattr(session, "portfolio_id", None),
        total_bars=session.total_bars if session.stepwise else None,
        group_id=session.group_id, clock_family=group.get("clock_family") if group else None,
        group_state=group.get("state") if group else None,
        group_current_time=group.get("current_time") if group else None,
        session_alias=session.session_alias, wallet_ledger_id=session.wallet_ledger_id,
        practice=({"category": session.practice["category"], "strategy": session.practice["strategy"]} if getattr(session, "practice", None) else None),
        lot_size=LOT_SIZES.get(session.symbol, 1) if session.instrument_type == "options" else 1,
    )


def _group_response(group: dict) -> SessionGroupResponse:
    members = []
    for member in group.get("members", []):
        session = sim_svc.get_session(member["session_id"])
        members.append(SessionGroupMember(**member, state=session.state if session else None))
    return SessionGroupResponse(group_id=group["group_id"], date=group["date"],
        clock_family=group["clock_family"], state=group["state"], speed=group["speed"],
        current_time=group.get("current_time"), strategy_interval_secs=group.get("strategy_interval_secs"), members=members)


def _has_live_group_session(group: dict) -> bool:
    for session_id in group.get("member_session_ids", []):
        session = sim_svc.get_session(session_id)
        if session and session.state != sim_svc.SimulationState.ENDED:
            return True
    return False


def _active_group_with_live_sessions(group: dict | None) -> dict | None:
    if not group:
        return None
    if _has_live_group_session(group):
        return group
    try:
        from app.services import session_group_service as groups
        groups.update_clock(group, state="ended")
    except Exception:
        logger.exception("Could not end stale session group %s", group.get("group_id"))
    return None


def _delete_existing_context_sessions(user_id: str, date: str, session_type: str, symbol: str, instrument_type: str) -> None:
    from app.services.session_cleanup_service import delete_session_cascade
    from app.services import wallet_service
    all_sessions = sim_svc.find_all_sessions_by_context(
        user_id, symbol, date, session_type, instrument_type
    )
    logger.info("start_simulation: override requested - cascade deleting %d session(s)", len(all_sessions))
    for record in all_sessions:
        sid = record["session_id"]
        active = sim_svc.get_session(sid)
        if active:
            sim_svc.stop_session(active)
        try:
            delete_session_cascade(sid, user_id, date, reset_wallet=False)
        except Exception:
            logger.exception("start_simulation: failed to cascade delete session %s", sid)
    if session_type in ("sim", "stepwise"):
        # Rebuild each practice wallet a deleted session used (a Stepwise session saved before it had its own wallet used sim:<date>).
        kinds = {(record.get("wallet_ledger_id") or f"sim:{date}").split(":", 1)[0] for record in all_sessions} & {"sim", "stepwise"}
        for kind in sorted(kinds or {"stepwise" if session_type == "stepwise" else "sim"}):
            wallet_service.recalculate_sim_ledger_for_date(user_id, date, kind)


async def _prepare_real_options_resume(session, broker) -> None:
    """Select charts from fresh broker positions before starting the live feed."""
    from app.services import real_broker_state
    from app.services.kotak_service import KotakError
    try:
        try:
            await real_broker_state.refresh(session, broker)
        except KotakError as exc:
            # A report timeout cannot turn the saved book into an empty position.
            # Only a complete snapshot for this account/day can supply a fallback.
            cause = exc
            timed_out = False
            while cause is not None:
                timed_out |= isinstance(cause, TimeoutError) or "timeout" in str(cause).lower() or "timed out" in str(cause).lower()
                cause = cause.__cause__
            executions = getattr(session, "_fifo_executions", None)
            positions = getattr(session, "broker_positions", None)
            if not timed_out or executions is None or positions is None:
                raise
            account = await asyncio.to_thread(broker.account_identity)
            if session.broker_projection_id != real_broker_state.projection_id(session, account):
                raise
            from app.services.fifo_positions import verified_positions
            verified_positions(session, executions, positions)
            logger.warning("real_options_resume_cached session_id=%s error=%s", session.session_id, exc)
            import json
            session.queue.put_nowait(json.dumps({"type": "broker_error", "message":
                "Kotak reports timed out. Restarted using the last verified saved positions and orders; "
                "they may have changed while stopped. Use Trade History Refresh to reconcile."}))
        sim_svc.resolve_website_resume_contracts(session)
    except Exception as exc:
        logger.exception("real_options_resume_failed session_id=%s", session.session_id)
        sim_svc.stop_session(session, preserve_trading_state=True)
        raise HTTPException(status_code=502, detail=f"Could not restore Kotak option contracts: {exc}") from exc


def _normalise_option_contract_request(req: SimulationStartRequest, user_id: str | None = None) -> None:
    """Defend against stale client option metadata after symbol/date switches.

    The expiry is the one a trading session uses: the nearest expiry, or on an expiry day the next one when the user's
    "Next expiry on expiry days" setting is on. A resumed session is rebuilt from its saved contracts, not from this request."""
    if req.instrument_type != "options" or req.expiry is None:
        return
    try:
        from app.services import options_service
        expected_expiry = options_service.trading_expiry_for_user(user_id, req.symbol, req.date)
        if req.expiry != expected_expiry:
            logger.warning(
                "start_simulation: correcting stale expiry for %s %s: %s -> %s",
                req.symbol, req.date, req.expiry, expected_expiry,
            )
            req.expiry = expected_expiry

        requested_strikes = [
            strike for strike in (req.strike, req.strike_ce, req.strike_pe)
            if strike is not None
        ]
        has_obvious_cross_symbol_strike = (
            (req.symbol == "BSESEN" and any(strike_number(strike) < 50000 for strike in requested_strikes)) or
            (req.symbol == "NIFTY" and any(strike_number(strike) > 50000 for strike in requested_strikes))
        )

        # Historical sim/stepwise sessions must have the selected symbol/date
        # cached before strike validation.  Otherwise a stale NIFTY strike can
        # slip into a newly-added SENSEX session when the cache miss makes
        # get_underlying_price_at() return None.
        if req.session_type not in ("paper", "real") or has_obvious_cross_symbol_strike:
            _ensure_session_data(req.symbol, req.date)

        start_time = req.start_time if len(req.start_time) == 8 else f"{req.start_time}:00"
        ts = int(datetime.strptime(f"{req.date} {start_time}", "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
        underlying = options_service.get_underlying_price_at(req.symbol, req.date, ts)
        if underlying is None or underlying <= 0:
            if has_obvious_cross_symbol_strike:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Could not validate option strikes for {req.symbol} on {req.date}. "
                        "Please retry after the underlying data loads."
                    ),
                )
            return
        atm = options_service.get_atm_strike(req.symbol, underlying)
        interval = options_service.STRIKE_INTERVALS.get(req.symbol, 5)
        max_distance = max(interval * 30, atm * 0.15)

        ce = req.strike_ce if req.strike_ce is not None else req.strike
        pe = req.strike_pe if req.strike_pe is not None else req.strike
        stale = has_obvious_cross_symbol_strike or any(abs(strike_number(strike) - atm) > max_distance for strike in (req.strike, ce, pe) if strike is not None)
        if stale:
            logger.warning(
                "start_simulation: correcting stale option strikes for %s %s underlying=%.2f atm=%s strike=%s ce=%s pe=%s",
                req.symbol, req.date, underlying, atm, req.strike, req.strike_ce, req.strike_pe,
            )
            req.strike = atm
            req.strike_ce = atm
            req.strike_pe = atm
    except HTTPException:
        raise
    except Exception:
        logger.exception("start_simulation: option contract normalisation failed")


def _ensure_session_data(symbol: str, date: str) -> None:
    """Validate symbol and ensure equity data is cached before starting a session."""
    if symbol not in SUPPORTED_SYMBOLS:
        raise HTTPException(status_code=400, detail=f"Unsupported symbol: {symbol}")
    logger.info("start_simulation: fetching equity data %s %s", symbol, date)
    try:
        from app.services.broker_service import (
            fetch_historical, BreezeTokenError, BreezeSymbolError,
        )
        fetch_historical(symbol, date)
        logger.info("start_simulation: equity data ready %s %s", symbol, date)
    except HTTPException:
        raise
    except Exception as exc:
        from app.services.broker_service import BreezeTokenError, BreezeSymbolError
        logger.error("start_simulation: equity data fetch failed %s %s — %s", symbol, date, exc)
        if isinstance(exc, BreezeTokenError):
            raise HTTPException(status_code=503, detail=str(exc))
        if isinstance(exc, BreezeSymbolError):
            raise HTTPException(status_code=400, detail=str(exc))
        if isinstance(exc, RuntimeError):
            raise HTTPException(status_code=404, detail=str(exc))
        raise HTTPException(status_code=500, detail=f"Data fetch failed: {exc}")


def _ensure_options_data(
    symbol: str, date: str, strike: int | float, expiry: str, right: str
) -> None:
    """Validate options params and ensure options data is cached."""
    logger.info("start_simulation: fetching options data %s %s %s %s %s", symbol, date, strike, expiry, right)
    try:
        from app.services.options_service import fetch_options_historical
        from app.services.broker_service import BreezeTokenError
        fetch_options_historical(symbol, date, strike, expiry, right)
        logger.info("start_simulation: options data ready %s %s %s %s %s", symbol, date, strike, expiry, right)
    except HTTPException:
        raise
    except Exception as exc:
        from app.services.broker_service import BreezeTokenError
        logger.error("start_simulation: options data fetch failed %s %s %s %s %s — %s", symbol, date, strike, expiry, right, exc)
        if isinstance(exc, BreezeTokenError):
            raise HTTPException(status_code=503, detail=str(exc))
        if isinstance(exc, RuntimeError):
            raise HTTPException(status_code=404, detail=str(exc))
        raise HTTPException(status_code=500, detail=f"Options data fetch failed: {exc}")


def _soft_ensure(fn: Callable[[], None]) -> None:
    """Run a data-fetch helper; log but swallow all errors (paper-mode best-effort caching)."""
    try:
        fn()
    except Exception as exc:
        logger.warning("paper mode: data pre-cache failed (non-fatal) — %s", exc)


@router.post("/start", response_model=SimulationStartResponse)
async def start_simulation(req: SimulationStartRequest, user_id: str = Depends(get_request_user_id)):
    return await start_with_paper_claim(req, user_id)


async def _enforce_labels_before_start(req, user_id, resume_session_id) -> None:
    """Label before restart (Phase 28): a new Replay, Stepwise or Paper session waits for the earlier ones' labels when the user ticked it.
    Real, Strategy Practice runs and a resume are never held."""
    if resume_session_id or getattr(req, "practice", None) or req.session_type not in ("sim", "stepwise", "paper"):
        return
    from app.services import label_gate_service
    await asyncio.to_thread(label_gate_service.enforce_labels_before_start, user_id, req.session_type)


async def start_with_paper_claim(req, user_id, *, desktop_independent=False, resume_session_id=None):
    if req.session_type == "real":
        from app.services import real_sessions
        return await real_sessions.start(req, user_id, lambda: _start_simulation(req, user_id, desktop_independent=desktop_independent))
    if req.session_type != "paper":
        await _enforce_labels_before_start(req, user_id, resume_session_id)
        return await _start_simulation(req, user_id, desktop_independent=desktop_independent)
    from app.services import paper_wallet
    if req.group_id:
        from app.services import session_group_service
        group = session_group_service.get_group(req.group_id, user_id)
        if not group:
            raise HTTPException(status_code=404, detail="Session group not found")
        req.date = group["date"]
    active = next((session for session in sim_svc._sessions.values()
        if session.user_id == user_id and session.date == req.date and session.symbol == req.symbol
        and session.session_type == "paper" and getattr(session,"trading_style","intraday") != "swing" and session.state != SimulationState.ENDED), None)
    if active:
        if active.instrument_type != req.instrument_type:
            raise HTTPException(status_code=409, detail=f"Existing Paper session {active.session_id} has a different anchor; attach a compatible screen")
        paper_wallet.lock(user_id, req.date)
        return _session_response(active)
    if not sim_svc.find_session_by_context(user_id, req.symbol, req.date, "paper", req.instrument_type):  # an existing one is a resume
        await _enforce_labels_before_start(req, user_id, resume_session_id)
    token, existing_id = paper_wallet.claim_session(user_id, req.date, req.symbol)
    prepared_session = None
    started = False
    claim_finished = False
    try:
        record = None
        if existing_id:
            from app.services.db import get_dynamodb_resource
            record = get_dynamodb_resource().Table("Sessions").get_item(Key={"session_id": existing_id}, ConsistentRead=True).get("Item")
            if record and record.get("instrument_type") != req.instrument_type:
                raise HTTPException(status_code=409, detail=f"Paper session {existing_id} uses a different anchor; use that session")
            if record and record.get("desktop_origin") == "desktop_paper":
                if resume_session_id != existing_id:
                    raise HTTPException(status_code=409, detail=f"Resume desktop Paper session {existing_id} explicitly")
            elif resume_session_id:
                raise HTTPException(status_code=409, detail="This is not the selected desktop Paper session")
        elif resume_session_id:
            raise HTTPException(status_code=404, detail="Desktop Paper session not found")
        result = await _start_simulation(req, user_id, desktop_independent=desktop_independent, paper_record=record, defer_paper_start=True)
        session = sim_svc.get_session(result.session_id)
        prepared_session = session
        if desktop_independent and getattr(req, "desktop_mode", None) == "paper" and getattr(session, "desktop_created", False):
            session.desktop_mode = "paper"
            session.desktop_origin = "desktop_paper"
            if resume_session_id:
                # Saved values are useful for stopped history, but they are not live execution quotes.
                session.last_price = 0
                session.last_price_ce = 0
                session.last_price_pe = 0
                session.desktop_contract_quotes = {}
        sim_svc._upsert_session_to_db(session, strict=True)
        paper_wallet.lock(user_id, req.date)
        claim = paper_wallet.finish_session_claim(user_id, req.date, req.symbol, token, result.session_id,
            desktop=getattr(session, "desktop_origin", None) == "desktop_paper")
        claim_finished = True
        session = sim_svc.get_session(result.session_id)
        session.paper_engine_token = token
        if claim and claim.get("desktop_owned"):
            session.paper_engine_generation = int(claim.get("engine_generation") or 0)
        session.paper_engine_valid_until = time.monotonic() + 40
        sim_svc.start_session(session)
        started = True
        session.paper_engine_task = asyncio.create_task(_renew_paper_engine(session))
        return result
    except Exception:
        if prepared_session is not None and not started:
            if claim_finished and getattr(prepared_session, "desktop_origin", None) == "desktop_paper":
                try:
                    paper_wallet.stop_desktop_session(user_id, req.date, req.symbol, prepared_session.session_id)
                    sim_svc.stop_session(prepared_session)
                except Exception:
                    logger.exception("Could not stop Paper engine after failed start")
            elif claim_finished:
                try:
                    paper_wallet.renew_engine(user_id, req.date, req.symbol, token, stop=True)
                except Exception:
                    logger.exception("Could not release Paper engine after failed start")
            sim_svc._sessions.pop(prepared_session.session_id, None)
        if not claim_finished:
            try:
                paper_wallet.finish_session_claim(user_id, req.date, req.symbol, token)
            except Exception:
                logger.exception("Paper claim cleanup failed")
        raise


async def _renew_paper_engine(session):
    from app.services import paper_wallet
    while session.state != SimulationState.ENDED:
        await asyncio.sleep(10)
        if session.state == SimulationState.ENDED:
            return
        try:
            paper_wallet.renew_engine(session.user_id, session.date, session.symbol, session.paper_engine_token)
            session.paper_engine_valid_until = time.monotonic() + 40
        except HTTPException as exc:
            if exc.status_code == 409:
                logger.error("Paper session %s lost ownership: %s", session.session_id, exc.detail)
                session.paper_lease_lost = True
                sim_svc.stop_session(session)
                return
            logger.warning("Paper session %s lease renewal unavailable; retrying: %s", session.session_id, exc.detail)
        except Exception:
            logger.exception("Paper session %s lease renewal failed; retrying", session.session_id)
        if time.monotonic() >= session.paper_engine_valid_until:
            logger.error("Paper session %s lease expired after renewal retries", session.session_id)
            session.paper_lease_lost = True
            sim_svc.stop_session(session)
            return


async def _start_simulation(
    req: SimulationStartRequest,
    user_id: str = Depends(get_request_user_id),
    *, desktop_independent: bool = False, paper_record: dict | None = None, defer_paper_start: bool = False,
):
    from app.services.historical_data_service import historical_operation
    mode = "live" if req.session_type in ("paper", "real") else "replay"
    with historical_operation(mode=mode):
        if req.session_type not in ("sim", "stepwise"):
            return await _start_simulation_impl(req, user_id, desktop_independent=desktop_independent,
                paper_record=paper_record, defer_paper_start=defer_paper_start)
        from app.services import practice_wallets
        # Add-session requests inherit their group's date before claiming funds.
        if req.group_id:
            from app.services import session_group_service
            group = session_group_service.get_group(req.group_id, user_id)
            if group:
                req.date = group["date"]
        wallet_kind = practice_wallets.kind_for_session_type(req.session_type)
        revision = practice_wallets.begin_start(user_id, req.date, wallet_kind)
        prepared = None
        try:
            result = await _start_simulation_impl(req, user_id, desktop_independent=desktop_independent,
                paper_record=paper_record, defer_paper_start=defer_paper_start, defer_practice_start=True)
            prepared = sim_svc.get_session(result.session_id)
            if prepared is None:
                raise HTTPException(503, "Practice session preparation failed")
            sim_svc._upsert_session_to_db(prepared, strict=True)
            practice_wallets.confirm_start(user_id, req.date, revision, wallet_kind)
            sim_svc.start_session(prepared)
            return result
        except Exception:
            if prepared is not None:
                sim_svc.stop_session(prepared)
            raise


async def _start_simulation_impl(
    req: SimulationStartRequest,
    user_id: str = Depends(get_request_user_id),
    *, desktop_independent: bool = False, paper_record: dict | None = None, defer_paper_start: bool = False,
    defer_practice_start: bool = False,
):
    internal_session_type = req.session_type
    is_stepwise = (req.session_type == "stepwise")
    practice_marker = None
    if req.practice:
        # Strategy Practice is a replay or a stepwise run: the marker (with the recorded marks, kept server-side) is built from the user's
        # own Deep Dive day. Paper and real sessions never carry one.
        if internal_session_type not in ("sim", "stepwise"):
            raise HTTPException(400, "Strategy Practice runs as a replay or stepwise session")
        from app.services import strategy_practice_service
        if internal_session_type == "stepwise":
            # Stepwise advances by whole bars: start on a bar boundary so the first bar is a full one (the marker records this start).
            try:
                req.start_time = strategy_practice_service.snap_start(req.start_time, req.strategy_interval_secs)
            except ValueError as exc:
                raise HTTPException(400, str(exc))
        try:
            practice_marker = await asyncio.to_thread(
                strategy_practice_service.build_marker, user_id, req.practice.model_dump(), req.symbol, req.date, req.start_time)
        except ValueError as exc:
            raise HTTPException(400, str(exc))
    is_paper = (req.session_type == "paper")
    is_real = (req.session_type == "real")
    # Real trades and P&L cannot be reset by restarting the website. Ignore a
    # stale client's override flag and follow the existing-session resume path.
    if is_real:
        from app.services.real_trading_day import state
        status = await asyncio.to_thread(state, user_id)
        if status['state'] != 'active':
            raise HTTPException(403, 'Done for day: real trading is locked for this IST day')
        req.override = False

    if is_stepwise and (is_paper or is_real):
        raise HTTPException(status_code=400, detail="Stepwise mode is only supported for historical simulation (session_type='stepwise')")

    # Resolve the session group before any date-sensitive work. Add-session
    # requests inherit the group's locked date/speed/clock, so using the form's
    # stale date here can cache or validate the wrong market data.
    from app.services import session_group_service as groups
    active_group = _active_group_with_live_sessions(groups.get_active_group(user_id))
    if req.group_id:
        group = groups.get_group(req.group_id, user_id)
        if not group:
            raise HTTPException(status_code=404, detail="Session group not found")
        if not _has_live_group_session(group):
            groups.update_clock(group, state="ended")
            raise HTTPException(status_code=410, detail="Session group has ended. Start a new session.")
        req.date = group["date"]
        if req.override and not is_paper:
            _delete_existing_context_sessions(user_id, req.date, internal_session_type, req.symbol, req.instrument_type)
            for member in list(group.get("members", [])):
                if (member.get("symbol") == req.symbol and
                    member.get("session_type") == internal_session_type and
                    member.get("instrument_type") == req.instrument_type):
                    groups.remove_member(group, member["session_id"])
            if group.get("state") == "ended":
                groups.update_clock(group, state="running")
        try:
            groups.validate_add(group, date=group["date"], session_type=internal_session_type, speed=req.speed,
                strategy_interval_secs=req.strategy_interval_secs, symbol=req.symbol, instrument_type=req.instrument_type)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    elif active_group and not desktop_independent:
        raise HTTPException(status_code=409, detail="You already have an active session group. Use Add Session to add a member.")
    else:
        group = groups.create_group(user_id, req.date, internal_session_type, req.speed, req.strategy_interval_secs)
        if desktop_independent:
            group["desktop_independent"] = True
            groups._save(group)

    # Group fields are locked values, never values supplied by a later tab.
    req.date = group["date"]
    if group["clock_family"] == "sim":
        req.speed = float(group["speed"])
        if group.get("current_time"):
            from datetime import datetime, timezone
            req.start_time = datetime.fromtimestamp(int(group["current_time"]), tz=timezone.utc).strftime("%H:%M:%S")
    if group["clock_family"] == "stepwise":
        req.strategy_interval_secs = int(group["strategy_interval_secs"])

    # Real resume can recover strikes from broker reports below. Other modes
    # reject malformed tickets before metadata normalization fetches data.
    if req.instrument_type == "options" and not is_real:
        if req.strike is None or req.expiry is None:
            raise HTTPException(400, "strike and expiry are required for options sessions")
        if req.right is not None and req.right.upper() not in ("CE", "PE"):
            raise HTTPException(400, "right must be 'CE', 'PE', or null (dual-stream)")
    if not (paper_record and paper_record.get("desktop_origin") == "desktop_paper"):
        _normalise_option_contract_request(req, user_id)

    if is_real:
        # Real trading: whitelist + Kotak auth + fund sync
        from app.services import real_trading_service
        from app.services.user_service import get_user_info
        info = get_user_info(user_id)
        is_admin = bool(info and info.get("is_admin"))
        if not is_admin and not real_trading_service.is_whitelisted_user(user_id):
            raise HTTPException(status_code=403, detail="Real trading access is not enabled for your account")
        from app.services.execution_broker import get_service, name
        from app.services.user_settings_service import get_settings
        from app.services.kotak_service import KotakError
        chosen_broker = name(req.execution_broker or (await asyncio.to_thread(get_settings, user_id, strict=True))["real_execution_broker"])
        kotak_svc = get_service(chosen_broker)
        if not await asyncio.to_thread(kotak_svc.is_authenticated):
            raise HTTPException(status_code=401, detail=f"{chosen_broker.title()} authentication required before starting a Real session")
        try:
            from app.services import real_accounting
            account_wallet = await real_accounting.refresh(user_id, req.date, kotak_svc, reason="start")
            funds = account_wallet["session_capital"]
            broker_account = await asyncio.to_thread(kotak_svc.account_identity)
            real_ledger = f"real:{chosen_broker}:{broker_account}:{req.date}"
            from app.services import swing_funding_store as funding_store, real_sessions
            recovered = real_sessions.recovery_record()
            from app.services.real_broker_policy import enabled as restrictions_enabled
            if not restrictions_enabled():
                # Retain the existing book's allocation fraction, not its stale capital.
                fraction = float(recovered.get("real_day_allocation_pct", req.allocation_pct)) if recovered else req.allocation_pct
                funds = funds * fraction
                funding_period = recovered.get("real_funding_period") if recovered else None
            else:
                reference = float(recovered.get("session_capital", funds)) if recovered else account_wallet.get("balance", funds)
                pool = await asyncio.to_thread(funding_store.initialize, user_id, chosen_broker, broker_account, reference)
                allocation = req.allocation_pct
                if recovered and not recovered.get("real_funding_period"):
                    # Legacy capital is already the book's allocation, not fresh broker cash.
                    allocation = float(recovered["session_capital"]) / float(pool["funding"]["allocation_reference"])
                pool = await asyncio.to_thread(funding_store.start_participant, user_id, chosen_broker, broker_account,
                    pool["period_id"], "intraday", real_sessions.prepared_identity(), allocation, session_record_id=real_sessions.prepared_identity())
                funds = pool["funding"]["modes"]["intraday"]["capital"]
                funding_period = pool["period_id"]
            if chosen_broker == "kite":
                if req.instrument_type == 'options':
                    reference_right = req.right or 'CE'
                    reference_strike = (req.strike_ce if reference_right == 'CE' else req.strike_pe) or req.strike
                    await asyncio.to_thread(kotak_svc.instrument, req.symbol, reference_right, reference_strike, req.expiry)
                else:
                    await asyncio.to_thread(kotak_svc.instrument, req.symbol)
                await asyncio.to_thread(kotak_svc.start_order_feed)
        except KotakError as exc:
            raise HTTPException(status_code=502, detail=f"Could not fetch Kotak funds: {exc}")
        except HTTPException:
            raise
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception:
            logger.exception("Could not save real-session broker funds user_id=%s", user_id)
            raise HTTPException(status_code=503, detail="Could not save broker funds for real session")

    # Paper/real history is best effort; the independent live provider supplies ticks
    use_soft_ensure = is_paper or is_real

    if req.instrument_type == "options":
        if req.strike is None or req.expiry is None:
            raise HTTPException(
                status_code=400,
                detail="strike and expiry are required for options sessions",
            )
        if req.right is not None and req.right.upper() not in ("CE", "PE"):
            raise HTTPException(status_code=400, detail="right must be 'CE', 'PE', or null (dual-stream)")
        if use_soft_ensure:
            await asyncio.to_thread(_soft_ensure, lambda: _ensure_session_data(req.symbol, req.date))
            ce_strike = req.strike_ce if req.strike_ce is not None else req.strike
            pe_strike = req.strike_pe if req.strike_pe is not None else req.strike
            if req.right:
                await asyncio.to_thread(_soft_ensure, lambda: _ensure_options_data(req.symbol, req.date, ce_strike if req.right.upper() == "CE" else pe_strike, req.expiry, req.right))
            else:
                await asyncio.to_thread(_soft_ensure, lambda: _ensure_options_data(req.symbol, req.date, ce_strike, req.expiry, "CE"))
                await asyncio.to_thread(_soft_ensure, lambda: _ensure_options_data(req.symbol, req.date, pe_strike, req.expiry, "PE"))
        else:
            await asyncio.to_thread(_ensure_session_data, req.symbol, req.date)  # always cache equity data too (for margin checks)
            # Dual-stream: cache CE at strike_ce, PE at strike_pe (fall back to strike for both)
            ce_strike = req.strike_ce if req.strike_ce is not None else req.strike
            pe_strike = req.strike_pe if req.strike_pe is not None else req.strike
            if req.right:
                strike_for_right = ce_strike if req.right.upper() == "CE" else pe_strike
                await asyncio.to_thread(_ensure_options_data, req.symbol, req.date, strike_for_right, req.expiry, req.right)
            else:
                await asyncio.to_thread(_ensure_options_data, req.symbol, req.date, ce_strike, req.expiry, "CE")
                await asyncio.to_thread(_ensure_options_data, req.symbol, req.date, pe_strike, req.expiry, "PE")
    elif req.instrument_type == "equity":
        if SUPPORTED_SYMBOLS.get(req.symbol, {}).get("options_only"):
            raise HTTPException(
                status_code=400,
                detail=f"{req.symbol} is an index — only options sessions are supported",
            )
        if use_soft_ensure:
            await asyncio.to_thread(_soft_ensure, lambda: _ensure_session_data(req.symbol, req.date))
        else:
            await asyncio.to_thread(_ensure_session_data, req.symbol, req.date)
    else:
        raise HTTPException(status_code=400, detail="instrument_type must be 'equity' or 'options'")

    # Enforce one session per (user, symbol, date, type) per day.
    # For paper/real: resume the existing session so positions and trades remain visible
    # under the same session_id after a reconnect.
    # For sim: if the user restarts with new params (start_time, speed, OTM), stop the
    # old session and create a fresh one — the user wants a new practice run, not a resume.
    from app.services import real_sessions
    existing_record = real_sessions.recovery_record() if is_real else (paper_record or sim_svc.find_session_by_context(
        user_id, req.symbol, req.date, internal_session_type, req.instrument_type
    ))
    if is_real and existing_record:
        from app.services.execution_broker import name
        if name(existing_record.get("execution_broker")) != chosen_broker:
            existing_record = None
    if existing_record:
        existing_session_id = existing_record["session_id"]
        active = sim_svc.get_session(existing_session_id)
        if req.override and not is_paper:
            _delete_existing_context_sessions(user_id, req.date, internal_session_type, req.symbol, req.instrument_type)
            existing_record = None
        # For sim and stepwise sessions: stop the old one and create fresh with new params
        elif internal_session_type in ("sim", "stepwise"):
            if active:
                logger.info("start_simulation: stopping existing sim session %s for restart", existing_session_id)
                sim_svc.stop_session(active)
            else:
                logger.info("start_simulation: reusing stale sim session record %s (preserved for trade history)", existing_session_id)
            # Fall through to create_session below
        elif active:
            # Paper/real: already running in memory — return it (idempotent start)
            logger.info("start_simulation: returning already-active session %s", existing_session_id)
            if is_real:
                active.wallet_ledger_id = real_ledger
                active.real_day_allocation_pct = funds / account_wallet["session_capital"] if account_wallet["session_capital"] > 0 else req.allocation_pct
                real_accounting.apply_session_capital(active, funds, on_start=True)
            return _session_response(active, group)
        else:
            # Paper/real: session exists in DB but not in memory — rebuild and resume.
            # Forward the request's CE/PE strikes so the user can change OTM on each restart.
            logger.info(
                "paper_session_resume_db session_id=%s user_id=%s symbol=%s date=%s "
                "instrument_type=%s requested_strike=%s requested_strike_ce=%s requested_strike_pe=%s",
                existing_session_id, user_id, req.symbol, req.date, req.instrument_type,
                req.strike, req.strike_ce, req.strike_pe,
            )
            website_paper = is_paper and existing_record.get("desktop_origin") != "desktop_paper"
            req_ce = req.strike_ce if req.strike_ce is not None else req.strike
            req_pe = req.strike_pe if req.strike_pe is not None else req.strike
            if is_real:
                existing_record = {**existing_record, "wallet_ledger_id": real_ledger}
            session = sim_svc.rebuild_session_from_db(
                existing_record,
                user_id=user_id,
                strike_ce=req_ce,
                strike_pe=req_pe,
                brokerage_per_order=req.brokerage_per_order,
                strategy_interval_secs=req.strategy_interval_secs,
                starting_capital=funds if is_real else None,
            )
            if website_paper:
                try:
                    from app.services.strategy_service import reload_running_strategies
                    reload_running_strategies(session.session_id, session.user_id)
                    if session.instrument_type == "options":
                        sim_svc.resolve_website_paper_resume_contracts(session)
                except Exception:
                    sim_svc.stop_session(session, preserve_trading_state=True)
                    raise
            if is_real:
                session.execution_broker = "KotakNeo" if chosen_broker == "kotak" else "Kite"
                session.broker_account_id = broker_account
                session.real_funding_period = funding_period
                session.real_start_preparing = True
                await real_sessions.bind_prepared(session)
                if restrictions_enabled() and (session.instrument_type == "options" or chosen_broker == "kite"):
                    await _prepare_real_options_resume(session, kotak_svc)
                session.real_day_allocation_pct = funds / account_wallet["session_capital"] if account_wallet["session_capital"] > 0 else req.allocation_pct
                real_accounting.apply_session_capital(session, funds, on_start=True)
            if desktop_independent and not session.group_id:
                session.desktop_created = True
            session.group_id = group["group_id"]
            if session.session_id not in group["member_session_ids"]:
                groups.add_member(group, {"session_id": session.session_id, "symbol": session.symbol, "session_type": session.session_type, "instrument_type": session.instrument_type, "session_alias": session.session_alias})
            if is_paper:
                from app.services.paper_wallet import lock
                lock(user_id, req.date)
            if is_real:
                await real_sessions.bind_prepared(session)
            if not (is_paper and defer_paper_start):
                sim_svc.start_session(session)
            logger.info(
                "paper_session_resume_started session_id=%s strike=%s strike_ce=%s strike_pe=%s "
                "expiry=%s right=%s",
                session.session_id, session.strike, session.strike_ce, session.strike_pe,
                session.expiry, session.right,
            )
            return _session_response(session, group)

    session = sim_svc.create_session(
        symbol=req.symbol,
        date=req.date,
        start_time=req.start_time,
        speed=req.speed,
        user_id=user_id,
        instrument_type=req.instrument_type,
        strike=req.strike,
        expiry=req.expiry,
        right=req.right,
        strike_ce=req.strike_ce,
        strike_pe=req.strike_pe,
        brokerage_per_order=req.brokerage_per_order,
        strategy_interval_secs=req.strategy_interval_secs,
        session_type=internal_session_type,
        stepwise=is_stepwise,
        group_id=group["group_id"],
        session_alias=req.session_alias,
        practice=practice_marker,
        starting_capital=funds if is_real else None,
        **({"execution_broker": "KotakNeo" if chosen_broker == "kotak" else "Kite", "broker_account_id": broker_account, "session_id": real_sessions.prepared_identity()} if is_real else {}),
        wallet_ledger_id=(f"paper:{req.date}" if internal_session_type == "paper" else real_ledger if internal_session_type == "real" else f"{'stepwise' if internal_session_type == 'stepwise' else 'sim'}:{req.date}"),
    )
    if is_real:
        session.real_funding_period = funding_period
        session.real_start_preparing = True
        session.execution_broker = "KotakNeo" if chosen_broker == "kotak" else "Kite"
        session.broker_account_id = broker_account
        session.real_day_allocation_pct = funds / account_wallet["session_capital"] if account_wallet["session_capital"] > 0 else req.allocation_pct
        real_accounting.apply_session_capital(session, funds, on_start=True)
        if restrictions_enabled() and chosen_broker == "kite":
            await _prepare_real_options_resume(session, kotak_svc)
    session.desktop_created = desktop_independent
    groups.add_member(group, {"session_id": session.session_id, "symbol": session.symbol,
        "session_type": session.session_type, "instrument_type": session.instrument_type,
        "session_alias": session.session_alias})
    if is_paper:
        from app.services.paper_wallet import lock
        lock(user_id, req.date)
    if is_real:
        await real_sessions.bind_prepared(session)
    if not ((is_paper and defer_paper_start) or defer_practice_start):
        sim_svc.start_session(session)
    return _session_response(session, group)


@router.get("/check-existing")
async def check_existing_session(
    symbol: str,
    date: str,
    session_type: str,
    instrument_type: str = "equity",
    user_id: str = Depends(get_request_user_id),
):
    """Check if a previous session exists for the given combination. Returns the session record or null."""
    existing = sim_svc.find_session_by_context(user_id, symbol, date, session_type, instrument_type)
    if existing is None:
        return {"exists": False, "session": None}
    return {
        "exists": True,
        "session": {
            "session_id": existing.get("session_id"),
            "symbol": existing.get("symbol"),
            "date": existing.get("date"),
            "session_type": existing.get("session_type"),
            "instrument_type": existing.get("instrument_type"),
            "created_at": existing.get("created_at"),
        },
    }


@router.post("/pause")
async def pause_simulation(req: SimulationControlRequest, user_id: str = Depends(get_request_user_id)):
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.user_id != user_id:
        raise HTTPException(status_code=403, detail="Session does not belong to this user")
    if getattr(session, "trading_style", "intraday") == "swing":
        raise HTTPException(409, "Use portfolio pause/resume or confirmed closure for Swing")
    if session.group_id:
        return await pause_group(session.group_id, user_id)
    sim_svc.pause_session(session)
    return {"status": session.state}


@router.post("/resume")
async def resume_simulation(req: SimulationControlRequest, user_id: str = Depends(get_request_user_id)):
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.user_id != user_id:
        raise HTTPException(status_code=403, detail="Session does not belong to this user")
    if getattr(session, "trading_style", "intraday") == "swing":
        raise HTTPException(409, "Use portfolio pause/resume or confirmed closure for Swing")
    if session.group_id:
        return await resume_group(session.group_id, user_id)
    sim_svc.resume_session(session)
    return {"status": session.state}


@router.put("/{session_id}/update-pane-strike")
async def update_pane_strike(session_id: str, req: UpdatePaneStrikeRequest):
    """
    Update the CE or PE streaming strike for a running options session.
    Fetches and caches options data for the new strike before updating.
    Called when the user adds a new CE/PE pane mid-session.
    """
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.instrument_type != "options" or not session.expiry:
        raise HTTPException(status_code=400, detail="Session is not an options session")
    if req.right.upper() not in ("CE", "PE"):
        raise HTTPException(status_code=400, detail="right must be CE or PE")
    _assert_strike_swap_safe(session, req.right.upper(), req.strike)
    await _apply_session_strike(session, req.right.upper(), req.strike)
    return {"session_id": session_id, "right": req.right.upper(), "strike": req.strike}


async def _apply_session_strike(session, right: str, strike: int | float) -> None:
    """Swap the streaming CE/PE strike of a running options session.

    Shared by ``update_pane_strike`` and ``reselect_strike``. Caches the new
    strike's data, updates the session, and re-subscribes the live feed (rolling
    back and raising 502 if the website-paper re-subscribe fails).
    """
    session_id = session.session_id
    req = UpdatePaneStrikeRequest(right=right, strike=strike)

    # Run blocking data fetch in a thread pool so the event loop (and Phase 3 tick
    # processing) is not frozen while Breeze/parquet I/O happens.
    # Paper sessions use soft-ensure (swallow errors) — session is already live.
    # Sim sessions propagate errors — tick loop needs the parquet to exist.
    loop = asyncio.get_running_loop()
    from app.services.historical_data_service import historical_operation
    with historical_operation(mode="live" if session.session_type in ("paper", "real") else "replay"):
        ensure = lambda: _ensure_options_data(session.symbol, session.date, req.strike, session.expiry, req.right.upper())
        if session.session_type in ("paper", "real"):
            await asyncio.to_thread(_soft_ensure, ensure)
        else:
            await asyncio.to_thread(ensure)

    right = req.right.upper()
    # Re-check after the awaits above and with no await before the assignment below, so an order or position
    # that appeared while the data was being fetched cannot slip past the endpoint's earlier check.
    _assert_strike_swap_safe(session, right, req.strike)
    old_strike = session.strike_ce if right == "CE" else session.strike_pe
    old_price = session.last_price_ce if right == "CE" else session.last_price_pe
    if right == "CE":
        session.strike_ce = req.strike
    else:
        session.strike_pe = req.strike

    website_paper = session.session_type == "paper" and getattr(session, "desktop_origin", None) != "desktop_paper"
    if website_paper:
        try:
            if hasattr(getattr(session, "stream_manager", None), "replace_right"):
                await session.stream_manager.replace_right(right)
            elif not session.paper_base_contracts:
                # Phase 1 has not registered a live source yet. Phase 2 will
                # subscribe using the updated strikes.
                pass
            elif session.fyers_streaming:
                from app.services.fyers_service import get_fyers_broadcaster, resolve_fyers_symbols
                broadcaster = get_fyers_broadcaster()
                broadcaster.unregister(session_id)
                symbols, rights = resolve_fyers_symbols(session)
                broadcaster.register(session_id, symbols, rights, session.paper_tick_queue, loop)
            elif session.breeze_streaming and session.stream_manager is not None:
                from app.services.breeze_service import BreezeStreamManager
                new_manager = BreezeStreamManager()
                new_manager.start(session.paper_tick_queue, loop, sim_svc._build_breeze_instruments(session), session_id=session_id)
                session.stream_manager.stop()
                session.stream_manager = new_manager
            elif session.kotak_streaming:
                from app.services.kotak_service import fetch_kotak_options_instrument_token, get_kotak_broadcaster
                token, exchange = await loop.run_in_executor(None, lambda: fetch_kotak_options_instrument_token(session.symbol, session.expiry, req.strike, right))
                await asyncio.to_thread(get_kotak_broadcaster().update_session_right, session_id, right, token, exchange, session.paper_tick_queue, loop)
            else:
                from app.services import kite_service
                new_token = await loop.run_in_executor(None, lambda: kite_service.fetch_options_instrument_token(session.symbol, session.expiry, req.strike, right))
                kite_service.get_broadcaster().update_session_right(session_id, right, new_token, session.paper_tick_queue, loop)
        except Exception as exc:
            if right == "CE":
                session.strike_ce = old_strike
                session.last_price_ce = old_price
            else:
                session.strike_pe = old_strike
                session.last_price_pe = old_price
            if session.fyers_streaming:
                try:
                    symbols, rights = resolve_fyers_symbols(session)
                    broadcaster.register(session_id, symbols, rights, session.paper_tick_queue, loop)
                except Exception:
                    logger.exception("Unable to restore previous Fyers subscription for %s", session_id)
            logger.exception("update_pane_strike: website paper re-subscribe failed for %s %s", session_id, right)
            raise HTTPException(status_code=502, detail="Unable to stream the selected option contract") from exc
        if right == "CE":
            session.last_price_ce = 0
        else:
            session.last_price_pe = 0
        session.paper_base_contracts[right] = {"strike": req.strike, "expiry": session.expiry}
        sim_svc._upsert_session_to_db(session)
    elif hasattr(getattr(session, "stream_manager", None), "replace_right"):
        # Managed live feed (real sessions, and paper sessions started on it). `replace_right` subscribes the new
        # contract before closing the old one, so on failure the old subscription is still live: put the session
        # back on the old strike instead of leaving it pointing at a contract that has no ticks.
        try:
            await session.stream_manager.replace_right(right)
        except Exception as exc:
            if right == "CE":
                session.strike_ce = old_strike
                session.last_price_ce = old_price
            else:
                session.strike_pe = old_strike
                session.last_price_pe = old_price
            logger.exception("update_pane_strike: live feed switch failed for %s %s", session_id, right)
            raise HTTPException(status_code=502, detail="Unable to stream the selected option contract") from exc
    elif session.session_type in ("paper", "real"):
        # Keep non-website subscription behavior unchanged.
        try:
            from app.services import kite_service
            new_token = await loop.run_in_executor(None, lambda: kite_service.fetch_options_instrument_token(session.symbol, session.expiry, req.strike, right))
            kite_service.get_broadcaster().update_session_right(session_id, right, new_token, session.paper_tick_queue, loop)
        except Exception as exc:
            logger.warning("update_pane_strike: Kite re-subscribe failed for session %s right=%s: %s", session_id, right, exc)


def _open_side_items(session, right: str) -> list[dict]:
    """Everything still open on one CE/PE side, each with the strike it belongs to (None = unknown).

    Positions are looked at per contract. Netting the whole side hides two open contracts at different
    strikes (long 24000 PE + short 24100 PE reads as flat) although both still need their ticks.
    """
    from app.services import order_service, strategy_service, trading as trading_service
    contracts = {(trade.strike if trade.strike is None else strike_number(trade.strike), trade.expiry)
                 for trade in trading_service.get_trades(session.session_id)
                 if trade.symbol == session.symbol and trade.right == right}
    contracts |= {(item.get("strike") if item.get("strike") is None else strike_number(item["strike"]), item.get("expiry"))
                  for item in (getattr(session, "broker_positions", None) or [])
                  if item.get("right") == right}
    items: list[dict] = []
    for strike, expiry in sorted(contracts, key=lambda c: (c[0] is None, c[0] or 0, c[1] or "")):
        position = trading_service.get_position(session.session_id, session.symbol, right=right,
                                                strike=strike, expiry=expiry, exact_contract=True)
        if position.side != "FLAT" and position.quantity > 0:
            items.append({"kind": "position", "strike": strike})
    for order in order_service.get_open_orders(session.session_id):
        if (order.right or "").upper() == right:
            items.append({"kind": "order", "strike": None if order.strike is None else strike_number(order.strike)})
    for strategy in strategy_service.list_running(session.session_id):
        if strategy.right == right:
            items.append({"kind": "strategy", "strike": None})   # strategies follow the side's streamed contract
    return items


def _side_open_risk(session, right: str) -> str | None:
    """Return a human-readable reason if the CE/PE side still has open risk (used by the Re-select button).

    Changing a side's strike stops ticks for the old contract, so its SL/limit
    orders, P&L and EOD auto-close would silently die. Block instead.
    """
    for item in _open_side_items(session, right):
        label = f"{right} {item['strike']}" if item["strike"] is not None else right
        if item["kind"] == "position":
            return f"Close the open {label} position before re-selecting its strike"
        if item["kind"] == "order":
            return f"Cancel the open {right} order(s) before re-selecting its strike"
        return f"Cancel the running {right} strategy before re-selecting its strike"
    return None


def _strand_risk(session, right: str, new_strike: int | float) -> str | None:
    """Reason to refuse streaming `new_strike` on this side, or None if nothing open would lose its ticks.

    Only a swap that moves ticks away from an open position, order or strategy is refused. Open items on the
    contract being switched to are fine: the paper-resume repair swaps the session onto the position's own
    contract and must not be blocked. A strategy follows whichever contract the side streams, so it blocks
    unless an open position/order already sits on the target contract.
    """
    current = session.strike_ce if right == "CE" else session.strike_pe
    target = strike_number(new_strike)
    if current is None or strike_number(current) == target:
        return None
    items = _open_side_items(session, right)
    at_target = any(item["kind"] != "strategy" and item["strike"] is not None and item["strike"] == target for item in items)
    for item in items:
        if item["kind"] == "strategy":
            if not at_target:
                return f"Cancel the running {right} strategy before streaming {right} {target}"
            continue
        strike = strike_number(current) if item["strike"] is None else item["strike"]
        if strike == target:
            continue
        what = "position" if item["kind"] == "position" else "order(s)"
        verb = "Close" if item["kind"] == "position" else "Cancel"
        return f"{verb} the open {right} {strike} {what} before streaming {right} {target}"
    return None


def _assert_strike_swap_safe(session, right: str, new_strike: int | float) -> None:
    """409 when the swap would strand open risk; 503 (fail closed, swap only) if the check itself fails.

    This only decides whether the strike may change. It never touches orders, exits, stoplosses or strategies.
    """
    try:
        reason = _strand_risk(session, right, new_strike)
    except Exception as exc:
        logger.exception("strike swap guard failed for %s %s", session.session_id, right)
        raise HTTPException(status_code=503, detail="Could not verify open positions; strike not changed") from exc
    if reason:
        raise HTTPException(status_code=409, detail=reason)


def _reselect_reference(session) -> tuple[str, str, str]:
    """(history mode, date, HH:MM:SS) for the strike scan: live clock or session clock."""
    from zoneinfo import ZoneInfo
    if session.session_type in ("paper", "real"):
        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        return session.session_type, now.date().isoformat(), now.strftime("%H:%M:%S")
    if session.current_time:
        ref = datetime.fromtimestamp(int(session.current_time), timezone.utc).strftime("%H:%M:%S")
    else:
        ref = session.start_time if len(session.start_time) == 8 else f"{session.start_time}:00"
    return "replay", session.date, ref


@router.post("/{session_id}/reselect-strike")
async def reselect_strike(session_id: str, req: ReselectStrikeRequest, user_id: str = Depends(get_request_user_id)):
    """Re-select ONE side's strike (CE or PE) at the current time.

    Uses the same rule the user picked at session start (OTM offset or Max Price
    cap). Refuses (409) while that side has an open position, order or strategy.
    """
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.user_id != user_id:
        raise HTTPException(status_code=403, detail="Session does not belong to this user")
    if session.instrument_type != "options" or not session.expiry:
        raise HTTPException(status_code=400, detail="Session is not an options session")
    if getattr(session, "trading_style", "intraday") == "swing":
        raise HTTPException(status_code=409, detail="Strike re-selection is not available for Swing sessions")
    if session.state not in (SimulationState.RUNNING, SimulationState.PAUSED):
        raise HTTPException(status_code=409, detail="Session is not running")

    right = req.right
    reason = _side_open_risk(session, right)
    if reason:
        raise HTTPException(status_code=409, detail=reason)

    from app.services import options_service
    old_strike = session.strike_ce if right == "CE" else session.strike_pe
    if req.mode == "max_price":
        if session.symbol not in ("NIFTY", "BSESEN"):
            raise HTTPException(status_code=422, detail="Max Price selection is available for index options only")
        if not req.max_price:
            raise HTTPException(status_code=422, detail="Max Price requires a positive premium cap")
        from app.services.desktop_preparation import prepare
        from app.services.history_workers import run_history
        mode, date, ref_time = _reselect_reference(session)
        pane = {"id": "reselect", "kind": "option", "symbol": session.symbol, "expiry": session.expiry,
                "right": right, "selection_mode": "max_price", "max_price": req.max_price}
        try:
            result = await run_history(prepare, mode, date, ref_time, [pane])
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        item = result["panes"][0]
        if item["availability"] not in ("available", "waiting"):
            raise HTTPException(status_code=422, detail=item["reason"] or "Could not select a strike")
        new_strike = strike_number(item["pane"]["strike"])
    else:
        underlying = session.last_price if session.last_price and session.last_price > 0 else 0
        if underlying <= 0:
            raise HTTPException(status_code=409, detail="No underlying price yet; try again after the next tick")
        offset = req.otm_offset if right == "CE" else -req.otm_offset
        new_strike = options_service.get_atm_strike(session.symbol, underlying, offset)

    if old_strike is not None and strike_number(old_strike) == strike_number(new_strike):
        return {"session_id": session_id, "right": right, "strike": old_strike, "expiry": session.expiry, "changed": False}

    await _apply_session_strike(session, right, new_strike)
    return {"session_id": session_id, "right": right, "strike": new_strike, "expiry": session.expiry, "changed": True}


@router.post("/stop")
async def stop_simulation(req: SimulationControlRequest, user_id: str = Depends(get_request_user_id)):
    session = sim_svc.get_session(req.session_id)
    if not session:
        from app.routers.execution_brokers import saved_real_record
        record = await saved_real_record(req.session_id, user_id)
        if record:
            from app.services import real_sessions, real_close
            session = await real_sessions.restore_for_close(record, user_id)
            return await real_close.close(session)
        return {"status": "stopped"}
    if session.user_id != user_id:
        raise HTTPException(status_code=403, detail="Session does not belong to this user")
    if getattr(session, "trading_style", "intraday") == "swing":
        raise HTTPException(409, "Use portfolio pause/resume or confirmed closure for Swing")
    if session.session_type == "real":
        from app.services.real_close import close
        return await close(session)
    group_id = session.group_id
    sim_svc.stop_session(session)
    if group_id:
        from app.services import session_group_service as groups
        group = groups.get_group(group_id, user_id)
        if group:
            groups.remove_member(group, req.session_id)
    return {"status": "stopped"}


@router.get("/status", response_model=SimulationStatusResponse)
async def get_status(session_id: str):
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return SimulationStatusResponse(
        session_id=session.session_id,
        state=session.state,
        current_time=session.current_time,
        speed=session.speed,
        symbol=session.symbol,
        date=session.date,
    )


@router.get("/active", response_model=SimulationStartResponse)
async def get_active_session(
    session_id: str,
    user_id: str = Depends(get_request_user_id),
):
    """Return attach metadata for an in-memory session without starting a new one."""
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.user_id != user_id:
        raise HTTPException(status_code=403, detail="Session does not belong to this user")
    if session.state == sim_svc.SimulationState.ENDED:
        raise HTTPException(status_code=410, detail="Session has ended")
    return _session_response(session)


@router.get("/groups/active", response_model=SessionGroupResponse | None)
async def get_active_group(user_id: str = Depends(get_request_user_id)):
    from app.services import session_group_service as groups
    group = _active_group_with_live_sessions(groups.get_active_group(user_id))
    return _group_response(group) if group else None


@router.patch("/groups/{group_id}/members/{session_id}", response_model=SessionGroupMember)
async def rename_group_member(group_id: str, session_id: str, req: RenameSessionGroupMemberRequest,
                              user_id: str = Depends(get_request_user_id)):
    from app.services import session_group_service as groups
    group = groups.get_group(group_id, user_id)
    if not group:
        raise HTTPException(status_code=404, detail="Session group not found")
    try:
        member = groups.rename_member(group, session_id, req.session_alias)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    session = sim_svc.get_session(session_id)
    if session:
        session.session_alias = member.get("session_alias")
        sim_svc._upsert_session_to_db(session)
    return SessionGroupMember(**member, state=session.state if session else None)


async def _control_group(group_id: str, user_id: str, action: str):
    from app.services import session_group_service as groups
    group = groups.get_group(group_id, user_id)
    if not group:
        raise HTTPException(status_code=404, detail="Session group not found")
    if group["clock_family"] == "live":
        raise HTTPException(status_code=400, detail="Live session groups cannot be paused")
    for session_id in group["member_session_ids"]:
        session = sim_svc.get_session(session_id)
        if session:
            (sim_svc.pause_session if action == "pause" else sim_svc.resume_session)(session)
    groups.update_clock(group, state="paused" if action == "pause" else "running")
    return _group_response(group)


@router.post("/groups/{group_id}/pause", response_model=SessionGroupResponse)
async def pause_group(group_id: str, user_id: str = Depends(get_request_user_id)):
    return await _control_group(group_id, user_id, "pause")


@router.post("/groups/{group_id}/resume", response_model=SessionGroupResponse)
async def resume_group(group_id: str, user_id: str = Depends(get_request_user_id)):
    return await _control_group(group_id, user_id, "resume")


@router.post("/groups/{group_id}/next-bar", response_model=SessionGroupResponse)
async def next_group_bar(group_id: str, user_id: str = Depends(get_request_user_id)):
    from app.services import session_group_service as groups
    group = groups.get_group(group_id, user_id)
    if not group:
        raise HTTPException(status_code=404, detail="Session group not found")
    if group["clock_family"] != "stepwise":
        raise HTTPException(status_code=400, detail="Next Bar is only available for Stepwise groups")
    for session_id in group["member_session_ids"]:
        session = sim_svc.get_session(session_id)
        if session:
            session.step_event.set()
    return _group_response(group)


class AICommandsActiveRequest(BaseModel):
    session_id: str


@router.post("/{session_id}/next-bar")
async def next_bar(session_id: str):
    """Advance a stepwise session by one bar. Sets the step_event to unpark the tick loop."""
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if not session.stepwise:
        raise HTTPException(status_code=400, detail="Session is not in stepwise mode")
    if session.state == SimulationState.ENDED:
        raise HTTPException(status_code=400, detail="Session has ended")
    session.step_event.set()
    return {
        "session_id": session_id,
        "bar_index": session.current_bar_index,
        "total_bars": session.total_bars,
    }


@router.post("/ai-commands/active")
async def set_ai_commands_active(req: AICommandsActiveRequest):
    """
    Called by aihelper after registering an AI command (Step 3).
    Tells the backend to start firing bar-close hooks to aihelper for this session.
    """
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    session.ai_commands_active = True
    logger.info("AI commands active for session %s", req.session_id)
    return {"status": "ok", "session_id": req.session_id}
