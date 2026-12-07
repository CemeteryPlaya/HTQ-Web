"""Celery-задачи аппки ``users``.

``purge_page_views`` — ежедневная уборка статистики открытий страниц старше
400 дней (волна 6, п.4). Расписание (03:20 по Алматы) заводит data-миграция
``users/0007_page_views_purge_periodic_task``: ``users`` — общая аппка, её
миграции выполняет ``migrate_shared``, поэтому в реестр тенантной периодики
``apps/core/periodic_tasks.py`` задача не входит.
"""

from celery import shared_task

from apps.core.services import require_service
from apps.users.services import page_views_service


@shared_task
def purge_page_views() -> int:
    """Удалить строки ``PageViewDaily`` раньше «сегодня − 400 дней»; вернуть их число."""
    require_service("users")
    return page_views_service.purge()
