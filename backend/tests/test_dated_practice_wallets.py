from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import boto3
from fastapi import HTTPException
from fastapi.testclient import TestClient
from moto import mock_aws
import pytest

from app.main import app
from app.services import paper_wallet, practice_wallets as wallets, simulation, wallet_service

USER = "dated-wallet-user"
DATE = "2026-10-09"


@pytest.fixture
def db(monkeypatch):
    with mock_aws():
        resource = boto3.resource("dynamodb", region_name="ap-south-1")
        client = boto3.client("dynamodb", region_name="ap-south-1")
        monkeypatch.setattr("app.services.db.get_dynamodb_resource", lambda: resource)
        monkeypatch.setattr("app.services.db.get_dynamodb_client", lambda: client)
        paper_wallet._ready_endpoints.clear()
        wallet_service._ledgers.clear()
        for name, keys in [("WalletLedgers", ["user_id", "ledger_id"]), ("Wallet", ["user_id", "date"]),
                           ("Sessions", ["session_id"]), ("Orders", ["session_id", "order_id"])]:
            resource.create_table(TableName=name, KeySchema=[{"AttributeName": key, "KeyType": "HASH" if index == 0 else "RANGE"} for index, key in enumerate(keys)],
                AttributeDefinitions=[{"AttributeName": key, "AttributeType": "S"} for key in keys], BillingMode="PAY_PER_REQUEST")
        yield resource
        wallet_service._ledgers.clear()
        simulation._sessions.clear()


def seed(db, kind, date, amount):
    db.Table("WalletLedgers").put_item(Item={"user_id": USER, "ledger_id": f"{kind}:{date}", "date": date,
        "ledger_kind": kind, "current_balance": Decimal(str(amount))})


def test_same_kind_carry_forward_existing_date_and_no_legacy_real_seed(db):
    db.Table("Wallet").put_item(Item={"user_id": USER, "date": DATE, "current_balance": Decimal("999999")})
    seed(db, "real", DATE, 888888)
    assert wallets.read(USER, DATE, "paper")["current_balance"] == 150000
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 150000
    seed(db, "paper", "2026-10-10", 153000)
    seed(db, "sim", "2026-10-10", 148000)
    assert wallets.read(USER, "2026-10-11", "paper")["current_balance"] == 153000
    assert wallets.read(USER, "2026-10-11", "sim")["current_balance"] == 148000
    seed(db, "paper", "2026-10-10", 200000)
    assert wallets.read(USER, "2026-10-11", "paper")["current_balance"] == 153000


def test_paper_reset_after_stop_is_shared_by_clients_but_not_other_modes(db):
    seed(db, "sim", DATE, 120000)
    seed(db, "real", DATE, 999999)
    token, _ = paper_wallet.claim_session(USER, DATE, "NIFTY")
    paper_wallet.finish_session_claim(USER, DATE, "NIFTY", token, "stopped", desktop=True)
    paper_wallet.lock(USER, DATE)
    with pytest.raises(HTTPException) as blocked:
        wallets.reset(USER, DATE, "paper", 180000)
    assert blocked.value.status_code == 409
    paper_wallet.stop_desktop_session(USER, DATE, "NIFTY", "stopped")
    assert wallets.reset(USER, DATE, "paper", 180000) == 180000
    paper_wallet.complete_desktop_cleanup(USER, DATE, "NIFTY", "stopped")
    client = TestClient(app)
    headers = {"X-User-Id": USER}
    result = client.post(f"/api/wallet/reset?date={DATE}&mode=paper", headers=headers, json={"amount": 180000})
    assert result.status_code == 200
    desktop = client.get(f"/api/desktop/v1/trading/wallet?date={DATE}&desktop_mode=paper", headers=headers)
    assert desktop.json()["balance"] == 180000
    assert desktop.json()["locked"] is False
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 120000
    assert wallets.read(USER, DATE, "real")["current_balance"] == 999999


def test_replay_stepwise_reset_does_not_touch_paper_real_or_legacy(db):
    seed(db, "paper", DATE, 130000)
    seed(db, "real", DATE, 990000)
    client = TestClient(app)
    headers = {"X-User-Id": USER}
    result = client.post(f"/api/desktop/v1/trading/wallet/reset?date={DATE}&desktop_mode=stepwise", headers=headers, json={"amount": 200000})
    assert result.status_code == 200
    assert client.get(f"/api/wallet?date={DATE}&mode=stepwise", headers=headers).json()["balance"] == 200000
    assert wallets.read(USER, DATE, "paper")["current_balance"] == 130000
    assert wallets.read(USER, DATE, "real")["current_balance"] == 990000
    assert "Item" not in db.Table("Wallet").get_item(Key={"user_id": USER, "date": DATE})
    wallet_service._ledgers[(USER, f"stepwise:{DATE}")] = 1
    assert client.get(f"/api/wallet?date={DATE}&mode=stepwise", headers=headers).json()["balance"] == 200000


def test_replay_and_stepwise_have_separate_dated_wallets(db):
    client = TestClient(app)
    headers = {"X-User-Id": USER}
    client.post(f"/api/wallet/reset?date={DATE}&mode=sim", headers=headers, json={"amount": 120000})
    client.post(f"/api/wallet/reset?date={DATE}&mode=stepwise", headers=headers, json={"amount": 80000})
    assert client.get(f"/api/wallet?date={DATE}&mode=sim", headers=headers).json()["balance"] == 120000
    assert client.get(f"/api/wallet?date={DATE}&mode=replay", headers=headers).json()["balance"] == 120000
    stepwise = client.get(f"/api/wallet?date={DATE}&mode=stepwise", headers=headers).json()
    assert stepwise["balance"] == 80000 and stepwise["ledger_kind"] == "stepwise"
    desktop = client.get(f"/api/desktop/v1/trading/wallet?date={DATE}&desktop_mode=replay", headers=headers).json()
    assert desktop["balance"] == 120000
    assert client.get(f"/api/desktop/v1/trading/wallet?date={DATE}&desktop_mode=stepwise", headers=headers).json()["balance"] == 80000
    # a trade-sized change to one does not move the other
    wallet_service.debit_ledger(USER, 5000, DATE, f"stepwise:{DATE}", "stepwise")
    assert wallets.read(USER, DATE, "stepwise")["current_balance"] == 75000
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 120000
    assert wallets.read(USER, DATE, "stepwise")["ledger_kind"] == "stepwise"


def test_each_kind_carries_forward_only_from_its_own_earlier_days(db):
    seed(db, "sim", "2026-10-08", 111000)
    seed(db, "stepwise", "2026-10-07", 90000)
    db.Table("WalletLedgers").update_item(Key={"user_id": USER, "ledger_id": "sim:2026-10-08"},
        UpdateExpression="SET initial_balance = :b", ExpressionAttributeValues={":b": Decimal("100000")})
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 111000
    assert wallets.read(USER, DATE, "stepwise")["current_balance"] == 90000
    # a Stepwise day with no earlier Stepwise wallet starts at the default, never from a Replay wallet
    assert wallets.read(USER, "2026-09-01", "stepwise")["current_balance"] == 150000


def test_a_running_stepwise_session_blocks_only_the_stepwise_wallet(db):
    session = simulation.SimulationSession("s1", "NIFTY", DATE, "09:15:00", 1, user_id=USER, session_type="stepwise", wallet_ledger_id=f"stepwise:{DATE}")
    simulation._sessions["s1"] = session
    assert wallets.blocked(USER, DATE, "stepwise")
    assert wallets.blocked(USER, DATE, "sim") is None
    assert wallets.blocked(USER, DATE, "paper") is None


def test_kind_for_session_type_and_ledger_kind_of():
    assert [wallets.kind_for_session_type(t) for t in ("sim", "stepwise", "paper")] == ["sim", "stepwise", "paper"]
    assert wallets.kind_for(DATE, "replay") == "sim" and wallets.kind_for(DATE, "stepwise") == "stepwise"
    assert wallets.ledger_kind_of("stepwise:2026-10-09") == "stepwise"
    assert wallets.ledger_kind_of("") == "sim" and wallets.ledger_kind_of("sim:2026-10-09") == "sim"


def test_default_today_is_paper_and_selected_historical_date_is_sim(db):
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    seed(db, "paper", today, 300000)
    seed(db, "sim", today, 200000)
    seed(db, "sim", "2020-01-02", 190000)
    client = TestClient(app)
    headers = {"X-User-Id": USER}
    assert client.get(f"/api/wallet?date={today}", headers=headers).json()["balance"] == 300000
    assert client.get("/api/wallet?date=2020-01-02", headers=headers).json()["balance"] == 190000


@pytest.mark.parametrize("session_type", ["paper", "sim", "stepwise"])
@pytest.mark.parametrize("state", [simulation.SimulationState.RUNNING, simulation.SimulationState.PAUSED])
def test_same_wallet_on_session_blocks_reset_but_other_wallets_and_history_do_not(db, session_type, state):
    from types import SimpleNamespace
    session = SimpleNamespace(user_id=USER, date=DATE, session_type=session_type, state=state)
    simulation._sessions["on"] = session
    kind = "paper" if session_type == "paper" else "sim"
    with pytest.raises(HTTPException) as error:
        wallets.reset(USER, DATE, kind, 123000)
    assert error.value.status_code == 409
    other = "sim" if kind == "paper" else "paper"
    assert wallets.reset(USER, DATE, other, 123000) == 123000
    assert wallets.reset(USER, "2026-10-08", kind, 123000) == 123000
    session.state = simulation.SimulationState.ENDED
    db.Table("Sessions").put_item(Item={"session_id": "old", "user_id": USER, "date": DATE, "session_type": "sim", "state": "running"})
    db.Table("Orders").put_item(Item={"session_id": "old", "order_id": "old-order", "user_id": USER, "status": "PENDING", "wallet_ledger_id": f"sim:{DATE}"})
    assert wallets.reset(USER, DATE, "sim", 123000) == 123000
    assert wallets.reset(USER, DATE, "paper", 111000) == 111000
    assert db.Table("Orders").scan()["Count"] == 1


def test_replay_start_reset_revision_races_fail_closed(db):
    version = wallets.begin_start(USER, DATE)
    assert wallets.reset(USER, DATE, "sim", 220000) == 220000
    with pytest.raises(HTTPException) as error:
        wallets.confirm_start(USER, DATE, version)
    assert error.value.status_code == 409
    version = wallets.begin_start(USER, DATE)
    db.Table("Sessions").put_item(Item={"session_id": "prepared", "user_id": USER, "date": DATE, "session_type": "sim", "state": "idle"})
    wallets.confirm_start(USER, DATE, version)
    assert wallets.reset(USER, DATE, "sim", 230000) == 230000


def test_reset_storage_failure_preserves_balance_and_history(db, monkeypatch):
    seed(db, "paper", DATE, 140000)
    monkeypatch.setattr("app.services.db.get_dynamodb_client", lambda: (_ for _ in ()).throw(RuntimeError("offline")))
    with pytest.raises(HTTPException) as error:
        wallets.reset(USER, DATE, "paper", 180000)
    assert error.value.status_code == 503
    assert paper_wallet.balance(USER, DATE) == 140000


def test_stopped_empty_paper_resume_preserves_capital_with_updated_wallet(db, monkeypatch):
    from app.routers import desktop_trading as routes
    from app.services.desktop_auth_service import _access_token
    from app.routers import simulation as start_routes
    class Morning(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 10, 9, 11, 0, tzinfo=tz)
    monkeypatch.setattr(routes, "datetime", Morning)
    today = DATE
    session_id = "empty-stopped-paper"
    token, _ = paper_wallet.claim_session(USER, today, "TATPOW")
    paper_wallet.finish_session_claim(USER, today, "TATPOW", token, session_id, desktop=True)
    paper_wallet.stop_desktop_session(USER, today, "TATPOW", session_id)
    paper_wallet.complete_desktop_cleanup(USER, today, "TATPOW", session_id)
    record = {"session_id": session_id, "user_id": USER, "symbol": "TATPOW", "date": today,
        "start_time": "09:15:00", "speed": Decimal("1"), "state": "ended", "instrument_type": "equity",
        "session_type": "paper", "wallet_ledger_id": f"paper:{today}", "session_capital": Decimal("150000"),
        "desktop_origin": "desktop_paper", "desktop_mode": "paper"}
    db.Table("Sessions").put_item(Item=record)
    db.create_table(TableName="Trades", KeySchema=[{"AttributeName": "session_id", "KeyType": "HASH"}, {"AttributeName": "trade_id", "KeyType": "RANGE"}], AttributeDefinitions=[{"AttributeName": "session_id", "AttributeType": "S"}, {"AttributeName": "trade_id", "AttributeType": "S"}], BillingMode="PAY_PER_REQUEST")
    assert wallets.reset(USER, today, "paper", 180000) == 180000
    monkeypatch.setattr("app.services.desktop_preparation.prepare", lambda *args: {"version": 1, "date": today, "reference_time": "11:00:00", "panes": []})
    client = TestClient(app)
    response = client.post("/api/desktop/v1/trading/prepare-session", headers={"Authorization": f"Bearer {_access_token(USER)[0]}"}, json={
        "mode": "paper", "date": today, "session_id": session_id, "panes": [{"id": "spot", "kind": "spot", "symbol": "TATPOW", "tradingDate": today, "interval": "3"}]})
    assert response.status_code == 200, response.text
    assert session_id not in simulation._sessions
    assert response.json()["date"] == today
    wrong = client.post("/api/desktop/v1/trading/prepare-session", headers={"Authorization": f"Bearer {_access_token('other')[0]}"}, json={
        "mode": "paper", "date": today, "session_id": session_id, "panes": [{"id": "spot", "kind": "spot", "symbol": "TATPOW", "tradingDate": today, "interval": "3"}]})
    assert wrong.status_code == 404
    monkeypatch.setattr(start_routes, "_ensure_session_data", lambda *args: None)
    monkeypatch.setattr(simulation, "find_session_by_context", lambda *args: record)
    monkeypatch.setattr(simulation, "start_session", lambda session: setattr(session, "state", simulation.SimulationState.RUNNING))
    async def no_renewal(session):
        return
    monkeypatch.setattr(start_routes, "_renew_paper_engine", no_renewal)
    resumed = client.post(f"/api/desktop/v1/trading/{session_id}/resume", headers={"X-User-Id": USER})
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["session"]["session_id"] == session_id
    assert resumed.json()["session"]["state"] == "running"
    assert resumed.json()["session"]["session_capital"] == 150000
    assert resumed.json()["wallet_balance"] == 180000
    assert resumed.json()["trades"] == []
    assert resumed.json()["open_orders"] == []


def test_paper_start_racing_reset_cannot_be_adopted_after_reset(db, monkeypatch):
    seed(db, "paper", DATE, 100000)
    original = __import__('app.services.db', fromlist=['get_dynamodb_client']).get_dynamodb_client()
    def transaction(**params):
        if len(params["TransactItems"]) == 1:
            paper_wallet.claim_session(USER, DATE, "NIFTY")
        original.transact_write_items(**params)
    monkeypatch.setattr("app.services.db.get_dynamodb_client", lambda: type("Client", (), {"transact_write_items": staticmethod(transaction)})())
    with pytest.raises(HTTPException) as error:
        wallets.reset(USER, DATE, "paper", 250000)
    assert error.value.status_code == 409
    assert paper_wallet.balance(USER, DATE) == 100000


def test_paper_reset_clears_expired_start_token_before_setting_new_amount(db):
    token, _ = paper_wallet.claim_session(USER, DATE, "NIFTY")
    db.Table("WalletLedgers").update_item(Key={"user_id": USER, "ledger_id": f"paper:{DATE}:session:NIFTY"}, UpdateExpression="SET claim_until=:old", ExpressionAttributeValues={":old": 1})
    assert wallets.reset(USER, DATE, "paper", 210000) == 210000
    with pytest.raises(HTTPException):
        paper_wallet.finish_session_claim(USER, DATE, "NIFTY", token, "late-start", desktop=True)
    assert paper_wallet.balance(USER, DATE) == 210000


def test_replay_recalculation_honors_reset_without_recharging_old_history(db):
    db.create_table(TableName="Trades", KeySchema=[{"AttributeName": "session_id", "KeyType": "HASH"}, {"AttributeName": "trade_id", "KeyType": "RANGE"}], AttributeDefinitions=[{"AttributeName": "session_id", "AttributeType": "S"}, {"AttributeName": "trade_id", "AttributeType": "S"}], BillingMode="PAY_PER_REQUEST")
    seed(db, "paper", DATE, 130000)
    seed(db, "real", DATE, 900000)
    wallets.reset(USER, DATE, "sim", 220000)
    reset_at = int(wallets.read(USER, DATE, "sim")["reset_at"])
    for sid, created_at, price in [("old", reset_at-1000, 100), ("new", reset_at+1000, 20)]:
        db.Table("Sessions").put_item(Item={"session_id": sid, "user_id": USER, "date": DATE, "session_type": "sim", "state": "ended", "instrument_type": "options", "created_at": created_at})
        db.Table("Trades").put_item(Item={"session_id": sid, "trade_id": "entry", "symbol": "NIFTY", "side": "BUY", "quantity": 65, "price": price, "timestamp": 1})
    assert wallet_service.recalculate_sim_ledger_for_date(USER, DATE) == 220000 - 20*65
    assert wallet_service.recalculate_sim_ledger_for_date(USER, DATE) == 220000 - 20*65
    assert wallets.read(USER, DATE, "paper")["current_balance"] == 130000
    assert wallets.read(USER, DATE, "real")["current_balance"] == 900000
    assert db.Table("Trades").scan()["Count"] == 2


def test_recalculation_rebuilds_each_kind_from_its_own_sessions(db):
    db.create_table(TableName="Trades", KeySchema=[{"AttributeName": "session_id", "KeyType": "HASH"}, {"AttributeName": "trade_id", "KeyType": "RANGE"}], AttributeDefinitions=[{"AttributeName": "session_id", "AttributeType": "S"}, {"AttributeName": "trade_id", "AttributeType": "S"}], BillingMode="PAY_PER_REQUEST")
    wallets.reset(USER, DATE, "sim", 200000)
    wallets.reset(USER, DATE, "stepwise", 100000)
    rows = [("replay", "sim", f"sim:{DATE}", 10), ("step", "stepwise", f"stepwise:{DATE}", 20),
            ("legacy-step", "stepwise", "", 30)]  # a Stepwise session saved before it had its own wallet sits on the Replay one
    for sid, kind, ledger, price in rows:
        item = {"session_id": sid, "user_id": USER, "date": DATE, "session_type": kind, "state": "ended", "instrument_type": "options", "created_at": 10**13}
        if ledger:
            item["wallet_ledger_id"] = ledger
        db.Table("Sessions").put_item(Item=item)
        db.Table("Trades").put_item(Item={"session_id": sid, "trade_id": "entry", "symbol": "NIFTY", "side": "BUY", "quantity": 65, "price": price, "timestamp": 1})
    assert wallet_service.recalculate_sim_ledger_for_date(USER, DATE, "sim") == 200000 - 65 * (10 + 30)
    assert wallet_service.recalculate_sim_ledger_for_date(USER, DATE, "stepwise") == 100000 - 65 * 20
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 200000 - 65 * 40
    assert wallets.read(USER, DATE, "stepwise")["current_balance"] == 100000 - 65 * 20


def test_new_sessions_use_their_own_ledger_and_a_saved_one_is_kept(db):
    wallets.reset(USER, DATE, "sim", 200000)
    wallets.reset(USER, DATE, "stepwise", 100000)
    step = simulation.create_session("NIFTY", DATE, "09:15:00", 1, user_id=USER, session_type="stepwise", stepwise=True)
    replay = simulation.create_session("NIFTY", DATE, "09:15:00", 1, user_id=USER, session_type="sim")
    older = simulation.create_session("NIFTY", DATE, "09:15:00", 1, user_id=USER, session_type="stepwise", stepwise=True, wallet_ledger_id=f"sim:{DATE}")
    assert (step.wallet_ledger_id, step.session_capital) == (f"stepwise:{DATE}", 100000)
    assert (replay.wallet_ledger_id, replay.session_capital) == (f"sim:{DATE}", 200000)
    assert (older.wallet_ledger_id, older.session_capital) == (f"sim:{DATE}", 200000)  # a session that already sits on the Replay ledger stays there


def test_carry_forward_skips_paginated_paper_receipts_and_preserves_cash_pnl(db):
    previous = "2026-10-08"
    wallets.read(USER, previous, "paper")
    paper_wallet.move(USER, previous, -6500, "entry")
    paper_wallet.move(USER, previous, 7800, "exit")
    for index in range(60):
        db.Table("WalletLedgers").put_item(Item={"user_id": USER, "ledger_id": f"paper:{previous}:op:receipt-{index}", "delta": 0})
    assert wallets.read(USER, DATE, "paper")["current_balance"] == 151300
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 150000


def test_replay_start_refreshes_balance_when_reset_wins_before_revision_claim(db, monkeypatch):
    wallets.read(USER, DATE, "sim")
    real_table = wallets.table()
    reset_done = False
    class InterleavedTable:
        def __getattr__(self, name):
            return getattr(real_table, name)
        def update_item(self, **params):
            nonlocal reset_done
            if params.get("ReturnValues") == "ALL_NEW" and not reset_done:
                reset_done = True
                wallets.reset(USER, DATE, "sim", 250000)
            return real_table.update_item(**params)
    monkeypatch.setattr(wallets, "table", lambda: InterleavedTable())
    version = wallets.begin_start(USER, DATE)
    wallets.confirm_start(USER, DATE, version)
    assert wallet_service.get_ledger_balance(USER, DATE, f"sim:{DATE}") == 250000


@pytest.mark.parametrize("override", [False, True])
def test_website_empty_stopped_paper_restarts_without_trades_or_erase(db, monkeypatch, override):
    from app.routers import simulation as routes
    class Morning(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 10, 9, 11, 0, tzinfo=tz)
    monkeypatch.setattr(routes, "datetime", Morning)
    sid = "website-empty-paper"
    token, _ = paper_wallet.claim_session(USER, DATE, "TATPOW")
    paper_wallet.finish_session_claim(USER, DATE, "TATPOW", token, sid)
    paper_wallet.renew_engine(USER, DATE, "TATPOW", token, stop=True)
    db.Table("Sessions").put_item(Item={"session_id": sid, "user_id": USER, "symbol": "TATPOW",
        "date": DATE, "start_time": "09:15:00", "speed": 1, "state": "ended",
        "session_type": "paper", "instrument_type": "equity", "wallet_ledger_id": f"paper:{DATE}",
        "session_capital": 150000})
    db.create_table(TableName="Trades", KeySchema=[{"AttributeName": "session_id", "KeyType": "HASH"}, {"AttributeName": "trade_id", "KeyType": "RANGE"}], AttributeDefinitions=[{"AttributeName": "session_id", "AttributeType": "S"}, {"AttributeName": "trade_id", "AttributeType": "S"}], BillingMode="PAY_PER_REQUEST")
    db.create_table(TableName="Strategies", KeySchema=[{"AttributeName": "strategy_id", "KeyType": "HASH"}],
        AttributeDefinitions=[{"AttributeName": "strategy_id", "AttributeType": "S"}, {"AttributeName": "session_id", "AttributeType": "S"}],
        GlobalSecondaryIndexes=[{"IndexName": "SessionIdIndex", "KeySchema": [{"AttributeName": "session_id", "KeyType": "HASH"}], "Projection": {"ProjectionType": "ALL"}}], BillingMode="PAY_PER_REQUEST")
    wallets.reset(USER, DATE, "paper", 190000)
    monkeypatch.setattr(routes, "_ensure_session_data", lambda *args: None)
    monkeypatch.setattr(simulation, "start_session", lambda session: setattr(session, "state", simulation.SimulationState.RUNNING))
    async def no_renewal(session):
        return
    monkeypatch.setattr(routes, "_renew_paper_engine", no_renewal)
    response = TestClient(app).post("/api/simulation/start", headers={"X-User-Id": USER}, json={
        "symbol": "TATPOW", "date": DATE, "session_type": "paper", "instrument_type": "equity", "override": override})
    assert response.status_code == 200, response.text
    assert response.json()["session_id"] == sid
    assert response.json()["session_capital"] == 150000
    assert paper_wallet.balance(USER, DATE) == 190000
    assert db.Table("Sessions").get_item(Key={"session_id": sid})["Item"]["session_capital"] == 150000
    assert simulation.get_session(sid).state == simulation.SimulationState.RUNNING
    assert db.Table("Trades").scan()["Count"] == 0
    assert db.Table("Sessions").get_item(Key={"session_id": sid})["Item"]["session_id"] == sid


def test_replay_recalculation_cannot_overwrite_concurrent_explicit_reset(db, monkeypatch):
    wallets.reset(USER, DATE, "sim", 220000)
    real_table = wallets.table()
    reset_done = False
    class InterleavedTable:
        def __getattr__(self, name):
            return getattr(real_table, name)
        def update_item(self, **params):
            nonlocal reset_done
            if params.get("UpdateExpression") == "SET current_balance = :balance" and not reset_done:
                reset_done = True
                wallets.reset(USER, DATE, "sim", 250000)
            return real_table.update_item(**params)
    monkeypatch.setattr(wallets, "table", lambda: InterleavedTable())
    with pytest.raises(HTTPException) as error:
        wallet_service.recalculate_sim_ledger_for_date(USER, DATE)
    assert error.value.status_code == 409
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 250000


def test_another_users_on_session_does_not_block_wallet_reset(db):
    from types import SimpleNamespace
    simulation._sessions["other-user-on"] = SimpleNamespace(user_id="other-user", state=simulation.SimulationState.RUNNING)
    assert wallets.reset(USER, DATE, "paper", 180000) == 180000
    assert wallets.reset(USER, DATE, "sim", 210000) == 210000


@pytest.mark.parametrize("session_type,kind", [("paper", "paper"), ("sim", "sim"), ("stepwise", "sim")])
def test_active_session_wallet_uses_its_date_instead_of_idle_picker(db, session_type, kind):
    seed(db, kind, DATE, 185000)
    seed(db, kind, "2020-01-02", 230000)
    session = simulation.SimulationSession(session_id="wallet-on-session", user_id=USER, symbol="NIFTY",
        date=DATE, start_time="09:15:00", speed=1, state=simulation.SimulationState.RUNNING,
        session_type=session_type, instrument_type="options", wallet_ledger_id=f"{kind}:{DATE}")
    simulation._sessions[session.session_id] = session
    response = TestClient(app).get(f"/api/wallet?date=2020-01-02&session_id={session.session_id}", headers={"X-User-Id": USER})
    assert response.status_code == 200, response.text
    assert response.json()["date"] == DATE
    assert response.json()["balance"] == 185000
    assert response.json()["ledger_kind"] == kind
    wrong_user = TestClient(app).get(f"/api/wallet?date={DATE}&session_id={session.session_id}", headers={"X-User-Id": "other-user"})
    assert wrong_user.status_code == 404


def test_delayed_balance_read_cannot_undo_a_replay_order_debit(db, monkeypatch):
    seed(db, "sim", DATE, 150000)
    ledger = f"sim:{DATE}"
    wallet_service._ledgers[(USER, ledger)] = 150000
    real_table = wallets.table()
    class DelayedRead:
        def __getattr__(self, name):
            return getattr(real_table, name)
        def get_item(self, **params):
            snapshot = real_table.get_item(**params)
            # The order completes while an earlier viewer read is in flight.
            wallet_service.debit_ledger(USER, 6500, DATE, ledger)
            return snapshot
    monkeypatch.setattr(wallets, "table", lambda: DelayedRead())
    assert wallets.read(USER, DATE, "sim")["current_balance"] == 150000
    assert real_table.get_item(Key={"user_id": USER, "ledger_id": ledger})["Item"]["current_balance"] == 143500
    assert wallet_service.get_ledger_balance(USER, DATE, ledger) == 143500


def test_large_catalogue_reset_does_not_exceed_transaction_limit(db, monkeypatch):
    from app import config
    monkeypatch.setattr(config, 'SUPPORTED_SYMBOLS', {f'STOCK{i}': {} for i in range(150)})
    for symbol in config.SUPPORTED_SYMBOLS:
        db.Table('WalletLedgers').put_item(Item={'user_id':USER,'ledger_id':f'paper:{DATE}:session:{symbol}'})
    seed(db, 'paper', DATE, 100000)
    assert wallets.reset(USER, DATE, 'paper', 250000) == 250000
    assert paper_wallet.balance(USER, DATE) == 250000


def test_paper_start_revision_fences_reset_without_enumerating_new_symbol(db):
    seed(db, 'paper', DATE, 100000)
    before = wallets.read(USER, DATE, 'paper')
    token, _ = paper_wallet.claim_session(USER, DATE, 'HDFCBANK')
    after = wallets.read(USER, DATE, 'paper')
    assert after['activity_revision'] == int(before.get('activity_revision') or 0) + 1
    with pytest.raises(HTTPException) as error:
        wallets.reset(USER, DATE, 'paper', 250000)
    assert error.value.status_code == 409
    paper_wallet.finish_session_claim(USER, DATE, 'HDFCBANK', token)
    assert wallets.reset(USER, DATE, 'paper', 250000) == 250000


@pytest.mark.parametrize(
    "session_type,trading_style",
    [("real", "intraday"), ("real", "swing"), ("paper", "swing")],
)
def test_separate_real_and_swing_books_do_not_lock_day_practice_wallet(
    db, session_type, trading_style
):
    from types import SimpleNamespace

    simulation._sessions["separate"] = SimpleNamespace(
        user_id=USER,
        date=DATE,
        session_type=session_type,
        trading_style=trading_style,
        state=simulation.SimulationState.RUNNING,
    )
    assert wallets.blocked(USER, DATE, "paper") is None
    assert wallets.reset(USER, DATE, "paper", 123000) == 123000
    assert wallets.reset(USER, DATE, "sim", 234000) == 234000


@pytest.mark.parametrize("kind", ["paper", "sim"])
def test_explicit_wallet_identity_is_authoritative_for_active_practice_runs(db, kind):
    from types import SimpleNamespace

    simulation._sessions["active"] = SimpleNamespace(
        user_id=USER,
        date="2020-01-01",
        session_type="sim",
        wallet_ledger_id=f"{kind}:{DATE}",
        state=simulation.SimulationState.RUNNING,
    )
    assert wallets.blocked(USER, DATE, kind) is not None
    assert wallets.blocked(USER, "2020-01-01", kind) is None


def test_desktop_and_website_paper_wallet_reset_ignore_active_real_book(db):
    from types import SimpleNamespace

    simulation._sessions["real"] = SimpleNamespace(
        user_id=USER,
        date=DATE,
        session_type="real",
        state=simulation.SimulationState.RUNNING,
    )
    client = TestClient(app)
    headers = {"X-User-Id": USER}
    for get_path, reset_path in [
        (
            f"/api/wallet?date={DATE}&mode=paper&include_reset_status=true",
            f"/api/wallet/reset?date={DATE}&mode=paper",
        ),
        (
            f"/api/desktop/v1/trading/wallet?date={DATE}&desktop_mode=paper",
            f"/api/desktop/v1/trading/wallet/reset?date={DATE}&desktop_mode=paper",
        ),
    ]:
        status = client.get(get_path, headers=headers)
        assert status.status_code == 200, status.text
        assert not status.json().get("locked", False)
        response = client.post(reset_path, headers=headers, json={"amount": 123000})
        assert response.status_code == 200, response.text
        assert response.json()["balance"] == 123000
