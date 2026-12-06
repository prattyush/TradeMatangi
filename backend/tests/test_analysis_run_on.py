"""Analysis session list: pick sessions by the IST day they were run (`created_at`), like the Stats "Run on" filter."""
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import analysis_service as svc

USER = "00000000-0000-0000-0000-000000000001"
HEADERS = {"X-User-Id": USER}


def ms(iso: str) -> Decimal:
    return Decimal(int(datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp() * 1000))


def session(sid, date, created_at=None, **extra):
    row = {"session_id": sid, "user_id": USER, "symbol": "NIFTY", "date": date, "session_type": "sim", "instrument_type": "equity", **extra}
    if created_at is not None:
        row["created_at"] = created_at
    return row


ROWS = [
    session("early", "2026-01-05", ms("2026-10-11T05:00:00")),          # run 11 Oct IST
    session("late", "2026-01-06", ms("2026-10-12T20:00:00")),           # 20:00 UTC is 01:30 IST on 13 Oct
    session("next", "2026-01-07", ms("2026-10-13T05:00:00")),           # run 13 Oct IST
    session("legacy", "2026-01-08"),                                    # no created_at
    session("swing", "2026-01-09", trading_style="swing"),              # swing is never filtered
]


def listed(**filters):
    table = MagicMock()
    table.query.return_value = {"Items": [dict(r) for r in ROWS]}
    resource = MagicMock()
    resource.Table.return_value = table
    with patch("app.services.db.get_dynamodb_resource", return_value=resource):
        return {s["session_id"] for s in svc.get_sessions_for_user(USER, **filters)}


class TestRunOnFilter:
    def test_no_bounds_lists_everything(self):
        assert listed() == {"early", "late", "next", "legacy", "swing"}

    def test_single_day_uses_the_ist_day(self):
        assert listed(created_from="2026-10-13", created_to="2026-10-13") == {"late", "next", "swing"}

    def test_range_is_inclusive_and_skips_sessions_without_created_at(self):
        assert listed(created_from="2026-10-11", created_to="2026-10-12") == {"early", "swing"}
        assert "legacy" not in listed(created_from="2000-01-01")

    def test_open_ended_bounds(self):
        assert listed(created_from="2026-10-13") == {"late", "next", "swing"}
        assert listed(created_to="2026-10-11") == {"early", "swing"}

    def test_combines_with_the_market_date_range(self):
        assert listed(created_from="2026-10-13", start_date="2026-01-07") == {"next", "swing"}


class TestRoute:
    def get(self, query):
        with patch("app.services.analysis_service.get_sessions_for_user", return_value=[]) as reader, \
             patch("app.services.analysis_sharing.visible_sessions", return_value=[]) as shared:
            resp = TestClient(app).get(f"/api/analysis/sessions?{query}", headers=HEADERS)
        return resp, reader, shared

    def test_bounds_reach_the_reader(self):
        resp, reader, _ = self.get("created_from=2026-10-11&created_to=2026-10-12")
        assert resp.status_code == 200
        assert reader.call_args.kwargs["created_from"] == "2026-10-11"
        assert reader.call_args.kwargs["created_to"] == "2026-10-12"

    def test_bounds_reach_the_shared_reader(self):
        resp, _, shared = self.get("include_shared=true&created_from=2026-10-11")
        assert resp.status_code == 200
        assert shared.call_args.kwargs["created_from"] == "2026-10-11"

    def test_no_bounds_adds_no_filter_argument(self):
        _, reader, _ = self.get("symbol=NIFTY")
        assert "created_from" not in reader.call_args.kwargs and "created_to" not in reader.call_args.kwargs

    @pytest.mark.parametrize("query", ["created_from=2026-10-13&created_to=2026-10-12", "created_from=13-10-2026", "created_to=soon"])
    def test_bad_range_is_rejected(self, query):
        assert self.get(query)[0].status_code == 422


def test_summary_carries_the_run_day():
    summary = svc.compute_session_summary(session("x", "2026-01-05", ms("2026-10-12T20:00:00")), [])
    assert summary["created_date"] == "2026-10-13"
    assert svc.compute_session_summary(session("y", "2026-01-05"), [])["created_date"] is None
