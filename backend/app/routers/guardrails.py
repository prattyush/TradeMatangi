"""
GuardRails API router.

POST /api/guardrails/block    — manually trigger BLOCK for the running session
GET  /api/guardrails/status   — get current guardrail state for a session
GET  /api/guardrails/settings — get guardrail settings for the current user
POST /api/guardrails/settings — update guardrail settings for the current user
"""
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from fastapi import Depends

from app.models.schemas import (
    TriggerBlockRequest,
    SessionGuardrailToggleRequest,
    BlockRectRequest,
    ChartAveragingRequest,
    BarLockRequest,
    GuardRailStatusResponse,
    GuardRailSettingsResponse,
    GuardRailSettingsUpdateRequest,
)
from app.services import simulation as sim_svc
from app.services import user_settings_service as settings_svc
from app.dependencies import get_request_user_id

router = APIRouter(prefix="/api/guardrails", tags=["guardrails"])


@router.post("/block")
def trigger_block(req: TriggerBlockRequest):
    """Manually trigger the BLOCK guardrail on a running session."""
    session = sim_svc.get_session(req.session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    from app.services.guardrail_service import trigger_block as _trigger_block, check_guardrails
    # BAN already active — no point triggering BLOCK
    if session.guardrail_ban_active:
        raise HTTPException(status_code=409, detail="BAN guardrail is already active")

    reason, until_bar = _trigger_block(session)
    return {"status": "blocked", "reason": reason, "until_bar": until_bar}


def toggle_session_guardrails(session, guardrails: dict[str, bool]) -> dict[str, bool]:
    """Apply in-session toggles (shared by the website and desktop routes). Only dynamic guardrails (Order timing) may change; nothing
    is applied unless every name is allowed."""
    from app.services.guardrail_service import DYNAMIC, FLAG_NAMES, guardrail_flags, set_guardrail_active
    unknown = [name for name in guardrails if name not in FLAG_NAMES]
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown guardrail: {', '.join(sorted(unknown))}")
    fixed = [name for name in guardrails if name not in DYNAMIC]
    if fixed:
        raise HTTPException(status_code=409, detail=f"{', '.join(sorted(fixed))} cannot be changed during a session; change it in Settings > GuardRails for the next session")
    for name, active in guardrails.items():
        set_guardrail_active(session, name, active)
    sim_svc._upsert_session_to_db(session)
    return guardrail_flags(session)


@router.put("/session")
def set_session_guardrails(req: SessionGuardrailToggleRequest, user_id: str = Depends(get_request_user_id)):
    """Switch guardrails on or off for the running session only; the saved settings are not changed."""
    session = sim_svc.get_session(req.session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"active": toggle_session_guardrails(session, req.guardrails)}


def draw_block_rect(session, req: BlockRectRequest) -> dict:
    """Start the Block Rectangle on a session (shared by the website and desktop routes)."""
    from app.routers.trading import _get_price_for_right
    from app.services.guardrail_service import set_block_rect
    if getattr(session, "guardrail_ban_active", False) is True:
        raise HTTPException(status_code=409, detail="BAN guardrail is already active")
    if session.current_time is None:
        raise HTTPException(status_code=400, detail="Simulation has not started yet")
    price = _get_price_for_right(session, req.right)
    try:
        rect = set_block_rect(
            session, right=req.right, strike=req.strike, expiry=req.expiry, price_min=req.price_min, price_max=req.price_max,
            interval_secs=req.interval_secs, current_price=price if isinstance(price, (int, float)) else None)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    sim_svc._upsert_session_to_db(session)
    return rect


def remove_block_rect(session) -> None:
    from app.services.guardrail_service import clear_block_rect
    clear_block_rect(session)
    sim_svc._upsert_session_to_db(session)


def set_chart_averaging(session, req) -> dict:
    """BAN Averaging for one chart (shared by the website and desktop routes). 400 for a bad chart, 409 when it may not change now."""
    from app.services.guardrail_service import GuardrailConflict, chart_guardrails_state, set_averaging
    try:
        set_averaging(session, req.right, req.enabled, req.mode)
    except GuardrailConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    sim_svc._upsert_session_to_db(session)
    return chart_guardrails_state(session)


@router.put("/averaging")
def put_averaging(req: ChartAveragingRequest, user_id: str = Depends(get_request_user_id)):
    """Switch BAN Averaging on or off for one chart of the running session."""
    session = sim_svc.get_session(req.session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"chart_guardrails": set_chart_averaging(session, req)}


def set_bar_lock(session, req) -> dict:
    """Arm the bull / bear bar lock on one chart (shared by the website and desktop routes). 400 for a bad chart, 409 when it is already locked."""
    from app.services.guardrail_service import GuardrailConflict, arm_bar_lock, chart_guardrails_state
    try:
        arm_bar_lock(session, req.right, req.want, req.interval_secs)
    except GuardrailConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    sim_svc._upsert_session_to_db(session)
    return chart_guardrails_state(session)


@router.put("/bar-lock")
def put_bar_lock(req: BarLockRequest, user_id: str = Depends(get_request_user_id)):
    """Lock a chart until a bar of the chosen colour closes. There is no way to remove it: only its bar lifts it."""
    session = sim_svc.get_session(req.session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"chart_guardrails": set_bar_lock(session, req)}


@router.put("/block-rect")
def put_block_rect(req: BlockRectRequest, user_id: str = Depends(get_request_user_id)):
    """Draw the block box for the running session (replaces the previous one)."""
    session = sim_svc.get_session(req.session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"block_rect": draw_block_rect(session, req)}


@router.delete("/block-rect")
def delete_block_rect(session_id: str, user_id: str = Depends(get_request_user_id)):
    """Clear the block box: the user can always take their own box away."""
    session = sim_svc.get_session(session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status_code=404, detail="Session not found")
    remove_block_rect(session)
    return {"block_rect": None}


@router.get("/status")
def get_status(session_id: str):
    """Return current guardrail state for a session."""
    session = sim_svc.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    from app.services.guardrail_service import _current_bar_slot
    current_slot = _current_bar_slot(session)
    block_active = (
        not session.guardrail_ban_active
        and session.guardrail_block_until_bar > 0
        and current_slot <= session.guardrail_block_until_bar
    )

    from app.services.guardrail_service import chart_guardrails_state, guardrail_flags
    return GuardRailStatusResponse(
        active=guardrail_flags(session),
        block_rect=getattr(session, "block_rect", None) if isinstance(getattr(session, "block_rect", None), dict) else None,
        chart_guardrails=chart_guardrails_state(session),
        block_active=block_active,
        block_until_bar=session.guardrail_block_until_bar,
        ban_active=session.guardrail_ban_active,
        cooldown_enabled=session.guardrail_cooldown_enabled,
        consecutive_losses=session.guardrail_consecutive_losses,
        settings=GuardRailSettingsResponse(
            guardrail_block_bars=session.guardrail_block_bars,
            guardrail_cooldown_losses=session.guardrail_cooldown_losses,
            guardrail_ban_capital_pct=session.guardrail_ban_capital_pct,
            guardrail_ban_loss_trade_pct=session.guardrail_ban_loss_trade_pct,
            guardrail_ban_min_trades=getattr(session, "guardrail_ban_min_trades", 5),
            guardrail_ban_enabled=session.guardrail_ban_enabled,
            guardrail_ban_halfway_alert_enabled=getattr(session, "guardrail_ban_halfway_alert_enabled", False),
            guardrail_maxsize_alert_enabled=getattr(session, "guardrail_maxsize_alert_enabled", False),
            high_tier_pnl_threshold_pct=getattr(session, "high_tier_pnl_threshold_pct", 0.0),
            guardrail_cooldown_enabled=session.guardrail_cooldown_enabled,
            guardrail_maxsize_enabled=session.guardrail_maxsize_enabled,
            guardrail_maxsize_mode=session.guardrail_maxsize_mode,
            guardrail_maxsize_pct=session.guardrail_maxsize_pct,
            guardrail_maxsize_value=session.guardrail_maxsize_value,
            guardrail_maxentry_enabled=getattr(session, "guardrail_maxentry_enabled", False),
            guardrail_maxentry_mode=getattr(session, "guardrail_maxentry_mode", "percentage"),
            guardrail_maxentry_pct=getattr(session, "guardrail_maxentry_pct", 12.0),
            guardrail_maxentry_value=getattr(session, "guardrail_maxentry_value", 0.0),
            guardrail_mingap_enabled=getattr(session, "guardrail_mingap_enabled", False),
            guardrail_mingap_minutes=getattr(session, "guardrail_mingap_minutes", 5),
            guardrail_timing_enabled=getattr(session, "guardrail_timing_enabled", False),
            guardrail_timing_interval_min=getattr(session, "guardrail_timing_interval_min", 3),
            guardrail_timing_window_secs=getattr(session, "guardrail_timing_window_secs", 10),
            guardrail_timing_exit_edits_enabled=getattr(session, "guardrail_timing_exit_edits_enabled", False),
            guardrail_averaging_enabled=getattr(session, "guardrail_averaging_enabled", False) is True,
            guardrail_averaging_mode="cap" if getattr(session, "guardrail_averaging_mode", "block") == "cap" else "block",
        ),
    )


@router.get("/settings")
def get_settings(user_id: str = Depends(get_request_user_id)):
    """Return guardrail settings for the current user."""
    s = settings_svc.get_settings(user_id, strict=True)
    return GuardRailSettingsResponse(
        guardrail_block_bars=s.get("guardrail_block_bars", 3),
        guardrail_cooldown_block_bars=s.get("guardrail_cooldown_block_bars", 3),
        guardrail_cooldown_losses=s.get("guardrail_cooldown_losses", 3),
        guardrail_ban_capital_pct=s.get("guardrail_ban_capital_pct", 10.0),
        guardrail_ban_loss_trade_pct=s.get("guardrail_ban_loss_trade_pct", 60.0),
        guardrail_ban_min_trades=s.get("guardrail_ban_min_trades", 5),
        guardrail_ban_enabled=s.get("guardrail_ban_enabled", False),
        guardrail_ban_halfway_alert_enabled=s.get("guardrail_ban_halfway_alert_enabled", False),
        guardrail_maxsize_alert_enabled=s.get("guardrail_maxsize_alert_enabled", False),
        high_tier_pnl_threshold_pct=s.get("high_tier_pnl_threshold_pct", 0.0),
        guardrail_cooldown_enabled=s.get("guardrail_cooldown_enabled", False),
        guardrail_maxsize_enabled=s.get("guardrail_maxsize_enabled", False),
        guardrail_maxsize_mode=s.get("guardrail_maxsize_mode", "percentage"),
        guardrail_maxsize_pct=s.get("guardrail_maxsize_pct", 20.0),
        guardrail_maxsize_value=s.get("guardrail_maxsize_value", 0.0),
        guardrail_maxentry_enabled=s.get("guardrail_maxentry_enabled", False),
        guardrail_maxentry_mode=s.get("guardrail_maxentry_mode", "percentage"),
        guardrail_maxentry_pct=s.get("guardrail_maxentry_pct", 12.0),
        guardrail_maxentry_value=s.get("guardrail_maxentry_value", 0.0),
        guardrail_mingap_enabled=s.get("guardrail_mingap_enabled", False),
        guardrail_mingap_minutes=s.get("guardrail_mingap_minutes", 5),
        guardrail_timing_enabled=s.get("guardrail_timing_enabled", False),
        guardrail_timing_interval_min=s.get("guardrail_timing_interval_min", 3),
        guardrail_timing_window_secs=s.get("guardrail_timing_window_secs", 10),
        guardrail_timing_exit_edits_enabled=s.get("guardrail_timing_exit_edits_enabled", False),
        guardrail_averaging_enabled=s.get("guardrail_averaging_enabled", False),
        guardrail_averaging_mode=s.get("guardrail_averaging_mode", "block"),
        guardrail_labels_sim=s.get("guardrail_labels_sim", False),
        guardrail_labels_sim_since=s.get("guardrail_labels_sim_since", 0),
        guardrail_labels_stepwise=s.get("guardrail_labels_stepwise", False),
        guardrail_labels_stepwise_since=s.get("guardrail_labels_stepwise_since", 0),
        guardrail_labels_paper=s.get("guardrail_labels_paper", False),
        guardrail_labels_paper_since=s.get("guardrail_labels_paper_since", 0),
    )


@router.post("/settings")
def update_settings(req: GuardRailSettingsUpdateRequest, user_id: str = Depends(get_request_user_id)):
    """Update guardrail settings for the current user."""
    updates = {k: v for k, v in req.model_dump().items() if v is not None}
    from app.services.label_gate_service import stamp_label_baselines
    stamp_label_baselines(updates, settings_svc.get_settings(user_id))
    updated = settings_svc.update_settings(user_id, updates)
    return GuardRailSettingsResponse(
        guardrail_block_bars=updated.get("guardrail_block_bars", 3),
        guardrail_cooldown_block_bars=updated.get("guardrail_cooldown_block_bars", 3),
        guardrail_cooldown_losses=updated.get("guardrail_cooldown_losses", 3),
        guardrail_ban_capital_pct=updated.get("guardrail_ban_capital_pct", 10.0),
        guardrail_ban_loss_trade_pct=updated.get("guardrail_ban_loss_trade_pct", 60.0),
        guardrail_ban_min_trades=updated.get("guardrail_ban_min_trades", 5),
        guardrail_ban_enabled=updated.get("guardrail_ban_enabled", False),
        guardrail_ban_halfway_alert_enabled=updated.get("guardrail_ban_halfway_alert_enabled", False),
        guardrail_maxsize_alert_enabled=updated.get("guardrail_maxsize_alert_enabled", False),
        high_tier_pnl_threshold_pct=updated.get("high_tier_pnl_threshold_pct", 0.0),
        guardrail_cooldown_enabled=updated.get("guardrail_cooldown_enabled", False),
        guardrail_maxsize_enabled=updated.get("guardrail_maxsize_enabled", False),
        guardrail_maxsize_mode=updated.get("guardrail_maxsize_mode", "percentage"),
        guardrail_maxsize_pct=updated.get("guardrail_maxsize_pct", 20.0),
        guardrail_maxsize_value=updated.get("guardrail_maxsize_value", 0.0),
        guardrail_maxentry_enabled=updated.get("guardrail_maxentry_enabled", False),
        guardrail_maxentry_mode=updated.get("guardrail_maxentry_mode", "percentage"),
        guardrail_maxentry_pct=updated.get("guardrail_maxentry_pct", 12.0),
        guardrail_maxentry_value=updated.get("guardrail_maxentry_value", 0.0),
        guardrail_mingap_enabled=updated.get("guardrail_mingap_enabled", False),
        guardrail_mingap_minutes=updated.get("guardrail_mingap_minutes", 5),
        guardrail_timing_enabled=updated.get("guardrail_timing_enabled", False),
        guardrail_timing_interval_min=updated.get("guardrail_timing_interval_min", 3),
        guardrail_timing_window_secs=updated.get("guardrail_timing_window_secs", 10),
        guardrail_timing_exit_edits_enabled=updated.get("guardrail_timing_exit_edits_enabled", False),
        guardrail_averaging_enabled=updated.get("guardrail_averaging_enabled", False),
        guardrail_averaging_mode=updated.get("guardrail_averaging_mode", "block"),
        guardrail_labels_sim=updated.get("guardrail_labels_sim", False),
        guardrail_labels_sim_since=updated.get("guardrail_labels_sim_since", 0),
        guardrail_labels_stepwise=updated.get("guardrail_labels_stepwise", False),
        guardrail_labels_stepwise_since=updated.get("guardrail_labels_stepwise_since", 0),
        guardrail_labels_paper=updated.get("guardrail_labels_paper", False),
        guardrail_labels_paper_since=updated.get("guardrail_labels_paper_since", 0),
    )
