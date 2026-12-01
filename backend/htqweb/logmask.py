"""Маскировка секретов в путях, попадающих в логи.

Токен ссылки портала поставщика живёт прямо в пути
(``/api/tender/v1/supplier/<token>/…``, страница ``/supplier/<token>``), а
Django пишет путь каждого ответа 4xx/5xx в логгер ``django.request``
(``Forbidden: /api/…``), dev-сервер — каждый запрос в ``django.server``.
Оттуда строки уходят в stdout и Loki. Шлюз маскирует токен в своём журнале
(``$tender_portal_uri`` в nginx), а этот фильтр — в логах бэкенда: он стоит
на консольном обработчике (всё, что печатается) и на самих логгерах
``django.request``/``django.server`` (там запись рождается, и её видит
любой обработчик, в том числе ``caplog`` тестов).

С волны 2 (R2.3б) так же маскируется токен ссылки на файл отдела: страница
``/s/f/<token>``, JWT-ручка ``/api/hr/v1/shared-files/<token>`` и анонимная
``/api/hr/v1/public/files/<token>``. Префиксы подобраны так, чтобы не задеть
соседей: ``department-files/shared-with-me`` и ``/api/hr/v1/public/org/<…>``
(оргссылки — другой пункт) под них не попадают.

С волны 4 (R4.3) — токен ссылки на шаблон автоматизации: JWT-ручки
``/api/tasks/v1/automation-templates/shared/<token>[/copy]`` и страница
``/tasks/automation/shared/<token>``. Соседи ``automation-templates/<id>/share``
и ``boards/automation/<id>`` под префиксы не попадают.
"""

from __future__ import annotations

import logging
import re

#: Сегмент пути после префикса — секрет, вместо него ``***``.
_SECRET_PATH = re.compile(r"(/supplier/|/s/f/|/shared-files/|/public/files/|/automation-templates/shared/"
    r"|/tasks/automation/shared/)[^/\s?#\"']+")


def mask(text: str) -> str:
    return _SECRET_PATH.sub(r"\1***", text)


class MaskSecretPaths(logging.Filter):
    """Переписывает сообщение записи, если в нём есть секрет из пути.
    Запись не отбрасывается никогда."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # noqa: BLE001 — кривой формат не наша забота: пусть печатается как есть
            return True
        masked = mask(message)
        if masked != message:
            record.msg, record.args = masked, ()
        return True
