"""«Начисления» (docs/plans/2026-11-20-hr-docs-accounting-plan.md, этап B).

Каркас аппки и права: модуль ``payroll`` отдельный, и бухгалтер (``bpp-buh``)
получает его, НЕ получая кадрового уровня — кадровые ручки ему закрыты.
Путь позиции: кадровик передаёт утверждённую зарегистрированную премию или
командировку за месяц (``POST hr/v1/<тип>/<id>/payroll``), бухгалтер отмечает
«начислено», по командировке вносит авансовый отчёт; отзыв — пока не
начислено; переданный документ не правится и регистрацию с него не снять.
"""

from __future__ import annotations

import io

import pytest
from django.apps import apps as django_apps
from django.conf import settings as django_settings
from django.core.cache import cache
from django.utils import timezone
from openpyxl import load_workbook

from apps.access import registry
from apps.access.models import Role, RolePermission
from apps.access.self_service import SELF_SERVICE, TRANSLATED_APPS
from apps.core.models import KNOWN_SERVICES, ServiceStatus
from apps.core.services import CORE_MODULES
from apps.hr.models import Bonus
from apps.hr.tests.test_hr_doc_registration import _create, _register
from apps.hr.tests.test_hr_documents import (  # noqa: F401  (фикстура org)
    BASE as HR, _headers, _payloads, _send, org,
)
from apps.payroll.models import PayrollEvent, PayrollItem
from htqweb.middleware.service_gate import PREFIX_TO_SERVICE

API = "/api/payroll/v1"
MONTH = "2026-11"


# ── каркас и права ──────────────────────────────────────────────────────────

def test_app_is_installed_mounted_and_switchable_per_company():
    config = django_apps.get_app_config("payroll")
    assert config.name == "apps.payroll" and config.API_PREFIX == "api/payroll/v1/"
    assert "payroll" in KNOWN_SERVICES and "payroll" not in CORE_MODULES
    assert PREFIX_TO_SERVICE.get("/api/payroll/") == "payroll"
    assert "payroll" in django_settings.TENANT_APPS
    # Под гейтом с рождения: самообслуживания нет.
    assert "payroll" in TRANSLATED_APPS and SELF_SERVICE["payroll"] == {}
    assert "payroll.items" in registry.paths()


@pytest.mark.django_db
def test_every_system_role_has_an_explicit_row_on_the_node():
    rows = {row.role.code: row.flags for row in
            RolePermission.objects.filter(node="payroll.items").select_related("role")}
    for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
        assert role.code in rows, f"{role.code}: нет явной строки payroll.items"
    assert rows["bpp-buh"] == frozenset({"view", "edit"})
    assert rows["bpp-fd"] == rows["hr-lead"] == rows["hr-senior"] == frozenset({"view"})
    assert rows["hr-middle"] == rows["employee-basic"] == frozenset()
    admin = RolePermission.objects.get(role__code="platform-admin", node="payroll")
    assert admin.flags == frozenset({"view", "create", "edit", "delete"})


def test_accountant_gets_payroll_but_no_hr(company_row):
    """Ради этого «Начисления» — отдельная аппка: узел ``hr.*`` поднял бы
    бухгалтеру кадровый уровень и открыл список сотрудников и их карточки."""
    buh = _headers(company_row, "bpp-buh", "pay-buh@htq.test")
    assert _send("get", f"{API}/items", buh).status_code == 200
    assert _send("get", f"{HR}/employees", buh).status_code == 403
    assert _send("get", f"{HR}/bonuses", buh).status_code == 403
    middle = _headers(company_row, "hr-middle", "pay-middle@htq.test")
    assert _send("get", f"{API}/items", middle).status_code == 403


# ── путь позиции ────────────────────────────────────────────────────────────

def _bonus(company_row, org, lead, *, register: bool = True, **extra) -> dict:
    bonus = _create("bonuses", lead, {**_payloads(org)["bonuses"], **extra})
    if register:
        assert _register("bonuses", bonus["id"], lead).status_code == 200
    return bonus


def _hand_over(doc: str, doc_id: int, headers: dict, month: str = MONTH):
    return _send("post", f"{HR}/{doc}/{doc_id}/payroll", headers, {"month": month})


def test_hand_over_accrue_unaccrue_and_withdraw(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    buh = _headers(company_row, "bpp-buh", "pay-buh@htq.test")
    fd = _headers(company_row, "bpp-fd", "pay-fd@htq.test")
    bonus = _bonus(company_row, org, lead)

    handed = _hand_over("bonuses", bonus["id"], lead)
    assert handed.status_code == 200, handed.content
    body = handed.json()
    assert body["payroll"]["status"] == "handed" and body["payroll"]["month"] == "2026-11-01"
    assert _hand_over("bonuses", bonus["id"], lead).status_code == 409  # уже передан

    listed = _send("get", f"{API}/items", buh).json()
    [item] = listed["items"]
    assert item["employee_name"] == "Сейтов Айдар" and item["amount"] == "150000.00"
    assert item["reg_number"].startswith("№ 1-п от ") and item["source_url"].endswith(
        f"/hr/bonuses/{bonus['id']}")
    assert listed["totals"]["accruals"] == "150000.00" and listed["can_edit"] is True
    assert listed["months"][0]["handed"] == 1

    # ФД смотрит, но не отмечает.
    assert _send("get", f"{API}/items", fd).status_code == 200
    assert _send("post", f"{API}/items/accrue", fd, {"ids": [item["id"]]}).status_code == 403

    accrued = _send("post", f"{API}/items/accrue", buh, {"ids": [item["id"]]})
    assert accrued.status_code == 200, accrued.content
    assert accrued.json()["items"][0]["status"] == "accrued"
    assert _send("post", f"{API}/items/accrue", buh, {"ids": [item["id"]]}).status_code == 409
    # Начисленное кадры не отзывают.
    assert _send("delete", f"{HR}/bonuses/{bonus['id']}/payroll", lead).status_code == 409

    assert _send("post", f"{API}/items/{item['id']}/unaccrue", buh,
                 {"comment": "x"}).status_code == 422
    undone = _send("post", f"{API}/items/{item['id']}/unaccrue", buh,
                   {"comment": "Ошибка месяца"})
    assert undone.status_code == 200 and undone.json()["status"] == "handed"
    assert [e["kind"] for e in undone.json()["events"]] == ["handed_over", "accrued", "unaccrued"]

    withdrawn = _send("delete", f"{HR}/bonuses/{bonus['id']}/payroll", lead)
    assert withdrawn.status_code == 200 and withdrawn.json()["payroll"] is None
    assert _send("get", f"{API}/items?status=all", buh).json()["items"] == []
    # Отзыв мягкий: журнал старой позиции остаётся, повторная передача — новая позиция.
    assert _hand_over("bonuses", bonus["id"], lead, "2026-12").status_code == 200
    assert PayrollItem.objects.filter(source_id=bonus["id"]).count() == 2
    assert PayrollEvent.objects.filter(kind="withdrawn").count() == 1


def test_only_approved_and_by_default_registered_documents_go_to_payroll(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    draft = _create("bonuses", lead, _payloads(org)["bonuses"], approve=False)
    assert _hand_over("bonuses", draft["id"], lead).status_code == 409

    unregistered = _bonus(company_row, org, lead, register=False)
    refused = _hand_over("bonuses", unregistered["id"], lead)
    assert refused.status_code == 409 and "зарегистрируйте" in refused.json()["detail"]

    put = _send("put", f"{HR}/hr-documents/settings", lead,
                {"payroll_requires_registration": False})
    assert put.status_code == 200 and put.json()["payroll_requires_registration"] is False
    assert _hand_over("bonuses", unregistered["id"], lead).status_code == 200
    assert PayrollItem.objects.get(source_id=unregistered["id"]).reg_number == ""

    # Поощрение (без денег) в бухгалтерию не передаётся.
    award = _create("awards", lead, _payloads(org)["awards"])
    assert _hand_over("awards", award["id"], lead).status_code == 404


def test_document_in_payroll_keeps_its_registration(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    bonus = _bonus(company_row, org, lead)
    assert _hand_over("bonuses", bonus["id"], lead).status_code == 200
    annul = _send("post", f"{HR}/bonuses/{bonus['id']}/register/annul", lead,
                  {"reason": "Ошибка в сумме"})
    assert annul.status_code == 409 and "бухгалтерию" in annul.json()["detail"]
    assert _send("delete", f"{HR}/bonuses/{bonus['id']}/payroll", lead).status_code == 200
    assert _send("post", f"{HR}/bonuses/{bonus['id']}/register/annul", lead,
                 {"reason": "Ошибка в сумме"}).status_code == 200


def test_accrual_needs_the_source_still_approved(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    buh = _headers(company_row, "bpp-buh", "pay-buh@htq.test")
    bonus = _bonus(company_row, org, lead)
    _hand_over("bonuses", bonus["id"], lead)
    item = PayrollItem.objects.get(source_id=bonus["id"])
    Bonus.objects.filter(pk=bonus["id"]).update(approval_state="rework")
    refused = _send("post", f"{API}/items/accrue", buh, {"ids": [item.pk]})
    assert refused.status_code == 409 and "не утверждён" in refused.json()["detail"]
    assert PayrollItem.objects.get(pk=item.pk).accrued_at is None


def test_trip_advance_report_and_hr_registry_filter(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    buh = _headers(company_row, "bpp-buh", "pay-buh@htq.test")
    trip = _create("business-trips", lead, _payloads(org)["business-trips"])
    _register("business-trips", trip["id"], lead)
    other = _create("business-trips", lead, _payloads(org)["business-trips"])
    assert _hand_over("business-trips", trip["id"], lead).status_code == 200
    item = PayrollItem.objects.get(source_doc="business-trips", source_id=trip["id"])
    assert item.purpose == "trip_advance" and str(item.amount) == "90000.00"

    today = timezone.localdate().isoformat()
    report = {"actual_amount": "85000.50", "report_date": today}
    assert _send("post", f"{API}/items/{item.pk}/settle", buh, report).status_code == 409  # аванс не выдан
    _send("post", f"{API}/items/accrue", buh, {"ids": [item.pk]})
    settled = _send("post", f"{API}/items/{item.pk}/settle", buh, report)
    assert settled.status_code == 200, settled.content
    assert (settled.json()["actual_amount"], settled.json()["report_date"]) == ("85000.50", today)

    accrued = _send("get", f"{HR}/business-trips?payroll=accrued", lead).json()
    assert [row["id"] for row in accrued["items"]] == [trip["id"]]
    assert accrued["items"][0]["payroll"]["status"] == "accrued"
    assert accrued["payroll_available"] is True
    none = _send("get", f"{HR}/business-trips?payroll=none", lead).json()
    assert [row["id"] for row in none["items"]] == [other["id"]]

    bonus = _bonus(company_row, org, lead)
    _hand_over("bonuses", bonus["id"], lead)
    bonus_item = PayrollItem.objects.get(source_doc="bonuses", source_id=bonus["id"])
    _send("post", f"{API}/items/accrue", buh, {"ids": [bonus_item.pk]})
    assert _send("post", f"{API}/items/{bonus_item.pk}/settle", buh, report).status_code == 409


def test_department_scope_sees_only_its_subtree(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    for employee in (org["clerk"], org["other"]):
        bonus = _bonus(company_row, org, lead, employee_id=employee.pk)
        assert _hand_over("bonuses", bonus["id"], lead).status_code == 200
    senior = _headers(company_row, "hr-senior", "pay-senior@htq.test", department=org["store"])
    names = [row["employee_name"] for row in _send("get", f"{API}/items", senior).json()["items"]]
    assert names == ["Сейтов Айдар"]


def test_disabled_payroll_keeps_the_hr_registry(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    bonus = _bonus(company_row, org, lead)
    ServiceStatus.objects.update_or_create(app_label="payroll", defaults={"enabled": False})
    cache.delete("svc-status:payroll")
    try:
        listed = _send("get", f"{HR}/bonuses", lead)
        assert listed.status_code == 200
        assert listed.json()["payroll_available"] is False
        assert listed.json()["items"][0]["payroll"] is None
        assert _hand_over("bonuses", bonus["id"], lead).status_code == 503
    finally:
        ServiceStatus.objects.filter(app_label="payroll").delete()
        cache.delete("svc-status:payroll")


def test_export_has_rows_and_totals(company_row, org):
    lead = _headers(company_row, "hr-lead", "pay-lead@htq.test")
    buh = _headers(company_row, "bpp-buh", "pay-buh@htq.test")
    bonus = _bonus(company_row, org, lead, amount="100.50")
    _hand_over("bonuses", bonus["id"], lead)
    got = _send("get", f"{API}/items.xlsx?month={MONTH}", buh)
    assert got.status_code == 200, got.content
    rows = list(load_workbook(io.BytesIO(got.content)).active.iter_rows(values_only=True))
    header = next(row for row in rows if row and row[0] == "№ п/п")
    total = next(row for row in rows if row and str(row[0]).startswith("Итого"))
    assert total[0] == "Итого: 1" and float(total[header.index("Сумма, ₸")]) == 100.5
    # Сотрудник — своей колонкой, в заголовке документа ФИО не повторяется.
    line = rows[rows.index(header) + 1]
    assert line[header.index("Сотрудник")] == "Сейтов Айдар"
    assert line[header.index("Документ")] == "Премия (по KPI)"
    assert _send("get", f"{API}/items?month=2026-13", buh).status_code == 422
