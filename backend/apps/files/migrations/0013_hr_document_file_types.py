"""Файлы кадровых документов (24.11): подписанный экземпляр и приложения.

У каждого из семи типов «Кадровых документов» — свой владелец
(``apps/hr/file_owners.py::_register_hr_docs``, ключ — предмет согласования
типа; у поощрения его нет — ``hr.award``) и по два типа файла:

* ``<префикс>_signed`` — «Подписанный экземпляр»: один действующий документ +
  версии (скан подписанного приказа, графика);
* ``<префикс>_file`` — «Приложение»: заявление работника, служебная записка,
  авансовый отчёт; до 20 документов.

Справочник живёт в ``public``: на бою — шаг ``migrate_shared``. Литералы
заморожены, как в соседних миграциях типов; соответствие владельцам сторожит
``apps/hr/tests/test_hr_document_files.py``.
"""

from django.db import migrations

OWNERS = (
    ("hr.personnel_order", "hr_order"),
    ("hr.bonus", "hr_bonus"),
    ("hr.award", "hr_award"),
    ("hr.reprimand", "hr_reprimand"),
    ("hr.leave_request", "hr_leave"),
    ("hr.business_trip", "hr_trip"),
    ("hr.vacation_schedule", "hr_vacation_schedule"),
)
SIGNED = ("Подписанный экземпляр", [".pdf", ".jpg", ".jpeg", ".png"], 1)
FILE = ("Приложение (заявление, записка, отчёт)",
        [".pdf", ".docx", ".xlsx", ".jpg", ".jpeg", ".png"], 2)
MAX_MB = 10


def _rows():
    for owner, prefix in OWNERS:
        for suffix, (name, formats, order) in (("signed", SIGNED), ("file", FILE)):
            yield f"{prefix}_{suffix}", owner, name, formats, order


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    for code, owner, name, formats, order in _rows():
        row, created = FileType.objects.get_or_create(code=code, defaults={
            "owner_type": owner, "name": name, "formats": formats,
            "max_mb": MAX_MB, "sort_order": order})
        if not created:
            row.owner_type, row.name, row.formats, row.max_mb = owner, name, formats, MAX_MB
            row.save(update_fields=["owner_type", "name", "formats", "max_mb"])


def unseed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    codes = [code for code, *_ in _rows()]
    FileType.objects.filter(code__in=codes, files__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("files", "0012_hr_resume_type")]
    operations = [migrations.RunPython(seed, unseed)]
