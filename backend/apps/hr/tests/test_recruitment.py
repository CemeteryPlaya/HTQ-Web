"""Рекрутинг от задачи (22.11): заявка, реестр, анкета, настройки, права.

Заявка — задача «Подбор сотрудника» (API задач, блок ``extension``): уходит в
отдел подбора, у отдела автора — связь-отправитель, вакансия заводится сама.
Ручки рекрутинга — под узлом ``hr.recruitment`` (access/0034) и областью
отдела; до 22.11 они были открыты любому вошедшему. Синхронизация вакансии с
задачей и подзадачи — ``test_recruitment_sync.py``.
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.utils import timezone

from apps.access.models import Role, RolePermission
from apps.hr.models import Application, ApplicationEvent, OrgSettings, Position, Vacancy
from apps.hr.recruitment.task_bridge import FORBIDDEN
from apps.hr.tests.test_hr_documents import _headers
from apps.tasks.models import Task, TaskDepartmentLink

from .recruitment_fixtures import (
    HR, TASKS, add_candidate, make_rec_org, request_body, request_hiring, send,
)

pytestmark = pytest.mark.django_db


@pytest.fixture
def org(company_row):
    return make_rec_org(company_row)


# ── узел ────────────────────────────────────────────────────────────────────

def test_every_system_role_has_an_explicit_recruitment_row():
    rows = {row.role.code: row for row in
            RolePermission.objects.filter(node="hr.recruitment").select_related("role")}
    for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
        assert role.code in rows, role.code
    assert (rows["hr-junior"].can_view, rows["hr-junior"].can_edit) == (True, False)
    assert (rows["hr-senior"].can_edit, rows["hr-senior"].can_delete) == (True, False)
    assert rows["hr-lead"].can_delete is True
    assert not any((rows["employee-basic"].can_view, rows["bpp-pm"].can_view))


# ── заявка ──────────────────────────────────────────────────────────────────

def test_head_requests_hiring_with_a_task(org):
    task, vacancy = request_hiring(org, headcount=2)
    assert task["department_id"] == org.hr_unit.pk
    assert set(TaskDepartmentLink.objects.filter(task_id=task["id"])
               .values_list("department_id", "kind")) == {(org.hr_unit.pk, "member"),
                                                          (org.site.pk, "origin")}
    assert task["due_date"] == vacancy.desired_start.isoformat()
    assert (vacancy.title, vacancy.department_id, vacancy.position_id, vacancy.headcount,
            vacancy.status, vacancy.requested_by) == (
        org.engineer.title, org.site.pk, org.engineer.pk, 2, "open", org.head.user_id)
    assert vacancy.requirements == "Опыт на стройке от 3 лет"


def test_a_rank_and_file_employee_is_told_who_requests_hiring(org):
    response = send("post", f"{TASKS}/tasks/", org.worker.headers, request_body(org))
    assert response.status_code == 403
    assert response.json()["detail"] == FORBIDDEN
    assert not Vacancy.objects.exists()


def test_request_block_is_checked(org):
    foreign = Position.objects.create(title="Кладовщик (подбор)", department=org.other,
                                      weight=7104)
    past = (timezone.localdate() - dt.timedelta(days=1)).isoformat()
    for extension, status in (({"position_id": foreign.pk}, 422),
                              ({"desired_start": past}, 422),
                              ({"headcount": 0}, 422)):
        response = send("post", f"{TASKS}/tasks/", org.head.headers,
                        request_body(org, **extension))
        assert response.status_code == status, (extension, response.content)
    assert not Task.objects.filter(task_type__slug="recruitment").exists()


def test_request_needs_a_recruiting_department(org):
    OrgSettings.objects.filter(key="recruitment.department_id").delete()
    response = send("post", f"{TASKS}/tasks/", org.head.headers, request_body(org))
    assert response.status_code == 409
    assert "отдел подбора" in response.json()["detail"]


def test_vacancy_is_opened_only_by_a_task(org):
    response = send("post", f"{HR}/vacancies/", org.lead.headers, {"title": "Инженер"})
    assert response.status_code == 405
    assert "Подбор сотрудника" in response.json()["detail"]


def test_task_dialog_hint_names_the_recruiting_department(org):
    rows = {row["slug"]: row for row in send("get", f"{TASKS}/task-types/",
                                              org.head.headers).json()}
    assert rows["recruitment"]["creatable"] is True
    assert org.hr_unit.name in rows["recruitment"]["hint"]
    assert rows["interview"]["creatable"] is False
    assert rows["onboarding"]["creatable"] is False


# ── реестр и права ──────────────────────────────────────────────────────────

def test_registry_is_for_recruiters_only(org, company_row):
    _task, vacancy = request_hiring(org)
    assert send("get", f"{HR}/vacancies/", org.head.headers).status_code == 403
    junior = _headers(company_row, "hr-junior", "rec-junior@rec.test")
    listed = send("get", f"{HR}/vacancies/", junior)
    assert listed.status_code == 200
    row = listed.json()["items"][0]
    assert (row["id"], row["headcount"], row["hired"], row["requested_by_name"],
            row["task"]["key"]) == (vacancy.pk, 1, 0, "Стройков Бекзат",
                                    Task.objects.get(pk=vacancy.task_id).key)
    # Область «отдел» режет реестр по отделу вакансии.
    elsewhere = _headers(company_row, "hr-middle", "rec-dept@rec.test", department=org.other)
    assert send("get", f"{HR}/vacancies/", elsewhere).json()["total"] == 0
    assert send("get", f"{HR}/vacancies/{vacancy.pk}/", elsewhere).status_code == 404


def test_vacancy_detail_and_patch(org):
    _task, vacancy = request_hiring(org, headcount=2)
    detail = send("get", f"{HR}/vacancies/{vacancy.pk}/", org.recruiter.headers).json()
    assert detail["requirements"] == "Опыт на стройке от 3 лет" and detail["applications"] == []
    new_start = (timezone.localdate() + dt.timedelta(days=45)).isoformat()
    patched = send("patch", f"{HR}/vacancies/{vacancy.pk}/", org.recruiter.headers,
                   {"headcount": 3, "desired_start": new_start})
    assert patched.status_code == 200, patched.content
    assert patched.json()["headcount"] == 3
    assert Task.objects.get(pk=vacancy.task_id).due_date.isoformat() == new_start
    # Должность — только из отдела вакансии.
    foreign = Position.objects.create(title="Кладовщик (подбор)", department=org.other,
                                      weight=7105)
    assert send("patch", f"{HR}/vacancies/{vacancy.pk}/", org.recruiter.headers,
                {"position_id": foreign.pk}).status_code == 422


# ── кандидаты ───────────────────────────────────────────────────────────────

def test_candidate_form_rules(org):
    _task, vacancy = request_hiring(org)
    base = {"vacancy_id": vacancy.pk, "last_name": "Серикбаев", "first_name": "Нурлан"}
    no_consent = send("post", f"{HR}/applications/", org.recruiter.headers,
                      {**base, "phone": "+7 701 000 00 00"})
    assert no_consent.status_code == 422 and "согласие" in no_consent.json()["detail"]
    no_contacts = send("post", f"{HR}/applications/", org.recruiter.headers,
                       {**base, "pd_consent": True})
    assert no_contacts.status_code == 422
    bad_email = send("post", f"{HR}/applications/", org.recruiter.headers,
                     {**base, "pd_consent": True, "email": "не почта"})
    assert bad_email.status_code == 422

    created = add_candidate(org, vacancy, email="nurlan@example.kz")
    assert (created["full_name"], created["status"], created["source_label"]) == (
        "Серикбаев Нурлан Ержанович", "new", "hh.kz")
    assert created["pd_consent_at"] is not None
    assert [e["kind"] for e in created["events"]] == ["created"]

    patched = send("patch", f"{HR}/applications/{created['id']}/", org.recruiter.headers,
                   {"last_name": "Серикбаев-Ли"}).json()
    assert patched["full_name"] == "Серикбаев-Ли Нурлан Ержанович"
    assert Application.objects.get(pk=created["id"]).candidate_name == patched["full_name"]


def test_candidates_registry_and_closed_vacancy(org):
    _task, vacancy = request_hiring(org)
    add_candidate(org, vacancy)
    add_candidate(org, vacancy, last_name="Ахметова", first_name="Дана", middle_name="")
    found = send("get", f"{HR}/applications/?q=Ахмет", org.recruiter.headers).json()
    assert [row["full_name"] for row in found["items"]] == ["Ахметова Дана"]
    assert send("get", f"{HR}/applications/?status=active",
                org.recruiter.headers).json()["total"] == 2
    send("post", f"{HR}/vacancies/{vacancy.pk}/cancel", org.recruiter.headers)
    refused = send("post", f"{HR}/applications/", org.recruiter.headers,
                   {"vacancy_id": vacancy.pk, "last_name": "Поздний", "first_name": "Кандидат",
                    "phone": "+7 700 1", "pd_consent": True})
    assert refused.status_code == 409


def test_only_the_lead_deletes_a_candidate_and_the_hired_stays(org):
    _task, vacancy = request_hiring(org)
    candidate = add_candidate(org, vacancy)
    url = f"{HR}/applications/{candidate['id']}/"
    assert send("delete", url, org.recruiter.headers).status_code == 403
    assert send("delete", url, org.lead.headers).status_code == 204
    assert not Application.objects.filter(pk=candidate["id"]).exists()
    assert not ApplicationEvent.objects.filter(application_id=candidate["id"]).exists()


def test_junior_reads_but_does_not_write(org, company_row):
    _task, vacancy = request_hiring(org)
    junior = _headers(company_row, "hr-junior", "rec-junior2@rec.test")
    assert send("get", f"{HR}/applications/", junior).status_code == 200
    refused = send("post", f"{HR}/applications/", junior,
                   {"vacancy_id": vacancy.pk, "last_name": "А", "first_name": "Б",
                    "phone": "1", "pd_consent": True})
    assert refused.status_code == 403


# ── настройки ───────────────────────────────────────────────────────────────

def test_settings_belong_to_the_lead(org):
    assert send("get", f"{HR}/recruitment/settings", org.recruiter.headers).json()[
        "department_name"] == org.hr_unit.name
    assert send("put", f"{HR}/recruitment/settings", org.recruiter.headers,
                {"department_id": org.site.pk}).status_code == 403
    updated = send("put", f"{HR}/recruitment/settings", org.lead.headers,
                   {"onboarding_user_id": org.lead.user_id})
    assert updated.status_code == 200, updated.content
    assert updated.json()["onboarding_user_name"] == "Кадров Тимур"
    assert updated.json()["department_id"] == org.hr_unit.pk          # не прислан — не тронут
    assert send("put", f"{HR}/recruitment/settings", org.lead.headers,
                {"department_id": 999999}).status_code == 422
    cleared = send("put", f"{HR}/recruitment/settings", org.lead.headers,
                   {"onboarding_user_id": None}).json()
    assert cleared["onboarding_user_id"] is None
