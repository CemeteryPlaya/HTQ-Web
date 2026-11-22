"""Кадровые документы: ручки и права (личное дело, этап 4).

Модели и согласование — блок G (``approval_hooks.py``); здесь — ручки
``/orders``, ``/bonuses``, ``/awards``, ``/reprimands``, ``/leave-requests``,
``/business-trips``, ``/vacation-schedules`` (``services/hr_documents_service.py``),
узлы ``hr.orders``/``hr.incentives``/``hr.absences`` (``access/0032``), замок
согласования и область отдела.
"""

from __future__ import annotations

import datetime as dt
import json

import pytest
from django.test import Client

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.hr.models import (
    Award, Bonus, Department, Employee, LeaveRequest, PersonnelOrder, Position, VacationSchedule,
)
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
D = dt.date


@pytest.fixture
def org(db):
    store = Department.objects.create(name="Склад (документы)", path="hrdocs-store")
    office = Department.objects.create(name="Офис (документы)", path="hrdocs-office")
    pos = Position.objects.create(title="Кладовщик (документы)", department=store, weight=4401)
    clerk = Employee.objects.create(first_name="Айдар", last_name="Сейтов",
                                    email="seitov-docs@htq.test", department=store,
                                    position=pos, hire_date=D(2025, 3, 3))
    other = Employee.objects.create(first_name="Ербол", last_name="Нуров",
                                    email="nurov-docs@htq.test", department=office,
                                    position=pos, hire_date=D(2025, 3, 3))
    return {"store": store, "office": office, "pos": pos, "clerk": clerk, "other": other}


def _headers(slug: str, role_code: str, email: str, *, department: Department | None = None) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.DEPARTMENT if department else ScopeKind.COMPANY,
        scope_id=department.pk if department else None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _send(method: str, url: str, headers: dict, body: dict | None = None):
    client = Client()
    if body is None:
        return getattr(client, method)(url, **headers)
    return getattr(client, method)(url, data=json.dumps(body),
                                   content_type="application/json", **headers)


def _payloads(org) -> dict[str, dict]:
    clerk = org["clerk"].pk
    return {
        "orders": {"kind": "transfer", "employee_id": clerk, "position_id": org["pos"].pk,
                   "department_id": org["store"].pk, "effective_date": "2026-12-01",
                   "basis": "Заявление"},
        "bonuses": {"employee_id": clerk, "kind": "kpi", "amount": "150000.00", "period": "2026-Q3"},
        "awards": {"employee_id": clerk, "kind": "certificate", "title": "Почётная грамота",
                   "awarded_at": "2026-11-01", "basis": "Приказ № 45"},
        "reprimands": {"employee_id": clerk, "severity": "remark", "event_date": "2026-11-02",
                       "reason": "Опоздание на 2 часа"},
        "leave-requests": {"employee_id": clerk, "kind": "annual", "date_from": "2026-12-14",
                           "date_to": "2026-12-27"},
        "business-trips": {"employee_id": clerk, "destination": "Алматы", "country": "kz",
                           "date_from": "2026-12-01", "date_to": "2026-12-03",
                           "estimated_cost": "90000"},
        "vacation-schedules": {"year": 2027, "basis": "Приказ № 12"},
    }


# ── права ───────────────────────────────────────────────────────────────────

def test_every_system_role_has_explicit_rows_on_the_new_nodes():
    for node in ("hr.orders", "hr.incentives", "hr.absences"):
        rows = dict(RolePermission.objects.filter(node=node, role__is_system=True)
                    .values_list("role__code", "can_view"))
        for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
            assert role.code in rows, f"{role.code}: нет явной строки {node}"
        assert rows["hr-junior"] is True
        assert rows["employee-basic"] is False
        lead = RolePermission.objects.get(node=node, role__code="hr-lead")
        middle = RolePermission.objects.get(node=node, role__code="hr-middle")
        assert lead.can_delete is True and middle.can_delete is False


# ── сквозной путь по всем типам ─────────────────────────────────────────────

@pytest.mark.parametrize("doc", ["orders", "bonuses", "awards", "reprimands", "leave-requests",
                                 "business-trips", "vacation-schedules"])
def test_crud_roundtrip(company_row, org, doc):
    lead = _headers(company_row, "hr-lead", f"docs-lead-{doc}@htq.test")
    created = _send("post", f"{BASE}/{doc}", lead, _payloads(org)[doc])
    assert created.status_code == 201, created.content
    body = created.json()
    assert body["doc"] == doc and body["url"].endswith(f"/{body['id']}") and body["title"]
    assert body["editable"] is True

    listed = _send("get", f"{BASE}/{doc}", lead).json()
    assert [row["id"] for row in listed["items"]] == [body["id"]]
    assert listed["can_create"] and listed["can_delete"]

    got = _send("get", f"{BASE}/{doc}/{body['id']}", lead)
    assert got.status_code == 200 and got.json()["id"] == body["id"]

    patched = _send("patch", f"{BASE}/{doc}/{body['id']}", lead, {"basis": "Исправлено"})
    assert patched.status_code == 200, patched.content
    assert patched.json()["basis"] == "Исправлено"

    assert _send("delete", f"{BASE}/{doc}/{body['id']}", lead).status_code == 204
    assert _send("get", f"{BASE}/{doc}/{body['id']}", lead).status_code == 404


def test_document_on_approval_is_locked(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-lock@htq.test")
    created = _send("post", f"{BASE}/bonuses", lead, _payloads(org)["bonuses"]).json()
    Bonus.objects.filter(pk=created["id"]).update(approval_state="pending")

    assert _send("get", f"{BASE}/bonuses/{created['id']}", lead).json()["editable"] is False
    locked = _send("patch", f"{BASE}/bonuses/{created['id']}", lead, {"amount": "1.00"})
    assert locked.status_code == 409
    assert _send("delete", f"{BASE}/bonuses/{created['id']}", lead).status_code == 409


# ── проверки ────────────────────────────────────────────────────────────────

def test_order_rules(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-orders@htq.test")
    base = {"position_id": org["pos"].pk, "department_id": org["store"].pk,
            "effective_date": "2026-12-01"}
    dismiss = _send("post", f"{BASE}/orders", lead, {**base, "kind": "dismiss"})
    assert dismiss.status_code == 422 and "работающего сотрудника" in dismiss.json()["detail"]
    nobody = _send("post", f"{BASE}/orders", lead, {**base, "kind": "hire"})
    assert nobody.status_code == 422
    hire = _send("post", f"{BASE}/orders", lead,
                 {**base, "kind": "hire", "candidate_name": "Иванов Иван", "salary": "300000"})
    assert hire.status_code == 201, hire.content
    assert hire.json()["salary"] == "300000.00"
    assert PersonnelOrder.objects.get(pk=hire.json()["id"]).candidate_name == "Иванов Иван"


def test_salary_in_orders_needs_the_salary_right(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-salary-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "docs-salary-middle@htq.test")
    payload = {**_payloads(org)["orders"], "salary": "450000"}
    created = _send("post", f"{BASE}/orders", lead, payload).json()

    seen = _send("get", f"{BASE}/orders/{created['id']}", middle).json()
    assert seen["salary"] is None and seen["salary_hidden"] is True
    refused = _send("post", f"{BASE}/orders", middle, payload)
    assert refused.status_code == 403
    without = _send("post", f"{BASE}/orders", middle, _payloads(org)["orders"])
    assert without.status_code == 201, without.content


def test_bad_input_is_422(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-422@htq.test")
    assert _send("post", f"{BASE}/bonuses", lead,
                 {**_payloads(org)["bonuses"], "amount": "0"}).status_code == 422
    reversed_dates = {**_payloads(org)["leave-requests"], "date_from": "2026-12-27",
                      "date_to": "2026-12-14"}
    assert _send("post", f"{BASE}/leave-requests", lead, reversed_dates).status_code == 422
    created = _send("post", f"{BASE}/leave-requests", lead, _payloads(org)["leave-requests"]).json()
    # PATCH видит половину пары — порядок проверяет сервис на слитой строке.
    half = _send("patch", f"{BASE}/leave-requests/{created['id']}", lead, {"date_to": "2026-01-01"})
    assert half.status_code == 422
    cleared = _send("patch", f"{BASE}/leave-requests/{created['id']}", lead, {"date_from": None})
    assert cleared.status_code == 422
    assert _send("get", f"{BASE}/nothing-here", lead).status_code == 404


# ── область отдела ──────────────────────────────────────────────────────────

def test_department_scope_limits_documents(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-scope-lead@htq.test")
    for employee in (org["clerk"], org["other"]):
        assert _send("post", f"{BASE}/awards", lead, {**_payloads(org)["awards"],
                                                       "employee_id": employee.pk}).status_code == 201
    local = _headers(company_row, "hr-middle", "docs-scope-middle@htq.test",
                     department=org["store"])
    names = [row["employee_name"] for row in _send("get", f"{BASE}/awards", local).json()["items"]]
    assert names == ["Сейтов Айдар"]
    foreign = _send("post", f"{BASE}/awards", local,
                    {**_payloads(org)["awards"], "employee_id": org["other"].pk})
    assert foreign.status_code == 403


def test_role_without_the_node_is_refused(company_row, org):
    role = Role.objects.create(code="docs-test-employees-only", title="Только сотрудники")
    RolePermission.objects.create(role=role, node="hr.employees", can_view=True)
    user = make_user("docs-viewer@htq.test")
    RoleAssignment.objects.create(company_slug=company_row, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=company_row)["access"]
    headers = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    assert _send("get", f"{BASE}/reprimands", headers).status_code == 403
    docs = _send("get", f"{BASE}/employees/{org['clerk'].pk}/hr-documents", headers)
    assert docs.status_code == 200 and docs.json()["documents"] == {}


def test_junior_reads_but_does_not_write(company_row, org):
    junior = _headers(company_row, "hr-junior", "docs-junior@htq.test")
    listed = _send("get", f"{BASE}/leave-requests", junior)
    assert listed.status_code == 200 and listed.json()["can_create"] is False
    assert _send("post", f"{BASE}/leave-requests", junior,
                 _payloads(org)["leave-requests"]).status_code == 403


# ── график отпусков ─────────────────────────────────────────────────────────

def test_vacation_schedule_lines(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-schedule@htq.test")
    schedule = _send("post", f"{BASE}/vacation-schedules", lead, {"year": 2027}).json()
    duplicate = _send("post", f"{BASE}/vacation-schedules", lead, {"year": 2027})
    assert duplicate.status_code == 409

    url = f"{BASE}/vacation-schedules/{schedule['id']}/lines"
    added = _send("post", url, lead, {"employee_id": org["clerk"].pk,
                                      "date_from": "2027-07-01", "date_to": "2027-07-14"})
    assert added.status_code == 201, added.content
    [line] = added.json()["lines"]
    assert line["days"] == 14 and added.json()["lines_count"] == 1

    wrong_year = _send("post", url, lead, {"employee_id": org["clerk"].pk,
                                           "date_from": "2028-01-10", "date_to": "2028-01-20"})
    assert wrong_year.status_code == 422

    moved = _send("patch", f"{url}/{line['id']}", lead, {"date_to": "2027-07-21"})
    assert moved.json()["lines"][0]["days"] == 21

    VacationSchedule.objects.filter(pk=schedule["id"]).update(approval_state="approved")
    assert _send("post", url, lead, {"employee_id": org["other"].pk, "date_from": "2027-08-01",
                                     "date_to": "2027-08-05"}).status_code == 409
    assert _send("delete", f"{url}/{line['id']}", lead).status_code == 409


# ── личное дело и Т-2 ───────────────────────────────────────────────────────

def test_employee_documents_for_the_personnel_file(company_row, org):
    lead = _headers(company_row, "hr-lead", "docs-file@htq.test")
    for doc in ("orders", "awards", "reprimands", "leave-requests"):
        assert _send("post", f"{BASE}/{doc}", lead, _payloads(org)[doc]).status_code == 201
    got = _send("get", f"{BASE}/employees/{org['clerk'].pk}/hr-documents", lead)
    assert got.status_code == 200, got.content
    documents = got.json()["documents"]
    assert set(documents) == {"orders", "bonuses", "awards", "reprimands", "leave-requests",
                              "business-trips"}
    assert len(documents["awards"]) == 1 and documents["bonuses"] == []
    assert documents["reprimands"][0]["url"].startswith("/hr/reprimands/")


def test_t2_lists_awards_and_approved_leaves(company_row, org):
    import io

    from openpyxl import load_workbook

    lead = _headers(company_row, "hr-lead", "docs-t2@htq.test")
    Award.objects.create(employee=org["clerk"], kind="certificate", title="Почётная грамота",
                         awarded_at=D(2026, 11, 1), basis="Приказ № 45")
    LeaveRequest.objects.create(employee=org["clerk"], kind="annual", date_from=D(2026, 7, 1),
                                date_to=D(2026, 7, 14), approval_state="approved")
    LeaveRequest.objects.create(employee=org["clerk"], kind="unpaid", date_from=D(2026, 8, 1),
                                date_to=D(2026, 8, 3))  # черновик — не отпуск
    response = Client().get(f"{BASE}/employees/{org['clerk'].pk}/personnel-file/t2.xlsx", **lead)
    assert response.status_code == 200
    sheet = load_workbook(io.BytesIO(response.content), read_only=True)["Т-2"]
    cells = [[str(v) for v in row if v not in (None, "")] for row in sheet.iter_rows(values_only=True)]
    assert ["9. Поощрения и награды"] in cells and ["10. Отпуска"] in cells
    assert ["01.11.2026", "Почётная грамота", "Почётная грамота", "Приказ № 45"] in cells
    assert ["Ежегодный оплачиваемый", "01.07.2026", "14.07.2026", "14"] in cells
    assert not any("Без содержания" in row for row in cells)
