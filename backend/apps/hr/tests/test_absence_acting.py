"""Временный исполнитель на время отпуска или командировки (аудит связей 26.11).

Держатель должности, через которую идут согласования, уходит в отпуск —
карточка отпуска показывает, нужен ли временный исполнитель, кто уже
назначен и какие дни не закрыты; назначают существующей ручкой
``acting-assignments`` с основанием из документа.
"""
from __future__ import annotations

from datetime import date as D

import pytest

from apps.hr.models import ActingAssignment, Employee, LeaveRequest, Position
from apps.hr.tests.conftest import make_user
from apps.hr.tests.test_hr_documents import _headers, _send, org  # noqa: F401
from apps.signoff import interface as signoff
from apps.signoff.models import ApprovalRoute, ApprovalRouteStage, ApprovalRouteStageRole

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"


def _route_through(position: Position, *, active: bool = True) -> ApprovalRoute:
    route = ApprovalRoute.objects.create(subject_type="hr.leave_request",
                                         name="Отпуск: ФД", is_active=active)
    stage = ApprovalRouteStage.objects.create(route=route, order=1, name="ФД", quorum="all")
    ApprovalRouteStageRole.objects.create(stage=stage, position_id=position.pk)
    return route


def _leave(employee: Employee, state: str = "approved") -> LeaveRequest:
    return LeaveRequest.objects.create(employee=employee, kind="annual", date_from=D(2026, 12, 14),
                                       date_to=D(2026, 12, 27), approval_state=state)


def _substitute(org) -> Employee:
    user = make_user("acting-sub@htq.test")
    return Employee.objects.create(first_name="Дана", last_name="Омарова",
                                   email="acting-sub@htq.test", department=org["store"],
                                   position=org["pos"], hire_date=D(2024, 2, 1), user_id=user.id)


def test_routes_with_position_lists_active_routes_and_escalation(org):
    route = _route_through(org["pos"])
    _route_through(org["pos"], active=False)                  # выключенный — не в счёт
    escalation = ApprovalRoute.objects.create(subject_type="hr.bonus", name="Премия",
                                              escalation_position_id=org["pos"].pk)

    found = signoff.routes_with_position(org["pos"].pk)

    assert [r["id"] for r in found] == [route.id, escalation.id]  # по названию: «Отпуск» < «Премия»


def test_leave_of_an_approver_asks_for_an_acting_holder(company_row, org):
    lead = _headers(company_row, "hr-lead", "acting-lead@htq.test")
    _route_through(org["pos"])
    leave = _leave(org["clerk"])

    body = _send("get", f"{BASE}/leave-requests/{leave.pk}/acting", lead).json()

    assert body["available"] is True and body["needed"] is True
    assert body["position"] == {"id": org["pos"].pk, "title": org["pos"].title}
    assert body["routes"][0]["name"] == "Отпуск: ФД"
    assert body["gaps"] == [{"date_from": "2026-12-14", "date_to": "2026-12-27"}]
    assert body["basis"] == "Приказ «О предоставлении отпуска»"   # подпись печатной формы
    assert body["can_assign"] is True

    # Назначение на часть отпуска — не закрыты только оставшиеся дни.
    sub = _substitute(org)
    made = _send("post", f"{BASE}/acting-assignments", lead, {
        "position_id": org["pos"].pk, "employee_id": sub.pk, "date_from": "2026-12-14",
        "date_to": "2026-12-20", "basis": body["basis"]})
    assert made.status_code == 201, made.content
    body = _send("get", f"{BASE}/leave-requests/{leave.pk}/acting", lead).json()
    assert [row["employee_name"] for row in body["acting"]] == ["Омарова Дана"]
    assert body["gaps"] == [{"date_from": "2026-12-21", "date_to": "2026-12-27"}]


def test_ordinary_position_needs_no_acting_holder(company_row, org):
    lead = _headers(company_row, "hr-lead", "acting-lead2@htq.test")
    leave = _leave(org["clerk"])
    body = _send("get", f"{BASE}/leave-requests/{leave.pk}/acting", lead).json()
    assert body["available"] is True and body["needed"] is False


def test_draft_leave_has_no_block_and_junior_cannot_assign(company_row, org):
    junior = _headers(company_row, "hr-junior", "acting-junior@htq.test")
    _route_through(org["pos"])
    draft = _leave(org["clerk"], state="draft")
    body = _send("get", f"{BASE}/leave-requests/{draft.pk}/acting", junior).json()
    assert body["available"] is False and body["reason"] == "not_live"

    approved = _leave(org["clerk"])
    body = _send("get", f"{BASE}/leave-requests/{approved.pk}/acting", junior).json()
    assert body["available"] is True and body["can_assign"] is False
    # Своё назначение самого отсутствующего не закрывает его же отпуск.
    ActingAssignment.objects.create(position=org["pos"], employee=org["clerk"],
                                    date_from=D(2026, 12, 14), date_to=D(2026, 12, 27), basis="—")
    body = _send("get", f"{BASE}/leave-requests/{approved.pk}/acting", junior).json()
    assert body["acting"] == [] and len(body["gaps"]) == 1
