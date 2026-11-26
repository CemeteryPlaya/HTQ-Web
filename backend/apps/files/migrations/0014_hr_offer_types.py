"""Оффер кандидата и его место в личном деле (26.11).

* ``hr_offer`` — «Оффер» владельца ``hr.application``: предложение о работе,
  отправленное кандидату на этапе «Оффер» (лучше — подписанное им). Форматы —
  как у резюме (``0012``): PDF, DOCX, JPG, PNG до 10 МБ.
* ``pf_offer`` — пункт личного дела ``hr.employee`` «Предложение о работе
  (оффер)», «при наличии». Оффер из «Рекрутинга» засчитывается в него сам,
  без копии (``apps/hr/personnel_file/hr_docs_link.py``); этот тип — для
  оффера, оформленного вне «Рекрутинга» (скан в само дело).

Справочник живёт в ``public``: на бою — шаг ``migrate_shared``. Литералы
заморожены, как в соседних миграциях типов.
"""

from django.db import migrations

TYPES = (
    # code, owner, name, formats, max_mb, sort_order
    ("hr_offer", "hr.application", "Оффер", [".pdf", ".docx", ".jpg", ".jpeg", ".png"], 10, 2),
    ("pf_offer", "hr.employee", "Предложение о работе (оффер)",
     [".pdf", ".jpg", ".jpeg", ".png"], 20, 36),
)


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    for code, owner, name, formats, max_mb, order in TYPES:
        row, created = FileType.objects.get_or_create(code=code, defaults={
            "owner_type": owner, "name": name, "formats": formats,
            "max_mb": max_mb, "sort_order": order})
        if not created:
            row.owner_type, row.name, row.formats, row.max_mb, row.sort_order = (
                owner, name, formats, max_mb, order)
            row.save(update_fields=["owner_type", "name", "formats", "max_mb", "sort_order"])


def unseed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    FileType.objects.filter(code__in=[row[0] for row in TYPES], files__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("files", "0013_hr_document_file_types")]
    operations = [migrations.RunPython(seed, unseed)]
