"""Журнал внутренних действий модуля — копия ``apps/bpp/services/core/audit.py``
на своей таблице (T-10, T-28).

``record`` пишет строку в той же транзакции, что и изменение: откатилось
изменение — откатилась и запись. Тип объекта — ``app_label.model`` модели
(``tender.tender``), ключ — строка UUID.

Чтение журнала требует ПРОВЕРКИ ДОСТУПА к самому объекту: каждый тип
регистрирует свою (``register_history_access``) рядом с моделью. Тип без
проверки не читается никем: забытая регистрация закрывает журнал, а не
открывает.
"""

from __future__ import annotations

from typing import Callable

from apps.tender.models import AuditLog
from apps.users import interface as users

#: object_type → ``can_view(request, object_id) -> bool``.
_HISTORY_ACCESS: dict[str, Callable[[object, str], bool]] = {}


def register_history_access(object_type: str, can_view: Callable[[object, str], bool]) -> None:
    """Разрешить чтение журнала объектов типа ``object_type`` тем, кому
    ``can_view(request, object_id)`` отвечает ``True``."""
    _HISTORY_ACCESS[object_type] = can_view


def can_view_history(request, object_type: str, object_id: str) -> bool:
    can_view = _HISTORY_ACCESS.get(object_type)
    return bool(can_view and can_view(request, object_id))


def record(obj, action: str, *, actor_id: int | None, changes: dict | None = None,
           comment: str = "") -> None:
    record_for(obj._meta.label_lower, str(obj.pk), action, actor_id=actor_id,
               changes=changes, comment=comment)


def record_for(object_type: str, object_id: str, action: str, *, actor_id: int | None,
               changes: dict | None = None, comment: str = "") -> None:
    """То же, что ``record``, когда под рукой только тип и ключ объекта."""
    AuditLog.objects.create(
        object_type=object_type, object_id=object_id, action=action,
        actor_id=actor_id, changes=changes or {}, comment=comment or "",
    )


def history(object_type: str, object_id: str) -> list[dict]:
    rows = AuditLog.objects.filter(object_type=object_type, object_id=object_id)
    return [
        {"id": str(row.id), "action": row.action, "actor_id": row.actor_id,
         "changes": row.changes, "comment": row.comment,
         "created_at": row.created_at.isoformat()}
        for row in rows.order_by("created_at")
    ]


def history_with_names(object_type: str, object_id: str) -> list[dict]:
    """Журнал для экрана «История»: те же строки, что ``history``, плюс
    ``actor_name`` (ФИО учётки; ``None`` — действие системы или удалённая
    учётка). Проверку доступа делает вызывающий (``can_view_history``)."""
    rows = history(object_type, object_id)
    ids = {row["actor_id"] for row in rows if row["actor_id"] is not None}
    names = {b["id"]: b["full_name"] for b in users.get_users_brief(ids)} if ids else {}
    for row in rows:
        row["actor_name"] = names.get(row["actor_id"])
    return rows
