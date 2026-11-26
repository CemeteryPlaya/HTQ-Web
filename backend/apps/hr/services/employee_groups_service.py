"""Read/replace Т-2 repeating groups (education/experience/relatives) — порт
services/hr/app/services/employee_groups_service.py.

Ex-Mongo коллекция ``hr_employee_groups`` -> JSONB (решение D6) — модель
``apps.hr.models.EmployeeGroups`` уже перенесена под-модулем docs (её
докстринг). В отличие от исходника (3 отдельных top-level поля Mongo-
документа: ``education``/``experience``/``relatives``, каждое — своя
Mongo-колонка) здесь единственная колонка ``data`` (JSONField) несёт все три
списка как один JSON-объект ``{"education": [...], "experience": [...],
"relatives": [...]}`` — форма МОДЕЛИ (см. её докстринг), не сервиса; сервис
лишь читает/пишет под этими ключами внутри ``data``.

НЕТ "graceful degrade при недоступном Mongo" исходника (``get_hr_groups_
collection() is None`` -> пустые списки без обращения к хранилищу) — JSONB
всегда доступен вместе с Postgres, отдельного транспорта нет, деградировать
нечему; недостающая строка (сотрудник ещё не заполнял Т-2 группы) даёт те же
пустые списки, что и исходник для отсутствующего Mongo-документа.
"""
from __future__ import annotations

import uuid
from typing import Any

from apps.hr.models import EmployeeGroups
from htqweb.http import ApiError

_LISTS = ("education", "experience", "relatives")


class TrainingsMoved(ApiError):
    """Старый экран прислал обучение в анкете — с этапа C учёта (22.11) оно
    ведётся моделью ``Training``, и молча выбросить введённое нельзя."""

    status_code = 409
    detail = ("Повышение квалификации и обучение ведутся в разделе «Обучение» личного "
              "дела — обновите страницу и внесите их там")

    def __init__(self) -> None:
        super().__init__(self.detail)


def read(employee_id: int) -> dict[str, list]:
    """Образование, стаж до приёма, семья. Обучения здесь больше нет (этап C):
    ключ ``trainings`` в ``data`` остаётся только источником переноса
    (``hr/0047``) и в ответ не идёт."""
    row = EmployeeGroups.objects.filter(employee_id=employee_id).first()
    if row is None:
        return {k: [] for k in _LISTS}
    data = row.data or {}
    return {k: list(data.get(k) or []) for k in _LISTS}


def _with_row_ids(rows: list[dict]) -> list[dict]:
    """У каждой строки — свой постоянный ``id`` (24.11): к нему привязаны
    вложения записи. Пустой или повторный ключ получает новый — повтор
    привязал бы файлы одной записи к двум."""
    seen: set[str] = set()
    out = []
    for row in rows:
        row = dict(row)
        if not row.get("id") or row["id"] in seen:
            row["id"] = uuid.uuid4().hex
        seen.add(row["id"])
        out.append(row)
    return out


def replace(employee_id: int, groups: dict[str, Any]) -> dict[str, list]:
    if groups.get("trainings"):
        raise TrainingsMoved()
    row, _created = EmployeeGroups.objects.get_or_create(employee_id=employee_id)
    data = dict(row.data or {})
    for k in _LISTS:
        if k in groups and groups[k] is not None:
            data[k] = _with_row_ids(groups[k])
    row.data = data
    row.save()
    return read(employee_id)
