"""Учёт кадровых документов (запрос финансового директора, 20.11).

Регистрационный номер «12-к» в журнале типа (``services/registration_service.py``):
кнопкой у утверждённого документа, номер вручную и задним числом — только
руководителю кадровой службы, аннулирование, замок правки, кадровая история,
журнал с пропусками, настройки индексов. Реестр: отбор на сервере, счётчики
вкладок и итоги по всему отбору, выгрузка xlsx.
"""

from __future__ import annotations

import datetime as dt
import io
from decimal import Decimal
from types import SimpleNamespace

import pytest
from django.utils import timezone
from openpyxl import load_workbook

from apps.hr.approval_hooks import _personnel_order_on_approved
from apps.hr.models import (
    Award, Bonus, BusinessTrip, DocRegistration, LeaveRequest, PersonnelHistory, PersonnelOrder,
    VacationSchedule,
)
from apps.hr.services import hr_documents_service as svc
from apps.hr.tests.test_hr_documents import (  # noqa: F401  (фикстура org)
    BASE, _headers, _payloads, _send, org,
)
from htqweb import xlsx_forms

pytestmark = pytest.mark.django_db

TODAY = timezone.localdate


def _today_label(number: str) -> str:
    return f"№ {number} от {TODAY():%d.%m.%Y}"


def _create(doc: str, headers: dict, body: dict, *, approve: bool = True) -> dict:
    created = _send("post", f"{BASE}/{doc}", headers, body)
    assert created.status_code == 201, created.content
    row = created.json()
    if approve and row["subject_type"]:
        svc.SPECS[doc].model.objects.filter(pk=row["id"]).update(approval_state="approved")
    return row


def _register(doc: str, doc_id: int, headers: dict, body: dict | None = None):
    return _send("post", f"{BASE}/{doc}/{doc_id}/register", headers, body or {})


# ── номера ─────────────────────────────────────────────────────────────────

def test_journal_mapping_is_frozen():
    assert {key: spec.journal for key, spec in svc.SPECS.items()} == {
        "orders": "personnel", "bonuses": "incentive", "awards": "incentive",
        "reprimands": "discipline", "leave-requests": "leave", "business-trips": "trip",
        "vacation-schedules": "leave",
    }


def test_numbers_follow_the_journal_and_the_year(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    payloads = _payloads(org)
    bonus_a = _create("bonuses", lead, payloads["bonuses"])
    award = _create("awards", lead, payloads["awards"])
    bonus_b = _create("bonuses", lead, payloads["bonuses"])
    leave = _create("leave-requests", lead, payloads["leave-requests"])
    schedule = _create("vacation-schedules", lead, payloads["vacation-schedules"])
    order = _create("orders", lead, payloads["orders"])

    # Премии и поощрения — один журнал «п», отпуска и график — «о».
    numbers = [_register(doc, row["id"], lead).json()["registration"]["number"]
               for doc, row in (("bonuses", bonus_a), ("awards", award), ("bonuses", bonus_b),
                                ("leave-requests", leave), ("vacation-schedules", schedule),
                                ("orders", order))]
    assert numbers == ["1-п", "2-п", "3-п", "1-о", "2-о", "1-к"]
    reg = DocRegistration.objects.get(doc="orders", object_id=order["id"])
    assert reg.year == TODAY().year and reg.reg_date == TODAY() and not reg.manual

    # Номер — у документа в ответе и в реестре.
    listed = _send("get", f"{BASE}/bonuses", lead).json()
    assert {row["registration"]["number"] for row in listed["items"]} == {"1-п", "3-п"}
    assert listed["items"][0]["registration"]["label"].startswith("№ ")


def test_only_approved_documents_are_registered(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    draft = _create("bonuses", lead, _payloads(org)["bonuses"], approve=False)
    assert _register("bonuses", draft["id"], lead).status_code == 409
    Bonus.objects.filter(pk=draft["id"]).update(approval_state="pending")
    assert _register("bonuses", draft["id"], lead).status_code == 409
    # Поощрение не согласуется — регистрируется сразу.
    award = _create("awards", lead, _payloads(org)["awards"])
    assert _register("awards", award["id"], lead).status_code == 200

    again = _register("awards", award["id"], lead)
    assert again.status_code == 409 and "1-п" in again.json()["detail"]


def test_manual_number_and_backdating_are_for_the_lead(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "reg-middle@htq.test")
    first = _create("awards", lead, _payloads(org)["awards"])
    second = _create("awards", lead, _payloads(org)["awards"])
    third = _create("awards", lead, _payloads(org)["awards"])

    assert _register("awards", first["id"], middle, {"seq": 10}).status_code == 403
    yesterday = (TODAY() - dt.timedelta(days=1)).isoformat()
    assert _register("awards", first["id"], middle, {"reg_date": yesterday}).status_code == 403
    tomorrow = (TODAY() + dt.timedelta(days=1)).isoformat()
    assert _register("awards", first["id"], lead, {"reg_date": tomorrow}).status_code == 422

    manual = _register("awards", first["id"], lead, {"seq": 10})
    assert manual.status_code == 200 and manual.json()["registration"]["number"] == "10-п"
    # Следующий автоматический — после ручного.
    auto = _register("awards", second["id"], middle)
    assert auto.status_code == 200 and auto.json()["registration"]["number"] == "11-п"
    assert _register("awards", third["id"], lead, {"seq": 10}).status_code == 409


def test_registered_document_is_locked_until_annulled(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "reg-middle@htq.test")
    award = _create("awards", lead, _payloads(org)["awards"])
    registered = _register("awards", award["id"], lead).json()
    assert registered["editable"] is False

    url = f"{BASE}/awards/{award['id']}"
    assert _send("patch", url, lead, {"basis": "Исправлено"}).status_code == 409
    assert _send("delete", url, lead).status_code == 409
    assert _send("post", f"{url}/register/annul", middle, {"reason": "Ошибка"}).status_code == 403
    assert _send("post", f"{url}/register/annul", lead, {"reason": "x"}).status_code == 422

    annulled = _send("post", f"{url}/register/annul", lead, {"reason": "Ошибка в дате"})
    assert annulled.status_code == 200 and annulled.json()["registration"] is None
    assert _send("patch", url, lead, {"basis": "Исправлено"}).status_code == 200
    # Аннулированный номер не выдаётся повторно.
    again = _register("awards", award["id"], lead).json()
    assert again["registration"]["number"] == "2-п"

    journal = _send("get", f"{BASE}/registration-journal?journal=incentive", lead).json()
    assert [(row["number"], bool(row["annulled_at"])) for row in journal["rows"]] == [
        ("1-п", True), ("2-п", False)]
    assert journal["rows"][0]["annul_reason"] == "Ошибка в дате"


def test_registered_schedule_lines_are_locked(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    schedule = _create("vacation-schedules", lead, _payloads(org)["vacation-schedules"],
                       approve=False)
    # Строку добавляем, пока график — черновик.
    line = _send("post", f"{BASE}/vacation-schedules/{schedule['id']}/lines", lead,
                 {"employee_id": org["clerk"].pk, "date_from": "2027-07-01",
                  "date_to": "2027-07-14"})
    assert line.status_code == 201, line.content
    VacationSchedule.objects.filter(pk=schedule["id"]).update(approval_state="approved")
    assert _register("vacation-schedules", schedule["id"], lead).status_code == 200
    # Движок вернул график на доработку — номер всё равно держит строки.
    VacationSchedule.objects.filter(pk=schedule["id"]).update(approval_state="rework")
    blocked = _send("post", f"{BASE}/vacation-schedules/{schedule['id']}/lines", lead,
                    {"employee_id": org["clerk"].pk, "date_from": "2027-08-01",
                     "date_to": "2027-08-03"})
    assert blocked.status_code == 409


def test_order_number_goes_into_the_personnel_history(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    order = _create("orders", lead, _payloads(org)["orders"])
    _personnel_order_on_approved(order["id"])
    history = PersonnelHistory.objects.get(source_order_id=order["id"])
    assert history.order_number == "Заявление"

    assert _register("orders", order["id"], lead).status_code == 200
    history.refresh_from_db()
    assert history.order_number == _today_label("1-к")
    # Повторное утверждение (после возврата движком) номер не затирает.
    _personnel_order_on_approved(order["id"])
    history.refresh_from_db()
    assert history.order_number == _today_label("1-к")

    _send("post", f"{BASE}/orders/{order['id']}/register/annul", lead, {"reason": "Ошибка"})
    history.refresh_from_db()
    assert history.order_number == "Заявление"


# ── журнал и настройки ─────────────────────────────────────────────────────

def test_journal_shows_gaps_and_needs_the_whole_company(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    awards = [_create("awards", lead, _payloads(org)["awards"]) for _ in range(2)]
    _register("awards", awards[0]["id"], lead)
    _register("awards", awards[1]["id"], lead, {"seq": 4})

    journal = _send("get", f"{BASE}/registration-journal?journal=incentive", lead)
    assert journal.status_code == 200, journal.content
    body = journal.json()
    assert body["index"] == "п" and body["last"] == 4 and body["gaps"] == [2, 3]
    assert body["rows"][1]["url"] == f"/hr/awards/{awards[1]['id']}"

    xlsx = _send("get", f"{BASE}/registration-journal.xlsx?journal=incentive", lead)
    assert xlsx.status_code == 200
    rows = list(load_workbook(io.BytesIO(xlsx.content)).active.iter_rows(values_only=True))
    text = [str(c) for row in rows for c in row if c]
    assert "ЖУРНАЛ РЕГИСТРАЦИИ" in text and "Пропущены номера: 2, 3." in text
    # ФИО — в заголовке записи (снимок), отдельной колонки сотрудника нет.
    assert ("№", "Номер", "Дата регистрации", "Документ", "Таб. №", "Отметка") in rows

    store = _headers(company_row, "hr-middle", "reg-dept@htq.test", department=org["store"])
    assert _send("get", f"{BASE}/registration-journal?journal=incentive",
                 store).status_code == 403
    assert _send("get", f"{BASE}/registration-journal?journal=nope", lead).status_code == 422


def test_settings_change_the_index_for_new_numbers_only(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "reg-middle@htq.test")
    first = _create("awards", lead, _payloads(org)["awards"])
    second = _create("awards", lead, _payloads(org)["awards"])
    _register("awards", first["id"], lead)

    url = f"{BASE}/hr-documents/settings"
    assert _send("put", url, middle, {"journals": {"incentive": {"index": "пр"}}}).status_code == 403
    clash = _send("put", url, lead, {"journals": {"incentive": {"index": "к"}}})
    assert clash.status_code == 409
    saved = _send("put", url, lead, {"journals": {"incentive": {
        "index": "пр", "start": {"year": TODAY().year, "number": 20}}}})
    assert saved.status_code == 200, saved.content
    incentive = next(j for j in saved.json()["journals"] if j["code"] == "incentive")
    assert incentive["index"] == "пр"

    assert _register("awards", second["id"], lead).json()["registration"]["number"] == "21-пр"
    old = DocRegistration.objects.get(doc="awards", object_id=first["id"])
    assert old.number == "1-п"
    # Номера до бумажного «20» — не пропуски.
    journal = _send("get", f"{BASE}/registration-journal?journal=incentive", lead).json()
    assert journal["base"] == 20 and journal["gaps"] == []


# ── реестр: отбор и итоги ──────────────────────────────────────────────────

def test_filters_counts_and_totals_cover_the_whole_selection(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    body = _payloads(org)["bonuses"]
    rows = [_create("bonuses", lead, {**body, "amount": amount}, approve=False)
            for amount in ("100.00", "200.00", "300.00")]
    Bonus.objects.filter(pk__in=[rows[0]["id"], rows[1]["id"]]).update(approval_state="approved")
    _register("bonuses", rows[0]["id"], lead)

    approved = _send("get", f"{BASE}/bonuses?state=approved", lead).json()
    assert approved["total"] == 2 and approved["totals"] == {"count": 2, "amount": "300.00"}
    assert approved["counts"] == {"all": 3, "draft": 1, "pending": 0, "approved": 2,
                                  "rejected": 0}
    assert approved["can_register"] and approved["can_register_manual"]

    registered = _send("get", f"{BASE}/bonuses?registered=yes", lead).json()
    assert [r["id"] for r in registered["items"]] == [rows[0]["id"]]
    assert _send("get", f"{BASE}/bonuses?q=1-п", lead).json()["total"] == 1
    assert _send("get", f"{BASE}/bonuses?q=Сейтов", lead).json()["total"] == 3
    tomorrow = (TODAY() + dt.timedelta(days=1)).isoformat()
    assert _send("get", f"{BASE}/bonuses?date_from={tomorrow}", lead).json()["total"] == 0
    assert _send("get", f"{BASE}/bonuses?date_from={tomorrow}&date_to=2020-01-01",
                 lead).status_code == 422
    other_dept = _send("get", f"{BASE}/bonuses?department_id={org['office'].pk}", lead).json()
    assert other_dept["total"] == 0


def test_totals_are_not_cut_by_the_page_limit(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    Bonus.objects.bulk_create(Bonus(employee=org["clerk"], amount=Decimal("1.00"), kind="kpi")
                              for _ in range(svc.PAGE_LIMIT + 1))
    page = _send("get", f"{BASE}/bonuses", lead).json()
    assert len(page["items"]) == svc.PAGE_LIMIT and page["truncated"] is True
    assert page["total"] == svc.PAGE_LIMIT + 1
    assert page["totals"]["amount"] == f"{svc.PAGE_LIMIT + 1}.00"


def test_salary_totals_need_the_salary_right_and_days_are_inclusive(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "reg-middle@htq.test")
    order = _create("orders", lead, {**_payloads(org)["orders"], "salary": "450000"})
    assert order["salary"] == "450000.00"
    assert _send("get", f"{BASE}/orders", lead).json()["totals"]["salary"] == "450000.00"
    assert _send("get", f"{BASE}/orders", middle).json()["totals"]["salary"] is None

    _create("business-trips", lead, _payloads(org)["business-trips"])  # 3 дня, 90 000
    _create("business-trips", lead, {**_payloads(org)["business-trips"],
                                      "date_from": "2026-12-10", "date_to": "2026-12-10",
                                      "estimated_cost": "10000"})
    trips = _send("get", f"{BASE}/business-trips", lead).json()["totals"]
    assert trips == {"count": 2, "estimated_cost": "100000.00", "days": 4}
    leaves = _send("get", f"{BASE}/leave-requests", lead).json()["totals"]
    assert leaves == {"count": 0, "days": 0}


# ── выгрузка ───────────────────────────────────────────────────────────────

def _cells(response) -> list[list]:
    sheet = load_workbook(io.BytesIO(response.content)).active
    return [list(row) for row in sheet.iter_rows(values_only=True)]


def test_export_has_rows_totals_and_keeps_text_as_text(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    body = _payloads(org)["bonuses"]
    _create("bonuses", lead, {**body, "amount": "100.50", "basis": "=HYPERLINK(\"x\")"})
    _create("bonuses", lead, {**body, "amount": "199.50"})

    got = _send("get", f"{BASE}/bonuses/export.xlsx?state=approved", lead)
    assert got.status_code == 200, got.content
    assert got["Content-Type"].startswith("application/vnd.openxmlformats")
    cells = _cells(got)
    header = next(row for row in cells if row and row[0] == "№ п/п")
    assert "Сумма, ₸" in header
    total = next(row for row in cells if row and str(row[0]).startswith("Итого"))
    assert total[0] == "Итого: 2" and Decimal(str(total[header.index("Сумма, ₸")])) == Decimal("300")
    sheet = load_workbook(io.BytesIO(got.content)).active
    injected = [c for row in sheet.iter_rows() for c in row
                if isinstance(c.value, str) and c.value.startswith("=HYPERLINK")]
    assert injected and all(c.data_type == "s" for c in injected)


def test_export_respects_the_salary_right_and_the_row_limit(company_row, org, monkeypatch):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "reg-middle@htq.test")
    _create("orders", lead, {**_payloads(org)["orders"], "salary": "450000"})
    for_middle = _cells(_send("get", f"{BASE}/orders/export.xlsx", middle))
    header = next(row for row in for_middle if row and row[0] == "№ п/п")
    assert "Оклад, ₸" not in header
    for_lead = _cells(_send("get", f"{BASE}/orders/export.xlsx", lead))
    assert "Оклад, ₸" in next(row for row in for_lead if row and row[0] == "№ п/п")

    monkeypatch.setattr(svc, "EXPORT_LIMIT", 0)
    assert _send("get", f"{BASE}/orders/export.xlsx", lead).status_code == 422


def test_form_stamp_is_in_the_platform_time_zone(company_row, org, monkeypatch, settings):
    """«Сформирован …» читает человек — время в поясе платформы (Алматы),
    а не в поясе хранения: в 02:30 по Алматы в UTC ещё вчерашние 21:30."""
    settings.PLATFORM_TIME_ZONE = "Asia/Almaty"
    moment = dt.datetime(2026, 11, 21, 21, 30, tzinfo=dt.timezone.utc)
    # Часы подменяются только у бланков — проверка токена идёт по настоящим.
    monkeypatch.setattr(xlsx_forms, "timezone", SimpleNamespace(now=lambda: moment))
    assert xlsx_forms.stamp() == "22.11.2026 02:30"

    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    values = [str(c) for row in _cells(_send("get", f"{BASE}/bonuses/export.xlsx", lead))
              for c in row if c]
    assert "Сформирован 22.11.2026 02:30" in values


def test_t2_prints_the_registration_number(company_row, org):
    lead = _headers(company_row, "hr-lead", "reg-lead@htq.test")
    bonus = _create("bonuses", lead, _payloads(org)["bonuses"])
    leave = _create("leave-requests", lead, _payloads(org)["leave-requests"])
    _register("bonuses", bonus["id"], lead)
    _register("leave-requests", leave["id"], lead)
    t2 = _send("get", f"{BASE}/employees/{org['clerk'].pk}/personnel-file/t2.xlsx", lead)
    assert t2.status_code == 200, t2.content
    values = [str(c) for row in _cells(t2) for c in row if c]
    assert _today_label("1-п") in values and _today_label("1-о") in values


def test_document_models_keep_no_number_fields():
    """Сторож: номера живут только в журнале (``DocRegistration``), а не в
    моделях документов — иначе журнал «о» и «п» разошёлся бы с документами."""
    for model in (PersonnelOrder, Bonus, Award, LeaveRequest, BusinessTrip, VacationSchedule):
        names = {f.name for f in model._meta.get_fields()}
        assert not {"reg_number", "number"} & names, model
