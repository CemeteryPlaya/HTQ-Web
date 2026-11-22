"""Общие заготовки тестов рекрутинга (``test_recruitment*.py``).

Оргструктура: «Отдел кадров» — отдел подбора (настройка рекрутинга), его
рекрутер с ролью ``hr-middle``; «Стройка» — её глава ставит заявку на
подбор, там же рядовой сотрудник; руководитель кадров ``hr-lead``. Все —
с учётками, ролью ``employee-basic`` (модуль задач) и кадровыми карточками:
без карточки нет ни главы отдела, ни проводящего собеседование.

Не ``test_*.py`` — pytest не собирает (``python_files = test_*.py``).
"""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import dataclass

from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.hr.models import Department, Employee, OrgSettings, Position, Vacancy
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

HR = "/api/hr/v1"
TASKS = "/api/tasks/v1"


@dataclass
class Person:
    user_id: int
    employee: Employee
    headers: dict


@dataclass
class RecOrg:
    slug: str
    hr_unit: Department
    site: Department
    other: Department
    engineer: Position
    head: Person
    worker: Person
    recruiter: Person
    lead: Person


def _person(slug: str, email: str, name: str, department: Department, position: Position,
            roles: tuple[str, ...]) -> Person:
    user = make_user(email)
    last, first = name.split()
    employee = Employee.objects.create(
        user_id=user.id, first_name=first, last_name=last, email=email,
        department=department, position=position, hire_date=dt.date(2024, 1, 9))
    for code in roles:
        RoleAssignment.objects.create(company_slug=slug, user_id=user.id,
                                      role=Role.objects.get(code=code),
                                      scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return Person(user.id, employee,
                  {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"})


def make_rec_org(slug: str, *, configure: bool = True) -> RecOrg:
    hr_unit = Department.objects.create(name="Отдел кадров (подбор)", path="rec-hr")
    site = Department.objects.create(name="Стройка (подбор)", path="rec-site")
    other = Department.objects.create(name="Склад (подбор)", path="rec-store")
    hr_pos = Position.objects.create(title="Рекрутер (подбор)", department=hr_unit, weight=7101)
    engineer = Position.objects.create(title="Инженер ПТО (подбор)", department=site,
                                       weight=7102)
    head_pos = Position.objects.create(title="Начальник стройки (подбор)", department=site,
                                       weight=7103)
    head = _person(slug, "rec-head@rec.test", "Стройков Бекзат", site, head_pos,
                   ("employee-basic",))
    worker = _person(slug, "rec-worker@rec.test", "Рабочев Асхат", site, engineer,
                     ("employee-basic",))
    recruiter = _person(slug, "rec-recruiter@rec.test", "Подборова Алия", hr_unit, hr_pos,
                        ("employee-basic", "hr-middle"))
    lead = _person(slug, "rec-lead@rec.test", "Кадров Тимур", hr_unit, hr_pos,
                   ("employee-basic", "hr-lead"))
    site.manager = head.employee
    site.save(update_fields=["manager"])
    # Руководитель кадров — глава отдела подбора: двигает заявки на его доске.
    hr_unit.manager = lead.employee
    hr_unit.save(update_fields=["manager"])
    if configure:
        OrgSettings.objects.update_or_create(key="recruitment.department_id",
                                             defaults={"value": str(hr_unit.pk)})
    return RecOrg(slug, hr_unit, site, other, engineer, head, worker, recruiter, lead)


def send(method: str, url: str, headers: dict, body: dict | None = None):
    client = Client()
    if body is None:
        return getattr(client, method)(url, **headers)
    return getattr(client, method)(url, data=json.dumps(body),
                                   content_type="application/json", **headers)


def request_body(org: RecOrg, **extension) -> dict:
    block = {"position_id": org.engineer.pk, "department_id": org.site.pk, "headcount": 1,
             "desired_start": (timezone.localdate() + dt.timedelta(days=30)).isoformat(),
             "requirements": "Опыт на стройке от 3 лет", **extension}
    return {"summary": "Подбор: инженер ПТО", "task_type": "recruitment", "extension": block}


def request_hiring(org: RecOrg, **extension) -> tuple[dict, Vacancy]:
    """Глава стройки ставит заявку; вернуть (задача из ответа, вакансия)."""
    response = send("post", f"{TASKS}/tasks/", org.head.headers, request_body(org, **extension))
    assert response.status_code == 201, response.content
    task = response.json()
    return task, Vacancy.objects.get(task_id=task["id"])


def add_candidate(org: RecOrg, vacancy: Vacancy, *, headers: dict | None = None,
                  **fields) -> dict:
    body = {"vacancy_id": vacancy.pk, "last_name": "Серикбаев", "first_name": "Нурлан",
            "middle_name": "Ержанович", "phone": "+7 701 555 11 22", "source": "hh",
            "pd_consent": True, **fields}
    response = send("post", f"{HR}/applications/", headers or org.recruiter.headers, body)
    assert response.status_code == 201, response.content
    return response.json()


def stage(org: RecOrg, application_id: int, status: str, *, headers: dict | None = None,
          **fields):
    return send("post", f"{HR}/applications/{application_id}/stage",
                headers or org.recruiter.headers, {"status": status, **fields})
