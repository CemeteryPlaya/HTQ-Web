"""Вызовы ``tasks.interface`` из рекрутинга — в одном месте.

Задачи — соседняя аппка: выключенная у компании или на платформе, она не
должна ронять работу рекрутера. Поэтому каждый вызов здесь переживает
``ServiceDisabled`` (``fallback(expected=True)``): вакансия и кандидат
меняются, задача — нет. Ошибки самих задач (409 «уже взяли в работу»)
проходят насквозь — это ответ человеку.
"""

from __future__ import annotations

from apps.core.services import ServiceDisabled
from apps.tasks import interface as tasks
from htqweb.fallback import fallback

#: Статусы задач, после которых задача закрыта.
CLOSED = frozenset({"done", "cancelled"})


def _skipped(site: str, exc: ServiceDisabled, value=None):
    return fallback(site, value, reason="модуль «Задачи» выключен — задача не тронута",
                    expected=True, exc=exc)


def brief(task_id: int | None) -> dict | None:
    if not task_id:
        return None
    try:
        return tasks.get_task_brief(task_id)
    except ServiceDisabled as exc:
        return _skipped("hr.recruitment.task_brief", exc)


def briefs(task_ids) -> dict[int, dict]:
    ids = [task_id for task_id in task_ids if task_id]
    if not ids:
        return {}
    try:
        return {row["id"]: row for row in tasks.get_tasks_brief(ids)}
    except ServiceDisabled as exc:
        return _skipped("hr.recruitment.task_briefs", exc, {})


def is_open(task_id: int | None) -> bool:
    row = brief(task_id)
    return row is not None and row["status"] not in CLOSED


def move(task_id: int | None, target: str, actor_id: int | None) -> None:
    if not task_id:
        return
    try:
        tasks.move_task(task_id, target, actor_id=actor_id)
    except ServiceDisabled as exc:
        _skipped("hr.recruitment.task_move", exc)


def cancel_if_open(task_id: int | None, actor_id: int | None) -> None:
    if is_open(task_id):
        move(task_id, "cancelled", actor_id)


def remove(task_id: int | None, actor_id: int | None) -> bool:
    """Убрать карточку этапа с досок (мягкое удаление задачи) — и открытую,
    и уже закрытую: у кандидата видна только карточка текущего этапа.
    ``True`` — карточки больше нет (или и не было); ``False`` — «Задачи»
    выключены, карточка осталась, и ссылку на неё забывать нельзя."""
    if not task_id:
        return True
    try:
        tasks.delete_linked_task(task_id, actor_id=actor_id)
    except ServiceDisabled as exc:
        return _skipped("hr.recruitment.task_remove", exc, False)
    return True


def create(**fields) -> int | None:
    try:
        return tasks.create_linked_task(**fields)
    except ServiceDisabled as exc:
        return _skipped("hr.recruitment.task_create", exc)


def update(task_id: int | None, actor_id: int | None, **fields) -> None:
    if not task_id:
        return
    try:
        tasks.update_linked_task(task_id, actor_id=actor_id, **fields)
    except ServiceDisabled as exc:
        _skipped("hr.recruitment.task_update", exc)


def claim(task_id: int, user_id: int) -> None:
    tasks.claim_task(task_id, user_id)


def check_items(task_id: int | None, texts, actor_id: int | None) -> None:
    """Отметить пункты чек-листа своей задачи (сделанное самим рекрутингом)."""
    if not task_id:
        return
    try:
        tasks.check_linked_items(task_id, texts, actor_id=actor_id)
    except ServiceDisabled as exc:
        _skipped("hr.recruitment.task_check_items", exc)
