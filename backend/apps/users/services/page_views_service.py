"""Счётчик открытий страниц по шаблону (волна 6, п.4).

Одна строка ``PageViewDaily`` на «день × шаблон × компания × пользователь»;
``record`` прибавляет единицу одним ``INSERT … ON CONFLICT … DO UPDATE``
(образец — ``apps/bpp/services/core/numbering.py``): параллельные запросы
сериализует уникальный индекс, потерь нет. День — «сегодня людей»
(``platform_today``, пояс ``PLATFORM_TIME_ZONE``).

``purge`` — уборка строк старше ``RETENTION_DAYS`` (зовёт ежедневная задача
``apps.users.tasks.purge_page_views``); строка с датой ровно «сегодня − 400»
остаётся — «старше 400 дней» значит строго раньше.

Белый список шаблонов сервис НЕ проверяет: это граница ввода, она во вьюхе
(``views.record_page_view``), а сервис нужен и тестам без HTTP. Таблица живёт
в ``public`` (``users`` — общая аппка), поэтому неквалифицированное имя при
``search_path = co_<slug>, public`` попадает туда же, как у ``AuditLog``.
"""

from __future__ import annotations

from datetime import timedelta

from django.db import connection

from apps.users.models import PageViewDaily
from htqweb.platform_time import platform_today

#: Сколько дней живут строки статистики (дизайн волны 6, п.4).
RETENTION_DAYS = 400

_TABLE = PageViewDaily._meta.db_table
_UPSERT = f"""
INSERT INTO {_TABLE} (date, route, company_slug, user_id, views)
VALUES (%s, %s, %s, %s, 1)
ON CONFLICT (date, route, company_slug, user_id)
DO UPDATE SET views = {_TABLE}.views + 1
"""


def record(*, route: str, company_slug: str, user_id: int, day=None) -> None:
    """Засчитать одно открытие шаблона ``route`` (``day`` — по умолчанию сегодня)."""
    with connection.cursor() as cursor:
        cursor.execute(_UPSERT, [day or platform_today(), route, company_slug, user_id])


def purge() -> int:
    """Удалить строки с датой раньше «сегодня − ``RETENTION_DAYS``»; вернуть их число."""
    deleted, _ = PageViewDaily.objects.filter(
        date__lt=platform_today() - timedelta(days=RETENTION_DAYS)).delete()
    return deleted
