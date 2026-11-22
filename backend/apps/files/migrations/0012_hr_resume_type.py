"""Резюме кандидата — тип файла владельца ``hr.application`` (рекрутинг, 22.11).

Форматы — как у КП альтернативы (``0005``): PDF, DOCX, JPG, PNG до 10 МБ.
Старого ``.doc`` подсистема не принимает (нет в ``documents.EXT_MIME`` и в
scope ``file_object``), кандидату с таким файлом рекрутер сохраняет его в PDF.

Справочник живёт в ``public``: на бою — шаг ``migrate_shared``. Литералы
заморожены, как в соседних миграциях типов.
"""

from django.db import migrations

OWNER = "hr.application"
CODE = "hr_resume"
NAME = "Резюме"
FORMATS = [".pdf", ".docx", ".jpg", ".jpeg", ".png"]
MAX_MB = 10


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    row, created = FileType.objects.get_or_create(code=CODE, defaults={
        "owner_type": OWNER, "name": NAME, "formats": FORMATS,
        "max_mb": MAX_MB, "sort_order": 1})
    if not created:
        row.owner_type, row.name, row.formats, row.max_mb = OWNER, NAME, FORMATS, MAX_MB
        row.save(update_fields=["owner_type", "name", "formats", "max_mb"])


def unseed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    FileType.objects.filter(code=CODE, files__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("files", "0011_hr_personnel_file_extra_types")]
    operations = [migrations.RunPython(seed, unseed)]
