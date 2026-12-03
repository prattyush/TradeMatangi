"""In-session guardrail toggles (Phase 28 Sprint 2): the toggle changes the live session only, survives a resume, and a fired BAN stays."""
from __future__ import annotations

from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import guardrail_service as gsvc

HEADERS = {"X-User-Id": "00000000-0000-0000-0000-000000000001"}


@dataclass
class S:
    session_id: str = "tog-1"
    user_id: str = "00000000-0000-0000-0000-000000000001"
    guardrail_cooldown_enabled: bool = False
    guardrail_ban_enabled: bool = False
    guardrail_ban_active: bool = False
    guardrail_maxsize_enabled: bool = False
    guardrail_maxentry_enabled: bool = False
    guardrail_mingap_enabled: bool = False
    guardrail_timing_enabled: bool = False
    guardrail_overrides: dict = field(default_factory=dict)


class TestService:
    def test_toggle_sets_the_live_flag_and_records_the_override(self):
        s = S()
        flags = gsvc.set_guardrail_active(s, "timing", True)
        assert s.guardrail_timing_enabled is True and s.guardrail_overrides == {"timing": True}
        assert flags["timing"] is True and flags["mingap"] is False

    def test_toggle_off_again(self):
        s = S(guardrail_mingap_enabled=True)
        gsvc.set_guardrail_active(s, "mingap", False)
        assert s.guardrail_mingap_enabled is False and s.guardrail_overrides == {"mingap": False}

    def test_unknown_name_is_refused(self):
        with pytest.raises(ValueError):
            gsvc.set_guardrail_active(S(), "block", True)

    def test_a_fired_ban_cannot_be_turned_off(self):
        s = S(guardrail_ban_enabled=True, guardrail_ban_active=True)
        with pytest.raises(ValueError, match="BAN"):
            gsvc.set_guardrail_active(s, "ban", False)
        assert s.guardrail_ban_enabled is True

    def test_ban_can_be_turned_off_before_it_fires_and_on_again(self):
        s = S(guardrail_ban_enabled=True)
        gsvc.set_guardrail_active(s, "ban", False)
        gsvc.set_guardrail_active(s, "ban", True)
        assert s.guardrail_ban_enabled is True

    def test_resume_reapplies_saved_overrides_over_the_saved_settings(self):
        s = S(guardrail_timing_enabled=True, guardrail_mingap_enabled=False)
        gsvc.apply_overrides(s, {"timing": False, "mingap": True, "bogus": True})
        assert s.guardrail_timing_enabled is False and s.guardrail_mingap_enabled is True
        assert s.guardrail_overrides == {"timing": False, "mingap": True}

    def test_resume_without_overrides_keeps_settings(self):
        s = S(guardrail_timing_enabled=True)
        gsvc.apply_overrides(s, None)
        assert s.guardrail_timing_enabled is True and s.guardrail_overrides == {}

    def test_flags_report_every_toggleable_guardrail(self):
        assert set(gsvc.guardrail_flags(S())) == set(gsvc.TOGGLEABLE)


class TestRoute:
    def _put(self, session, body):
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=session), \
             patch("app.routers.guardrails.sim_svc._upsert_session_to_db") as upsert:
            resp = TestClient(app).put("/api/guardrails/session", json=body, headers=HEADERS)
        return resp, upsert

    def test_toggle_and_persist(self):
        s = S()
        resp, upsert = self._put(s, {"session_id": "tog-1", "guardrails": {"timing": True, "maxsize": True}})
        assert resp.status_code == 200
        assert resp.json()["active"]["timing"] is True and s.guardrail_maxsize_enabled is True
        upsert.assert_called_once()

    def test_unknown_name_applies_nothing(self):
        s = S()
        resp, upsert = self._put(s, {"session_id": "tog-1", "guardrails": {"timing": True, "nope": True}})
        assert resp.status_code == 400 and s.guardrail_timing_enabled is False
        upsert.assert_not_called()

    def test_fired_ban_cannot_be_disabled(self):
        s = S(guardrail_ban_enabled=True, guardrail_ban_active=True)
        resp, _ = self._put(s, {"session_id": "tog-1", "guardrails": {"ban": False}})
        assert resp.status_code == 409 and s.guardrail_ban_enabled is True

    def test_other_users_session_is_404(self):
        s = S(user_id="someone-else")
        resp, _ = self._put(s, {"session_id": "tog-1", "guardrails": {"timing": True}})
        assert resp.status_code == 404

    def test_empty_body_is_rejected(self):
        resp, _ = self._put(S(), {"session_id": "tog-1", "guardrails": {}})
        assert resp.status_code == 422

    def test_status_reports_active_flags(self):
        from types import SimpleNamespace
        s = SimpleNamespace(**vars(S()), guardrail_block_until_bar=0, guardrail_consecutive_losses=0, current_time="34500", strategy_interval_secs=180,
                            guardrail_block_bars=3, guardrail_cooldown_losses=3, guardrail_ban_capital_pct=10.0, guardrail_ban_loss_trade_pct=60.0,
                            guardrail_maxsize_mode="percentage", guardrail_maxsize_pct=20.0, guardrail_maxsize_value=0.0)
        s.guardrail_timing_enabled = True
        with patch("app.routers.guardrails.sim_svc.get_session", return_value=s):
            data = TestClient(app).get("/api/guardrails/status", params={"session_id": "tog-1"}).json()
        assert data["active"]["timing"] is True and data["active"]["ban"] is False
