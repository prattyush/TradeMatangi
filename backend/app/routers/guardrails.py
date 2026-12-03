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
    """Apply in-session toggles (shared by the website and desktop routes). Nothing is applied unless every name is valid."""
    from app.services.guardrail_service import TOGGLEABLE, guardrail_flags, set_guardrail_active
    unknown = [name for name in guardrails if name not in TOGGLEABLE]
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown guardrail: {', '.join(sorted(unknown))}")
    if guardrails.get("ban") is False and getattr(session, "guardrail_ban_active", False) is True:
        raise HTTPException(status_code=409, detail="A BAN that has fired stays in force for the rest of the session")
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

    from app.services.guardrail_service import guardrail_flags
    return GuardRailStatusResponse(
        active=guardrail_flags(session),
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
    )


@router.post("/settings")
def update_settings(req: GuardRailSettingsUpdateRequest, user_id: str = Depends(get_request_user_id)):
    """Update guardrail settings for the current user."""
    updates = {k: v for k, v in req.model_dump().items() if v is not None}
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
    )
