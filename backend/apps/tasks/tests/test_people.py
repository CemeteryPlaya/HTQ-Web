"""Поиск людей для окна карточки (этап S2): только действующие участники
текущей компании — исполнителем задачи не назначить человека без входа в неё.
"""

from __future__ import annotations

import datetime as dt

import pytest
from django.test import Client

from apps.companies import interface as companies
from apps.core.models import ServiceStatus
from apps.hr.models import Department, Employee, Position
from apps.users.models import User, UserStatus

from .helpers import BASE, COMPANY, token
from .org_fixtures import EMP_IT, as_user, make_org

pytestmark = pytest.mark.django_db


def _user(username, last_name, status=UserStatus.ACTIVE):
    return User.objects.create(username=username, email=f"{username}@htq.test", password="x",
                               first_name="Ерлан", last_name=last_name, status=status)


def test_only_active_company_members_are_found():
    make_org()
    headers = as_user(EMP_IT)                    # заводит компанию запроса
    member = _user("kb-member", "Сапаров")
    outsider = _user("kb-outsider", "Чужой")
    suspended = _user("kb-suspended", "Отключённый", status=UserStatus.SUSPENDED)
    for user in (member, suspended):
        companies.grant_membership(COMPANY, user.pk)
    body = Client().get(f"{BASE}/people", {"query": "Ерлан"}, **headers).json()
    ids = {row["id"] for row in body}
    assert member.pk in ids
    assert outsider.pk not in ids and suspended.pk not in ids


def test_ids_return_names_of_active_members_only():
    make_org()
    headers = as_user(EMP_IT)
    member = _user("kb-picked", "Выбранный")
    outsider = _user("kb-gone", "Ушедший")
    companies.grant_membership(COMPANY, member.pk)
    body = Client().get(f"{BASE}/people", {"ids": f"{member.pk},{outsider.pk},x"}, **headers).json()
    assert [row["id"] for row in body] == [member.pk]
    assert body[0]["full_name"]


def test_short_query_returns_nothing():
    make_org()
    assert Client().get(f"{BASE}/people", {"query": "Е"}, **as_user(EMP_IT)).json() == []


# ── карточка человека (волна 1 доработок, п.10): ?ids= с аватаром и кадрами ──
# make_org() здесь не зовётся: он заводит кадровые карточки на фиксированные
# user_id, а pk учёток теста — автоинкремент; совпадение дало бы чужую карточку.

AVATAR = "/api/media/v1/files/11111111-2222-3333-4444-555555555555"


def _card(user):
    it = Department.objects.create(name="ИТ", path="pp_it")
    eng = Position.objects.create(title="Инженер", department=it, weight=10)
    return Employee.objects.create(last_name="Сапаров", first_name="Ерлан",
                                   email=f"{user.username}@hr.test", department=it,
                                   position=eng, hire_date=dt.date(2024, 1, 9),
                                   user_id=user.pk)


def test_ids_carry_position_department_avatar():
    headers = as_user(EMP_IT)
    member = _user("kb-card", "Сапаров")
    User.objects.filter(pk=member.pk).update(avatar_url=AVATAR)
    companies.grant_membership(COMPANY, member.pk)
    _card(member)

    body = Client().get(f"{BASE}/people", {"ids": str(member.pk)}, **headers).json()

    assert body == [{"id": member.pk, "full_name": body[0]["full_name"],
                     "email": "kb-card@htq.test", "username": "kb-card",
                     "avatar_url": AVATAR, "position": "Инженер", "department": "ИТ"}]
    assert body[0]["full_name"]


def test_query_search_shape_unchanged():
    headers = as_user(EMP_IT)
    member = _user("kb-shape", "Формов")
    companies.grant_membership(COMPANY, member.pk)

    body = Client().get(f"{BASE}/people", {"query": "Ерлан"}, **headers).json()

    assert body and all(set(row) == {"id", "full_name", "email", "username"} for row in body)


def test_ids_without_hr_card():
    headers = as_user(EMP_IT)
    member = _user("kb-nocard", "Безкарточный")
    companies.grant_membership(COMPANY, member.pk)

    body = Client().get(f"{BASE}/people", {"ids": str(member.pk)}, **headers).json()

    assert [row["id"] for row in body] == [member.pk]
    assert body[0]["position"] is None and body[0]["department"] is None
    assert body[0]["avatar_url"] is None


def test_ids_work_when_hr_disabled():
    headers = as_user(EMP_IT)
    member = _user("kb-nohr", "Безкадров")
    companies.grant_membership(COMPANY, member.pk)
    _card(member)
    ServiceStatus.objects.update_or_create(app_label="hr", defaults={"enabled": False})

    resp = Client().get(f"{BASE}/people", {"ids": str(member.pk)}, **headers)

    assert resp.status_code == 200
    row = resp.json()[0]
    assert row["full_name"]
    assert row["position"] is None and row["department"] is None


def test_ids_without_company_context_skip_hr(monkeypatch):
    user = _user("kb-bare", "Голый")
    calls = []
    monkeypatch.setattr("apps.hr.interface.people_cards",
                        lambda ids: calls.append(ids) or {})

    resp = Client().get(f"{BASE}/people", {"ids": str(user.pk)},
                        HTTP_AUTHORIZATION=f"Bearer {token(is_superuser=True)}")

    assert resp.status_code == 200
    assert calls == []
    row = resp.json()[0]
    assert row["full_name"]
    assert row["position"] is None and row["department"] is None
