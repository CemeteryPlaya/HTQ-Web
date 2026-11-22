"""Трудовой договор, допсоглашения, сроки ЕСУТД и табельный номер (личное дело, этап 3).

Сроки — ``apps/hr/personnel_file/esutd.py``; «золотые» даты — около 8 марта
2027 года (понедельник, праздник без переносов): срок, начинающийся на
следующий день после события, через праздник не перешагивает.
"""

from __future__ import annotations

import datetime as dt
import json

import pytest
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.hr.models import (
    Department, Employee, EmployeeStatus, EmploymentContract, Position,
)
from apps.hr.personnel_file import contracts as contracts_svc
from apps.hr.personnel_file import digest as hr_digest
from apps.hr.personnel_file import esutd
from apps.hr.personnel_file import profile as profile_mod
from apps.hr.personnel_file import service as pf_svc
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
D = dt.date


@pytest.fixture
def person(db):
    dep = Department.objects.create(name="Склад (договоры)", path="pf-contracts-store")
    pos = Position.objects.create(title="Кладовщик (договоры)", department=dep, weight=4301)
    return Employee.objects.create(
        first_name="Айдар", last_name="Сейтов", email="seitov-contracts@htq.test",
        department=dep, position=pos, hire_date=D(2026, 3, 2))


def _headers(slug: str, role_code: str, email: str) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _send(method: str, url: str, headers: dict, body: dict | None = None):
    client = Client()
    if body is None:
        return getattr(client, method)(url, **headers)
    return getattr(client, method)(url, data=json.dumps(body),
                                   content_type="application/json", **headers)


def _contract(employee: Employee, **over) -> EmploymentContract:
    data = {"number": "15", "signed_at": D(2026, 3, 2), "start_date": D(2026, 3, 2)}
    return contracts_svc.create(employee, {**data, **over})


# ── сроки ЕСУТД: «золотые» даты ─────────────────────────────────────────────

@pytest.mark.parametrize(("event", "rule", "expected"), [
    # 5 рабочих дней со дня подписания: Пт 5, [Пн 8 марта], Вт 9, Ср 10, Чт 11, Пт 12.
    (D(2027, 3, 4), esutd.CONCLUSION, D(2027, 3, 12)),
    # Выходные не считаются: Пн 23 … Пт 27.
    (D(2026, 11, 20), esutd.CONCLUSION, D(2026, 11, 27)),
    # 15 календарных дней: последний день — 8 марта, праздник → 9 марта.
    (D(2027, 2, 21), esutd.CHANGE, D(2027, 3, 9)),
    (D(2027, 2, 21), esutd.EXTENSION, D(2027, 3, 9)),
    # Прекращение — 3 рабочих дня: [Пн 8], Вт 9, Ср 10, Чт 11.
    (D(2027, 3, 5), esutd.TERMINATION, D(2027, 3, 11)),
    # Восстановление — 10 рабочих дней.
    (D(2027, 3, 4), esutd.REINSTATEMENT, D(2027, 3, 19)),
])
def test_deadline_golden_dates(event, rule, expected):
    assert esutd.deadline(event, rule) == expected


def test_state_pending_overdue_registered():
    signed = D(2027, 3, 4)  # срок — 12.03.2027
    pending = esutd.state(signed, None, esutd.CONCLUSION, today=D(2027, 3, 10))
    assert (pending["status"], pending["days"], pending["deadline"]) == (
        esutd.PENDING, 2, "2027-03-12")
    overdue = esutd.state(signed, None, esutd.CONCLUSION, today=D(2027, 3, 15))
    assert (overdue["status"], overdue["days"], overdue["late"]) == (esutd.OVERDUE, 3, True)
    late = esutd.state(signed, D(2027, 3, 13), esutd.CONCLUSION, today=D(2027, 3, 15))
    assert (late["status"], late["late"]) == (esutd.REGISTERED, True)
    on_time = esutd.state(signed, D(2027, 3, 12), esutd.CONCLUSION, today=D(2027, 3, 15))
    assert (on_time["status"], on_time["late"]) == (esutd.REGISTERED, False)


# ── договор: проверки сервиса ───────────────────────────────────────────────

def test_fixed_term_needs_an_end_date_and_indefinite_has_none(person):
    with pytest.raises(pf_svc.PersonnelFileError, match="определённый срок"):
        _contract(person, kind="fixed_term")
    with pytest.raises(pf_svc.PersonnelFileError, match="неопределённый срок"):
        _contract(person, end_date=D(2027, 3, 1))
    contract = _contract(person, kind="fixed_term", end_date=D(2027, 3, 1))
    # В PATCH видна только половина пары — порядок проверяет сервис на слитой строке.
    with pytest.raises(pf_svc.PersonnelFileError, match="Дата начала позже даты окончания"):
        contracts_svc.update(person, contract.pk, {"end_date": D(2026, 1, 1)})


def test_esutd_mark_cannot_be_in_the_future_or_before_signing(person):
    contract = _contract(person)
    tomorrow = timezone.localdate() + dt.timedelta(days=1)
    with pytest.raises(pf_svc.PersonnelFileError, match="в будущем"):
        contracts_svc.update(person, contract.pk, {"esutd_registered_at": tomorrow})
    with pytest.raises(pf_svc.PersonnelFileError, match="раньше самого события"):
        contracts_svc.update(person, contract.pk, {"esutd_registered_at": D(2026, 3, 1)})
    contracts_svc.update(person, contract.pk, {"esutd_registered_at": D(2026, 3, 4)})
    [out] = contracts_svc.list_out(person)["contracts"]
    assert out["esutd"]["conclusion"]["status"] == esutd.REGISTERED
    assert out["can_delete"] is False


def test_extension_moves_the_effective_end_date(person):
    contract = _contract(person, kind="fixed_term", end_date=D(2027, 3, 1))
    with pytest.raises(pf_svc.PersonnelFileError, match="новую дату окончания"):
        contracts_svc.add_amendment(person, contract.pk,
                                    {"signed_at": D(2027, 2, 1), "kind": "extension"})
    contracts_svc.add_amendment(person, contract.pk, {
        "number": "1", "signed_at": D(2027, 2, 1), "kind": "extension",
        "new_end_date": D(2028, 3, 1)})
    [out] = contracts_svc.list_out(person)["contracts"]
    assert out["end_date"] == "2027-03-01" and out["effective_end_date"] == "2028-03-01"
    assert out["amendments"][0]["esutd"]["rule"] == "extension"

    indefinite = _contract(person, number="16", signed_at=D(2026, 5, 4), start_date=D(2026, 5, 4))
    with pytest.raises(pf_svc.PersonnelFileError, match="не продлевают"):
        contracts_svc.add_amendment(person, indefinite.pk, {
            "signed_at": D(2026, 6, 1), "kind": "extension", "new_end_date": D(2027, 1, 1)})


def test_registered_documents_are_not_deleted(person):
    contract = _contract(person)
    amendment = contracts_svc.add_amendment(person, contract.pk, {
        "signed_at": D(2026, 4, 1), "esutd_registered_at": D(2026, 4, 2)})
    with pytest.raises(pf_svc.PersonnelFileError) as refused:
        contracts_svc.delete_amendment(person, contract.pk, amendment.pk)
    assert refused.value.status == 409
    with pytest.raises(pf_svc.PersonnelFileError) as refused:
        contracts_svc.delete(person, contract.pk)
    assert refused.value.status == 409

    fresh = _contract(person, number="17")
    contracts_svc.delete(person, fresh.pk)
    assert not EmploymentContract.objects.filter(pk=fresh.pk).exists()


def test_dismissal_starts_the_termination_deadline(person):
    contract = _contract(person, esutd_registered_at=D(2026, 3, 3))
    person.status = EmployeeStatus.TERMINATED
    person.termination_date = D(2027, 3, 5)
    person.save()

    [out] = contracts_svc.list_out(person)["contracts"]
    assert out["termination_from_dismissal"] is True
    assert out["esutd"]["termination"]["deadline"] == "2027-03-11"

    # Отметка о внесении прекращения закрывает договор датой увольнения.
    contracts_svc.update(person, contract.pk,
                         {"esutd_termination_registered_at": timezone.localdate()})
    contract.refresh_from_db()
    assert contract.terminated_at == D(2027, 3, 5)


def test_termination_mark_needs_a_date(person):
    contract = _contract(person)
    with pytest.raises(pf_svc.PersonnelFileError, match="дату прекращения"):
        contracts_svc.update(person, contract.pk,
                             {"esutd_termination_registered_at": timezone.localdate()})


# ── реестр «Что внести в ЕСУТД» ─────────────────────────────────────────────

def test_pending_lists_unregistered_events_by_deadline(person):
    contract = _contract(person, signed_at=D(2026, 3, 2))
    contracts_svc.add_amendment(person, contract.pk, {"number": "1", "signed_at": D(2026, 4, 1)})
    done = _contract(person, number="18", esutd_registered_at=D(2026, 3, 3))
    rows = esutd.pending(Employee.objects.filter(pk=person.pk))
    keys = [r["key"] for r in rows]
    assert f"conclusion:{contract.pk}" in keys
    assert f"conclusion:{done.pk}" not in keys
    assert any(k.startswith("amendment:") for k in keys)
    assert [r["deadline"] for r in rows] == sorted(r["deadline"] for r in rows)
    assert rows[0]["document"].startswith("Трудовой договор № 15")


def test_registry_http_and_rights(company_row, person):
    _contract(person)
    lead = _headers(company_row, "hr-lead", "esutd-lead@htq.test")
    got = _send("get", f"{BASE}/esutd", lead)
    assert got.status_code == 200, got.content
    body = got.json()
    assert body["can_edit"] is True
    assert [r["employee_id"] for r in body["items"]] == [person.pk]

    junior = _headers(company_row, "hr-junior", "esutd-junior@htq.test")
    seen = _send("get", f"{BASE}/esutd", junior).json()
    assert seen["can_edit"] is False and len(seen["items"]) == 1

    role = Role.objects.create(code="esutd-test-employees-only", title="Только сотрудники")
    RolePermission.objects.create(role=role, node="hr.employees", can_view=True)
    user = make_user("esutd-viewer@htq.test")
    RoleAssignment.objects.create(company_slug=company_row, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=company_row)["access"]
    outsider = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    assert _send("get", f"{BASE}/esutd", outsider).status_code == 403


def test_contract_http_roundtrip(company_row, person):
    lead = _headers(company_row, "hr-lead", "contracts-lead@htq.test")
    url = f"{BASE}/employees/{person.pk}/contracts"
    created = _send("post", url, lead, {
        "number": "15", "signed_at": "2026-03-02", "start_date": "2026-03-02",
        "kind": "indefinite", "probation_months": 3, "employment_type": "main",
        "work_mode": "on_site"})
    assert created.status_code == 201, created.content
    [contract] = created.json()["contracts"]
    assert contract["kind_label"] == "На неопределённый срок"
    assert created.json()["esutd_pending"] == 1

    # Дата окончания раньше начала — 422 ещё в схеме (OrderedDates).
    bad = _send("post", url, lead, {"signed_at": "2026-03-02", "start_date": "2026-03-02",
                                    "kind": "fixed_term", "end_date": "2026-01-01"})
    assert bad.status_code == 422

    marked = _send("patch", f"{url}/{contract['id']}", lead,
                   {"esutd_registered_at": "2026-03-04"})
    assert marked.status_code == 200, marked.content
    assert marked.json()["esutd_pending"] == 0
    assert _send("delete", f"{url}/{contract['id']}", lead).status_code == 409

    amendment = _send("post", f"{url}/{contract['id']}/amendments", lead,
                      {"number": "1", "signed_at": "2026-06-01", "subject": "Перевод на 0,5 ставки"})
    assert amendment.status_code == 201, amendment.content
    [am] = amendment.json()["contracts"][0]["amendments"]
    gone = _send("delete", f"{url}/{contract['id']}/amendments/{am['id']}", lead)
    assert gone.status_code == 200 and gone.json()["contracts"][0]["amendments"] == []


def test_junior_reads_but_does_not_write_contracts(company_row, person):
    _contract(person)
    junior = _headers(company_row, "hr-junior", "contracts-junior@htq.test")
    url = f"{BASE}/employees/{person.pk}/contracts"
    assert _send("get", url, junior).status_code == 200
    refused = _send("post", url, junior, {"signed_at": "2026-03-02", "start_date": "2026-03-02"})
    assert refused.status_code == 403


# ── утренняя сводка ─────────────────────────────────────────────────────────

def test_digest_goes_to_those_who_keep_files(company_row, person):
    _contract(person)
    lead = make_user("esutd-digest-lead@htq.test")
    junior = make_user("esutd-digest-junior@htq.test")
    for user, code in ((lead, "hr-lead"), (junior, "hr-junior")):
        RoleAssignment.objects.create(company_slug=company_row, user_id=user.id,
                                      role=Role.objects.get(code=code),
                                      scope_kind=ScopeKind.COMPANY, scope_id=None)
    with use_company(company_row):
        items = hr_digest.esutd_items(lead.id)
        assert hr_digest.esutd_items(junior.id) == []
    [item] = items
    assert item["title"].startswith("Сейтов Айдар: заключение договора")
    assert item["url"] == f"/hr/employees/{person.pk}?tab=personnel-file&section=contract"


def test_digest_source_is_registered_by_the_app():
    from apps.notifications.services import digest

    fn, tenant, section, landing_url = digest._SOURCES[hr_digest.SOURCE_KEY]
    assert fn is hr_digest.esutd_items and tenant is True
    assert (section, landing_url) == ("Кадры: внести в ЕСУТД", "/hr/esutd")


# ── договор питает подбор документов ────────────────────────────────────────

def _cats(employee: Employee) -> dict[str, dict]:
    fresh = Employee.objects.get(pk=employee.pk)
    body = pf_svc.build(fresh, can_edit=True, sensitive_visible=True)
    return {c["code"]: c for c in body["categories"]}


def test_contract_terms_pick_part_time_and_remote(person):
    pf_svc.update(person, {"categories": ["part_time", "remote"]})
    _contract(person)  # основное место, на рабочем месте
    cats = _cats(person)
    assert (cats["part_time"]["selected"], cats["part_time"]["locked"]) == (False, True)
    assert (cats["remote"]["selected"], cats["remote"]["source"]) == (False, "contract")

    _contract(person, number="19", employment_type="external_part_time", work_mode="combined")
    cats = _cats(person)
    assert cats["part_time"]["selected"] is True
    assert cats["part_time"]["reason"] == "по трудовому договору"
    assert cats["remote"]["selected"] is True


def test_terminated_contracts_do_not_count(person):
    _contract(person, employment_type="external_part_time", terminated_at=D(2026, 4, 1))
    profile = profile_mod.profile_for(Employee.objects.get(pk=person.pk))
    assert profile.contract_known is False


# ── табельный номер ─────────────────────────────────────────────────────────

def test_personnel_number_is_unique_and_can_be_cleared(company_row, person):
    lead = _headers(company_row, "hr-lead", "pn-lead@htq.test")
    url = f"{BASE}/employees/{person.pk}/"
    saved = _send("patch", url, lead, {"personnel_number": " 00123 "})
    assert saved.status_code == 200, saved.content
    assert saved.json()["personnel_number"] == "00123"

    other = Employee.objects.create(
        first_name="Ербол", last_name="Нуров", email="nurov-pn@htq.test",
        department=person.department, position=person.position, hire_date=D(2026, 1, 1))
    taken = _send("patch", f"{BASE}/employees/{other.pk}/", lead, {"personnel_number": "00123"})
    assert taken.status_code == 409
    assert "00123" in taken.json()["detail"]

    cleared = _send("patch", url, lead, {"personnel_number": ""})
    assert cleared.status_code == 200 and cleared.json()["personnel_number"] is None
    # Дело отдаёт номер для обложки — через ручку, как экран (файлам дела
    # нужен контекст компании запроса).
    file = _send("get", f"{BASE}/employees/{person.pk}/personnel-file", lead)
    assert file.status_code == 200 and file.json()["personnel_number"] is None
