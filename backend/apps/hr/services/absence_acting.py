"""Временный исполнитель на время отпуска или командировки (аудит связей 26.11).

Уходит в отпуск держатель должности, через которую идут согласования (ФД,
ГД, ОД), — документы ждут его, пока не назначен временный исполнитель
(``ActingAssignment``; движок ``signoff`` видит его, когда этап активируется,
уже выданные задачи назначение не переписывает). Раньше об этом надо было
помнить: отпуск и назначение заводились в разных местах и друг о друге не
знали.

Блок карточки отпуска и командировки (``GET <тип>/<id>/acting``) отвечает:
какую должность человек оставляет, идут ли через неё маршруты согласования
(``signoff.interface.routes_with_position``) или она руководящая, кто уже
назначен на период отсутствия и какие дни ничем не закрыты. Назначают
существующей ручкой ``acting-assignments`` (``hr:admin``, как и раньше) —
форма блока подставляет должность, даты отсутствия и основание.

Только для документа, который в силе или на согласовании: у черновика
период ещё не решён, у отклонённого отсутствия нет.
"""
from __future__ import annotations

from datetime import date, timedelta

from apps.core.services import ServiceDisabled
from apps.hr.models import ActingAssignment
from apps.hr.services import acting_service
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from htqweb.fallback import fallback

#: Типы с отсутствием: отпуск и командировка.
KEYS = ("leave-requests", "business-trips")
LIVE = ("pending", "approved")


def _routes(position_id: int) -> list[dict]:
    from apps.signoff import interface as signoff

    try:
        return signoff.routes_with_position(position_id)
    except ServiceDisabled as exc:
        return fallback("hr.absence_acting.signoff_unavailable", [],
                        reason="согласования выключены — маршруты должности не проверены",
                        expected=True, exc=exc)


def _gaps(start: date, end: date, covered: list[tuple[date, date]]) -> list[dict]:
    """Дни ``[start, end]``, не закрытые ни одним назначением (границы
    включительно, как у отпуска и ``ActingAssignment``)."""
    gaps: list[dict] = []
    cursor = start
    for date_from, date_to in sorted(covered):
        if date_to < cursor:
            continue
        if date_from > cursor:
            gap_end = min(date_from - timedelta(days=1), end)
            gaps.append({"date_from": cursor.isoformat(), "date_to": gap_end.isoformat()})
        cursor = max(cursor, date_to + timedelta(days=1))
        if cursor > end:
            break
    if cursor <= end:
        gaps.append({"date_from": cursor.isoformat(), "date_to": end.isoformat()})
    return gaps


def _capitalized(text: str) -> str:
    return text[:1].upper() + text[1:]


def summary(key: str, obj, *, can_assign: bool) -> dict:
    """Ответ блока; ``available: False`` с причиной — когда блок не нужен."""
    out = {"available": False, "reason": None, "position": None, "routes": [],
           "is_manager": False, "needed": False, "period": None, "acting": [],
           "gaps": [], "basis": "", "can_assign": False}
    if key not in KEYS:
        out["reason"] = "not_absence"
        return out
    if getattr(obj, "approval_state", None) not in LIVE:
        out["reason"] = "not_live"
        return out
    employee = obj.employee
    position = employee.position if employee.position_id else None
    if position is None:
        out["reason"] = "no_position"
        return out
    start, end = obj.date_from, obj.date_to
    rows = list(ActingAssignment.objects.select_related("position", "employee")
                .filter(position=position, date_from__lte=end, date_to__gte=start)
                .exclude(employee=employee).order_by("date_from", "id"))
    routes = _routes(position.pk)
    spec = docs.SPECS[key]
    out.update({
        "available": True,
        "position": {"id": position.pk, "title": position.title},
        "employee_id": employee.pk,
        "routes": routes,
        "is_manager": bool(position.is_manager),
        # Нужен ли исполнитель: через должность идут согласования или она
        # руководящая. Иначе блок — справка без призыва.
        "needed": bool(routes) or bool(position.is_manager),
        "period": {"date_from": start.isoformat(), "date_to": end.isoformat()},
        "acting": [acting_service.serialize(row) for row in rows],
        "gaps": _gaps(start, end, [(row.date_from, row.date_to) for row in rows]),
        "basis": _capitalized(printing.caption(spec, obj))[:255],
        "can_assign": can_assign,
    })
    return out
