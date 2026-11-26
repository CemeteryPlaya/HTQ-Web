"""Рекрутинг ↔ задачи (22.11): вакансия и заявка ходят вместе, подзадачи
«Собеседование» и «Выход сотрудника», блоки карточек, резюме, выключенные
задачи.

Таблица соответствий — докстринг ``apps/hr/recruitment/vacancies.py``;
этапы кандидата — ``apps/hr/recruitment/pipeline.py``.
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.core.cache import cache
from django.utils import timezone

from apps.core.models import ServiceStatus
from apps.hr.models import Application, ApplicationEvent, Vacancy
from apps.hr.tests.test_hr_documents import _headers
from apps.tasks.models import Task

from .recruitment_fixtures import (
    HR, TASKS, add_candidate, make_rec_org, request_hiring, send, stage,
)

pytestmark = pytest.mark.django_db

INTERVIEW_AT = "2030-03-05T10:30"


@pytest.fixture
def org(company_row):
    return make_rec_org(company_row)


def _task(task_id) -> Task:
    return Task.objects.select_related("task_type").get(pk=task_id)


def _vacancy(vacancy) -> Vacancy:
    vacancy.refresh_from_db()
    return vacancy


# ── собеседование ───────────────────────────────────────────────────────────

def test_interview_becomes_a_subtask_of_the_requester(org):
    task, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    response = stage(org, candidate["id"], "interview", interview_at=INTERVIEW_AT,
                     interview_place="Офис, каб. 4")
    assert response.status_code == 200, response.content
    body = response.json()
    assert body["interviewer_name"] == "Стройков Бекзат"           # по умолчанию — автор заявки
    interview = _task(body["interview_task_id"])
    assert (interview.task_type.slug, interview.parent_id, interview.assignee_id,
            interview.reporter_id, interview.department_id, interview.due_date) == (
        "interview", task["id"], org.head.user_id, org.recruiter.user_id, org.hr_unit.pk,
        dt.date(2030, 3, 5))
    assert interview.summary == "Собеседование: Серикбаев Нурлан Ержанович — " + vacancy.title
    assert "10:30, Офис, каб. 4" in interview.description

    # Перенос — та же подзадача, новый срок и проводящий.
    moved = stage(org, candidate["id"], "interview", interview_at="2030-03-07T15:00",
                  interviewer_id=org.lead.user_id).json()
    assert moved["interview_task_id"] == interview.pk
    interview.refresh_from_db()
    assert (interview.due_date, interview.assignee_id) == (dt.date(2030, 3, 7), org.lead.user_id)
    assert [e["kind"] for e in moved["events"]] == ["created", "stage", "interview"]

    # Отказ — причина обязательна, карточка собеседования уходит с досок.
    assert stage(org, candidate["id"], "rejected").status_code == 422
    rejected = stage(org, candidate["id"], "rejected", rejection_reason="Нет допуска НАКС")
    assert rejected.status_code == 200
    assert rejected.json()["interview_task_id"] is None
    interview.refresh_from_db()
    assert interview.is_deleted is True


def test_interview_needs_a_time_and_a_working_interviewer(org):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    assert stage(org, candidate["id"], "interview").status_code == 422
    assert stage(org, candidate["id"], "interview", interview_at=INTERVIEW_AT,
                 interviewer_id=987654).status_code == 422


def test_done_interview_lands_in_the_candidate_log(org):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    interview_id = stage(org, candidate["id"], "interview",
                         interview_at=INTERVIEW_AT).json()["interview_task_id"]
    for status in ("in_progress", "done"):
        response = send("patch", f"{TASKS}/tasks/{interview_id}/", org.head.headers,
                        {"status": status})
        assert response.status_code == 200, response.content
    assert ApplicationEvent.objects.filter(
        application_id=candidate["id"], comment="Собеседование проведено").exists()


def test_only_the_current_stage_has_a_card(org):
    """Решение 23.11: у кандидата на досках — только карточка текущего этапа.
    Уход с «Собеседования» убирает его карточку, даже закрытую проводящим."""
    task, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    interview_id = stage(org, candidate["id"], "interview",
                         interview_at=INTERVIEW_AT).json()["interview_task_id"]
    for status in ("in_progress", "done"):                  # проводящий закрыл сам
        send("patch", f"{TASKS}/tasks/{interview_id}/", org.head.headers, {"status": status})

    offer = stage(org, candidate["id"], "offer").json()
    assert offer["interview_task_id"] is None
    assert _task(interview_id).is_deleted is True
    live = Task.objects.filter(parent_id=task["id"], is_deleted=False)
    assert not live.exists()

    start = (timezone.localdate() + dt.timedelta(days=20)).isoformat()
    hired = stage(org, candidate["id"], "hired", start_date=start).json()
    assert list(live.values_list("task_type__slug", flat=True)) == ["onboarding"]
    assert live.get().pk == hired["onboarding_task_id"]

    # Новая дата выхода после выполненной карточки — тот же выход, не второй.
    onboarding_id = hired["onboarding_task_id"]
    Task.objects.filter(pk=onboarding_id).update(status="done")
    later = (timezone.localdate() + dt.timedelta(days=30)).isoformat()
    again = stage(org, candidate["id"], "hired", start_date=later).json()
    assert again["onboarding_task_id"] == onboarding_id
    assert live.count() == 1 and _task(onboarding_id).due_date.isoformat() == later


def test_second_interview_round_replaces_the_closed_card(org):
    task, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    first = stage(org, candidate["id"], "interview",
                  interview_at=INTERVIEW_AT).json()["interview_task_id"]
    Task.objects.filter(pk=first).update(status="done")
    second = stage(org, candidate["id"], "interview",
                   interview_at="2030-03-09T11:00").json()["interview_task_id"]
    assert second != first
    assert _task(first).is_deleted is True
    assert list(Task.objects.filter(parent_id=task["id"], is_deleted=False)
                .values_list("pk", flat=True)) == [second]


def test_deleting_a_candidate_removes_the_interview_card(org):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    interview_id = stage(org, candidate["id"], "interview",
                         interview_at=INTERVIEW_AT).json()["interview_task_id"]
    assert send("delete", f"{HR}/applications/{candidate['id']}/",
                org.lead.headers).status_code == 204
    assert _task(interview_id).is_deleted is True


# ── найм ────────────────────────────────────────────────────────────────────

def test_hire_fills_the_vacancy_and_closes_the_request(org):
    task, vacancy = request_hiring(org)
    send("post", f"{HR}/vacancies/{vacancy.pk}/claim", org.recruiter.headers)
    candidate = add_candidate(org, vacancy)
    assert stage(org, candidate["id"], "hired").status_code == 422           # нет даты выхода
    start = (timezone.localdate() + dt.timedelta(days=20)).isoformat()
    hired = stage(org, candidate["id"], "hired", start_date=start).json()

    onboarding = _task(hired["onboarding_task_id"])
    assert (onboarding.task_type.slug, onboarding.parent_id, onboarding.assignee_id,
            onboarding.due_date.isoformat()) == ("onboarding", task["id"],
                                                 org.recruiter.user_id, start)
    items = [item.text for item in onboarding.checklists.get().items.order_by("position")]
    # 26.11: «Рабочее место и учётная запись» разделён — учётную запись
    # рекрутинг отмечает сам, когда карточку связали с кандидатом.
    assert len(items) == 6 and "ЕСУТД" in items[4]
    assert items[:2] == ["Карточка сотрудника в «Кадрах»", "Учётная запись в системе"]
    vacancy = _vacancy(vacancy)
    assert (vacancy.status, vacancy.close_reason) == ("closed", "filled")
    assert _task(task["id"]).status == "done"

    # Вернули из «Принят» — карточка выхода уходит с досок, вакансия и заявка
    # снова в работе.
    back = stage(org, candidate["id"], "offer")
    assert back.status_code == 200
    assert back.json()["onboarding_task_id"] is None
    onboarding.refresh_from_db()
    assert onboarding.is_deleted is True
    vacancy = _vacancy(vacancy)
    assert (vacancy.status, vacancy.close_reason) == ("open", "")
    assert _task(task["id"]).status == "in_progress"


def test_full_vacancy_refuses_one_more_hire(org):
    _task_row, vacancy = request_hiring(org)
    start = (timezone.localdate() + dt.timedelta(days=10)).isoformat()
    first = add_candidate(org, vacancy)
    second = add_candidate(org, vacancy, last_name="Ахметова", first_name="Дана")
    assert stage(org, first["id"], "hired", start_date=start).status_code == 200
    refused = stage(org, second["id"], "hired", start_date=start)
    assert refused.status_code == 409
    assert "Все места заняты" in refused.json()["detail"]


def test_onboarding_goes_to_the_configured_clerk(org):
    _task_row, vacancy = request_hiring(org)
    send("put", f"{HR}/recruitment/settings", org.lead.headers,
         {"onboarding_user_id": org.lead.user_id})
    candidate = add_candidate(org, vacancy)
    start = (timezone.localdate() + dt.timedelta(days=10)).isoformat()
    hired = stage(org, candidate["id"], "hired", start_date=start).json()
    assert _task(hired["onboarding_task_id"]).assignee_id == org.lead.user_id


# ── заявка ↔ вакансия ───────────────────────────────────────────────────────

def test_board_moves_drive_the_vacancy(org):
    task, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    interview_id = stage(org, candidate["id"], "interview",
                         interview_at=INTERVIEW_AT).json()["interview_task_id"]
    url = f"{TASKS}/tasks/{task['id']}/"
    expected = (("blocked", ("on_hold", "")), ("in_progress", ("open", "")),
                ("cancelled", ("closed", "cancelled")), ("todo", ("open", "")))
    for status, state in expected:
        response = send("patch", url, org.lead.headers, {"status": status})
        assert response.status_code == 200, (status, response.content)
        vacancy = _vacancy(vacancy)
        assert (vacancy.status, vacancy.close_reason) == state, status
    assert _task(interview_id).status == "cancelled"          # отмена заявки — без собеседований

    assert send("delete", url, org.lead.headers).status_code == 204
    vacancy = _vacancy(vacancy)
    assert (vacancy.status, vacancy.close_reason) == ("closed", "cancelled")


def test_recruiter_actions_drive_the_request(org):
    task, vacancy = request_hiring(org)
    base = f"{HR}/vacancies/{vacancy.pk}"
    steps = (("hold", "blocked"), ("resume", "todo"), ("claim", "in_progress"),
             ("close", "done"), ("reopen", "in_progress"), ("cancel", "cancelled"))
    for action, status in steps:
        response = send("post", f"{base}/{action}", org.recruiter.headers)
        assert response.status_code == 200, (action, response.content)
        assert _task(task["id"]).status == status, action
    assert _task(task["id"]).assignee_id == org.recruiter.user_id
    assert send("post", f"{base}/hold", org.recruiter.headers).status_code == 409
    closed = _vacancy(vacancy)
    assert (closed.status, closed.close_reason) == ("closed", "cancelled")


def test_manual_close_on_the_board_is_not_filled(org):
    task, vacancy = request_hiring(org, headcount=2)
    url = f"{TASKS}/tasks/{task['id']}/"
    for status in ("in_progress", "done"):
        send("patch", url, org.lead.headers, {"status": status})
    vacancy = _vacancy(vacancy)
    assert (vacancy.status, vacancy.close_reason) == ("closed", "manual")


# ── карточки ────────────────────────────────────────────────────────────────

def test_request_card_shows_names_only_to_the_right_people(org):
    task, vacancy = request_hiring(org, headcount=2)
    candidate = add_candidate(org, vacancy)
    add_candidate(org, vacancy, last_name="Ахметова", first_name="Дана")
    stage(org, candidate["id"], "interview", interview_at=INTERVIEW_AT)
    url = f"{TASKS}/tasks/{task['id']}/"

    head = send("get", url, org.head.headers).json()["extension"]
    assert (head["type"], head["headcount"], head["hired"], head["stages"]["new"],
            head["stages"]["interview"]) == ("recruitment", 2, 0, 1, 1)
    assert [row["name"] for row in head["shortlist"]] == ["Серикбаев Нурлан Ержанович"]
    assert head["can_open"] is False

    recruiter = send("get", url, org.recruiter.headers).json()["extension"]
    assert recruiter["can_open"] is True and len(recruiter["shortlist"]) == 1

    colleague = send("get", url, org.worker.headers)
    if colleague.status_code == 200:          # отдел-отправитель видит ход, но не людей
        assert colleague.json()["extension"]["shortlist"] == []


def test_interview_card_opens_the_resume_to_the_interviewer_only(org, company_row):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    interview_id = stage(org, candidate["id"], "interview",
                         interview_at=INTERVIEW_AT).json()["interview_task_id"]
    card = send("get", f"{TASKS}/tasks/{interview_id}/", org.head.headers).json()["extension"]
    assert (card["type"], card["candidate"], card["phone"]) == (
        "interview", "Серикбаев Нурлан Ержанович", "+7 701 555 11 22")
    assert card["resume_owner"] == {"type": "hr.application", "id": candidate["id"]}

    folder = f"/api/files/v1/hr.application/{candidate['id']}/files/"
    assert send("get", folder, org.head.headers).status_code == 200
    stranger = _headers(company_row, "employee-basic", "rec-stranger@rec.test")
    assert send("get", folder, stranger).status_code == 404


def test_onboarding_card_offers_the_employee_form_and_keeps_the_link(org):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy, email="nurlan@example.kz")
    start = (timezone.localdate() + dt.timedelta(days=15)).isoformat()
    onboarding_id = stage(org, candidate["id"], "hired",
                          start_date=start).json()["onboarding_task_id"]
    url = f"{TASKS}/tasks/{onboarding_id}/"
    card = send("get", url, org.lead.headers).json()["extension"]
    assert card["can_create_employee"] is True
    assert card["prefill"] == {
        "last_name": "Серикбаев", "first_name": "Нурлан", "middle_name": "Ержанович",
        "email": "nurlan@example.kz", "phone": "+7 701 555 11 22",
        "department_id": org.site.pk, "position_id": org.engineer.pk, "hire_date": start,
        "site_id": None, "suggest_account": True}

    employee = send("post", f"{HR}/employees/", org.lead.headers, {
        "first_name": "Нурлан", "last_name": "Серикбаев", "email": "nurlan@example.kz",
        "department_id": org.site.pk, "position_id": org.engineer.pk, "hire_date": start})
    assert employee.status_code == 201, employee.content
    linked = send("post", f"{HR}/applications/{candidate['id']}/employee", org.lead.headers,
                  {"employee_id": employee.json()["id"]})
    assert linked.status_code == 200 and linked.json()["employee_name"] == "Серикбаев Нурлан"
    card = send("get", url, org.lead.headers).json()["extension"]
    assert card["employee"]["id"] == employee.json()["id"] and card["can_create_employee"] is False


# ── выключенные задачи ──────────────────────────────────────────────────────

def test_recruiting_keeps_working_when_tasks_are_off(org):
    _task_row, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    ServiceStatus.objects.update_or_create(app_label="tasks", defaults={"enabled": False})
    cache.delete("svc-status:tasks")
    try:
        response = stage(org, candidate["id"], "interview", interview_at=INTERVIEW_AT)
        assert response.status_code == 200, response.content
        assert response.json()["interview_task_id"] is None
        assert send("post", f"{HR}/vacancies/{vacancy.pk}/hold",
                    org.recruiter.headers).status_code == 200
        assert _vacancy(vacancy).status == "on_hold"
    finally:
        ServiceStatus.objects.filter(app_label="tasks").delete()
        cache.delete("svc-status:tasks")
    assert Application.objects.get(pk=candidate["id"]).status == "interview"
