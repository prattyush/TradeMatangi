"""Label before restart (Phase 28, Sprint 4): a new Replay, Stepwise or Paper session waits for the earlier sessions' labels."""
import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import app
from app.services import label_gate_service as gate

USER = "00000000-0000-0000-0000-000000000001"
HEADERS = {"X-User-Id": USER}
SINCE = 1_000


def row(sid, session_type="sim", created_at=2_000, date="2026-12-01", symbol="NIFTY", **extra):
    return {"session_id": sid, "user_id": USER, "session_type": session_type, "created_at": created_at, "date": date, "symbol": symbol, **extra}


def cycles(*labelled, open_=0):
    """Closed round trips with the given label flags, plus ``open_`` open ones."""
    return ([{"state": "closed", "label": {"x": 1} if flag else None} for flag in labelled]
            + [{"state": "open", "label": None}] * open_)


@pytest.fixture(autouse=True)
def clean_cache():
    gate._complete.clear()
    yield
    gate._complete.clear()


def run_check(rows, by_session, session_type="sim", settings=None, running=()):
    settings = settings if settings is not None else {f"guardrail_labels_{session_type}": True, f"guardrail_labels_{session_type}_since": SINCE}
    with patch.object(gate, "_own_sessions", return_value=rows), \
         patch.object(gate, "_is_running", side_effect=lambda sid: sid in running), \
         patch("app.services.performance_service.load_session_cycles", side_effect=lambda s, include_labels=True: by_session[s["session_id"]]):
        gate.enforce_labels_before_start(USER, session_type, settings)


class TestCheck:
    def test_unlabelled_closed_trade_blocks_and_names_the_session(self):
        with pytest.raises(HTTPException) as exc:
            run_check([row("a")], {"a": cycles(True, False, False)})
        assert exc.value.status_code == 403
        assert exc.value.detail.startswith("GUARDRAIL:LABELS:")
        assert "2026-12-01 NIFTY (2 unlabelled)" in exc.value.detail and "Replay" in exc.value.detail

    def test_fully_labelled_session_allows(self):
        run_check([row("a")], {"a": cycles(True, True)})

    def test_open_positions_and_sessions_without_trades_never_block(self):
        run_check([row("a"), row("b")], {"a": cycles(open_=2), "b": []})

    @pytest.mark.parametrize("extra", [
        {"practice": {"category": "c", "strategy": "s"}}, {"trading_style": "swing"}, {"record_type": "swing_portfolio"},
        {"created_at": 500},                      # before the box was ticked
        {"session_id": "broker-day:x"},
    ])
    def test_sessions_that_do_not_count(self, extra):
        sid = extra.get("session_id", "a")
        run_check([row("a", **extra)], {sid: cycles(False)})

    def test_running_session_does_not_count(self):
        run_check([row("a")], {"a": cycles(False)}, running={"a"})

    def test_only_the_same_type_counts(self):
        run_check([row("a", "stepwise"), row("b", "paper"), row("c", "real")], {"a": cycles(False), "b": cycles(False), "c": cycles(False)})
        with pytest.raises(HTTPException):
            run_check([row("a", "stepwise")], {"a": cycles(False)}, session_type="stepwise")
        with pytest.raises(HTTPException):
            run_check([row("b", "paper")], {"b": cycles(False)}, session_type="paper")

    def test_real_is_never_gated(self):
        run_check([row("a", "real")], {"a": cycles(False)}, session_type="real", settings={"guardrail_labels_real": True})

    def test_unticked_type_never_blocks(self):
        run_check([row("a")], {"a": cycles(False)}, settings={})

    def test_missing_baseline_blocks_nothing(self):
        run_check([row("a")], {"a": cycles(False)}, settings={"guardrail_labels_sim": True, "guardrail_labels_sim_since": 0})

    def test_many_sessions_are_named_with_a_count(self):
        rows = [row(f"s{i}", date=f"2026-12-0{i}") for i in range(1, 6)]
        with pytest.raises(HTTPException) as exc:
            run_check(rows, {r["session_id"]: cycles(False) for r in rows})
        assert "and 2 more" in exc.value.detail and exc.value.detail.index("2026-12-05") < exc.value.detail.index("2026-12-03")

    def test_a_read_failure_lets_the_start_through(self):
        settings = {"guardrail_labels_sim": True, "guardrail_labels_sim_since": SINCE}
        with patch.object(gate, "_own_sessions", side_effect=RuntimeError("offline")):
            gate.enforce_labels_before_start(USER, "sim", settings)

    def test_labelled_finished_sessions_are_not_read_again(self):
        calls = []
        def cycles_for(s, include_labels=True):
            calls.append(s["session_id"])
            return cycles(True)
        settings = {"guardrail_labels_sim": True, "guardrail_labels_sim_since": SINCE}
        with patch.object(gate, "_own_sessions", return_value=[row("a")]), patch.object(gate, "_is_running", return_value=False), \
             patch("app.services.performance_service.load_session_cycles", side_effect=cycles_for):
            gate.enforce_labels_before_start(USER, "sim", settings)
            gate.enforce_labels_before_start(USER, "sim", settings)
        assert calls == ["a"]


class TestBaseline:
    def test_tick_stamps_now_and_untick_clears(self):
        updates = {"guardrail_labels_sim": True, "guardrail_labels_paper": False}
        gate.stamp_label_baselines(updates, {"guardrail_labels_paper": True, "guardrail_labels_paper_since": 5}, now_ms=9_000)
        assert updates["guardrail_labels_sim_since"] == 9_000 and updates["guardrail_labels_paper_since"] == 0

    def test_saving_an_already_ticked_box_keeps_its_stamp(self):
        updates = {"guardrail_labels_sim": True}
        gate.stamp_label_baselines(updates, {"guardrail_labels_sim": True, "guardrail_labels_sim_since": 5}, now_ms=9_000)
        assert updates["guardrail_labels_sim_since"] == 5

    def test_untouched_types_and_client_stamps(self):
        updates = {"guardrail_labels_sim_since": 123}
        gate.stamp_label_baselines(updates, {}, now_ms=9_000)
        assert updates == {}


class TestSettingsApi:
    def test_round_trip_and_the_client_cannot_send_a_stamp(self):
        client = TestClient(app)
        stored = {"guardrail_labels_sim": True, "guardrail_labels_sim_since": 7_000}
        with patch("app.routers.guardrails.settings_svc.get_settings", return_value={}), \
             patch("app.routers.guardrails.settings_svc.update_settings", return_value=stored) as update:
            data = client.post("/api/guardrails/settings", json={"guardrail_labels_sim": True}, headers=HEADERS).json()
        assert data["guardrail_labels_sim"] is True and data["guardrail_labels_sim_since"] == 7_000
        assert data["guardrail_labels_paper"] is False
        assert update.call_args.args[1]["guardrail_labels_sim_since"] > 0
        with patch("app.routers.guardrails.settings_svc.get_settings", return_value={}), \
             patch("app.routers.guardrails.settings_svc.update_settings", return_value=stored) as update:
            client.post("/api/guardrails/settings", json={"guardrail_labels_sim_since": 1}, headers=HEADERS)
        assert "guardrail_labels_sim_since" not in update.call_args.args[1] or update.call_args.args[1]["guardrail_labels_sim_since"] != 1


class TestStartRoutes:
    def start(self, session_type, **kw):
        from app.routers import simulation
        req = SimpleNamespace(session_type=session_type, practice=kw.get("practice"))
        with patch("app.services.label_gate_service.enforce_labels_before_start", side_effect=kw.get("effect")) as check:
            asyncio.run(simulation._enforce_labels_before_start(req, USER, kw.get("resume")))
        return check

    @pytest.mark.parametrize("kind", ["sim", "stepwise", "paper"])
    def test_new_sessions_of_the_gated_types_are_checked(self, kind):
        assert self.start(kind).call_args.args == (USER, kind)

    def test_real_practice_and_resume_are_never_checked(self):
        assert not self.start("real").called
        assert not self.start("sim", practice={"category": "c"}).called
        assert not self.start("paper", resume="s1").called

    def test_the_refusal_reaches_the_caller(self):
        with pytest.raises(HTTPException) as exc:
            self.start("sim", effect=HTTPException(403, "GUARDRAIL:LABELS: x"))
        assert exc.value.status_code == 403
