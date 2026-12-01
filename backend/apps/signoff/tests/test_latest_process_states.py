"""``signoff.interface.latest_process_states`` (волна 3, п.17, спека §2.3 п.12).

Функция чтения для поиска приказов о приёме: у объекта отзыв неотличим от
черновика (оба ``draft``), а у процесса есть ``cancelled``. Одним запросом на
пачку — состояние последнего процесса каждого объекта.
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.core.models import ServiceStatus
from apps.core.services import ServiceDisabled
from apps.signoff import interface
from apps.signoff.models import ApprovalProcess, ProcessState
from apps.signoff.tests.helpers import make_doc
from apps.signoff.tests.testapp.models import ProbeDoc

pytestmark = pytest.mark.django_db

SUBJECT = ProbeDoc.SIGNOFF_SUBJECT_TYPE


def _process(doc, state: str, *, minutes_ago: int) -> ApprovalProcess:
    process = ApprovalProcess.objects.create(subject_type=SUBJECT, subject_id=str(doc.pk),
                                             state=state)
    ApprovalProcess.objects.filter(pk=process.pk).update(
        created_at=timezone.now() - dt.timedelta(minutes=minutes_ago))
    return process


def _warm() -> None:
    """Прогрев кэша ``ServiceStatus`` до замера числа запросов (G-11)."""
    interface.latest_process_states(SUBJECT, [10_000_000])


def test_latest_wins():
    doc = make_doc()
    _process(doc, ProcessState.CANCELLED, minutes_ago=10)
    _process(doc, ProcessState.PENDING, minutes_ago=1)
    assert interface.latest_process_states(SUBJECT, [doc.pk]) == {str(doc.pk): "pending"}


def test_single_cancelled():
    doc = make_doc()
    _process(doc, ProcessState.CANCELLED, minutes_ago=5)
    assert interface.latest_process_states(SUBJECT, [doc.pk]) == {str(doc.pk): "cancelled"}


def test_without_processes_absent():
    with_process = make_doc()
    without = make_doc()
    _process(with_process, ProcessState.APPROVED, minutes_ago=5)
    states = interface.latest_process_states(SUBJECT, [with_process.pk, without.pk])
    assert states == {str(with_process.pk): "approved"}


def test_empty_input_no_sql():
    _warm()
    with CaptureQueriesContext(connection) as ctx:
        assert interface.latest_process_states(SUBJECT, []) == {}
    assert ctx.captured_queries == []


def test_three_objects_one_sql():
    docs = [make_doc() for _ in range(3)]
    for n, doc in enumerate(docs):
        _process(doc, ProcessState.CANCELLED, minutes_ago=20 + n)
        _process(doc, ProcessState.REJECTED, minutes_ago=5 + n)
    _warm()
    with CaptureQueriesContext(connection) as ctx:
        states = interface.latest_process_states(SUBJECT, [doc.pk for doc in docs])
    assert states == {str(doc.pk): "rejected" for doc in docs}
    assert len(ctx.captured_queries) == 1


def test_signoff_disabled_raises():
    doc = make_doc()
    ServiceStatus.objects.update_or_create(app_label="signoff", defaults={"enabled": False})
    cache.clear()
    with pytest.raises(ServiceDisabled):
        interface.latest_process_states(SUBJECT, [doc.pk])


def test_exported_in_all():
    assert "latest_process_states" in interface.__all__
