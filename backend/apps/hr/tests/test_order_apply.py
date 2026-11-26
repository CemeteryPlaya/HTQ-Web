"""«Применить к карточке» (24.11): утверждённый приказ об увольнении или
переводе переносится в карточку сотрудника кнопкой кадровика
(``services/order_apply.py``, ручка ``orders/<id>/apply``).

До этого карточку после приказа правили руками, и после увольнения она
оставалась «Работает», а трудовой договор — не прекращённым (срок ЕСУТД не
запускался). Перенос — ручное действие с предпросмотром, а не эффект
согласования.
"""
from __future__ import annotations

import datetime as dt
import json

import pytest
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.hr.models import (
    AuditLog, ContractAmendment, Department, Employee, EmployeeCard, EmploymentContract,
    PersonnelOrder, Position,
)
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
D = dt.date


@pytest.fixture
def org(db):
    store = Department.objects.create(name="Склад (приказы)", path="apply-store")
    office = Department.objects.create(name="Офис (приказы)", path="apply-office")
    clerk_pos = Position.objects.create(title="Кладовщик (приказы)", department=store, weight=4501)
    lead_pos = Position.objects.create(title="Старший кладовщик (приказы)", department=office,
                                       weight=4502)
    clerk = Employee.objects.create(first_name="Айдар", last_name="Сейтов",
                                    email="seitov-apply@htq.test", department=store,
                                    position=clerk_pos, hire_date=D(2025, 3, 3))
    return {"store": store, "office": office, "clerk_pos": clerk_pos, "lead_pos": lead_pos,
            "clerk": clerk}


def _headers(slug: str, role_code: str, email: str, *, department=None) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.DEPARTMENT if department else ScopeKind.COMPANY,
        scope_id=department.pk if department else None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _post(url: str, headers: dict, body: dict | None = None):
    return Client().post(url, data=json.dumps(body or {}), content_type="application/json",
                         **headers)


def _order(headers: dict, body: dict, *, approve: bool = True) -> int:
    resp = _post(f"{BASE}/orders", headers, body)
    assert resp.status_code == 201, resp.content
    order_id = resp.json()["id"]
    if approve:
        PersonnelOrder.objects.filter(pk=order_id).update(approval_state="approved")
    return order_id


def _dismissal(org, **over) -> dict:
    return {"kind": "dismiss", "employee_id": org["clerk"].pk, "position_id": org["clerk_pos"].pk,
            "department_id": org["store"].pk, "effective_date": "2026-12-01",
            "basis": "Заявление работника от 16.11.2026", **over}


def _contract(org, **over) -> EmploymentContract:
    return EmploymentContract.objects.create(
        employee=org["clerk"], number="12", signed_at=D(2025, 3, 3), start_date=D(2025, 3, 3),
        kind="indefinite", **over)


def test_dismissal_order_terminates_employee_and_contract(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-lead@htq.test")
    contract = _contract(org)
    order_id = _order(lead, _dismissal(org))

    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert preview["applicable"] is True and preview["can_apply"] is True
    assert {c["field"]: c["to"] for c in preview["changes"]} == {
        "status": "Уволен", "termination_date": "01.12.2026"}
    assert preview["contracts"] == [{"id": contract.pk, "label": "Трудовой договор № 12 от 03.03.2025",
                                     "terminated_at": "2026-12-01"}]
    assert preview["basis"] == "Заявление работника от 16.11.2026"

    resp = _post(f"{BASE}/orders/{order_id}/apply", lead)
    assert resp.status_code == 200, resp.content
    assert resp.json()["applied_at"]

    clerk = Employee.objects.get(pk=org["clerk"].pk)
    assert clerk.status == "terminated"
    assert clerk.termination_date == D(2026, 12, 1)
    contract.refresh_from_db()
    assert contract.terminated_at == D(2026, 12, 1)
    assert contract.termination_basis == "Заявление работника от 16.11.2026"
    # Правка карточки — штатным путём сервиса, с записью в журнал изменений.
    assert AuditLog.objects.filter(entity_type="employee", entity_id=clerk.pk,
                                   action="update").exists()

    # Один раз: повтор — 409, предпросмотр показывает, когда применён.
    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 409
    again = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert again["applied_at"] and again["can_apply"] is False


def test_registered_order_number_becomes_the_termination_basis(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-lead2@htq.test")
    contract = _contract(org)
    order_id = _order(lead, _dismissal(org))
    assert _post(f"{BASE}/orders/{order_id}/register", lead).status_code == 200

    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200
    contract.refresh_from_db()
    assert contract.termination_basis.startswith("Приказ № ")
    # Дата регистрации — «сегодня» сервера (timezone.localdate), не часов хоста.
    assert contract.termination_basis.endswith(timezone.localdate().strftime("%d.%m.%Y"))


def test_dismissal_without_contract_warns_but_applies(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-lead3@htq.test")
    order_id = _order(lead, _dismissal(org))
    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert preview["contracts"] == []
    assert any("договора" in w for w in preview["warnings"])
    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200
    assert Employee.objects.get(pk=org["clerk"].pk).status == "terminated"


def test_transfer_order_moves_department_position_site_and_salary(company_row, org):
    from apps.tasks.models import Site

    site = Site.objects.create(name="Аккудук (приказы)", region="Кыргызстан")
    lead = _headers(company_row, "hr-lead", "apply-lead4@htq.test")
    order_id = _order(lead, {
        "kind": "transfer", "employee_id": org["clerk"].pk, "position_id": org["lead_pos"].pk,
        "department_id": org["office"].pk, "effective_date": "2026-12-01", "salary": "500000",
        "site_id": site.pk,
    })
    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert {c["field"] for c in preview["changes"]} == {"department", "position", "site", "salary"}
    site_change = next(c for c in preview["changes"] if c["field"] == "site")
    assert site_change == {"field": "site", "label": "Объект", "from": "не указан",
                           "to": "Аккудук (приказы) (Кыргызстан)"}

    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200
    clerk = Employee.objects.get(pk=org["clerk"].pk)
    assert (clerk.department_id, clerk.position_id, clerk.site_id) == (
        org["office"].pk, org["lead_pos"].pk, site.pk)
    assert clerk.status == "active"
    assert EmployeeCard.objects.get(employee_id=clerk.pk).salary == 500000


def test_transfer_without_site_keeps_the_card_site(company_row, org):
    from apps.tasks.models import Site

    site = Site.objects.create(name="Сазаган (приказы)")
    Employee.objects.filter(pk=org["clerk"].pk).update(site_id=site.pk)
    lead = _headers(company_row, "hr-lead", "apply-lead5@htq.test")
    order_id = _order(lead, {
        "kind": "transfer", "employee_id": org["clerk"].pk, "position_id": org["lead_pos"].pk,
        "department_id": org["store"].pk, "effective_date": "2026-12-01",
    })
    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200
    assert Employee.objects.get(pk=org["clerk"].pk).site_id == site.pk


def test_unknown_site_in_order_is_refused(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-lead6@htq.test")
    resp = _post(f"{BASE}/orders", lead, {
        "kind": "transfer", "employee_id": org["clerk"].pk, "position_id": org["lead_pos"].pk,
        "department_id": org["office"].pk, "effective_date": "2026-12-01", "site_id": 999999,
    })
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Объект не найден"


def test_not_applicable_until_approved_and_not_for_hire(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-lead7@htq.test")
    draft = _order(lead, _dismissal(org), approve=False)
    preview = Client().get(f"{BASE}/orders/{draft}/apply", **lead).json()
    assert preview["applicable"] is False
    assert "после утверждения" in preview["reason"]
    assert _post(f"{BASE}/orders/{draft}/apply", lead).status_code == 409
    assert Employee.objects.get(pk=org["clerk"].pk).status == "active"

    hire = _order(lead, {"kind": "hire", "candidate_name": "Новиков Пётр",
                         "position_id": org["clerk_pos"].pk, "department_id": org["store"].pk,
                         "effective_date": "2026-12-01"})
    resp = _post(f"{BASE}/orders/{hire}/apply", lead)
    assert resp.status_code == 409
    assert "приёме" in resp.json()["detail"]


def test_apply_needs_the_transfer_right(company_row, org):
    """middle ведёт приказы, но не переводит и не увольняет — 403; в
    предпросмотре кнопки нет (``can_apply``)."""
    lead = _headers(company_row, "hr-lead", "apply-lead8@htq.test")
    order_id = _order(lead, _dismissal(org))
    middle = _headers(company_row, "hr-middle", "apply-middle@htq.test", department=org["store"])

    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **middle).json()
    assert preview["applicable"] is True and preview["can_apply"] is False
    assert _post(f"{BASE}/orders/{order_id}/apply", middle).status_code == 403
    assert Employee.objects.get(pk=org["clerk"].pk).status == "active"


def test_transfer_adds_contract_amendment_for_esutd(company_row, org):
    """Перевод меняет условия договора (25.11): к действующему договору —
    допсоглашение «Изменение условий» с датой регистрации приказа; с него
    реестр ЕСУТД считает срок внесения изменений."""
    lead = _headers(company_row, "hr-lead", "apply-amend@htq.test")
    contract = _contract(org)
    order_id = _order(lead, {"kind": "transfer", "employee_id": org["clerk"].pk,
                             "position_id": org["lead_pos"].pk, "department_id": org["office"].pk,
                             "effective_date": "2026-12-01"})
    assert _post(f"{BASE}/orders/{order_id}/register", lead,
                 {"reg_date": "2026-11-20"}).status_code == 200

    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    amendment = preview["amendment"]
    assert amendment["contract_id"] == contract.pk and amendment["signed_at"] == "2026-11-20"
    assert "должность — Старший кладовщик (приказы)" in amendment["subject"]
    assert "Приказ № 1-к от 20.11.2026" in amendment["subject"]

    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200
    made = ContractAmendment.objects.get(contract=contract)
    assert made.kind == "change" and made.signed_at == D(2026, 11, 20)
    assert made.effective_date == D(2026, 12, 1)
    # Реестр ЕСУТД видит допсоглашение — срок 15 календарных дней.
    pending = Client().get(f"{BASE}/esutd", **lead).json()["items"]
    assert any(row.get("amendment_id") == made.pk for row in pending)


def test_transfer_without_contract_warns_about_esutd(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-amend2@htq.test")
    order_id = _order(lead, {"kind": "transfer", "employee_id": org["clerk"].pk,
                             "position_id": org["lead_pos"].pk, "department_id": org["office"].pk,
                             "effective_date": "2026-12-01"})
    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert preview["amendment"] is None
    assert any("допсоглашение о переводе не оформится" in w for w in preview["warnings"])


def test_hire_order_of_a_candidate_links_to_the_card_later(company_row, org):
    """Приказ о приёме кандидата, заведённый до карточки (25.11): после связи —
    запись в кадровой истории и сотрудник в журнале регистрации."""
    from apps.hr.models import DocRegistration, PersonnelHistory

    lead = _headers(company_row, "hr-lead", "apply-link@htq.test")
    order_id = _order(lead, {"kind": "hire", "candidate_name": "Жаксылыков Нурлан",
                             "position_id": org["clerk_pos"].pk, "department_id": org["store"].pk,
                             "effective_date": "2026-12-07"})
    assert _post(f"{BASE}/orders/{order_id}/register", lead).status_code == 200
    newcomer = Employee.objects.create(first_name="Нурлан", last_name="Жаксылыков",
                                       email="zhaksylykov-link@htq.test", department=org["store"],
                                       position=org["clerk_pos"], hire_date=D(2026, 12, 7))
    assert not PersonnelHistory.objects.filter(source_order_id=order_id).exists()

    linked = _post(f"{BASE}/orders/{order_id}/link-employee", lead, {"employee_id": newcomer.pk})
    assert linked.status_code == 200, linked.content
    assert linked.json()["employee_id"] == newcomer.pk
    history = PersonnelHistory.objects.get(source_order_id=order_id)
    assert history.employee_id == newcomer.pk and history.event_date == D(2026, 12, 7)
    assert DocRegistration.objects.get(doc="orders", object_id=order_id).employee_id == newcomer.pk

    again = _post(f"{BASE}/orders/{order_id}/link-employee", lead, {"employee_id": newcomer.pk})
    assert again.status_code == 409
    transfer = _order(lead, {"kind": "transfer", "employee_id": org["clerk"].pk,
                             "position_id": org["lead_pos"].pk, "department_id": org["office"].pk,
                             "effective_date": "2026-12-01"})
    assert _post(f"{BASE}/orders/{transfer}/link-employee", lead,
                 {"employee_id": newcomer.pk}).status_code == 409


def test_dismissal_preview_warns_about_tails(company_row, org):
    """Увольнение (25.11): отпуск и командировка за датой увольнения, отпуск в
    графике после неё — предупреждения в предпросмотре, не запрет."""
    from apps.hr.models import BusinessTrip, LeaveRequest, VacationSchedule

    lead = _headers(company_row, "hr-lead", "apply-tails@htq.test")
    clerk = org["clerk"]
    LeaveRequest.objects.create(employee=clerk, kind="annual", date_from=D(2026, 11, 28),
                                date_to=D(2026, 12, 5), approval_state="approved")
    LeaveRequest.objects.create(employee=clerk, kind="annual", date_from=D(2026, 10, 1),
                                date_to=D(2026, 10, 5), approval_state="approved")  # прошёл
    BusinessTrip.objects.create(employee=clerk, destination="Алматы", date_from=D(2026, 12, 3),
                                date_to=D(2026, 12, 6), approval_state="pending")
    schedule = VacationSchedule.objects.create(year=2027, approval_state="approved")
    schedule.lines.create(employee=clerk, date_from=D(2027, 7, 1), date_to=D(2027, 7, 14))

    order_id = _order(lead, _dismissal(org))
    warnings = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()["warnings"]
    assert any("Отпуск 28.11.2026–05.12.2026 заходит за дату увольнения" in w for w in warnings)
    assert not any("01.10.2026" in w for w in warnings)
    assert any("Командировка 03.12.2026–06.12.2026 (Алматы)" in w for w in warnings)
    assert any("В графике отпусков на 2027 год" in w for w in warnings)
    # Предупреждения не мешают применить.
    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200


def test_dismissal_preview_tells_when_access_closes(company_row, org):
    """Права и вход уволенного закрываются сами со дня после увольнения (25.11):
    предпросмотр называет этот день, если у сотрудника есть учётная запись."""
    lead = _headers(company_row, "hr-lead", "apply-access@htq.test")
    order_id = _order(lead, _dismissal(org))
    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert preview["access_closes_on"] is None          # учётки нет — закрывать нечего

    clerk = org["clerk"]
    clerk.user_id = 424_242
    clerk.save(update_fields=["user_id"])
    preview = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()
    assert preview["access_closes_on"] == "2026-12-02"  # приказ — 01.12.2026


def test_dismissal_preview_lists_what_to_hand_over(company_row, org, monkeypatch):
    """26.11: роли в кадрах и дела у соседей — список «что передать» в
    предпросмотре увольнения (подсказка, не запрет)."""
    from apps.hr.models import ActingAssignment
    from apps.project.models import Project
    from apps.signoff import interface as signoff
    from apps.tasks.models import Task

    lead = _headers(company_row, "hr-lead", "apply-handover@htq.test")
    clerk = org["clerk"]
    clerk.user_id = 515_151
    clerk.save(update_fields=["user_id"])
    org["store"].manager = clerk
    org["store"].save(update_fields=["manager"])
    ActingAssignment.objects.create(position=org["lead_pos"], employee=clerk,
                                    date_from=D(2026, 11, 1), date_to=D(2026, 12, 31))
    Task.objects.create(key="HND-1", summary="Инвентаризация", reporter_id=1,
                        assignee_id=clerk.user_id)
    Task.objects.create(key="HND-2", summary="Закрыта", reporter_id=1,
                        assignee_id=clerk.user_id, status="done")
    Project.objects.create(code="П-077", name="Склад Аккудук", country_code="KZ",
                           manager_user_id=clerk.user_id)
    monkeypatch.setattr(signoff, "count_awaiting", lambda user_id: 2)

    order_id = _order(lead, _dismissal(org))
    handover = Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()["handover"]

    assert any(line.startswith("Руководитель отдела «Склад (приказы)»") for line in handover)
    assert any("«Старший кладовщик (приказы)» до 31.12.2026" in line for line in handover)
    assert any("Открытых задач, которые он ведёт (исполнитель или владелец): 1 (HND-1)" in line
               for line in handover)                        # закрытая не в счёт
    assert any(line.startswith("Ждут его решения согласований: 2") for line in handover)
    assert any("П-077 Склад Аккудук" in line for line in handover)
    # Список — подсказка: применить увольнение он не мешает.
    assert _post(f"{BASE}/orders/{order_id}/apply", lead).status_code == 200


def test_dismissal_without_account_lists_only_hr_roles(company_row, org):
    lead = _headers(company_row, "hr-lead", "apply-handover2@htq.test")
    order_id = _order(lead, _dismissal(org))
    assert Client().get(f"{BASE}/orders/{order_id}/apply", **lead).json()["handover"] == []
