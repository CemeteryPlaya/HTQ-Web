"""Типы задач с хозяином — точка расширения для соседних аппок (рекрутинг, 22.11).

Сосед из своего ``ready()`` регистрирует обработчик типа
(``tasks.interface.register_type_handler``): задача этого типа — его предмет.
Так кадры ведут заявку на подбор задачей «Подбор сотрудника», а подзадачи
«Собеседование» и «Выход сотрудника» ставят сами. Задачи о соседе ничего не
знают и только зовут его колбэки в своих транзакциях:

* ``prepare(extension, actor_id) -> dict`` — до вставки задачи, созданной из
  окна «Создать задачу»: проверяет блок ``TaskCreate.extension`` и называет
  отдел задачи (``department_id``) и срок по умолчанию (``due_date``);
  очищенный блок (``data``) уходит в ``created``;
* ``created(task_id, data, actor_id)`` — сразу после вставки, в той же
  транзакции;
* ``status_changed(task_id, old, new, actor_id)`` — после каждой смены статуса:
  правка, перенос, «Взять в работу», перенос в отдел, внутренний перенос
  соседа (``move_internal``);
* ``deleted(task_id, actor_id)`` — после мягкого удаления;
* ``card(task_id, token) -> dict | None`` — блок окна карточки.

Ошибка колбэка откатывает правку задачи: заявка и её предмет расходиться не
должны. Поэтому колбэки обязаны быть идемпотентными — сосед, сам двигающий
задачу, получает своё же событие обратно. Выключенный сосед у ``card`` —
пустой блок (``fallback(expected=True)``), у остальных колбэков — 503 правки,
как у любого выключенного предмета.

Реестр — по slug типа: ``TaskType`` живёт в схеме компании, и id одного и того
же типа у компаний разные, а slug системных типов одинаков (миграция
``0038_recruitment_task_types``).
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any, Callable

from django.core.exceptions import ImproperlyConfigured

from apps.core.services import ServiceDisabled
from htqweb.fallback import fallback

from ..models import TRANSITIONS, TaskType


@dataclass(frozen=True)
class TypeHandler:
    slug: str
    #: Аппка-хозяин (``hr``) — второй хозяин того же типа роняет запуск.
    owner: str
    #: Название для текстов ошибок («Подбор сотрудника»).
    label: str
    #: Можно ли поставить задачу из окна «Создать задачу» (иначе — только хозяин).
    creatable: bool = False
    #: Подсказка окна создания («Задача уйдёт в отдел …»).
    hint: Callable[[], str | None] | None = None
    prepare: Callable[[Any, int | None], dict] | None = None
    created: Callable[[int, Any, int | None], None] | None = None
    status_changed: Callable[[int, str, str, int | None], None] | None = None
    deleted: Callable[[int, int | None], None] | None = None
    card: Callable[[int, Any], dict | None] | None = None
    #: Текст вместо «Задачу можно поставить только в свой отдел…».
    forbidden_message: str | None = None


_HANDLERS: dict[str, TypeHandler] = {}


def register(handler: TypeHandler) -> None:
    """Зарегистрировать обработчик. Повтор от того же хозяина заменяет прежний
    (``ready()`` в тестах), чужой хозяин на занятом типе — ошибка запуска."""
    current = _HANDLERS.get(handler.slug)
    if current is not None and current.owner != handler.owner:
        raise ImproperlyConfigured(
            f"Тип задачи «{handler.slug}» уже ведёт аппка {current.owner}, "
            f"второй хозяин ({handler.owner}) не допускается")
    _HANDLERS[handler.slug] = handler


def for_slug(slug: str | None) -> TypeHandler | None:
    return _HANDLERS.get(slug) if slug else None


def for_type_id(type_id: int | None) -> TypeHandler | None:
    if type_id is None or not _HANDLERS:
        return None
    slug = TaskType.objects.filter(pk=type_id).values_list("slug", flat=True).first()
    return for_slug(slug)


def for_task(task) -> TypeHandler | None:
    if task.task_type_id is None or not _HANDLERS:
        return None
    cached = task._state.fields_cache.get("task_type")
    if cached is not None and cached.pk == task.task_type_id:
        return for_slug(cached.slug)
    return for_type_id(task.task_type_id)


def for_input(type_id: int | None, slug: str | None) -> TypeHandler | None:
    """Обработчик типа новой задачи: явный id важнее slug, как в
    ``reference_service.resolve_task_type_id``."""
    if type_id is not None:
        return for_type_id(type_id)
    return for_slug((slug or "").strip().lower() or None)


def describe(slug: str) -> dict:
    """Поля справочника типов для окна создания: ``managed``, ``creatable``, ``hint``."""
    handler = for_slug(slug)
    if handler is None:
        return {"managed": False, "creatable": True, "hint": None}
    hint = None
    if handler.hint is not None:
        try:
            hint = handler.hint()
        except ServiceDisabled as exc:
            hint = fallback("tasks.type_handlers.hint_unavailable", None,
                            reason="хозяин типа выключен — подсказки нет",
                            expected=True, exc=exc)
    return {"managed": True, "creatable": handler.creatable, "hint": hint}


def status_changed(task, old_status: str, actor_id: int | None) -> None:
    """Сообщить хозяину о смене статуса (после сохранения задачи)."""
    if old_status == task.status:
        return
    handler = for_task(task)
    if handler is not None and handler.status_changed is not None:
        handler.status_changed(task.pk, old_status, task.status, actor_id)


def deleted(task, actor_id: int | None) -> None:
    handler = for_task(task)
    if handler is not None and handler.deleted is not None:
        handler.deleted(task.pk, actor_id)


def card(task, token) -> dict | None:
    """Блок окна карточки от хозяина типа; выключенный хозяин — без блока."""
    handler = for_task(task)
    if handler is None or handler.card is None:
        return None
    try:
        payload = handler.card(task.pk, token)
    except ServiceDisabled as exc:
        return fallback("tasks.type_handlers.card_unavailable", None,
                        reason="хозяин типа выключен — блок карточки не показан",
                        expected=True, exc=exc)
    if payload is None:
        return None
    return {"type": handler.slug, **payload}


#: Порядок обхода соседей: из равных по длине путей берётся тот, что идёт
#: через рабочие колонки, — отменённая задача возвращается через «К
#: выполнению», а не через «Бэклог».
_PREFERENCE = ("todo", "in_progress", "in_review", "done", "blocked", "backlog", "cancelled")


def transition_path(source: str, target: str) -> list[str] | None:
    """Кратчайший путь по рёбрам ``TRANSITIONS`` (без исходного статуса).

    «К выполнению» → «Готово» напрямую схема не пускает, а заявка, набравшая
    людей, закрывается и из «К выполнению»: путь идёт через «В работе», и
    каждый шаг проверяет ``Task.apply_transition``."""
    if source == target:
        return []
    queue = deque([(source, [])])
    seen = {source}
    while queue:
        status, path = queue.popleft()
        neighbours = sorted(TRANSITIONS.get(status, ()),
                            key=lambda s: _PREFERENCE.index(s) if s in _PREFERENCE else 99)
        for nxt in neighbours:
            if nxt in seen:
                continue
            step = [*path, nxt]
            if nxt == target:
                return step
            seen.add(nxt)
            queue.append((nxt, step))
    return None
