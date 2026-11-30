"""``companies.interface.login_members`` (волна 2, R2.3а, спека §2.3 п.13а).

Участники компании со входом (``login_allowed=True``) и действующей
учёткой, с краткими данными — чтобы сосед (поиск получателей файла отдела)
не звал второй ``get_users_brief``.
"""
from __future__ import annotations

import pytest

from apps.companies import interface as companies
from apps.companies.models import Company, CompanyKind, CompanyMembership
from apps.users.models import User, UserStatus


def _user(username: str, *, status=UserStatus.ACTIVE, first="", last="") -> User:
    return User.objects.create(
        username=username, email=f"{username}@htq.test", password="x", status=status,
        first_name=first, last_name=last,
    )


@pytest.fixture
def company(db):
    return Company.objects.create(slug="t-login-members", name="Компания",
                                  kind=CompanyKind.SERVICE)


@pytest.mark.django_db
def test_login_members_keys_and_filter(company):
    member = _user("member", first="Иван", last="Иванов")
    no_login = _user("no-login")
    inactive = _user("inactive", status=UserStatus.SUSPENDED)
    _user("stranger")
    CompanyMembership.objects.create(company=company, user_id=member.id, login_allowed=True)
    CompanyMembership.objects.create(company=company, user_id=no_login.id, login_allowed=False)
    CompanyMembership.objects.create(company=company, user_id=inactive.id, login_allowed=True)

    rows = companies.login_members(company.slug)

    assert [r["user_id"] for r in rows] == [member.id]
    (row,) = rows
    assert set(row) == {"user_id", "username", "full_name", "email"}
    assert row["username"] == "member"
    assert row["email"] == "member@htq.test"
    assert "Иван" in row["full_name"] and "Иванов" in row["full_name"]


@pytest.mark.django_db
def test_login_members_sorted_and_unknown_company(company):
    users = [_user(f"u{i}") for i in range(4)]
    # is_default у последнего — list_memberships ставит такие строки первыми;
    # login_members обязана отдать порядок по user_id.
    for i, u in enumerate(reversed(users)):
        CompanyMembership.objects.create(company=company, user_id=u.id, login_allowed=True,
                                         is_default=(i == 0))

    ids = [r["user_id"] for r in companies.login_members(company.slug)]

    assert ids == sorted(u.id for u in users)
    assert companies.login_members("no-such") == []
