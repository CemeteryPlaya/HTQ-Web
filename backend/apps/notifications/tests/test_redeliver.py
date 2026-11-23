"""Повторная постановка застрявших доставок (хвост H-01, ревью 22.11).

Сбой брокера в хуке коммита теперь не роняет действие пользователя, но
строка ``Delivery`` остаётся ``pending`` и сама в очередь уже не попадёт:
повтор задачи ``deliver`` есть только у задачи, которая В очередь попала.
Периодика ``notifications.redeliver_pending`` подбирает такие строки.

Что «застряло»: ``pending`` и ни одной попытки (воркер строку не видел)
дольше ``REQUEUE_AFTER``; ``pending`` с попытками — только когда цепочка
повторов Celery заведомо закончилась (``RETRY_CHAIN_DEAD_AFTER``), иначе
строка ещё «в полёте». Двойной отправки нет и при совпадении: ``deliver``
берёт строку под блокировкой и выходит, если она уже не ``pending``.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from django.utils import timezone

from apps.notifications.models import Delivery, DeliveryState, Notification
from apps.notifications.services import delivery as service
from htqweb.fallback import FallbackNotAllowed

pytestmark = pytest.mark.django_db


@pytest.fixture
def queued(monkeypatch):
    from apps.notifications import tasks

    ids: list[int] = []
    monkeypatch.setattr(tasks.deliver, "delay", lambda delivery_id: ids.append(delivery_id))
    return ids


def _delivery(*, age_minutes: float, state=DeliveryState.PENDING, attempts=0,
              channel="email") -> Delivery:
    note = Notification.objects.create(recipient_id=7, event="bpp.x", title="t")
    Notification.objects.filter(pk=note.pk).update(
        created_at=timezone.now() - timedelta(minutes=age_minutes))
    return Delivery.objects.create(notification=note, channel=channel, state=state,
                                   attempts=attempts)


def test_old_pending_row_is_requeued(queued):
    stuck = _delivery(age_minutes=10)
    assert service.redeliver_pending() == 1
    assert queued == [stuck.pk]


def test_rate_limited_row_is_in_its_retry_chain(queued):
    """429 не тратит ``attempts``, но строка уже в цепочке повторов Celery —
    подбирается, как строка с попытками, только когда цепочка оборвалась."""
    in_flight = _delivery(age_minutes=10)
    dead = _delivery(age_minutes=40)
    Delivery.objects.filter(pk__in=[in_flight.pk, dead.pk]).update(rate_limited=1)
    assert service.redeliver_pending() == 1
    assert queued == [dead.pk]


def test_fresh_pending_row_is_left_to_the_commit_hook(queued):
    _delivery(age_minutes=1)
    assert service.redeliver_pending() == 0
    assert queued == []


def test_finished_rows_are_skipped(queued):
    for state in (DeliveryState.SENT, DeliveryState.FAILED, DeliveryState.SKIPPED):
        _delivery(age_minutes=60, state=state, attempts=1)
    assert service.redeliver_pending() == 0
    assert queued == []


def test_row_inside_a_retry_chain_is_in_flight(queued):
    _delivery(age_minutes=10, attempts=2)
    assert service.redeliver_pending() == 0
    assert queued == []


def test_row_whose_retry_chain_is_dead_is_requeued(queued):
    stuck = _delivery(age_minutes=service.RETRY_CHAIN_DEAD_AFTER.total_seconds() / 60 + 5,
                      attempts=2)
    assert service.redeliver_pending() == 1
    assert queued == [stuck.pk]


def test_rows_past_max_age_are_given_up(queued):
    _delivery(age_minutes=service.MAX_AGE.total_seconds() / 60 + 5)
    assert service.redeliver_pending() == 0


def test_batch_limit_oldest_first(queued):
    rows = [_delivery(age_minutes=minutes) for minutes in (50, 40, 30)]
    assert service.redeliver_pending(limit=2) == 2
    assert queued == [rows[0].pk, rows[1].pk]


def test_broker_still_down_goes_through_fallback(fallback_log_mode, monkeypatch):
    from apps.notifications import tasks

    def boom(delivery_id):
        raise RuntimeError("broker is unreachable")

    monkeypatch.setattr(tasks.deliver, "delay", boom)
    stuck = _delivery(age_minutes=10)
    assert service.redeliver_pending() == 0
    stuck.refresh_from_db()
    assert stuck.state == DeliveryState.PENDING  # подберёт следующий проход


def test_broker_down_is_loud_in_strict_mode(monkeypatch):
    from apps.notifications import tasks

    monkeypatch.setattr(tasks.deliver, "delay",
                        lambda delivery_id: (_ for _ in ()).throw(RuntimeError("down")))
    _delivery(age_minutes=10)
    with pytest.raises(FallbackNotAllowed):
        service.redeliver_pending()


def test_task_checks_the_service_switch(queued):
    from apps.core.models import ServiceStatus
    from apps.core.services import ServiceDisabled
    from apps.notifications import tasks

    ServiceStatus.objects.update_or_create(
        app_label="notifications", defaults={"enabled": False, "message": "выключено"})
    _delivery(age_minutes=10)
    with pytest.raises(ServiceDisabled):
        tasks.redeliver_pending()
    assert queued == []


def test_beat_schedule_is_registered_by_migration():
    from django_celery_beat.models import PeriodicTask

    row = PeriodicTask.objects.get(name="notifications.redeliver_pending")
    assert row.task == "apps.notifications.tasks.redeliver_pending"
    assert row.enabled
    assert (row.interval.every, row.interval.period) == (5, "minutes")
