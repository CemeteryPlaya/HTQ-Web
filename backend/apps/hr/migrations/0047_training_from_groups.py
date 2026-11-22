"""Перенос обучения из анкеты Т-2 в модель ``Training`` (этап C плана
docs/plans/2026-11-20-hr-docs-accounting-plan.md).

До этапа C раздел 5 Т-2 «Повышение квалификации и обучение» жил JSON-списком
``trainings`` в ``EmployeeGroups.data``. Каждая строка становится записью
``Training``:

* **идемпотентно** — метка ``legacy_ref`` (хеш строки и её место в списке):
  повторный прогон (на бою ``migrate_companies`` идёт по схемам компаний и
  может повториться) ничего не дублирует;
* строки сотрудников, которых нет, пропускаются;
* неразборчивая дата не теряется — уходит текстом в примечание, а пара дат
  «с» позже «по» не роняет перенос (ограничение ``ck_hr_training_dates``):
  вторая дата уходит в примечание;
* сам JSON-ключ не удаляется: откат кода прочитает его как раньше.

Денег у перенесённых записей нет — их вносит держатель права «Зарплата и
премия» уже в новом разделе.
"""

import hashlib
import json
from datetime import date

from django.db import migrations


def _ref(row: dict, index: int) -> str:
    digest = hashlib.sha256(json.dumps(row, sort_keys=True, ensure_ascii=False,
                                       default=str).encode("utf-8")).hexdigest()
    return f"{digest[:24]}-{index}"


def _date(value) -> tuple[date | None, str]:
    """``(дата, текст)``: разобранная ISO-дата или исходный текст для примечания."""
    if value in (None, ""):
        return None, ""
    text = str(value).strip()
    try:
        return date.fromisoformat(text[:10]), ""
    except ValueError:
        return None, text


def _text(row: dict, key: str, limit: int) -> str:
    return str(row.get(key) or "").strip()[:limit]


def forward(apps, schema_editor):
    EmployeeGroups = apps.get_model("hr", "EmployeeGroups")
    Employee = apps.get_model("hr", "Employee")
    Training = apps.get_model("hr", "Training")
    employees = set(Employee.objects.values_list("id", flat=True))
    for groups in EmployeeGroups.objects.all().order_by("id"):
        rows = (groups.data or {}).get("trainings") or []
        if groups.employee_id not in employees or not isinstance(rows, list):
            continue
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                continue
            ref = _ref(row, index)
            if Training.objects.filter(employee_id=groups.employee_id, legacy_ref=ref).exists():
                continue
            date_from, raw_from = _date(row.get("date_from"))
            date_to, raw_to = _date(row.get("date_to"))
            notes = []
            if raw_from:
                notes.append(f"Дата начала из анкеты: {raw_from}")
            if raw_to:
                notes.append(f"Дата окончания из анкеты: {raw_to}")
            if date_from and date_to and date_from > date_to:
                notes.append(f"Дата окончания из анкеты: {date_to.isoformat()}")
                date_to = None
            Training.objects.create(
                employee_id=groups.employee_id,
                course=_text(row, "course", 255) or "Без названия",
                organization=_text(row, "organization", 255),
                date_from=date_from, date_to=date_to,
                document=_text(row, "document", 255),
                note="\n".join(notes),
                legacy_ref=ref,
            )


def backward(apps, schema_editor):
    # Удаляются только перенесённые записи; заведённые в новом разделе остаются.
    apps.get_model("hr", "Training").objects.exclude(legacy_ref="").delete()


class Migration(migrations.Migration):

    dependencies = [("hr", "0046_training")]

    operations = [migrations.RunPython(forward, backward)]
