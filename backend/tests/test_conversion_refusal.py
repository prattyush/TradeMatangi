"""Real trading, 2026-12-01: Kotak refused conversions with `not modified` and a reason, the code never saw the refusal, waited out its timer
and left the order locked (409 on every edit, cancel and new entry) until a manual refresh minutes later. A refusal is now seen at once, and any
order fetch settles a waiting operation (Kotak applies or refuses a modify within seconds)."""
import asyncio
import time
from unittest.mock import AsyncMock
import pytest
from app.models.schemas import OrderType, OrderStatus, ConvertOrderRequest
from app.services import broker_conversion as conversion, order_service, kotak_reports, protection_recovery as recovery
from app.services.broker_reports import normalize_order
from app.routers import orders
from tests.test_broker_conversion_confirmation import env, tracked, update, finish  # noqa: F401
from tests.test_phase19_real_exit_orders import env as exit_env  # noqa: F401  (the fixture `env` is built on)

REASONS = [
    'EXCHANGE: STOP PRICE IS NOT REASONABLE',
    'RMS:Rule: Check circuit limit including square off order exceeds : Circuit breach, Order Price :5255.00',
    'Order parameters are not changed',
]


def refused(reason, kind='SL'):
    return update(status='not modified', kind=kind, trigger=47, price=46.3, rejRsn=reason)


@pytest.mark.asyncio
@pytest.mark.parametrize('reason', REASONS)
async def test_a_refusal_fails_the_conversion_at_once_and_frees_the_order(env, reason):
    session, broker, _ = env
    order = tracked(session, OrderType.LIMIT)
    broker.modify_sl_order.return_value = 'old'
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=90))
    assert order.broker_conversion['state'] == 'modifying'
    began = time.monotonic()
    broker.emit(refused(reason))
    await finish(order)
    assert time.monotonic() - began < conversion.CONFIRM_WAIT / 2, 'the refusal ended the wait; no timer was run out'
    assert order.broker_conversion['state'] == 'failed'
    assert order.broker_conversion['message'] == f'Kotak refused the change: {reason}'
    assert not conversion.busy(order) and order.order_type == OrderType.LIMIT
    broker.cancel_order.assert_not_called()
    broker.place_sl_order.assert_not_called()
    # the order can be edited and converted again straight away
    orders._require_confirmed_recovery(order)
    broker.modify_sl_order.reset_mock()
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=91))
    broker.modify_sl_order.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize('new_type', [OrderType.LIMIT, OrderType.STOPLOSS])
async def test_order_type_refusal_cancels_and_replaces(env, monkeypatch, new_type):
    session, broker, _ = env
    old_type = OrderType.STOPLOSS if new_type == OrderType.LIMIT else OrderType.LIMIT
    order = tracked(session, old_type)
    original = dict(kotak_order_id='old', order_type='SL' if old_type == OrderType.STOPLOSS else 'LIMIT',
                    status='open', product='MIS', symbol='RELIANCE-EQ', exchange='nse_cm', side='SELL',
                    quantity=1, filled_quantity=0, side_known=True)
    broker.get_order_history.return_value = [original]
    monkeypatch.setattr(recovery, 'reports_for', AsyncMock(return_value=([dict(original, status='cancelled')], 1, 'LONG', 0)))
    method = broker.modify_sl_order if new_type == OrderType.STOPLOSS else broker.modify_sl_to_limit_order
    method.return_value = 'old'  # acknowledged over HTTP, refused on the order feed (05:25:47 on 2026-12-01)
    broker.cancel_order.side_effect = lambda identifier, **kw: broker.emit(update(status='cancelled'))
    def place(**kwargs):
        broker.emit(update(identifier='new', kind='L' if new_type == OrderType.LIMIT else 'SL', trigger=0 if new_type == OrderType.LIMIT else 90,
                          price=90 if new_type == OrderType.LIMIT else 88.65, GuiOrdId=kwargs['tag']))
        return 'new'
    broker.place_limit_order.side_effect = broker.place_sl_order.side_effect = place
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=new_type, price=90))
    broker.emit(refused('EXCHANGE: ORDER TYPE CANNOT BE MODIFIED', kind='SL' if new_type == OrderType.STOPLOSS else 'L'))
    await finish(order)
    assert order.status == OrderStatus.CANCELLED and order.broker_conversion['state'] == 'confirmed'
    children = [o for o in order_service.get_open_orders(session.session_id) if o.kotak_order_id == 'new']
    assert len(children) == 1 and children[0].order_type == new_type
    assert broker.cancel_order.call_args.kwargs['purpose'] == 'conversion'


@pytest.mark.asyncio
async def test_a_timeout_says_so_and_is_settled_by_the_next_order_fetch(env, monkeypatch):
    session, broker, _ = env
    monkeypatch.setattr(conversion, 'MIN_SETTLE', 0)
    order = tracked(session, OrderType.LIMIT)
    broker.modify_sl_order.return_value = 'old'
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=90))
    await finish(order)  # no event at all: the wait ran out
    assert order.broker_conversion['state'] == 'unknown'
    assert 'did not confirm the change' in order.broker_conversion['message']
    assert conversion.busy(order)
    old_values = normalize_order(update(status='open', kind='L', trigger=0, price=110))
    # a report that began before the modify was acknowledged proves nothing
    kotak_reports.touch('old')
    await conversion.settle_from_rows(session, [old_values], started=kotak_reports.touched_at('old') - 1)
    assert order.broker_conversion['state'] == 'unknown'
    # the next fetch (any) that shows the old values settles it, no refresh button needed
    await conversion.settle_from_rows(session, [old_values], started=kotak_reports.touched_at('old') + 1)
    assert order.broker_conversion['state'] == 'failed' and not conversion.busy(order)
    orders._require_confirmed_recovery(order)


@pytest.mark.asyncio
async def test_a_fetch_that_shows_the_new_values_confirms_at_once(env, monkeypatch):
    session, broker, _ = env
    order = tracked(session, OrderType.LIMIT)
    broker.modify_sl_order.return_value = 'old'
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=90))
    await finish(order)
    assert order.broker_conversion['state'] == 'unknown'
    order.order_type = OrderType.STOPLOSS  # what a refresh applies from the book
    await conversion.settle_from_rows(session, [normalize_order(update(status='trigger pending'))])
    assert order.broker_conversion['state'] == 'confirmed'


@pytest.mark.asyncio
async def test_a_fetch_kills_the_wait_of_a_worker_that_is_still_waiting(env, monkeypatch):
    session, broker, _ = env
    monkeypatch.setattr(conversion, 'CONFIRM_WAIT', 5)
    monkeypatch.setattr(conversion, 'MIN_SETTLE', 0)
    order = tracked(session, OrderType.LIMIT)
    broker.modify_sl_order.return_value = 'old'
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=90))
    operation = order.broker_conversion['operation_id']
    task = conversion._tasks[operation]
    assert order.broker_conversion['state'] == 'modifying' and not task.done()
    began = time.monotonic()
    await conversion.settle_from_rows(session, [normalize_order(update(status='open', kind='L', trigger=0, price=110))])
    assert time.monotonic() - began < 1 and task.cancelled()
    assert order.broker_conversion['state'] == 'failed' and not conversion.busy(order)
    assert operation not in conversion._tasks and operation not in conversion._jobs


@pytest.mark.asyncio
async def test_a_fetch_too_soon_after_the_modify_decides_nothing(env, monkeypatch):
    session, broker, _ = env
    monkeypatch.setattr(conversion, 'CONFIRM_WAIT', 5)
    order = tracked(session, OrderType.LIMIT)
    broker.modify_sl_order.return_value = 'old'
    await orders.convert_order(order.order_id, ConvertOrderRequest(session_id=session.session_id, new_order_type=OrderType.STOPLOSS, price=90))
    await conversion.settle_from_rows(session, [normalize_order(update(status='open', kind='L', trigger=0, price=110))])
    assert order.broker_conversion['state'] == 'modifying', 'under MIN_SETTLE seconds: the book may simply not have caught up'
    # but the book showing the new values is proof at any age
    order.order_type = OrderType.STOPLOSS
    await conversion.settle_from_rows(session, [normalize_order(update(status='trigger pending'))])
    assert order.broker_conversion['state'] == 'confirmed'


def test_refusal_is_read_from_kotaks_own_wording():
    assert conversion.refusal(refused('EXCHANGE: STOP PRICE IS NOT REASONABLE')) == 'EXCHANGE: STOP PRICE IS NOT REASONABLE'
    assert conversion.refusal(update(status='not modified')) == 'Kotak did not apply the change'
    assert conversion.refusal(update(status='modify rejected', rejRsn='RMS')) == 'RMS'
    for status in ('modify validation pending', 'modify pending', 'modified', 'open', 'trigger pending', 'cancelled'):
        assert conversion.refusal(update(status=status)) is None


# ── The protection loop's own order-book fetch settles waiting conversions (no refresh button needed) ──

@pytest.mark.asyncio
@pytest.mark.parametrize('settle_fails', [False, True])
async def test_the_protection_loop_fetch_settles_waiting_conversions(monkeypatch, settle_fails):
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from app.services import kotak_protection
    from app.services.protection_recovery import Deferred
    raw = update(status='open', kind='L', trigger=0, price=110)
    bundle = kotak_reports.Bundle(orders=[raw], executions=[], positions=[], started=123.5, revision=8)
    monkeypatch.setattr(kotak_reports, 'fetch', AsyncMock(return_value=bundle))
    monkeypatch.setattr(kotak_reports, 'state', lambda broker: SimpleNamespace(revision=7))  # not this bundle: the audit stops right after the fetch
    settle = AsyncMock(side_effect=RuntimeError('boom') if settle_fails else None)
    monkeypatch.setattr(conversion, 'settle_from_rows', settle)
    session = SimpleNamespace(user_id='u', session_id='s', _protection_revision=0)
    with pytest.raises(Deferred):
        await kotak_protection.snapshot(session, MagicMock())
    settle.assert_awaited_once()
    (called_session, rows), kwargs = settle.await_args.args, settle.await_args.kwargs
    assert called_session is session and kwargs == {'started': 123.5}
    assert rows == [normalize_order(raw)], 'the fetched rows, normalized'
