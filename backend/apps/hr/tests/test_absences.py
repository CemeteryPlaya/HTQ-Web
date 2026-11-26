"""Кто сейчас отсутствует (24.11, ``services/absences.py``): утверждённые
отпуска и командировки подписаны в реестре сотрудников и в карточке.

Это чтение документов, карточку оно не меняет; видят его только те, у кого
есть ``view`` на ``hr.absences`` (вид «по болезни» — сведения о здоровье).
"""
from __future__ import annotations

import datetime as dt

import pytest
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.access.tests.helpers import assign
from apps.hr.models import BusinessTrip, Department, Employee, LeaveRequest, Position
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"


@pytest.fixture
def clerk(db):
    store = Department.objects.create(name="Склад (отсутствия)", path="absence-store")
    pos = Position.objects.create(title="Кладовщик (отсутствия)", department=store, weight=4601)
    return Employee.objects.create(first_name="Айдар", last_name="Сейтов",
                                   email="seitov-absence@htq.test", department=store,
                                   position=pos, hire_date=dt.date(2025, 3, 3))


def _token_headers(slug: str, user) -> dict:
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _lead(slug: str, email: str) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(company_slug=slug, user_id=user.id,
                                  role=Role.objects.get(code="hr-lead"),
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    return _token_headers(slug, user)


def _dm(day: dt.date) -> str:
    return day.strftime("%d.%m.%Y")


def _list_item(headers: dict, employee_id: int) -> dict:
    items = Client().get(f"{BASE}/employees/", {"limit": 200}, **headers).json()["items"]
    return next(item for item in items if item["id"] == employee_id)


def test_current_leave_is_shown_in_registry_and_card(company_row, clerk):
    today = timezone.localdate()
    until = today + dt.timedelta(days=5)
    LeaveRequest.objects.create(employee=clerk, kind="annual", date_from=today - dt.timedelta(days=2),
                                date_to=until, approval_state="approved")
    lead = _lead(company_row, "absence-lead@htq.test")

    absence = _list_item(lead, clerk.pk)["absence"]
    assert absence["kind"] == "leave"
    assert absence["label"] == f"В отпуске до {_dm(until)}"

    card = Client().get(f"{BASE}/employees/{clerk.pk}/card", **lead).json()
    assert card["absence"]["label"] == f"В отпуске до {_dm(until)}"
    # Статус в карточке не меняется: человек в штате.
    assert card["status"] == "active"


def test_upcoming_trip_in_card_and_draft_leave_ignored(company_row, clerk):
    today = timezone.localdate()
    start, end = today + dt.timedelta(days=3), today + dt.timedelta(days=6)
    BusinessTrip.objects.create(employee=clerk, destination="Аккудук", date_from=start, date_to=end,
                                approval_state="approved")
    LeaveRequest.objects.create(employee=clerk, kind="annual", date_from=today, date_to=today,
                                approval_state="draft")
    lead = _lead(company_row, "absence-lead2@htq.test")

    assert _list_item(lead, clerk.pk)["absence"] is None
    card = Client().get(f"{BASE}/employees/{clerk.pk}/card", **lead).json()
    assert card["absence"] is None
    assert card["next_absence"]["label"] == (
        f"С {_dm(start)}: в командировке до {_dm(end)} · Аккудук")


def test_sick_leave_label(company_row, clerk):
    today = timezone.localdate()
    LeaveRequest.objects.create(employee=clerk, kind="sick", date_from=today, date_to=today,
                                approval_state="approved")
    lead = _lead(company_row, "absence-lead3@htq.test")
    assert _list_item(lead, clerk.pk)["absence"]["label"] == f"На больничном до {_dm(today)}"


def test_hidden_without_the_absences_node(company_row, clerk):
    """Кадровая роль без ``hr.absences`` видит сотрудников, но не их отпуска."""
    today = timezone.localdate()
    LeaveRequest.objects.create(employee=clerk, kind="sick", date_from=today, date_to=today,
                                approval_state="approved")
    user = make_user("absence-viewer@htq.test")
    assign(company_row, user.id, "hr.employees", "read")
    headers = _token_headers(company_row, user)

    assert _list_item(headers, clerk.pk)["absence"] is None
    card = Client().get(f"{BASE}/employees/{clerk.pk}/card", **headers).json()
    assert "absence" not in card
