"""Печать кадровых документов и ознакомление работника (24.11, пункт 2 плана
доработок «Кадровых документов»).

PDF — тому, кто видит документ, оклад — по праву «Зарплата и премия»;
работник видит в профиле изданные документы о себе и отмечает «Ознакомлен(а)»;
кадровик видит, кто ознакомлен, ставит отметку подписи, отказа или письма и
напоминает. Срок «под роспись» — только у взыскания (ТК РК ст. 65 п. 5).
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.hr.models import (
    AckMethod, DocAcknowledgement, PersonnelOrder, Reprimand, VacationSchedule,
)
from apps.hr.services import acknowledgements as acks
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from apps.hr.tests.conftest import make_user
from apps.hr.tests.test_hr_documents import (  # noqa: F401  (фикстура org)
    BASE, _headers, _payloads, _send, org,
)
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

D = dt.date
ALL = docs.Ctx(department_id=None, sees_salary=True, edits_salary=True)
NO_SALARY = docs.Ctx(department_id=None, sees_salary=False, edits_salary=False)


def _self_headers(slug: str, employee, email: str) -> dict:
    """Работник без единой кадровой роли — только своя учётка."""
    user = make_user(email)
    employee.user_id = user.id
    employee.save(update_fields=["user_id"])
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _reprimand(headers: dict, org, *, employee=None, approve: bool = True) -> int:
    body = {**_payloads(org)["reprimands"], "employee_id": (employee or org["clerk"]).pk}
    created = _send("post", f"{BASE}/reprimands", headers, body)
    assert created.status_code == 201, created.content
    doc_id = created.json()["id"]
    if approve:
        Reprimand.objects.filter(pk=doc_id).update(approval_state="approved")
    return doc_id


# ── печать ──────────────────────────────────────────────────────────────────

def test_print_pdf_is_served_inline_to_whoever_sees_the_document(company_row, org):
    lead = _headers(company_row, "hr-lead", "ack-print-lead@htq.test")
    doc_id = _reprimand(lead, org)
    assert _send("post", f"{BASE}/reprimands/{doc_id}/register", lead, {}).status_code == 200

    resp = _send("get", f"{BASE}/reprimands/{doc_id}/print.pdf", lead)
    assert resp.status_code == 200, resp.content[:300]
    assert resp["Content-Type"] == "application/pdf"
    assert resp.content.startswith(b"%PDF")
    assert resp["Content-Disposition"].startswith("inline")

    stranger = _headers(company_row, "hr-middle", "ack-print-middle@htq.test",
                        department=org["office"])
    assert _send("get", f"{BASE}/reprimands/{doc_id}/print.pdf", stranger).status_code == 404
    basic = _headers(company_row, "employee-basic", "ack-print-basic@htq.test")
    assert _send("get", f"{BASE}/reprimands/{doc_id}/print.pdf", basic).status_code == 403


def test_print_form_shows_number_draft_and_salary_by_right(org):
    order = PersonnelOrder.objects.create(
        kind="transfer", employee=org["clerk"], position=org["pos"], department=org["store"],
        effective_date=D(2026, 12, 1), salary=Decimal("500000.00"), basis="Заявление")
    spec = docs.SPECS["orders"]
    obj = docs.get(spec, order.pk, ALL)

    draft = printing.render_html(spec, obj, ALL)
    assert "ПРОЕКТ" in draft and "О переводе работника" in draft and "ПРИКАЗЫВАЮ" in draft
    assert "500 000 ₸" in draft
    assert "Оклад" not in printing.render_html(spec, obj, NO_SALARY)

    PersonnelOrder.objects.filter(pk=order.pk).update(approval_state="approved")
    obj = docs.get(spec, order.pk, ALL)
    marks = {org["clerk"].pk: ["ознакомлен(а) в системе 25.11.2026"]}
    final = printing.render_html(spec, obj, ALL, marks=marks)
    assert "ПРОЕКТ" not in final
    assert "Сейтов Айдар" in final and "ознакомлен(а) в системе 25.11.2026" in final


def test_schedule_print_for_the_employee_keeps_only_own_lines(org):
    schedule = VacationSchedule.objects.create(year=2027, approval_state="approved")
    schedule.lines.create(employee=org["clerk"], date_from=D(2027, 7, 1), date_to=D(2027, 7, 14))
    schedule.lines.create(employee=org["other"], date_from=D(2027, 8, 1), date_to=D(2027, 8, 14))
    spec = docs.SPECS["vacation-schedules"]
    obj = docs.get(spec, schedule.pk, ALL)

    full = printing.render_html(spec, obj, ALL)
    assert "Сейтов Айдар" in full and "Нуров Ербол" in full
    own = printing.render_html(spec, obj, ALL, only_employee=org["clerk"].pk)
    assert "Сейтов Айдар" in own and "Нуров Ербол" not in own
    assert printing.caption(spec, obj) == "график отпусков на 2027 год"


# ── работник ────────────────────────────────────────────────────────────────

def test_employee_sees_issued_documents_and_acknowledges(company_row, org):
    lead = _headers(company_row, "hr-lead", "ack-self-lead@htq.test")
    issued_id = _reprimand(lead, org)
    draft_id = _reprimand(lead, org, approve=False)
    foreign_id = _reprimand(lead, org, employee=org["other"])
    me = _self_headers(company_row, org["clerk"], "ack-self-clerk@htq.test")

    listed = _send("get", f"{BASE}/me/hr-documents", me)
    assert listed.status_code == 200, listed.content
    body = listed.json()
    assert body["linked"] is True and body["pending"] == 1
    assert [(i["doc"], i["id"]) for i in body["items"]] == [("reprimands", issued_id)]
    item = body["items"][0]
    assert item["pending"] is True and item["acknowledged"] is None
    assert item["caption"] == "приказ «О дисциплинарном взыскании»"
    assert ["Проступок", "Опоздание на 2 часа"] in item["form"]["rows"]

    done = _send("post", f"{BASE}/me/hr-documents/reprimands/{issued_id}/acknowledge", me)
    assert done.status_code == 200, done.content
    assert done.json()["pending"] is False
    assert done.json()["acknowledged"]["on"] == timezone.localdate().isoformat()
    again = _send("post", f"{BASE}/me/hr-documents/reprimands/{issued_id}/acknowledge", me)
    assert again.status_code == 200
    assert DocAcknowledgement.objects.filter(doc="reprimands", object_id=issued_id).count() == 1

    for doc_id in (draft_id, foreign_id):
        url = f"{BASE}/me/hr-documents/reprimands/{doc_id}"
        assert _send("post", f"{url}/acknowledge", me).status_code == 404
        assert _send("get", f"{url}/print.pdf", me).status_code == 404
    assert _send("get", f"{BASE}/me/hr-documents/nope/{issued_id}/print.pdf", me).status_code == 404

    pdf = _send("get", f"{BASE}/me/hr-documents/reprimands/{issued_id}/print.pdf", me)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")


def test_employee_without_card_gets_an_empty_list(company_row):
    user = make_user("ack-nocard@htq.test")
    token = issue_token_pair(user, company_slug=company_row)["access"]
    headers = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    assert _send("get", f"{BASE}/me/hr-documents", headers).json() == {
        "linked": False, "pending": 0, "items": []}


def test_schedule_in_profile_shows_only_own_lines(company_row, org):
    schedule = VacationSchedule.objects.create(year=2027, approval_state="approved")
    schedule.lines.create(employee=org["clerk"], date_from=D(2027, 7, 1), date_to=D(2027, 7, 14))
    schedule.lines.create(employee=org["other"], date_from=D(2027, 8, 1), date_to=D(2027, 8, 14))
    me = _self_headers(company_row, org["clerk"], "ack-sched-clerk@htq.test")
    items = _send("get", f"{BASE}/me/hr-documents", me).json()["items"]
    assert [(i["doc"], i["id"]) for i in items] == [("vacation-schedules", schedule.pk)]
    rows = items[0]["form"]["table"]["rows"]
    assert len(rows) == 1 and rows[0][1] == "Сейтов Айдар"


# ── кадровик ────────────────────────────────────────────────────────────────

def test_hr_marks_signature_refusal_and_sees_counts(company_row, org):
    lead = _headers(company_row, "hr-lead", "ack-hr-lead@htq.test")
    doc_id = _reprimand(lead, org)
    url = f"{BASE}/reprimands/{doc_id}/acknowledgements"

    listed = _send("get", f"{BASE}/reprimands", lead).json()["items"]
    assert listed[0]["ack"] == {"done": 0, "total": 1}

    summary = _send("get", url, lead).json()
    assert summary["available"] is True and summary["can_mark"] is True
    assert summary["deadline_rule"] and summary["needs_registration"] is True
    assert [p["name"] for p in summary["persons"]] == ["Сейтов Айдар"]

    clerk = org["clerk"].pk
    today = timezone.localdate().isoformat()
    tomorrow = (timezone.localdate() + dt.timedelta(days=1)).isoformat()
    assert _send("post", url, lead, {"employee_id": clerk, "method": "paper",
                                     "on": tomorrow}).status_code == 422
    assert _send("post", url, lead, {"employee_id": clerk, "method": "electronic",
                                     "on": today}).status_code == 422
    assert _send("post", url, lead, {"employee_id": org["other"].pk, "method": "paper",
                                     "on": today}).status_code == 422

    marked = _send("post", url, lead, {"employee_id": clerk, "method": "paper", "on": today})
    assert marked.status_code == 200, marked.content
    person = marked.json()["persons"][0]
    assert person["acknowledged"] is True and person["hr_mark"]["method"] == "paper"
    assert _send("get", f"{BASE}/reprimands", lead).json()["items"][0]["ack"] == {
        "done": 1, "total": 1}

    # Новая отметка кадровика заменяет прежнюю; отметка работника не трогается.
    DocAcknowledgement.objects.create(doc="reprimands", object_id=doc_id, employee=org["clerk"],
                                      method=AckMethod.ELECTRONIC, on=timezone.localdate())
    refused = _send("post", url, lead, {"employee_id": clerk, "method": "refused", "on": today,
                                        "note": "Акт № 3"}).json()["persons"][0]
    assert refused["hr_mark"]["method"] == "refused" and refused["hr_mark"]["note"] == "Акт № 3"
    assert refused["electronic"] is not None
    assert DocAcknowledgement.objects.filter(doc="reprimands", object_id=doc_id).count() == 2

    removed = _send("delete", f"{url}/{clerk}", lead)
    assert removed.status_code == 200, removed.content
    assert removed.json()["persons"][0]["hr_mark"] is None
    assert removed.json()["persons"][0]["electronic"] is not None
    assert _send("delete", f"{url}/{clerk}", lead).status_code == 404


def test_marks_need_edit_rights_and_an_issued_document(company_row, org):
    lead = _headers(company_row, "hr-lead", "ack-rights-lead@htq.test")
    junior = _headers(company_row, "hr-junior", "ack-rights-junior@htq.test")
    doc_id = _reprimand(lead, org)
    draft_id = _reprimand(lead, org, approve=False)
    body = {"employee_id": org["clerk"].pk, "method": "paper",
            "on": timezone.localdate().isoformat()}

    seen = _send("get", f"{BASE}/reprimands/{doc_id}/acknowledgements", junior)
    assert seen.status_code == 200 and seen.json()["can_mark"] is False
    assert _send("post", f"{BASE}/reprimands/{doc_id}/acknowledgements", junior,
                 body).status_code == 403
    assert _send("post", f"{BASE}/reprimands/{doc_id}/acknowledgements/remind",
                 junior).status_code == 403

    assert _send("get", f"{BASE}/reprimands/{draft_id}/acknowledgements",
                 lead).json()["available"] is False
    assert _send("post", f"{BASE}/reprimands/{draft_id}/acknowledgements", lead,
                 body).status_code == 409


def test_reprimand_deadline_is_three_working_days_from_registration(company_row, org):
    lead = _headers(company_row, "hr-lead", "ack-deadline-lead@htq.test")
    doc_id = _reprimand(lead, org)
    registered = _send("post", f"{BASE}/reprimands/{doc_id}/register", lead,
                       {"reg_date": "2026-11-20"})
    assert registered.status_code == 200, registered.content

    spec = docs.SPECS["reprimands"]
    obj = docs.get(spec, doc_id, ALL)
    # Пятница 20.11 → срок со следующего дня: Пн 23, Вт 24, Ср 25.
    on_time = acks.summary(spec, obj, today=D(2026, 11, 25))
    assert on_time["deadline"] == "2026-11-25" and on_time["needs_registration"] is False
    assert on_time["persons"][0]["overdue"] is False
    late = acks.summary(spec, obj, today=D(2026, 11, 26))
    assert late["persons"][0]["overdue"] is True

    # Отметка «в системе» — не подпись: срок не закрывает.
    DocAcknowledgement.objects.create(doc="reprimands", object_id=doc_id, employee=org["clerk"],
                                      method=AckMethod.ELECTRONIC, on=D(2026, 11, 24))
    assert acks.summary(spec, obj, today=D(2026, 11, 26))["persons"][0]["overdue"] is True
    DocAcknowledgement.objects.create(doc="reprimands", object_id=doc_id, employee=org["clerk"],
                                      method=AckMethod.MAILED, on=D(2026, 11, 25))
    assert acks.summary(spec, obj, today=D(2026, 11, 26))["persons"][0]["overdue"] is False

    # У других типов срока нет.
    bonus = _send("post", f"{BASE}/bonuses", lead, _payloads(org)["bonuses"]).json()
    bonus_obj = docs.get(docs.SPECS["bonuses"], bonus["id"], ALL)
    no_rule = acks.summary(docs.SPECS["bonuses"], bonus_obj)
    assert no_rule["deadline"] is None and no_rule["deadline_rule"] is None


def test_remind_notifies_pending_employees_with_accounts(company_row, org, monkeypatch):
    from apps.notifications import interface as notifications

    sent: list[dict] = []
    monkeypatch.setattr(notifications, "notify", lambda **kw: sent.append(kw) or ["n1"])
    lead = _headers(company_row, "hr-lead", "ack-remind-lead@htq.test")
    doc_id = _reprimand(lead, org)
    url = f"{BASE}/reprimands/{doc_id}/acknowledgements/remind"

    without = _send("post", url, lead)
    assert without.status_code == 200, without.content
    assert without.json()["reminded"] == 0 and without.json()["without_account"] == 1
    assert sent == []

    _self_headers(company_row, org["clerk"], "ack-remind-clerk@htq.test")
    reminded = _send("post", url, lead).json()
    assert reminded["reminded"] == 1
    assert sent[0]["recipients"] == [org["clerk"].user_id]
    assert sent[0]["url"] == f"/myprofile?hr-doc=reprimands:{doc_id}"
    assert "О дисциплинарном взыскании" in sent[0]["title"]
