"""Принятый кандидат → сотрудник (26.11): учётная запись и оффер.

* Вариант А: задача «Выход сотрудника» предлагает завести учётную запись в
  форме карточки, а пункты «Карточка сотрудника» и «Учётная запись в системе»
  её чек-листа рекрутинг отмечает сам, когда карточку связали с кандидатом.
* Оффер — файл кандидата («Оффер», ``hr_offer``) рядом с резюме. Когда
  кандидата связали с карточкой, резюме и оффер засчитываются в личное дело
  (``pf_resume``, ``pf_offer``) без копии и с этого момента удаляются только
  мягко — дело хранится 75 лет.
"""
from __future__ import annotations

import datetime as dt

import pytest
from django.utils import timezone

from apps.bpp.tests.test_files import PDF, memory_storage  # noqa: F401  (фикстура)
from apps.files import interface as files
from apps.files.models import FileObject
from apps.hr.models import Employee
from apps.hr.recruitment import pipeline
from apps.tasks.models import TaskChecklistItem
from htqweb.tenancy.db import use_company

from .recruitment_fixtures import HR, TASKS, add_candidate, make_rec_org, request_hiring, send, stage

pytestmark = pytest.mark.django_db


@pytest.fixture
def org(company_row):
    return make_rec_org(company_row)


def _hired(org, email="aigerim@example.kz"):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy, email=email)
    start = (timezone.localdate() + dt.timedelta(days=10)).isoformat()
    onboarding_id = stage(org, candidate["id"], "hired",
                          start_date=start).json()["onboarding_task_id"]
    return candidate, onboarding_id, start


def _new_employee(org, start, *, user_id=None) -> int:
    body = {"first_name": "Нурлан", "last_name": "Серикбаев", "email": "nurlan.s@htq.test",
            "department_id": org.site.pk, "position_id": org.engineer.pk, "hire_date": start}
    made = send("post", f"{HR}/employees/", org.lead.headers, body)
    assert made.status_code == 201, made.content
    if user_id is not None:
        Employee.objects.filter(pk=made.json()["id"]).update(user_id=user_id)
    return made.json()["id"]


def _done(task_id) -> dict[str, bool]:
    return dict(TaskChecklistItem.objects.filter(checklist__task_id=task_id)
                .values_list("text", "is_done"))


def _registry_present(org, employee_id: int) -> int:
    registry = send("get", f"{HR}/personnel-files", org.lead.headers)
    assert registry.status_code == 200, registry.content
    return next(r for r in registry.json() if r["employee_id"] == employee_id)["present"]


def _item(body: dict, code: str) -> dict:
    return next(i for block in body["blocks"] for i in block["items"] if i["code"] == code)


# ── вариант А: учётная запись и чек-лист «Выход сотрудника» ───────────────


def test_onboarding_card_suggests_an_account(org):
    _candidate, onboarding_id, _start = _hired(org)
    card = send("get", f"{TASKS}/tasks/{onboarding_id}/", org.lead.headers).json()["extension"]
    assert card["prefill"]["suggest_account"] is True
    assert _done(onboarding_id) == {
        pipeline.ITEM_EMPLOYEE: False, pipeline.ITEM_ACCOUNT: False,
        "Трудовой договор и приказ о приёме": False, "Личное дело: документы при приёме": False,
        "Договор — в ЕСУТД (5 рабочих дней со дня подписания)": False, "Рабочее место": False}


def test_linking_the_card_ticks_its_checklist_items(org):
    candidate, onboarding_id, start = _hired(org)
    employee_id = _new_employee(org, start, user_id=org.worker.user_id + 1000)

    linked = send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
                  {"employee_id": employee_id})
    assert linked.status_code == 200, linked.content

    done = _done(onboarding_id)
    assert done[pipeline.ITEM_EMPLOYEE] is True
    assert done[pipeline.ITEM_ACCOUNT] is True
    assert done["Рабочее место"] is False            # это кадровик отмечает сам
    card = send("get", f"{TASKS}/tasks/{onboarding_id}/", org.lead.headers).json()["extension"]
    assert card["employee_has_account"] is True


def test_card_without_account_leaves_the_account_item_open(org):
    candidate, onboarding_id, start = _hired(org)
    employee_id = _new_employee(org, start)

    send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
         {"employee_id": employee_id})

    done = _done(onboarding_id)
    assert done[pipeline.ITEM_EMPLOYEE] is True and done[pipeline.ITEM_ACCOUNT] is False
    card = send("get", f"{TASKS}/tasks/{onboarding_id}/", org.lead.headers).json()["extension"]
    assert card["employee_has_account"] is False


# ── оффер и резюме → личное дело ──────────────────────────────────────────


def test_offer_and_resume_go_into_the_personnel_file(org, company_row, memory_storage):  # noqa: F811
    candidate, _onboarding_id, start = _hired(org)
    with use_company(company_row):
        files.attach_bytes("hr.application", candidate["id"], file_type="hr_resume", data=PDF,
                           filename="cv.pdf", mime="application/pdf", actor_id=1)
        files.attach_bytes("hr.application", candidate["id"], file_type="hr_offer", data=PDF,
                           filename="offer.pdf", mime="application/pdf", actor_id=1)
    employee_id = _new_employee(org, start)

    # До связи с карточкой — ничего в деле.
    body = send("get", f"{HR}/employees/{employee_id}/personnel-file", org.lead.headers).json()
    assert _item(body, "pf_offer")["documents"] == []
    present_before = _registry_present(org, employee_id)

    send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
         {"employee_id": employee_id})
    body = send("get", f"{HR}/employees/{employee_id}/personnel-file", org.lead.headers).json()
    offer = _item(body, "pf_offer")
    assert offer["status"] == "present"
    doc = offer["documents"][0]
    assert doc["source"]["doc"] == "candidate"
    assert doc["source"]["url"] == f"/hr/recruitment?candidate={candidate['id']}"
    assert doc["source"]["caption"].startswith("Оффер кандидата — вакансия «")
    assert doc["entry"]["doc_date"] == timezone.localdate().isoformat()
    assert _item(body, "pf_resume")["documents"][0]["name"] == "cv.pdf"

    # Реестр «Личные дела» тоже считает резюме и оффер (+2 к «есть»).
    assert _registry_present(org, employee_id) == present_before + 2


def test_candidate_files_in_the_file_are_deleted_only_softly(org, company_row, memory_storage):  # noqa: F811
    candidate, _onboarding_id, start = _hired(org)
    with use_company(company_row):
        files.attach_bytes("hr.application", candidate["id"], file_type="hr_offer", data=PDF,
                           filename="offer.pdf", mime="application/pdf", actor_id=1)
    employee_id = _new_employee(org, start)
    send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
         {"employee_id": employee_id})

    folder_url = f"/api/files/v1/hr.application/{candidate['id']}/files/"
    folder = send("get", folder_url, org.lead.headers).json()
    assert folder["delete_is_physical"] is False
    document_id = folder["documents"][0]["document_id"]
    deleted = send("delete", f"{folder_url}{document_id}", org.lead.headers)
    assert deleted.status_code in (200, 204), deleted.content
    # Строка осталась — помечена удалённой, а не стёрта.
    assert FileObject.objects.filter(owner_type="hr.application",
                                     deleted_at__isnull=False).exists()


def test_candidate_linked_to_a_card_is_not_deleted(org):
    """Анкета связанного кандидата держит его резюме и оффер в личном деле:
    даже вернув кандидата из «Принят», анкету не удалить."""
    candidate, _onboarding_id, start = _hired(org)
    employee_id = _new_employee(org, start)
    send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
         {"employee_id": employee_id})
    assert stage(org, candidate["id"], "offer").status_code == 200

    deleted = send("delete", f"{HR}/applications/{candidate['id']}/", org.lead.headers)

    assert deleted.status_code == 409
    assert "личном деле" in deleted.json()["detail"]
