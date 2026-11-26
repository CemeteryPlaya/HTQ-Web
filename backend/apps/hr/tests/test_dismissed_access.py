"""Уволенный теряет права должности и вход в компанию (аудит связей 25.11).

Права и вход закрываются со СЛЕДУЮЩЕГО дня после даты увольнения — день
увольнения последний рабочий. Членство не отзывается (решение 16.10):
вход запирает кадровая карточка компании запроса, поэтому вновь принятый
(вторая, работающая карточка) входит снова без суперпользователя.
"""
from __future__ import annotations

import datetime

import pytest
from django.test import Client

from apps.access import interface as access
from apps.access.models import ScopeKind
from apps.companies.models import Company, CompanyMembership
from apps.hr import interface as hr
from apps.hr.models import Employee, EmployeeStatus
from htqweb.authn.jwt import issue_token_pair
from htqweb.platform_time import platform_today

from .conftest import make_user

TOKEN = "/api/users/v1/token/"
REFRESH = "/api/users/v1/token/refresh/"
PASSWORD = "S3cret!Pass1"


def _dismiss(employee: Employee, on: datetime.date | None) -> None:
    employee.status = EmployeeStatus.TERMINATED
    employee.termination_date = on
    employee.save(update_fields=["status", "termination_date"])


def _login(user, company: str):
    return Client().post(TOKEN, data={"email": user.email, "password": PASSWORD},
                         content_type="application/json", HTTP_X_HTQ_COMPANY=company)


@pytest.fixture
def member(company_row, account):
    CompanyMembership.objects.create(
        user_id=account.id, company=Company.objects.get(slug=company_row))
    return account


@pytest.fixture
def hr_lead_position(company_row, position):
    access.ensure_position_role(company_row, position.id, "hr-lead", ScopeKind.COMPANY)
    return position


# ── права ─────────────────────────────────────────────────────────────────


def test_dismissed_employee_loses_position_roles_after_termination_date(
        company_row, member, employee, hr_lead_position):
    assert access.permission_level(member, "hr", company_row) == "admin"

    _dismiss(employee, platform_today() - datetime.timedelta(days=1))

    assert access.permission_level(member, "hr", company_row) == "none"


def test_last_working_day_keeps_the_roles(company_row, member, employee, hr_lead_position):
    _dismiss(employee, platform_today())

    assert access.permission_level(member, "hr", company_row) == "admin"


def test_dismissed_without_date_loses_roles_at_once(
        company_row, member, employee, hr_lead_position):
    _dismiss(employee, None)

    assert access.permission_level(member, "hr", company_row) == "none"


# ── вход ──────────────────────────────────────────────────────────────────


def test_dismissed_employee_cannot_log_in(company_row, member, employee):
    _dismiss(employee, datetime.date(2026, 1, 15))

    resp = _login(member, company_row)

    assert resp.status_code == 403
    body = resp.json()
    assert body["code"] == "employee_dismissed"
    assert "15.01.2026" in body["detail"]


def test_dismissed_employee_cannot_refresh(company_row, member, employee):
    refresh = issue_token_pair(member, company_slug=company_row)["refresh"]
    _dismiss(employee, datetime.date(2026, 1, 15))

    resp = Client().post(REFRESH, data={"refresh": refresh},
                         content_type="application/json", HTTP_X_HTQ_COMPANY=company_row)

    assert resp.status_code == 403
    assert resp.json()["code"] == "employee_dismissed"


def test_employee_logs_in_on_the_last_working_day(company_row, member, employee):
    _dismiss(employee, platform_today())

    assert _login(member, company_row).status_code == 200


def test_rehired_person_logs_in_again(company_row, member, employee):
    """Повторный приём — та же карточка снова «Активен»: вход возвращается сам."""
    _dismiss(employee, datetime.date(2025, 1, 31))
    assert _login(member, company_row).status_code == 403

    employee.status = EmployeeStatus.ACTIVE
    employee.termination_date = None
    employee.save(update_fields=["status", "termination_date"])

    assert _login(member, company_row).status_code == 200


def test_account_without_card_logs_in_by_membership(company_row):
    """Директор холдинга, подрядчик, служебная учётка: карточки нет — решает членство."""
    user = make_user("contractor@htq.test")
    CompanyMembership.objects.create(user_id=user.id, company=Company.objects.get(slug=company_row))

    assert _login(user, company_row).status_code == 200


def test_superuser_is_never_locked_out(company_row, member, employee):
    member.is_superuser = True
    member.save(update_fields=["is_superuser"])
    _dismiss(employee, datetime.date(2026, 1, 15))

    assert _login(member, company_row).status_code == 200
