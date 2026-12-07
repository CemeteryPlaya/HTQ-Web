"""Волна 6, п.4: уборка статистики открытий страниц старше 400 дней.

Спека ``docs/plans/2026-12-07-review-fixes-wave6-spec.md`` §2.3 п.1–2,
AC-1…AC-5. ``users`` — общая аппка: расписание заводит её data-миграция
``users/0007`` (её выполняет ``migrate_shared``), а не реестр тенантной
периодики ``apps/core/periodic_tasks.py``.
"""

from __future__ import annotations

import importlib
from datetime import UTC, date, datetime

import django.apps
import pytest
from django_celery_beat.models import CrontabSchedule, PeriodicTask

from apps.core.models import ServiceStatus
from apps.core.periodic_tasks import PERIODIC_TASKS
from apps.core.services import ServiceDisabled
from apps.users.models import PageViewDaily
from apps.users.tasks import purge_page_views

TASK_NAME = "users.purge_page_views"


@pytest.fixture
def today_20261207(settings, pinned_clock):
    settings.PLATFORM_TIME_ZONE = "Asia/Almaty"
    pinned_clock(datetime(2026, 12, 7, 6, 0, tzinfo=UTC), "UTC")


def _row(day: date) -> PageViewDaily:
    return PageViewDaily.objects.create(date=day, route="/calendar",
                                        company_slug="a", user_id=1, views=1)


@pytest.mark.django_db
def test_purge_keeps_400_days(today_20261207):
    _row(date(2025, 11, 1))   # сегодня − 401
    _row(date(2025, 11, 2))   # сегодня − 400 — остаётся
    _row(date(2026, 12, 7))   # сегодня
    assert purge_page_views() == 1
    assert sorted(PageViewDaily.objects.values_list("date", flat=True)) == [
        date(2025, 11, 2), date(2026, 12, 7)]


@pytest.mark.django_db
def test_purge_refuses_when_users_disabled(today_20261207):
    _row(date(2025, 11, 1))
    ServiceStatus.objects.update_or_create(app_label="users", defaults={"enabled": False})
    with pytest.raises(ServiceDisabled):
        purge_page_views()
    assert PageViewDaily.objects.count() == 1


@pytest.mark.django_db
def test_periodic_task_row_from_migration():
    task = PeriodicTask.objects.get(name=TASK_NAME)
    assert task.task == "apps.users.tasks.purge_page_views"
    assert task.enabled
    crontab = task.crontab
    assert (crontab.minute, crontab.hour) == ("20", "3")
    assert crontab.day_of_week == crontab.day_of_month == crontab.month_of_year == "*"
    assert str(crontab.timezone) == "Asia/Almaty"


def test_task_registered_in_celery():
    from htqweb.celery import app as celery_app

    celery_app.loader.import_default_modules()
    assert "apps.users.tasks.purge_page_views" in celery_app.tasks


@pytest.mark.django_db
def test_migration_rerun_keeps_operator_choice():
    task = PeriodicTask.objects.get(name=TASK_NAME)
    operator_crontab = CrontabSchedule.objects.create(minute="0", hour="5",
                                                      timezone="Asia/Almaty")
    task.enabled = False
    task.crontab = operator_crontab
    task.save()

    migration = importlib.import_module(
        "apps.users.migrations.0007_page_views_purge_periodic_task")
    migration.create_periodic_task(django.apps.apps, None)

    task.refresh_from_db()
    assert task.enabled is False
    assert task.crontab_id == operator_crontab.id
    assert PeriodicTask.objects.filter(name=TASK_NAME).count() == 1


def test_not_in_tenant_registry():
    assert TASK_NAME not in {spec.name for spec in PERIODIC_TASKS}
