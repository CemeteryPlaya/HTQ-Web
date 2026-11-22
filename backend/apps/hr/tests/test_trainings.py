"""Обучение с деньгами — раздел 5 Т-2 (учёт по запросу ФД, этап C).

Сведения и договор обучения — ключ анкеты Т-2 (``hr.employees.family``),
деньги — «Зарплата и премия» (``hr.employees.salary``). Возмещение — ст. 118
п. 4 ТК РК: доля компании пропорционально недоработанному сроку отработки;
удержание при увольнении (ст. 115 п. 2 пп. 2) и возмещение работнику кадровик
передаёт в «Начисления» сам. Перенос строк анкеты — миграция ``hr/0047``.
"""

from __future__ import annotations

import datetime as dt
import importlib
import io
from decimal import Decimal

import pytest
from django.apps import apps as django_apps
from openpyxl import load_workbook

from apps.core.services import ServiceDisabled
from apps.hr import interface as hr_interface
from apps.hr.models import EmployeeGroups, PersonnelOrder, Training
from apps.hr.services import training_service as svc
from apps.hr.tests.test_hr_documents import (  # noqa: F401  (фикстура org)
    BASE, _headers, _send, org,
)
from apps.payroll.models import PayrollItem

pytestmark = pytest.mark.django_db

D = dt.date


def _url(org, tail: str = "") -> str:
    return f"{BASE}/employees/{org['clerk'].pk}/trainings{tail}"


def _agreement(**over) -> dict:
    return {"course": "Сварщик НАКС", "organization": "УЦ «Профи»",
            "date_from": "2026-01-10", "date_to": "2026-01-20", "document": "Св-во № 15",
            "cost": "120000", "payer": "company", "payment": "invoice",
            "agreement_number": "17", "agreement_date": "2026-01-05",
            "workoff_from": "2026-01-01", "workoff_to": "2026-12-31", **over}


# ── права ───────────────────────────────────────────────────────────────────

def test_info_for_the_t2_editor_money_for_the_salary_holder(company_row, org):
    middle = _headers(company_row, "hr-middle", "tr-middle@htq.test")
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")

    created = _send("post", _url(org), middle, {"course": "Охрана труда", "organization": "УЦ"})
    assert created.status_code == 201, created.content
    body = created.json()
    assert body["money_hidden"] is True and "cost" not in body
    # Деньги без права «Зарплата и премия» не пишутся.
    assert _send("post", _url(org), middle, {"course": "x", "cost": "1000"}).status_code == 403

    listed = _send("get", _url(org), lead).json()
    assert listed["sees_money"] is True and listed["items"][0]["cost"] is None
    patched = _send("patch", _url(org, f"/{body['id']}"), lead,
                    {"cost": "200000", "payer": "shared", "company_share": "50"})
    assert patched.status_code == 200, patched.content
    assert patched.json()["company_cost"] == "100000.00"
    # Доля компании следует за плательщиком.
    assert _send("patch", _url(org, f"/{body['id']}"), lead,
                 {"payer": "company"}).json()["company_share"] == "100.00"
    assert _send("patch", _url(org, f"/{body['id']}"), lead,
                 {"payer": "shared", "company_share": "100"}).status_code == 422

    junior = _headers(company_row, "hr-junior", "tr-junior@htq.test")
    assert _send("get", _url(org), junior).status_code == 403
    assert _send("delete", _url(org, f"/{body['id']}"), middle).status_code == 204


def test_dates_and_workoff_are_ordered(company_row, org):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    assert _send("post", _url(org), lead, _agreement(
        workoff_from="2026-12-31", workoff_to="2026-01-01")).status_code == 422
    created = _send("post", _url(org), lead, _agreement()).json()
    assert _send("patch", _url(org, f"/{created['id']}"), lead,
                 {"workoff_to": "2025-12-01"}).status_code == 422


# ── возмещение ──────────────────────────────────────────────────────────────

def _training(**over) -> Training:
    fields = {"cost": Decimal("120000"), "company_share": Decimal("100"),
              "workoff_from": D(2026, 1, 1), "workoff_to": D(2026, 12, 31),
              "refund_rule": "pro_rata", **over}
    return Training(**fields)


@pytest.mark.parametrize(("on", "expected"), [
    (D(2025, 12, 31), Decimal("120000.00")),   # до начала отработки — вся доля компании
    (D(2026, 3, 31), Decimal("90410.96")),     # отработано 90 из 365 дней
    (D(2026, 12, 31), Decimal("0.00")),        # последний день отработки — отработан
    (D(2027, 2, 1), Decimal("0.00")),
])
def test_refund_is_pro_rata_to_the_unworked_term(on, expected):
    assert svc.refund_due(_training(), on) == expected


def test_refund_counts_only_the_company_share_and_needs_an_agreement():
    assert svc.refund_due(_training(company_share=Decimal("50")), D(2026, 3, 31)) == Decimal("45205.48")
    assert svc.refund_due(_training(refund_rule="none"), D(2026, 3, 31)) is None
    assert svc.refund_due(_training(workoff_to=None), D(2026, 3, 31)) is None
    assert svc.refund_due(_training(cost=None), D(2026, 3, 31)) is None
    assert svc.refund_due(_training(company_share=Decimal("0")), D(2026, 3, 31)) is None


# ── «Начисления» ────────────────────────────────────────────────────────────

def test_refund_goes_to_payroll_as_a_deduction_on_dismissal(company_row, org):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    created = _send("post", _url(org), lead, _agreement()).json()
    payroll_url = _url(org, f"/{created['id']}/payroll")

    refused = _send("post", payroll_url, lead, {"purpose": "refund", "month": "2026-04"})
    assert refused.status_code == 409 and "увольнения" in refused.json()["detail"]

    clerk = org["clerk"]
    clerk.termination_date = D(2026, 3, 31)
    clerk.save(update_fields=["termination_date"])
    shown = _send("get", _url(org), lead).json()["items"][0]["refund"]
    assert shown == {"on": "2026-03-31", "amount": "90410.96", "dismissed": True}

    handed = _send("post", payroll_url, lead, {"purpose": "refund", "month": "2026-04"})
    assert handed.status_code == 200, handed.content
    assert handed.json()["payroll"]["refund"]["status"] == "handed"
    item = PayrollItem.objects.get(source_doc="trainings", source_id=created["id"])
    assert (item.purpose, item.direction, item.amount) == (
        "training_refund", "deduction", Decimal("90410.96"))
    assert item.reg_number == "Договор обучения № 17 от 05.01.2026"
    assert hr_interface.payroll_source_state("trainings", created["id"]) == "approved"

    # Пока позиция действует, стоимость и отработку не изменить, запись не удалить.
    assert _send("patch", _url(org, f"/{created['id']}"), lead,
                 {"cost": "1"}).status_code == 409
    assert _send("delete", _url(org, f"/{created['id']}"), lead).status_code == 409
    assert _send("patch", _url(org, f"/{created['id']}"), lead,
                 {"document": "Св-во № 15/1"}).status_code == 200

    withdrawn = _send("delete", f"{payroll_url}?purpose=refund", lead)
    assert withdrawn.status_code == 200 and withdrawn.json()["payroll"]["refund"] is None
    assert _send("delete", _url(org, f"/{created['id']}"), lead).status_code == 204
    assert hr_interface.payroll_source_state("trainings", created["id"]) is None


def test_reimbursement_to_the_employee_is_an_accrual(company_row, org):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "tr-middle@htq.test")
    created = _send("post", _url(org), lead, _agreement(
        payment="reimbursement", payer="shared", company_share="50")).json()
    payroll_url = _url(org, f"/{created['id']}/payroll")
    assert _send("post", payroll_url, middle,
                 {"purpose": "reimbursement", "month": "2026-02"}).status_code == 403
    assert _send("post", payroll_url, lead,
                 {"purpose": "reimbursement", "month": "2026-02"}).status_code == 200
    item = PayrollItem.objects.get(source_doc="trainings", source_id=created["id"])
    assert (item.purpose, item.direction, item.amount) == (
        "training_reimbursement", "accrual", Decimal("60000.00"))

    other = _send("post", _url(org), lead, _agreement(payment="invoice")).json()
    assert _send("post", _url(org, f"/{other['id']}/payroll"), lead,
                 {"purpose": "reimbursement", "month": "2026-02"}).status_code == 409


# ── счёт в «Закупках и оплатах» ─────────────────────────────────────────────

def test_invoice_number_and_status_from_bpp(company_row, org, monkeypatch):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    assert _send("post", _url(org), lead, _agreement(
        bpp_invoice_number="12345")).status_code == 422

    monkeypatch.setattr(svc, "_lookup_invoice", lambda number: None)
    created = _send("post", _url(org), lead, _agreement(bpp_invoice_number="сч-2026-000015"))
    assert created.status_code == 201, created.content
    invoice = created.json()["invoice"]
    assert invoice["number"] == "СЧ-2026-000015" and invoice["status"] == ""
    refresh = _url(org, f"/{created.json()['id']}/refresh-invoice")
    assert _send("post", refresh, lead).status_code == 404

    monkeypatch.setattr(svc, "_lookup_invoice", lambda number: {
        "status": "paid", "amount": Decimal("120000"), "paid_bank_amount": Decimal("120000")})
    paid = _send("post", refresh, lead).json()["invoice"]
    assert (paid["status"], paid["status_label"], paid["paid"]) == ("paid", "Оплачено", "120000.00")

    def disabled(number):
        raise ServiceDisabled("bpp", "Выключено")

    monkeypatch.setattr(svc, "_lookup_invoice", disabled)
    assert _send("post", refresh, lead).status_code == 503


# ── перенос из анкеты, Т-2, приказ об увольнении ────────────────────────────

def test_migration_moves_json_trainings_once(company_row, org):
    migration = importlib.import_module("apps.hr.migrations.0047_training_from_groups")
    clerk = org["clerk"]
    EmployeeGroups.objects.create(employee_id=clerk.pk, data={"trainings": [
        {"course": "Охрана труда", "organization": "УЦ", "date_from": "2025-02-01",
         "date_to": "2025-02-05", "document": "Уд. № 3"},
        {"course": "Промбезопасность", "date_from": "весна 2024"},
        {"course": "Электробезопасность", "date_from": "2025-05-10", "date_to": "2025-05-01"},
        "мусор",
    ]})
    EmployeeGroups.objects.create(employee_id=999_999, data={"trainings": [{"course": "сирота"}]})

    migration.forward(django_apps, None)
    migration.forward(django_apps, None)  # повтор ничего не дублирует

    moved = {t.course: t for t in Training.objects.filter(employee=clerk)}
    assert set(moved) == {"Охрана труда", "Промбезопасность", "Электробезопасность"}
    assert moved["Охрана труда"].date_to == D(2025, 2, 5)
    assert moved["Промбезопасность"].date_from is None
    assert "весна 2024" in moved["Промбезопасность"].note
    assert moved["Электробезопасность"].date_to is None
    assert not Training.objects.filter(course="сирота").exists()
    # JSON-ключ остаётся — откат кода прочитает его как раньше.
    assert EmployeeGroups.objects.get(employee_id=clerk.pk).data["trainings"]


def test_t2_prints_trainings_from_the_model(company_row, org):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    _send("post", _url(org), lead, _agreement())
    t2 = _send("get", f"{BASE}/employees/{org['clerk'].pk}/personnel-file/t2.xlsx", lead)
    assert t2.status_code == 200, t2.content
    rows = [[str(c) for c in row if c] for row in
            load_workbook(io.BytesIO(t2.content)).active.iter_rows(values_only=True)]
    assert ["Сварщик НАКС", "УЦ «Профи»", "10.01.2026", "20.01.2026", "Св-во № 15"] in rows


def test_dismissal_order_shows_the_training_refund(company_row, org):
    lead = _headers(company_row, "hr-lead", "tr-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "tr-middle@htq.test")
    _send("post", _url(org), lead, _agreement())
    order = PersonnelOrder.objects.create(
        kind="dismiss", employee=org["clerk"], position=org["pos"], department=org["store"],
        effective_date=D(2026, 3, 31), basis="Заявление")
    assert _send("get", f"{BASE}/orders/{order.pk}", lead).json()["trainings_refund"] == "90410.96"
    assert _send("get", f"{BASE}/orders/{order.pk}", middle).json()["trainings_refund"] is None
