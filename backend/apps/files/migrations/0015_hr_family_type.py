"""Личное дело: «Документы о составе семьи» (``pf_family``) — тип файла
владельца ``hr.employee`` (включено 26.11 по решению пользователя; пункт
каталога и скрепка у записей «Состава семьи» анкеты Т-2 были сделаны и
выключены 24.11).

Свидетельства о браке, о рождении детей — если работник их представил
(льготы, вычеты, отпуска); требовать их нельзя (п. 6 ст. 32 ТК РК). Форматы —
сканы, как у остальных документов дела (``0009``–``0011``).

Справочник живёт в ``public``: на бою — шаг ``migrate_shared``. Литералы
заморожены, как в соседних миграциях типов.
"""

from django.db import migrations

OWNER = "hr.employee"
CODE = "pf_family"
NAME = "Документы о составе семьи"
SCANS = [".pdf", ".jpg", ".jpeg", ".png"]
MAX_MB = 20
ORDER = 37  # после «Предложения о работе» (0014)


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    row, created = FileType.objects.get_or_create(code=CODE, defaults={
        "owner_type": OWNER, "name": NAME, "formats": SCANS, "max_mb": MAX_MB,
        "sort_order": ORDER})
    if not created:
        row.owner_type, row.name, row.formats, row.max_mb, row.sort_order = (
            OWNER, NAME, SCANS, MAX_MB, ORDER)
        row.save(update_fields=["owner_type", "name", "formats", "max_mb", "sort_order"])


def unseed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    FileType.objects.filter(code=CODE, files__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("files", "0014_hr_offer_types")]
    operations = [migrations.RunPython(seed, unseed)]
