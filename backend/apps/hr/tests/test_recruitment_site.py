"""Объект вакансии (26.11): где будет работать принятый.

Руководитель указывает его в заявке на подбор (или оставляет ЦО), рекрутер
правит в вакансии; объект виден в вакансии и на карточке задачи, попадает в
описание задачи «Выход сотрудника» и в форму карточки принятого. На закрытый
объект не набирают — заявка и смена объекта на закрытый отклоняются.
"""
from __future__ import annotations

import datetime as dt

import pytest
from django.utils import timezone

from apps.tasks import interface as tasks
from apps.tasks.models import Task

from .recruitment_fixtures import (
    HR, TASKS, add_candidate, make_rec_org, request_body, request_hiring, send, stage,
)

pytestmark = pytest.mark.django_db


@pytest.fixture
def org(company_row):
    return make_rec_org(company_row)


def test_request_carries_the_site_to_the_vacancy_and_the_new_card(org):
    site = tasks.create_site(name="Аккудук", region="Кыргызстан")["id"]
    _task, vacancy = request_hiring(org, site_id=site)
    assert vacancy.site_id == site

    listed = send("get", f"{HR}/vacancies/", org.recruiter.headers).json()["items"]
    assert next(v for v in listed if v["id"] == vacancy.pk)["site_name"] == "Аккудук"
    card = send("get", f"{HR}/vacancies/{vacancy.pk}/", org.recruiter.headers).json()
    assert (card["site_id"], card["site_name"]) == (site, "Аккудук")

    candidate = add_candidate(org, vacancy)
    start = (timezone.localdate() + dt.timedelta(days=12)).isoformat()
    onboarding_id = stage(org, candidate["id"], "hired", start_date=start).json()["onboarding_task_id"]
    assert ", объект — Аккудук." in Task.objects.get(pk=onboarding_id).description
    block = send("get", f"{TASKS}/tasks/{onboarding_id}/", org.lead.headers).json()["extension"]
    assert block["prefill"]["site_id"] == site


def test_request_without_site_means_head_office(org):
    _task, vacancy = request_hiring(org)
    assert vacancy.site_id is None
    card = send("get", f"{HR}/vacancies/{vacancy.pk}/", org.recruiter.headers).json()
    assert card["site_name"] is None


def test_closed_or_unknown_site_is_refused_in_the_request(org):
    closed = tasks.create_site(name="Закрытая ТЭЦ", status="closed")["id"]
    refused = send("post", f"{TASKS}/tasks/", org.head.headers, request_body(org, site_id=closed))
    assert refused.status_code == 422 and "закрыт" in refused.json()["detail"]
    unknown = send("post", f"{TASKS}/tasks/", org.head.headers, request_body(org, site_id=999_999))
    assert unknown.status_code == 422 and unknown.json()["detail"] == "Объект не найден"


def test_recruiter_moves_the_vacancy_to_another_site(org):
    first = tasks.create_site(name="Аккудук")["id"]
    second = tasks.create_site(name="Экибастуз")["id"]
    closed = tasks.create_site(name="Закрытая ТЭЦ", status="closed")["id"]
    _task, vacancy = request_hiring(org, site_id=first)
    url = f"{HR}/vacancies/{vacancy.pk}/"

    moved = send("patch", url, org.recruiter.headers, {"site_id": second})
    assert moved.status_code == 200, moved.content
    assert moved.json()["site_name"] == "Экибастуз"
    assert send("patch", url, org.recruiter.headers, {"site_id": closed}).status_code == 422
    office = send("patch", url, org.recruiter.headers, {"site_id": None})
    assert office.status_code == 200 and office.json()["site_id"] is None

    # Уже стоящий у вакансии объект закрыли — правка других полей проходит.
    send("patch", url, org.recruiter.headers, {"site_id": second})
    tasks.update_site(second, {"status": "closed"})
    kept = send("patch", url, org.recruiter.headers, {"site_id": second, "headcount": 2})
    assert kept.status_code == 200, kept.content
