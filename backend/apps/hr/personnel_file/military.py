"""Воинский учёт сотрудника — раздел личной карточки Т-2.

Строка ``MilitaryRecord`` заводится при первой записи; до неё раздел читается
умолчаниями («не состоит на воинском учёте»), как секции Т-2 у сотрудника без
карточки. Права проверяет вьюха (узел ``hr.employees.military``).
"""

from __future__ import annotations

from apps.hr.models import Employee, MilitaryRecord, MilitaryStatus

FIELDS = ("status", "reserve_category", "rank", "composition", "specialty_code", "fitness",
          "commissariat", "special_registration", "document", "removed_at", "removal_reason")


def out(record: MilitaryRecord | None) -> dict:
    if record is None:
        return {"exists": False, "status": MilitaryStatus.NOT_LIABLE.value,
                "status_label": MilitaryStatus.NOT_LIABLE.label,
                **{f: "" for f in FIELDS if f not in ("status", "removed_at")},
                "removed_at": None}
    data = {f: getattr(record, f) for f in FIELDS}
    data["removed_at"] = record.removed_at.isoformat() if record.removed_at else None
    return {"exists": True, "status_label": record.get_status_display(), **data}


def read(employee: Employee) -> dict:
    return out(MilitaryRecord.objects.filter(employee=employee).first())


def upsert(employee: Employee, data: dict) -> dict:
    record, _created = MilitaryRecord.objects.get_or_create(employee=employee)
    for field in FIELDS:
        if field in data:
            value = data[field]
            setattr(record, field, value if field == "removed_at" else (value or "").strip())
    record.save()
    return out(record)
