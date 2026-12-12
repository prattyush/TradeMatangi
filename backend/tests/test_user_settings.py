"""
Tests for user_settings_service and GET/PUT /api/users/settings endpoints.
"""
import pytest
from unittest.mock import patch, MagicMock
from fastapi.testclient import TestClient

from app.main import app
from app.services import user_settings_service as svc

client = TestClient(app)

FIXED_USER_ID = "abc12300-0000-0000-0000-000000000001"


def _mock_db(item: dict | None = None):
    """Return a mock dynamodb resource whose Table().get_item returns item."""
    mock_resource = MagicMock()
    mock_table = MagicMock()
    mock_resource.Table.return_value = mock_table
    if item is None:
        mock_table.get_item.return_value = {}
    else:
        mock_table.get_item.return_value = {"Item": item}
    # list_tables needed by _ensure_table
    mock_resource.meta.client.list_tables.return_value = {"TableNames": ["UserSettings"]}
    return mock_resource, mock_table


# ── user_settings_service unit tests ─────────────────────────────────────────

class TestGetSettings:
    def test_returns_defaults_when_not_found(self):
        mock_resource, _ = _mock_db(None)
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.get_settings("user-123")
        assert result["historical_days"] == 2

    def test_returns_stored_value(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.get_settings("user-123")
        assert result["historical_days"] == 4

    def test_missing_field_uses_default(self):
        mock_resource, _ = _mock_db({"user_id": "user-123"})  # no historical_days
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.get_settings("user-123")
        assert result["historical_days"] == 2

    def test_db_error_returns_defaults(self):
        mock_resource = MagicMock()
        mock_resource.Table.side_effect = RuntimeError("DB unreachable")
        mock_resource.meta.client.list_tables.return_value = {"TableNames": ["UserSettings"]}
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.get_settings("user-123")
        assert result["historical_days"] == 2

    def test_legacy_risk_fractions_are_returned_as_percentage_points(self):
        mock_resource, _ = _mock_db({
            "user_id": "user-123",
            "risk_ratio_l_pct": 0.01,
            "risk_ratio_m_pct": 0.02,
            "risk_ratio_h_pct": 0.04,
        })
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.get_settings("user-123")
        assert result["risk_ratio_l_pct"] == 1.0
        assert result["risk_ratio_m_pct"] == 2.0
        assert result["risk_ratio_h_pct"] == 4.0


class TestUpdateSettings:
    def test_stores_and_returns_updated(self):
        mock_resource, mock_table = _mock_db({"user_id": "user-123", "historical_days": 2})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.update_settings("user-123", {"historical_days": 5})
        assert result["historical_days"] == 5
        mock_table.update_item.assert_called_once()

    def test_creates_when_not_found(self):
        mock_resource, mock_table = _mock_db(None)
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.update_settings("user-123", {"historical_days": 3})
        assert result["historical_days"] == 3
        mock_table.update_item.assert_called_once()

    def test_merges_with_existing(self):
        existing = {"user_id": "user-123", "historical_days": 2}
        mock_resource, mock_table = _mock_db(existing)
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            result = svc.update_settings("user-123", {"historical_days": 4})
        assert result["historical_days"] == 4

    def test_share_emails_syncs_pattern_shares(self):
        mock_resource, mock_table = _mock_db({"user_id": "user-123", "historical_days": 2})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource), \
             patch("app.services.pattern_logger_service.sync_pattern_shares") as mock_sync, \
             patch("app.services.chart_structure_service.sync_structure_shares"):
            result = svc.update_settings("user-123", {"pattern_share_emails": "A@example.com, b@example.com"})
        assert result["pattern_share_emails"] == "a@example.com, b@example.com"
        mock_sync.assert_called_once_with("user-123", "a@example.com, b@example.com")
        mock_table.update_item.assert_called_once()

    def test_default_settings_constant(self):
        assert svc.DEFAULT_SETTINGS["historical_days"] == 2
        assert svc.DEFAULT_SETTINGS["pattern_share_emails"] == ""

    def test_history_tools_on_trading_charts_is_off_by_default(self):
        # The fail-safe for the Day / Week view and scroll-back on trading charts: nothing changes until the owner turns it on.
        assert svc.DEFAULT_SETTINGS["history_tools_on_trading_charts"] == "off"


# ── API endpoint tests ────────────────────────────────────────────────────────

class TestUserSettingsEndpoints:
    def test_get_settings_returns_defaults(self):
        with patch("app.services.user_settings_service.get_settings", return_value={"historical_days": 2}):
            resp = client.get("/api/users/settings")
        assert resp.status_code == 200
        assert resp.json()["historical_days"] == 2

    def test_get_settings_returns_stored(self):
        with patch("app.services.user_settings_service.get_settings", return_value={"historical_days": 4}):
            resp = client.get("/api/users/settings")
        assert resp.status_code == 200
        assert resp.json()["historical_days"] == 4

    def test_put_settings_valid(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"historical_days": 3}) as mock_fn:
            resp = client.put("/api/users/settings", json={"historical_days": 3})
        assert resp.status_code == 200
        assert resp.json()["historical_days"] == 3
        mock_fn.assert_called_once_with(FIXED_USER_ID, {"historical_days": 3})

    @pytest.mark.parametrize("value", ["off", "sim", "all"])
    def test_put_history_tools_accepts_the_three_choices(self, value):
        with patch("app.services.user_settings_service.update_settings", return_value={"history_tools_on_trading_charts": value}) as mock_fn:
            resp = client.put("/api/users/settings", json={"history_tools_on_trading_charts": value})
        assert resp.status_code == 200
        mock_fn.assert_called_once_with(FIXED_USER_ID, {"history_tools_on_trading_charts": value})

    @pytest.mark.parametrize("value", ["on", "real", True, 1, ""])
    def test_put_history_tools_rejects_anything_else(self, value):
        assert client.put("/api/users/settings", json={"history_tools_on_trading_charts": value}).status_code == 422

    def test_put_settings_out_of_range_low(self):
        resp = client.put("/api/users/settings", json={"historical_days": 0})
        assert resp.status_code == 422

    def test_put_settings_out_of_range_high(self):
        resp = client.put("/api/users/settings", json={"historical_days": 6})
        assert resp.status_code == 422

    def test_put_settings_boundary_1(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"historical_days": 1}):
            resp = client.put("/api/users/settings", json={"historical_days": 1})
        assert resp.status_code == 200
        assert resp.json()["historical_days"] == 1

    def test_put_settings_boundary_5(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"historical_days": 5}):
            resp = client.put("/api/users/settings", json={"historical_days": 5})
        assert resp.status_code == 200
        assert resp.json()["historical_days"] == 5

    def test_put_risk_percentages_preserves_percentage_points(self):
        updated = {
            "historical_days": 2,
            "risk_ratio_l_pct": 1.0,
            "risk_ratio_m_pct": 2.0,
            "risk_ratio_h_pct": 10.0,
        }
        with patch("app.services.user_settings_service.update_settings", return_value=updated) as mock_fn:
            resp = client.put("/api/users/settings", json={
                "risk_ratio_l_pct": 1,
                "risk_ratio_m_pct": 2,
                "risk_ratio_h_pct": 10,
            })
        assert resp.status_code == 200
        assert resp.json()["risk_ratio_h_pct"] == 10.0
        assert mock_fn.call_args[0][1] == {
            "risk_ratio_l_pct": 1,
            "risk_ratio_m_pct": 2,
            "risk_ratio_h_pct": 10,
        }

    def test_put_risk_percentage_allows_values_above_one(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"historical_days": 2}):
            resp = client.put("/api/users/settings", json={"risk_ratio_m_pct": 2})
        assert resp.status_code == 200

    def test_put_risk_percentage_rejects_non_positive_or_above_100(self):
        assert client.put("/api/users/settings", json={"risk_ratio_l_pct": 0}).status_code == 422
        assert client.put("/api/users/settings", json={"risk_ratio_l_pct": 101}).status_code == 422

    def test_put_pattern_share_emails(self):
        updated = {
            "historical_days": 2,
            "funds_ratio_l_pct": 0.03,
            "funds_ratio_m_pct": 0.06,
            "funds_ratio_h_pct": 0.12,
            "analysis_price_source": "options",
            "experimental_patterns_enabled": False,
            "pattern_share_emails": "a@example.com, b@example.com",
        }
        with patch("app.services.user_settings_service.update_settings", return_value=updated) as mock_fn:
            resp = client.put("/api/users/settings", json={"pattern_share_emails": "a@example.com, b@example.com"})
        assert resp.status_code == 200
        assert resp.json()["pattern_share_emails"] == "a@example.com, b@example.com"
        called = mock_fn.call_args[0][1]
        assert called["pattern_share_emails"] == "a@example.com, b@example.com"

    def test_get_route_exists(self):
        with patch("app.services.user_settings_service.get_settings", return_value={"historical_days": 2}):
            resp = client.get("/api/users/settings")
        assert resp.status_code != 404

    def test_put_route_exists(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"historical_days": 2}):
            resp = client.put("/api/users/settings", json={"historical_days": 2})
        assert resp.status_code != 404

    def test_analysis_price_source_default_in_response(self):
        """GET /api/users/settings includes analysis_price_source with default 'options'."""
        with patch("app.services.user_settings_service.get_settings", return_value={
            "historical_days": 2,
            "funds_ratio_l_pct": 0.03,
            "funds_ratio_m_pct": 0.06,
            "funds_ratio_h_pct": 0.12,
            "analysis_price_source": "options",
        }):
            resp = client.get("/api/users/settings")
        assert resp.status_code == 200
        assert resp.json()["analysis_price_source"] == "options"

    def test_put_analysis_price_source_underlying(self):
        """PUT /api/users/settings accepts analysis_price_source='underlying'."""
        updated = {
            "historical_days": 2,
            "funds_ratio_l_pct": 0.03,
            "funds_ratio_m_pct": 0.06,
            "funds_ratio_h_pct": 0.12,
            "analysis_price_source": "underlying",
        }
        with patch("app.services.user_settings_service.update_settings", return_value=updated) as mock_fn:
            resp = client.put("/api/users/settings", json={"analysis_price_source": "underlying"})
        assert resp.status_code == 200
        assert resp.json()["analysis_price_source"] == "underlying"
        called_settings = mock_fn.call_args[0][1]
        assert called_settings["analysis_price_source"] == "underlying"

    def test_default_analysis_price_source_in_constant(self):
        """DEFAULT_SETTINGS includes analysis_price_source='options'."""
        assert svc.DEFAULT_SETTINGS["analysis_price_source"] == "options"

    def test_override_session_enabled_default_in_constant(self):
        """DEFAULT_SETTINGS includes override_session_enabled=False."""
        assert svc.DEFAULT_SETTINGS["override_session_enabled"] is False

    def test_get_settings_includes_override_session_enabled(self):
        """GET /api/users/settings includes override_session_enabled with default False."""
        with patch("app.services.user_settings_service.get_settings", return_value={
            "historical_days": 2,
            "override_session_enabled": False,
        }):
            resp = client.get("/api/users/settings")
        assert resp.status_code == 200
        assert resp.json()["override_session_enabled"] is False

    def test_put_override_session_enabled(self):
        """PUT /api/users/settings accepts override_session_enabled=true."""
        updated = {
            "historical_days": 2,
            "override_session_enabled": True,
        }
        with patch("app.services.user_settings_service.update_settings", return_value=updated) as mock_fn:
            resp = client.put("/api/users/settings", json={"override_session_enabled": True})
        assert resp.status_code == 200
        assert resp.json()["override_session_enabled"] is True
        called_settings = mock_fn.call_args[0][1]
        assert called_settings["override_session_enabled"] is True


def test_entry_protection_is_enabled_for_new_and_previously_disabled_users():
    from app.models.schemas import UserSettingsResponse
    for item in (None, {"user_id": "user-123", "entry_auto_sl_enabled": False}):
        resource, _ = _mock_db(item)
        with patch("app.services.db.get_dynamodb_resource", return_value=resource):
            assert svc.get_settings("user-123")["entry_auto_sl_enabled"] is True
    assert UserSettingsResponse().entry_auto_sl_enabled is True


def test_old_clients_cannot_disable_protection_or_reset_the_delay():
    resource, table = _mock_db({"user_id": "user-123", "entry_auto_sl_enabled": False, "entry_auto_sl_delay_sec": 7})
    with patch("app.services.db.get_dynamodb_resource", return_value=resource):
        result = svc.update_settings("user-123", {"entry_auto_sl_enabled": False})
    assert result["entry_auto_sl_enabled"] is True
    assert result["entry_auto_sl_delay_sec"] == 7
    table.update_item.assert_not_called()


class TestWebsiteChartRenderer:
    def test_old_settings_default_to_lightweight(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            assert svc.get_settings("user-123")["website_chart_renderer"] == "lightweight"

    def test_renderer_only_update_does_not_request_broker_switch(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"website_chart_renderer": "kline"}) as update:
            response = client.put("/api/users/settings", json={"website_chart_renderer": "kline"})
        assert response.status_code == 200
        assert response.json()["website_chart_renderer"] == "kline"
        update.assert_called_once_with(FIXED_USER_ID, {"website_chart_renderer": "kline"})

    @pytest.mark.parametrize("renderer", ["unknown", "KLine", "", 123])
    def test_invalid_renderer_rejected(self, renderer):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json={"website_chart_renderer": renderer}).status_code == 422
        update.assert_not_called()


class TestWebsiteAnalysisChartRenderer:
    """Analysis & Patterns renderer is independent of the trading chart renderer."""

    def test_old_settings_default_to_lightweight(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "website_chart_renderer": "kline"})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            settings = svc.get_settings("user-123")
        assert settings["website_analysis_chart_renderer"] == "lightweight"
        assert settings["website_chart_renderer"] == "kline"

    def test_update_only_changes_analysis_renderer(self):
        with patch("app.services.user_settings_service.update_settings", return_value={"website_analysis_chart_renderer": "kline"}) as update:
            response = client.put("/api/users/settings", json={"website_analysis_chart_renderer": "kline"})
        assert response.status_code == 200
        assert response.json()["website_analysis_chart_renderer"] == "kline"
        update.assert_called_once_with(FIXED_USER_ID, {"website_analysis_chart_renderer": "kline"})

    @pytest.mark.parametrize("renderer", ["unknown", "KLine", "", 123])
    def test_invalid_renderer_rejected(self, renderer):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json={"website_analysis_chart_renderer": renderer}).status_code == 422
        update.assert_not_called()


class TestNextExpiryOnExpiryDaySetting:
    def test_default_is_off_and_old_records_get_it(self):
        assert svc.DEFAULT_SETTINGS["next_expiry_on_expiry_day"] is False
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            assert svc.get_settings("user-123")["next_expiry_on_expiry_day"] is False

    def test_it_is_saved_and_read_back(self):
        body = {"next_expiry_on_expiry_day": True}
        with patch("app.services.user_settings_service.update_settings", return_value=body) as update:
            response = client.put("/api/users/settings", json=body)
        assert response.status_code == 200 and response.json()["next_expiry_on_expiry_day"] is True
        update.assert_called_once_with(FIXED_USER_ID, body)

    def test_a_stored_value_is_a_bool(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "next_expiry_on_expiry_day": True})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            assert svc.get_settings("user-123")["next_expiry_on_expiry_day"] is True
            assert svc.wants_next_expiry("user-123") is True
        assert svc.wants_next_expiry(None) is False


class TestAutoStartRecordingSetting:
    def test_default_is_off_and_old_records_get_it(self):
        assert svc.DEFAULT_SETTINGS["auto_start_recording"] is False
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            assert svc.get_settings("user-123")["auto_start_recording"] is False

    def test_it_is_saved_and_read_back(self):
        body = {"auto_start_recording": True}
        with patch("app.services.user_settings_service.update_settings", return_value=body) as update:
            response = client.put("/api/users/settings", json=body)
        assert response.status_code == 200 and response.json()["auto_start_recording"] is True
        update.assert_called_once_with(FIXED_USER_ID, body)

    def test_a_stored_value_is_a_bool(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "auto_start_recording": True})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            assert svc.get_settings("user-123")["auto_start_recording"] is True

    def test_a_non_boolean_is_rejected(self):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json={"auto_start_recording": "maybe"}).status_code == 422
        update.assert_not_called()


class TestTargetLevelsAndCandleAlertSettings:
    def test_defaults(self):
        assert svc.DEFAULT_SETTINGS["pnl_target_levels"] == ""
        assert svc.DEFAULT_SETTINGS["candle_alert_enabled"] is False
        assert svc.DEFAULT_SETTINGS["candle_alert_interval_min"] == 3
        assert svc.DEFAULT_SETTINGS["candle_alert_seconds_before"] == 15

    def test_old_records_get_defaults(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            settings = svc.get_settings("user-123")
        assert settings["pnl_target_levels"] == ""
        assert settings["candle_alert_enabled"] is False

    @pytest.mark.parametrize("raw,expected", [
        ("0,3,6,10,15,18", "0,3,6,10,15,18"),
        (" 0 , 3.5 ,, -2 ", "0,3.5,-2"),
        ("", ""),
    ])
    def test_target_levels_are_normalized(self, raw, expected):
        with patch("app.services.user_settings_service.update_settings", return_value={"pnl_target_levels": expected}) as update:
            response = client.put("/api/users/settings", json={"pnl_target_levels": raw})
        assert response.status_code == 200
        update.assert_called_once_with(FIXED_USER_ID, {"pnl_target_levels": expected})

    @pytest.mark.parametrize("raw", ["a,b", "1,nan", "1,inf", "1e12", ",".join(["1"] * 21)])
    def test_invalid_target_levels_rejected(self, raw):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json={"pnl_target_levels": raw}).status_code == 422
        update.assert_not_called()

    def test_candle_alert_update(self):
        body = {"candle_alert_enabled": True, "candle_alert_interval_min": 3, "candle_alert_seconds_before": 15}
        with patch("app.services.user_settings_service.update_settings", return_value=body) as update:
            response = client.put("/api/users/settings", json=body)
        assert response.status_code == 200
        assert response.json()["candle_alert_seconds_before"] == 15
        update.assert_called_once_with(FIXED_USER_ID, body)

    @pytest.mark.parametrize("body", [
        {"candle_alert_interval_min": 4},
        {"candle_alert_seconds_before": 0},
        {"candle_alert_seconds_before": 601},
        {"candle_alert_interval_min": 1, "candle_alert_seconds_before": 60},
        {"candle_alert_interval_min": 3, "candle_alert_seconds_before": 200},
    ])
    def test_invalid_candle_alert_rejected(self, body):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json=body).status_code == 422
        update.assert_not_called()


class TestMilestonesPnlDisplaySettings:
    def test_defaults(self):
        assert svc.DEFAULT_SETTINGS["pnl_max_win_pct"] == 10.0
        assert svc.DEFAULT_SETTINGS["show_bar_pnl_label"] is True
        assert svc.DEFAULT_SETTINGS["desktop_pnl_display_mode"] == "currency"

    def test_old_records_get_defaults(self):
        mock_resource, _ = _mock_db({"user_id": "user-123", "historical_days": 4})
        with patch("app.services.db.get_dynamodb_resource", return_value=mock_resource):
            settings = svc.get_settings("user-123")
        assert settings["pnl_max_win_pct"] == 10.0
        assert settings["show_bar_pnl_label"] is True

    def test_milestones_mode_max_win_and_bar_label_are_saved(self):
        body = {"desktop_pnl_display_mode": "milestones", "pnl_max_win_pct": 6.5, "show_bar_pnl_label": False}
        with patch("app.services.user_settings_service.update_settings", return_value=body) as update:
            response = client.put("/api/users/settings", json=body)
        assert response.status_code == 200
        update.assert_called_once_with(FIXED_USER_ID, body)

    @pytest.mark.parametrize("body", [
        {"desktop_pnl_display_mode": "steps"},
        {"pnl_max_win_pct": 0},
        {"pnl_max_win_pct": 100.5},
        {"pnl_max_win_pct": "nan"},
        {"show_bar_pnl_label": "maybe"},
    ])
    def test_invalid_values_rejected(self, body):
        with patch("app.services.user_settings_service.update_settings") as update:
            assert client.put("/api/users/settings", json=body).status_code == 422
        update.assert_not_called()
