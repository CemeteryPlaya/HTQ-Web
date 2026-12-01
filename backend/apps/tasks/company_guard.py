"""Сначала компания, потом таблицы — для новых ручек ``tasks`` (волна 4, G-20).

``tasks`` — тенантная аппка: на бою её таблицы живут только в схемах
``co_<slug>``, а в ``public`` их нет. Гейт ``api_view(module="tasks")`` без
контекста компании (голый домен, запрос без заголовка ``X-HTQ-Company``)
пускает суперпользователя, и первый же запрос к ``tasks_*`` упал бы
``ProgrammingError`` — 500 вместо понятного отказа. Поэтому новая ручка
зовёт ``no_company_response`` ПЕРВОЙ строкой тела: до разбора параметров и
тела и до любого запроса к БД. По той же причине такие ручки не объявляют
``api_view(body=…)`` — тело разбирается уже после проверки.

В тестовой базе тенантные таблицы лежат в ``public``, поэтому порядок
проверяет ``CaptureQueriesContext``: ни одного SQL с ``"tasks_``. Образец —
``apps/hr/views.py::_no_company_response`` (волны 2–3). Прежние ручки
``tasks`` помощник не зовут: их контракт волна не меняет.
"""

from __future__ import annotations

from django.http import JsonResponse

from htqweb.tenancy.context import current_company_or_none

DETAIL = "Доступно только на адресе компании"


def no_company_response(request) -> JsonResponse | None:
    """403 ``company_required`` без контекста компании, иначе ``None``."""
    if current_company_or_none() is None:
        return JsonResponse({"detail": DETAIL, "code": "company_required"}, status=403)
    return None
