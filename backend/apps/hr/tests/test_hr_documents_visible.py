"""Публичная ``hr_documents_service.visible(spec, ctx)`` (волна 3, п.17).

Вход для соседних сервисов ``hr`` (поиск приказов о приёме,
``hire_order_service``): тот же набор и та же область, что у внутреннего
``_queryset`` — у приказов область по отделу приказа.
"""

from __future__ import annotations

import datetime as dt

import pytest

from apps.hr.models import Department, PersonnelOrder, Position
from apps.hr.services import hr_documents_service as svc

pytestmark = pytest.mark.django_db


def test_visible_matches_queryset_scope():
    first = Department.objects.create(name="Отдел A (visible)", path="vis-a")
    second = Department.objects.create(name="Отдел B (visible)", path="vis-b")
    position = Position.objects.create(title="Инженер (visible)", department=first, weight=4501)
    order_a = PersonnelOrder.objects.create(
        kind="hire", candidate_name="Кандидатов Первый", position=position, department=first,
        effective_date=dt.date(2026, 12, 1))
    order_b = PersonnelOrder.objects.create(
        kind="hire", candidate_name="Кандидатов Второй", position=position, department=second,
        effective_date=dt.date(2026, 12, 1))
    spec = svc.SPECS["orders"]

    scoped = svc.Ctx(department_id=first.pk, sees_salary=False, edits_salary=False)
    visible_ids = set(svc.visible(spec, scoped).values_list("pk", flat=True))
    assert visible_ids == {order_a.pk}
    assert visible_ids == set(svc._queryset(spec, scoped).values_list("pk", flat=True))

    whole = svc.Ctx(department_id=None, sees_salary=False, edits_salary=False)
    whole_ids = set(svc.visible(spec, whole).values_list("pk", flat=True))
    assert {order_a.pk, order_b.pk} <= whole_ids
    assert whole_ids == set(svc._queryset(spec, whole).values_list("pk", flat=True))
