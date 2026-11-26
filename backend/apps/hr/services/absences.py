"""Кто сейчас отсутствует (24.11): утверждённые заявления на отпуск и
командировки, которые идут в этот день.

Это чтение документов, а не их эффект: карточку сотрудника отсутствие не
меняет (статус «Работает» остаётся — человек в штате), реестр и карточка
лишь подписывают «В отпуске до 05.12» или «В командировке до 12.12 ·
Аккудук». Раньше это было видно только в кадровых документах.

Видят те, кто видит документы отсутствий — узел ``hr.absences``: вид
отпуска «по болезни» — сведения о здоровье, и кадровая роль без этого узла
их видеть не должна. Решает вызывающий (``visible``).
"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date

from apps.hr.models import BusinessTrip, LeaveKind, LeaveRequest

#: Как подписать вид отпуска в строке сотрудника.
_LEAVE_LABEL = {
    LeaveKind.ANNUAL: "В отпуске",
    LeaveKind.UNPAID: "В отпуске без содержания",
    LeaveKind.SICK: "На больничном",
    LeaveKind.STUDY: "В учебном отпуске",
    LeaveKind.PARENTAL: "В отпуске по уходу за ребёнком",
}

ABSENCE_NODE = "hr.absences"


def _dm(day: date) -> str:
    return day.strftime("%d.%m.%Y")


def _leave(row: LeaveRequest) -> dict:
    return {"kind": "leave", "leave_kind": row.kind,
            "label": f"{_LEAVE_LABEL.get(row.kind, 'В отпуске')} до {_dm(row.date_to)}",
            "date_from": row.date_from.isoformat(), "date_to": row.date_to.isoformat()}


def _trip(row: BusinessTrip) -> dict:
    label = f"В командировке до {_dm(row.date_to)}"
    if row.destination:
        label += f" · {row.destination}"
    return {"kind": "trip", "leave_kind": None, "label": label,
            "date_from": row.date_from.isoformat(), "date_to": row.date_to.isoformat()}


def current(employee_ids: Iterable[int], on: date) -> dict[int, dict]:
    """Отсутствие каждого из сотрудников на дату — одним запросом на вид
    документа. Нет отсутствия — сотрудника в ответе нет. Если в один день
    совпали отпуск и командировка (ошибка оформления), показывается отпуск."""
    ids = [i for i in employee_ids if i]
    if not ids:
        return {}
    out: dict[int, dict] = {}
    trips = (BusinessTrip.objects
             .filter(employee_id__in=ids, approval_state="approved",
                     date_from__lte=on, date_to__gte=on)
             .order_by("date_to"))
    for trip in trips:
        out.setdefault(trip.employee_id, _trip(trip))
    leaves = (LeaveRequest.objects
              .filter(employee_id__in=ids, approval_state="approved",
                      date_from__lte=on, date_to__gte=on)
              .order_by("date_to"))
    seen: set[int] = set()
    for leave in leaves:
        if leave.employee_id not in seen:
            out[leave.employee_id] = _leave(leave)
            seen.add(leave.employee_id)
    return out


def upcoming(employee_id: int, on: date) -> dict | None:
    """Ближайшее утверждённое отсутствие, которое ещё не началось."""
    leave = (LeaveRequest.objects
             .filter(employee_id=employee_id, approval_state="approved", date_from__gt=on)
             .order_by("date_from").first())
    trip = (BusinessTrip.objects
            .filter(employee_id=employee_id, approval_state="approved", date_from__gt=on)
            .order_by("date_from").first())
    candidates = [x for x in ((leave, _leave), (trip, _trip)) if x[0] is not None]
    if not candidates:
        return None
    row, shape = min(candidates, key=lambda pair: pair[0].date_from)
    item = shape(row)
    start = "С " + _dm(row.date_from) + ": "
    item["label"] = start + item["label"][0].lower() + item["label"][1:]
    return item


def visible(access) -> bool:
    """Видит ли вызывающий отсутствия — право ``view`` на ``hr.absences``."""
    return "view" in access.flags_for(ABSENCE_NODE)
