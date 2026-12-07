"""Волна 6, п.4: ``POST users/v1/page-views`` — дневной счётчик открытий страниц.

Спека ``docs/plans/2026-12-07-review-fixes-wave6-spec.md`` §2.2, AC-1…AC-16,
AC-18 (зеркало списка AC-17 — ``test_page_routes_mirror.py``).

Ручка — самообслуживание (``auth="jwt"`` без гейта модуля, реестр
``apps.access.self_service`` с причиной ``self``), поэтому ролей пользователю
не выдаётся. Компания — ``company_row`` (строка реестра без схемы: ``users``
живёт в ``public``), токен выдан на неё.
"""

from __future__ import annotations

import importlib
import json
import logging
import threading
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from django.core.management import call_command
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext

from apps.access.self_service import SELF_SERVICE
from apps.companies.models import Company, CompanyKind, CompanyStatus
from apps.users.models import AuditLog, PageViewDaily, User, UserStatus
from apps.users.services import page_views_service
from htqweb import ratelimit
from htqweb.authn.jwt import issue_token_pair

BASE = "/api/users/v1"
TABLE = "users_pageviewdaily"


@pytest.fixture
def client():
    return Client()


def _mk(username: str, **flags) -> User:
    user = User.objects.create(username=username, email=f"{username}@htq.test",
                               password="x", status=UserStatus.ACTIVE,
                               first_name="Имя", last_name="Фамилия", **flags)
    user.set_password("S3cret!")
    user.save()
    return user


@pytest.fixture
def plain(company_row):
    return _mk("plain")


def headers(user: User, slug: str) -> dict:
    """Заголовки как их ставит шлюз: слаг компании + токен, выданный на неё."""
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _post(client: Client, body, path: str = "page-views", **hdr):
    data = body if isinstance(body, str) else json.dumps(body)
    return client.post(f"{BASE}/{path}", data=data,
                       content_type="application/json", **hdr)


def _rows():
    return list(PageViewDaily.objects.values_list(
        "date", "route", "company_slug", "user_id", "views"))


# ── AC-1…AC-4: запись ──────────────────────────────────────────────────────


@pytest.mark.django_db
def test_records_route_and_returns_204(client, company_row, plain, pinned_clock):
    hdr = headers(plain, company_row)
    # Часы закреплены: иначе запрос и ожидание могли бы разойтись в полночь по Алматы.
    pinned_clock(datetime(2026, 12, 7, 6, 0, tzinfo=UTC), "UTC")
    resp = _post(client, {"route": "/tasks/:id"}, **hdr)
    assert resp.status_code == 204
    assert resp.content == b""
    assert _rows() == [(date(2026, 12, 7), "/tasks/:id", company_row, plain.id, 1)]


@pytest.mark.django_db
def test_second_view_increments(client, company_row, plain, pinned_clock):
    hdr = headers(plain, company_row)
    pinned_clock(datetime(2026, 12, 7, 6, 0, tzinfo=UTC), "UTC")
    assert _post(client, {"route": "/tasks/:id"}, **hdr).status_code == 204
    assert _post(client, {"route": "/tasks/:id"}, **hdr).status_code == 204
    assert _rows() == [(date(2026, 12, 7), "/tasks/:id", company_row, plain.id, 2)]

    other = _mk("other")
    assert _post(client, {"route": "/calendar"}, **hdr).status_code == 204
    assert _post(client, {"route": "/tasks/:id"},
                 **headers(other, company_row)).status_code == 204
    pinned_clock(datetime(2026, 12, 8, 6, 0, tzinfo=UTC), "UTC")
    assert _post(client, {"route": "/tasks/:id"}, **hdr).status_code == 204

    assert sorted(_rows()) == sorted([
        (date(2026, 12, 7), "/tasks/:id", company_row, plain.id, 2),
        (date(2026, 12, 7), "/calendar", company_row, plain.id, 1),
        (date(2026, 12, 7), "/tasks/:id", company_row, other.id, 1),
        (date(2026, 12, 8), "/tasks/:id", company_row, plain.id, 1),
    ])


@pytest.mark.django_db
@pytest.mark.parametrize("moment,expected", [
    (datetime(2026, 12, 7, 18, 59, tzinfo=UTC), date(2026, 12, 7)),
    (datetime(2026, 12, 7, 19, 0, tzinfo=UTC), date(2026, 12, 8)),
])
def test_day_is_platform_day(client, company_row, plain, settings, pinned_clock,
                             moment, expected):
    settings.PLATFORM_TIME_ZONE = "Asia/Almaty"
    pinned_clock(moment, "UTC")
    resp = _post(client, {"route": "/calendar"}, **headers(plain, company_row))
    assert resp.status_code == 204
    assert [row[0] for row in _rows()] == [expected]


@pytest.mark.django_db
@pytest.mark.parametrize("path", ["page-views", "page-views/"])
def test_both_spellings(client, company_row, plain, path):
    resp = _post(client, {"route": "/calendar"}, path=path,
                 **headers(plain, company_row))
    assert resp.status_code == 204
    assert len(_rows()) == 1


# ── AC-5, AC-6: без записи ─────────────────────────────────────────────────


@pytest.mark.django_db
@pytest.mark.parametrize("route", ["/tasks/123", "/nope", "/bpp/*",
                                   "/supplier/:token", "/tasks"])
def test_unknown_route_writes_nothing(client, company_row, plain, monkeypatch, route):
    hdr = headers(plain, company_row)
    spy = MagicMock()
    monkeypatch.setattr(page_views_service, "record", spy)
    with CaptureQueriesContext(connection) as ctx:
        resp = _post(client, {"route": route}, **hdr)
    assert resp.status_code == 204
    for query in ctx.captured_queries:
        assert TABLE not in query["sql"]
        assert not query["sql"].lstrip().upper().startswith("INSERT")
    spy.assert_not_called()
    assert _rows() == []


@pytest.mark.django_db
@pytest.mark.parametrize("with_company_claim", [True, False])
def test_without_company_header_writes_nothing(client, company_row, plain,
                                               with_company_claim):
    pair = (issue_token_pair(plain, company_slug=company_row) if with_company_claim
            else issue_token_pair(plain))
    resp = _post(client, {"route": "/calendar"},
                 HTTP_AUTHORIZATION=f"Bearer {pair['access']}")
    assert resp.status_code == 204
    assert _rows() == []


# ── AC-7, AC-8, AC-13: отказы границы ──────────────────────────────────────


@pytest.mark.django_db
def test_anonymous_and_refresh_token_rejected(client, company_row, plain):
    resp = _post(client, {"route": "/calendar"}, HTTP_X_HTQ_COMPANY=company_row)
    assert resp.status_code == 401

    refresh = issue_token_pair(plain, company_slug=company_row)["refresh"]
    resp = _post(client, {"route": "/calendar"}, HTTP_X_HTQ_COMPANY=company_row,
                 HTTP_AUTHORIZATION=f"Bearer {refresh}")
    assert resp.status_code == 401
    assert _rows() == []


@pytest.mark.django_db
def test_token_of_other_company_forbidden(client, company_row, plain):
    other = Company.objects.create(slug="t-other-row", name="Другая компания",
                                   kind=CompanyKind.SERVICE)
    token = issue_token_pair(plain, company_slug=other.slug)["access"]
    resp = _post(client, {"route": "/calendar"}, HTTP_X_HTQ_COMPANY=company_row,
                 HTTP_AUTHORIZATION=f"Bearer {token}")
    assert resp.status_code == 403
    assert _rows() == []


@pytest.mark.django_db
def test_archived_company_forbidden(client, company_row, plain):
    # До первого запроса теста: резолв метки хоста кэшируется на 5 с.
    Company.objects.filter(slug=company_row).update(status=CompanyStatus.ARCHIVED)
    resp = _post(client, {"route": "/calendar"}, **headers(plain, company_row))
    assert resp.status_code == 403
    assert resp.json()["code"] == "company_archived"
    assert _rows() == []


# ── AC-9: тело ──────────────────────────────────────────────────────────────


@pytest.mark.django_db
@pytest.mark.parametrize("body", [{}, {"route": ""}, {"route": "x" * 201},
                                  {"route": 5}, "not json"],
                         ids=["empty", "blank", "too-long", "number", "not-json"])
def test_invalid_body_422(client, company_row, plain, body):
    resp = _post(client, body, **headers(plain, company_row))
    assert resp.status_code == 422
    assert _rows() == []


@pytest.mark.django_db
def test_extra_keys_ignored(client, company_row, plain):
    resp = _post(client, {"route": "/calendar", "extra": 1},
                 **headers(plain, company_row))
    assert resp.status_code == 204
    assert len(_rows()) == 1


# ── AC-10: лимит ────────────────────────────────────────────────────────────


@pytest.mark.django_db
def test_rate_limit(client, company_row, plain, settings, monkeypatch):
    T = 1_765_000_050.0  # внутри минутного окна, начатого в 1_765_000_020
    clock = {"t": T}
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: clock["t"]))
    settings.USERS_PAGE_VIEW_LIMIT = 3
    hdr = headers(plain, company_row)

    def views_of(user):
        return PageViewDaily.objects.get(route="/calendar", user_id=user.id).views

    for _ in range(3):
        assert _post(client, {"route": "/calendar"}, **hdr).status_code == 204
    assert views_of(plain) == 3

    resp = _post(client, {"route": "/calendar"}, **hdr)
    assert resp.status_code == 429
    assert resp.json()["code"] == "rate_limited"
    assert int(resp["Retry-After"]) >= 1
    assert views_of(plain) == 3

    # шаблон не из списка не пишет — и лимит его не считает
    assert _post(client, {"route": "/nope"}, **hdr).status_code == 204

    other = _mk("other")
    assert _post(client, {"route": "/calendar"},
                 **headers(other, company_row)).status_code == 204
    assert views_of(other) == 1

    clock["t"] = T + 60
    assert _post(client, {"route": "/calendar"}, **hdr).status_code == 204
    assert views_of(plain) == 4


# ── AC-11: гонка ────────────────────────────────────────────────────────────


@pytest.mark.django_db(transaction=True)
def test_concurrent_upserts_do_not_lose_views():
    barrier = threading.Barrier(2, timeout=10)
    errors: list[BaseException] = []

    def worker():
        try:
            barrier.wait()
            for _ in range(20):
                page_views_service.record(route="/calendar", company_slug="t-race",
                                          user_id=1, day=date(2026, 12, 7))
        except BaseException as exc:  # noqa: BLE001 — поднимем в главном потоке
            errors.append(exc)
        finally:
            connection.close()

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert _rows() == [(date(2026, 12, 7), "/calendar", "t-race", 1, 40)]


# ── AC-12: методы ───────────────────────────────────────────────────────────


@pytest.mark.django_db
@pytest.mark.parametrize("method", ["get", "put"])
def test_other_methods_405(client, company_row, plain, method):
    resp = getattr(client, method)(f"{BASE}/page-views", **headers(plain, company_row))
    assert resp.status_code == 405


# ── AC-14…AC-16: таблица, реестр, миграции ─────────────────────────────────


@pytest.mark.django_db
def test_table_constraints():
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT tc.constraint_name, tc.constraint_type
              FROM information_schema.table_constraints tc
             WHERE tc.table_schema = 'public' AND tc.table_name = %s
            """, [TABLE])
        constraints = cursor.fetchall()
        cursor.execute(
            """
            SELECT column_name FROM information_schema.key_column_usage
             WHERE table_schema = 'public' AND table_name = %s
               AND constraint_name = 'uq_users_page_view_daily'
            """, [TABLE])
        unique_columns = {row[0] for row in cursor.fetchall()}
        cursor.execute(
            """
            SELECT column_default FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = %s AND column_name = 'views'
            """, [TABLE])
        (views_default,) = cursor.fetchone()

    assert ("uq_users_page_view_daily", "UNIQUE") in constraints
    assert unique_columns == {"date", "route", "company_slug", "user_id"}
    assert views_default == "1"
    assert not [name for name, kind in constraints if kind == "FOREIGN KEY"]


def test_registered_as_self_service():
    assert SELF_SERVICE["users"]["record_page_view"] == "self"


@pytest.mark.django_db
def test_migrations_in_sync():
    call_command("makemigrations", "users", "--check", "--dry-run", verbosity=0)
    migration = importlib.import_module("apps.users.migrations.0006_pageviewdaily")
    kinds = {type(op).__name__ for op in migration.Migration.operations}
    assert "CreateModel" in kinds
    assert kinds <= {"CreateModel", "AddConstraint"}


# ── AC-18: без журнала ──────────────────────────────────────────────────────


@pytest.mark.django_db
def test_view_does_not_log(client, company_row, plain, caplog):
    hdr = headers(plain, company_row)
    caplog.set_level(logging.DEBUG, logger="apps.users")
    resp = _post(client, {"route": "/calendar"}, **hdr)
    assert resp.status_code == 204
    assert [r for r in caplog.records if r.name.startswith("apps.users")] == []
    assert AuditLog.objects.count() == 0
