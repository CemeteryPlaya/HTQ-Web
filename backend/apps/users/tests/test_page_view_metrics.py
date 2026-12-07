"""Волна 6, п.4: метрики ``htqweb_page_*`` в ``apps/users/metrics.py``.

Спека ``docs/plans/2026-12-07-review-fixes-wave6-spec.md`` §2.3 п.3–4,
AC-6…AC-11. ``users`` — общая аппка: сборщик зовёт её ``collect()`` один раз,
метку ``company`` ставит она сама (как ``apps/access/metrics.py``), а
компании нулевой недельной сетки берёт из своих же строк, не из соседа.
"""

from __future__ import annotations

import ast
import sys
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest

from apps.users import metrics as users_metrics
from apps.users.models import PageViewDaily
from apps.users.page_routes import PAGE_ROUTES

TODAY = date(2026, 12, 7)
NEW_KEYS = ("page_views_today", "page_users_today", "page_users_week")


@pytest.fixture
def today_20261207(settings, pinned_clock):
    settings.PLATFORM_TIME_ZONE = "Asia/Almaty"
    pinned_clock(datetime(2026, 12, 7, 6, 0, tzinfo=UTC), "UTC")


def _row(company: str, route: str, user_id: int, day: date, views: int = 1):
    PageViewDaily.objects.create(company_slug=company, route=route, user_id=user_id,
                                 date=day, views=views)


def _as_dict(spec: dict) -> dict:
    return {labels: number for labels, number in spec["values"]}


@pytest.mark.django_db
def test_empty_table_has_all_keys(today_20261207):
    result = users_metrics.collect()
    for key in NEW_KEYS:
        assert result[key]["labels"] == ["company", "route"]
        assert result[key]["values"] == []
        assert result[key]["help"]
    assert result["users"]["labels"] == ["status"]
    assert result["users"]["help"] == "Учётные записи по статусам"
    assert result["users_pending_stale"]["help"] == (
        "Заявки на регистрацию, ждущие модерации дольше 48 ч")
    assert result["users_superusers"]["help"] == "Активные суперпользователи"
    assert "labels" not in result["users_pending_stale"]
    assert "labels" not in result["users_superusers"]


@pytest.mark.django_db
def test_rows_and_grid(today_20261207):
    _row("a", "/tasks/:id", 1, TODAY, views=3)
    _row("a", "/tasks/:id", 2, TODAY, views=1)
    _row("a", "/calendar", 1, TODAY - timedelta(days=1))
    _row("b", "/calendar", 3, TODAY - timedelta(days=8))

    result = users_metrics.collect()
    assert _as_dict(result["page_views_today"]) == {("a", "/tasks/:id"): 4}
    assert _as_dict(result["page_users_today"]) == {("a", "/tasks/:id"): 2}

    week = _as_dict(result["page_users_week"])
    assert week[("a", "/tasks/:id")] == 2
    assert week[("a", "/calendar")] == 1
    rows_a = {key: value for key, value in week.items() if key[0] == "a"}
    assert len(rows_a) == len(PAGE_ROUTES)
    assert all(value == 0 for key, value in rows_a.items()
               if key[1] not in ("/tasks/:id", "/calendar"))
    assert not [key for key in week if key[0] == "b"]


@pytest.mark.django_db
def test_week_border(today_20261207):
    _row("a", "/calendar", 1, TODAY - timedelta(days=6))
    _row("a", "/tasks/:id", 2, TODAY - timedelta(days=7))

    week = _as_dict(users_metrics.collect()["page_users_week"])
    assert week[("a", "/calendar")] == 1
    assert week[("a", "/tasks/:id")] == 0


@pytest.mark.django_db
@pytest.mark.parametrize("moment,today", [
    (datetime(2026, 12, 7, 18, 59, tzinfo=UTC), date(2026, 12, 7)),
    (datetime(2026, 12, 7, 19, 0, tzinfo=UTC), date(2026, 12, 8)),
])
def test_today_is_platform_day(settings, pinned_clock, moment, today):
    settings.PLATFORM_TIME_ZONE = "Asia/Almaty"
    pinned_clock(moment, "UTC")
    _row("a", "/calendar", 1, date(2026, 12, 7))
    _row("a", "/tasks/:id", 1, date(2026, 12, 8))
    expected_route = "/calendar" if today == date(2026, 12, 7) else "/tasks/:id"

    result = users_metrics.collect()
    assert _as_dict(result["page_views_today"]) == {("a", expected_route): 1}
    assert _as_dict(result["page_users_today"]) == {("a", expected_route): 1}


@pytest.mark.django_db
def test_unknown_route_not_exported_but_company_in_grid(today_20261207):
    _row("c", "/old/page", 1, TODAY)

    result = users_metrics.collect()
    for key in NEW_KEYS:
        assert not [labels for labels, _ in result[key]["values"]
                    if labels[1] == "/old/page"]
    week = _as_dict(result["page_users_week"])
    rows_c = {key: value for key, value in week.items() if key[0] == "c"}
    assert len(rows_c) == len(PAGE_ROUTES)
    assert set(rows_c.values()) == {0}


@pytest.mark.django_db
def test_query_counts(today_20261207, django_assert_num_queries):
    _row("a", "/calendar", 1, TODAY)
    with django_assert_num_queries(2):
        users_metrics._page_metrics(TODAY)
    with django_assert_num_queries(5):
        users_metrics.collect()


def test_metrics_imports_only_allowed():
    source = Path(users_metrics.__file__).read_text(encoding="utf-8")
    violations = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.ImportFrom):
            if node.level == 1:
                continue
            modules = [node.module or ""]
        elif isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        else:
            continue
        for module in modules:
            top = module.split(".")[0]
            allowed = (module == "__future__"
                       or top in sys.stdlib_module_names
                       or module == "django" or module.startswith("django.")
                       or module in ("htqweb.platform_time", "htqweb.fallback"))
            if not allowed:
                violations.append(module)
    assert violations == []


@pytest.mark.django_db
def test_collect_all_and_export(today_20261207):
    from apps.core import metrics as business

    _row("a", "/calendar", 1, TODAY)
    values = business.collect_all()
    assert set(NEW_KEYS) <= set(values["users"])

    business.store(values)
    business.refresh()
    families = {family.name: family
                for family in business.BusinessMetricsCollector().collect()}
    for key in NEW_KEYS:
        family = families[f"htqweb_{key}"]
        assert family.samples, key
        for sample in family.samples:
            assert set(sample.labels) == {"company", "route"}


@pytest.mark.django_db
def test_page_metrics_failure_keeps_user_metrics(today_20261207, fallback_log_mode, monkeypatch):
    """Сбой метрик страниц (нет таблицы — миграции не прошли) не гасит прежние
    метрики ``users``: ключи страниц остаются, но пустыми, а подмена идёт
    через ``fallback`` — в строгом режиме это отказ, в боевом — строка в лог."""
    from django.db import ProgrammingError

    def broken(*args, **kwargs):
        raise ProgrammingError('relation "users_pageviewdaily" does not exist')

    monkeypatch.setattr(PageViewDaily.objects, "filter", broken)
    result = users_metrics.collect()
    assert {"users", "users_pending_stale", "users_superusers"} <= result.keys()
    for key in ("page_views_today", "page_users_today", "page_users_week"):
        assert result[key]["values"] == []


@pytest.mark.django_db
def test_page_metrics_failure_is_not_silent_in_strict_mode(today_20261207, monkeypatch):
    from django.db import ProgrammingError

    from htqweb.fallback import FallbackNotAllowed

    def broken(*args, **kwargs):
        raise ProgrammingError("boom")

    monkeypatch.setattr(PageViewDaily.objects, "filter", broken)
    with pytest.raises(FallbackNotAllowed):
        users_metrics.collect()
