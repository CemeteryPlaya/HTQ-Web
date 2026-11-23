"""«Сегодня» людей — дата в ``PLATFORM_TIME_ZONE`` (Алматы), а не в UTC.

``TIME_ZONE`` Django — ``"UTC"`` (хранение), и ``timezone.localdate()`` даёт
дату UTC. Для дат, которые человек пишет руками и сверяет со своим
календарём — приказ «с сегодня», приёмка «сегодня», срок действия
предложения, — это другой день с 00:00 до 05:00 по Алматы: приказ «с 22.11»
не действовал до пяти утра, а приёмка «сегодня» отклонялась как «в будущем»
(ревью связности, M-02).

Живёт в ``htqweb``, а не в аппке: нужна ``hr``, ``tender`` и соседям, а
лезть к чужой аппке напрямую запрещено (``test_app_isolation``). Сторож
``apps/core/tests/test_platform_today.py`` по-прежнему запрещает
``date.today()`` и ``now().date()``; ``timezone.localdate()`` — «сегодня»
хранения (UTC), этот хелпер — «сегодня» людей. Тот же перевод для
конференций — ``apps/conference/services/platform_time.py``.
"""

from __future__ import annotations

import datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone


def platform_today(moment: datetime.datetime | None = None) -> datetime.date:
    """Дата ``moment`` (aware; по умолчанию — сейчас) в поясе платформы.

    «Сейчас» — ``django.utils.timezone.now()``: тест подменяет его и
    получает и «сейчас» хранения, и «сегодня» людей из одних часов.
    """
    moment = moment or timezone.now()
    return moment.astimezone(ZoneInfo(settings.PLATFORM_TIME_ZONE)).date()


def platform_date(field: str):
    """Выражение ORM «дата момента ``field`` в поясе платформы».

    Фильтр ``<поле>__date`` режет по ``TIME_ZONE`` (UTC): документ, отправленный
    в 02:00 по Алматы, попал бы во вчерашний день отбора «с … по …». Отбор по
    дате, которую человек видит в реестре, —
    ``rows.alias(day=platform_date("created_at")).filter(day__gte=...)``.
    """
    from django.db.models.functions import TruncDate

    return TruncDate(field, tzinfo=ZoneInfo(settings.PLATFORM_TIME_ZONE))
