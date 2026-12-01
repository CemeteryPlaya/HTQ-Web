"""Черновик нового сотрудника (волна 3, п.16, спека §2.2).

Незаконченное создание сотрудника переживает закрытие окна и смену
устройства, а ИИН и оклад не попадают в браузер: черновик живёт только здесь
(``EmployeeDraft``) и в памяти открытого окна. Один черновик на автора в
компании; чужой недостижим — параметра «чей» нет, автор берётся из токена.

Секции Т-2 сохраняются и отдаются, только если у автора есть и ``view``, и
``edit`` их ключей — ровно условие, при котором мастер показывает шаг. PUT
молча отбрасывает секцию без права (автосохранение не должно падать из-за
смены прав посреди работы), GET её не отдаёт, даже если она лежит в базе с
прежних времён.

Содержимое черновика в лог и журнал аудита не пишется.
"""
from __future__ import annotations

from apps.hr.models import EmployeeDraft
from apps.hr.rbac import NodeAccess
from apps.hr.schemas import EmployeeDraftIn
from apps.hr.services import employee_card_t2_service as card_t2_svc


def allowed_sections(access: NodeAccess) -> set[str]:
    """Секции Т-2, которые автор и видит, и правит."""
    return {
        section for section, (_fields, view_key, edit_key) in card_t2_svc._SECTIONS.items()
        if access.has(view_key) and access.has(edit_key)
    }


def _visible_data(data: dict, allowed: set[str]) -> dict:
    out = dict(data)
    card = out.get("card_t2")
    if isinstance(card, dict):
        out["card_t2"] = {section: value for section, value in card.items() if section in allowed}
    return out


def _out(draft: EmployeeDraft, allowed: set[str]) -> dict:
    return {
        "step": draft.step,
        "data": _visible_data(draft.data or {}, allowed),
        "updated_at": draft.updated_at.isoformat() if draft.updated_at else None,
    }


def get_draft(user_id: int, access: NodeAccess) -> dict | None:
    draft = EmployeeDraft.objects.filter(user_id=user_id).first()
    if draft is None:
        return None
    return _out(draft, allowed_sections(access))


def save_draft(user_id: int, payload: EmployeeDraftIn, access: NodeAccess) -> dict:
    """Записать черновик автора: одна строка на автора, ``data`` заменяется
    целиком, секции без права отброшены."""
    allowed = allowed_sections(access)
    data = _visible_data(payload.data.model_dump(exclude_unset=True), allowed)
    draft, _created = EmployeeDraft.objects.update_or_create(
        user_id=user_id, defaults={"step": payload.step, "data": data})
    return _out(draft, allowed)


def delete_draft(user_id: int) -> None:
    """Удалить черновик автора; черновика нет — ничего (идемпотентно)."""
    EmployeeDraft.objects.filter(user_id=user_id).delete()


def discard_for(user_id: int) -> None:
    """То же удаление — для вызова из ``views._create_employee`` по флагу
    ``discard_draft``, внутри транзакции создания карточки."""
    delete_draft(user_id)
