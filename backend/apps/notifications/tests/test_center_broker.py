"""Центр уведомлений переживает недоступный брокер (H-01, ревью 22.11).

Доставка ставится в очередь ПОСЛЕ коммита (``transaction.on_commit``), когда
действие пользователя уже записано. Сбой брокера там (``kombu`` не той
версии, Redis недоступен) раньше поднимался из хука коммита — уже
выполненное действие отвечало 500, повтор получал 409 «уже решено», а
мгновенный показ в колокольчике не уходил вовсе. Теперь сбой постановки —
``fallback`` (лог + метрика), строка ``Delivery`` остаётся в outbox
состоянием ``pending``, а мгновенный показ не зависит от постановки.

Файл отдельный от ``test_center.py``: там autouse-фикстура глушит и
``_enqueue``, и ``_realtime`` — а проверять нужно именно их.
"""

from __future__ import annotations

import pytest

from apps.notifications import interface
from apps.notifications.models import Delivery, DeliveryState
from apps.notifications.services import center
from htqweb.fallback import FallbackNotAllowed


class BrokerDown(Exception):
    """Сбой брокера, как ``kombu.exceptions.VersionMismatch`` на стенде."""


@pytest.fixture
def broker_down(monkeypatch):
    from apps.notifications import tasks

    calls = []

    def delay(*args, **kwargs):
        calls.append(args)
        raise BrokerDown("broker is unreachable")

    monkeypatch.setattr(tasks.deliver, "delay", delay)
    return calls


@pytest.fixture
def shown(monkeypatch):
    rows = []
    monkeypatch.setattr(center, "_realtime", lambda items: rows.extend(items))
    return rows


def _notify():
    return interface.notify(recipients=[7, 8], event="bpp.request_submitted",
                            title="Заявка ждёт согласования", url="/bpp/requests/1",
                            company_slug="htq-kz")


@pytest.mark.django_db
def test_broker_failure_after_commit_does_not_raise(fallback_log_mode, broker_down, shown,
                                                    django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        ids = _notify()

    assert broker_down, "постановка в очередь должна была попробоваться"
    # Outbox цел: строки доставки ждут повтора, а не потеряны.
    pending = Delivery.objects.filter(notification_id__in=ids)
    assert pending.count() == 2
    assert set(pending.values_list("state", flat=True)) == {DeliveryState.PENDING}
    # Мгновенный показ ушёл, хоть брокер и упал.
    assert sorted(str(row.id) for row in shown) == sorted(ids)


@pytest.mark.django_db
def test_broker_failure_is_loud_in_strict_mode_but_realtime_still_goes(
        broker_down, shown, django_capture_on_commit_callbacks):
    # Тестовая среда — strict: подмена запрещена и поднимается наружу, но
    # мгновенный показ от этого не зависит.
    with pytest.raises(FallbackNotAllowed):
        with django_capture_on_commit_callbacks(execute=True):
            ids = _notify()
    assert len(shown) == 2
    assert Delivery.objects.filter(state=DeliveryState.PENDING).count() == 2
    assert ids  # notify вернулся до коммита: сбой — только в хуке


@pytest.mark.django_db
def test_realtime_failure_does_not_block_enqueue(monkeypatch,
                                                 django_capture_on_commit_callbacks):
    queued = []
    monkeypatch.setattr(center, "_enqueue", lambda ids: queued.extend(ids))

    def boom(rows):
        raise RuntimeError("socket down")

    monkeypatch.setattr(center, "_realtime", boom)
    with pytest.raises(RuntimeError):
        with django_capture_on_commit_callbacks(execute=True):
            _notify()
    assert len(queued) == 2
