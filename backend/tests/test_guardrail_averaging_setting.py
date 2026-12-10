"""
Tests for the BAN Averaging Guardrails setting (Phase 28 Sprint 38): with the setting on, a new session starts with BAN Averaging on for
every chart that can hold a position (CE and PE of an options session, the one chart of an equity session), in the chosen mode. With it
off, nothing is switched on. The per-chart dropdown keeps working, and a resume restores the session's own saved state.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import guardrail_service as gsvc
from app.services import user_settings_service as settings_svc
from tests.test_guardrail_averaging import FLAT, HEADERS, POS, PRICE, STRIKE, EXPIRY, TRADES, pos, trade
from app.models.schemas import TradeSide

SETTINGS = "app.services.user_settings_service.get_settings"


@dataclass
class Sess:
    session_id: str = "averaging-setting"
    user_id: str = "00000000-0000-0000-0000-000000000001"
    symbol: str = "NIFTY"
    instrument_type: str = "options"
    right: str | None = "CE"
    session_type: str = "sim"
    chart_averaging: dict = field(default_factory=dict)
    queue: object = field(default_factory=lambda: MagicMock())


def started(settings: dict, **session) -> Sess:
    sess = Sess(**session)
    with patch(SETTINGS, return_value=settings):
        gsvc.initialize_guardrails(sess, "u")
    return sess


class TestDefaults:
    def test_off_and_block_by_default(self):
        assert settings_svc.DEFAULT_SETTINGS["guardrail_averaging_enabled"] is False
        assert settings_svc.DEFAULT_SETTINGS["guardrail_averaging_mode"] == "block"

    def test_a_session_started_with_no_setting_has_nothing_on(self):
        sess = started({})
        assert sess.chart_averaging == {} and sess.guardrail_averaging_enabled is False and sess.guardrail_averaging_mode == "block"

    def test_a_disabled_setting_leaves_the_mode_choice_unused(self):
        assert started({"guardrail_averaging_enabled": False, "guardrail_averaging_mode": "cap"}).chart_averaging == {}


class TestSeeding:
    @pytest.mark.parametrize("mode", ["block", "cap"])
    def test_options_session_gets_ce_and_pe_in_the_chosen_mode(self, mode):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": mode})
        assert sess.chart_averaging == {"CE": {"mode": mode}, "PE": {"mode": mode}}

    def test_the_underlying_of_an_options_session_is_not_seeded(self):
        assert "UL" not in started({"guardrail_averaging_enabled": True}).chart_averaging

    def test_equity_session_gets_its_one_chart(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"}, instrument_type="equity", right=None)
        assert sess.chart_averaging == {"UL": {"mode": "cap"}}

    def test_an_unknown_mode_falls_back_to_block(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "nope"})
        assert sess.chart_averaging == {"CE": {"mode": "block"}, "PE": {"mode": "block"}}

    def test_real_and_paper_sessions_are_seeded_too(self):
        for kind in ("real", "paper", "stepwise"):
            assert set(started({"guardrail_averaging_enabled": True}, session_type=kind).chart_averaging) == {"CE", "PE"}

    def test_the_session_reports_the_setting(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"})
        assert sess.guardrail_averaging_enabled is True and sess.guardrail_averaging_mode == "cap"


class TestSeededChartsWork:
    def _check(self, sess, side="BUY", qty=50, right="CE", position=None, price=90.0):
        with patch(POS, return_value=position or pos()), patch(PRICE, return_value=price):
            return gsvc.check_averaging(sess, side, qty, right, STRIKE, EXPIRY)

    def test_block_refuses_an_add_in_loss_on_both_charts(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "block"})
        assert self._check(sess, right="CE")[2].startswith("AVERAGING:")
        assert self._check(sess, right="PE")[2].startswith("AVERAGING:")

    def test_cap_trims_an_add_in_loss_to_the_first_entry(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"})
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            qty, requested, reason = self._check(sess, qty=100, position=pos(qty=40))
        assert qty == 40 and reason == ""

    def test_an_entry_on_a_flat_book_and_a_profitable_add_are_free(self):
        sess = started({"guardrail_averaging_enabled": True})
        assert self._check(sess, position=FLAT) == (50, None, "")
        assert self._check(sess, price=120.0) == (50, None, "")

    def test_a_chart_can_be_switched_off_when_flat_but_not_with_a_position(self):
        sess = started({"guardrail_averaging_enabled": True})
        with patch(TRADES, return_value=[trade(TradeSide.BUY, 40, 100)]):
            with pytest.raises(gsvc.GuardrailConflict):
                gsvc.set_averaging(sess, "CE", False)
            assert gsvc.set_averaging(sess, "PE", False) == {"CE": {"mode": "block"}}
        with patch(TRADES, return_value=[]):
            assert gsvc.set_averaging(sess, "CE", False) == {}


class TestResume:
    def test_a_resume_restores_the_saved_charts_not_the_setting(self):
        settings = {"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "block"}
        first = started(settings)
        with patch(TRADES, return_value=[]):
            gsvc.set_averaging(first, "PE", False)  # PE turned off while flat
        saved = gsvc.chart_guardrails_record(first)
        resumed = started(settings)  # a resume runs initialize_guardrails first (seeds CE + PE) ...
        gsvc.restore_chart_guardrails(resumed, saved)  # ... then the saved record replaces it
        assert resumed.chart_averaging == {"CE": {"mode": "block"}}

    def test_a_resume_with_everything_switched_off_stays_off(self):
        settings = {"guardrail_averaging_enabled": True}
        resumed = started(settings)
        gsvc.restore_chart_guardrails(resumed, None)
        assert resumed.chart_averaging == {}

    def test_the_seeded_state_is_what_a_save_writes(self):
        sess = started({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"})
        record = gsvc.chart_guardrails_record(sess)
        assert record["averaging"] == {"CE": {"mode": "cap"}, "PE": {"mode": "cap"}}


class TestSettingsRoute:
    def _post(self, body):
        with patch("app.services.user_settings_service.update_settings", side_effect=lambda uid, u: {**u}), \
             patch("app.services.user_settings_service.get_settings", return_value={}):
            return TestClient(app).post("/api/guardrails/settings", json=body, headers=HEADERS)

    def test_round_trip(self):
        resp = self._post({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["guardrail_averaging_enabled"] is True and resp.json()["guardrail_averaging_mode"] == "cap"

    def test_defaults_when_nothing_is_stored(self):
        with patch("app.services.user_settings_service.get_settings", return_value={}):
            resp = TestClient(app).get("/api/guardrails/settings", headers=HEADERS)
        assert resp.status_code == 200
        assert resp.json()["guardrail_averaging_enabled"] is False and resp.json()["guardrail_averaging_mode"] == "block"

    def test_an_invalid_mode_is_a_422(self):
        assert self._post({"guardrail_averaging_mode": "nope"}).status_code == 422


class TestCreateSession:
    """create_session saves the session once before the setting is applied, so it saves again when charts were started on."""

    def _create(self, settings, instrument_type="options"):
        from app.services import simulation as sim
        kwargs = {"strike": 24000, "expiry": "2026-06-09", "right": "CE"} if instrument_type == "options" else {}
        with patch(SETTINGS, return_value=settings), patch.object(sim, "_upsert_session_to_db") as upsert:
            session = sim.create_session("NIFTY", "2026-06-05", "09:15:00", 1.0, instrument_type=instrument_type, **kwargs)
        return session, upsert

    def test_the_setting_on_starts_both_charts_and_saves_them(self):
        session, upsert = self._create({"guardrail_averaging_enabled": True, "guardrail_averaging_mode": "cap"})
        assert session.chart_averaging == {"CE": {"mode": "cap"}, "PE": {"mode": "cap"}}
        assert upsert.call_count == 2

    def test_the_setting_off_starts_nothing_and_saves_once(self):
        session, upsert = self._create({})
        assert session.chart_averaging == {} and upsert.call_count == 1

    def test_equity_session(self):
        session, _ = self._create({"guardrail_averaging_enabled": True}, instrument_type="equity")
        assert session.chart_averaging == {"UL": {"mode": "block"}}
