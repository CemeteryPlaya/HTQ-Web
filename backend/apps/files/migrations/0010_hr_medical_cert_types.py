"""Медицинские справки сотрудника — типы файлов владельца ``hr.employee``.

Блок 5 перечня личного дела (``apps/hr/personnel_file/catalog.py``): справка
075/у (предварительный медосмотр, пп. 5 п. 1 ст. 32 ТК РК) и справки из
психоневрологического, наркологического и противотуберкулёзного диспансеров —
только где их требует закон для должности (п. 6 ст. 32). В личное дело они не
подшиваются (п. 466 Перечня № 279-НҚ, 5 лет), но лежат в папке сотрудника.

Литералы заморожены, как в ``0009``; порядок продолжает его нумерацию.
"""

from django.db import migrations

OWNER = "hr.employee"
SCANS = [".pdf", ".jpg", ".jpeg", ".png"]
MAX_MB = 20
FIRST_ORDER = 29  # после 28 типов 0009

TYPES = (
    ("pf_med_075", "Медицинская справка (форма 075/у)"),
    ("pf_psych_cert", "Справка из психоневрологического диспансера"),
    ("pf_narc_cert", "Справка из наркологического диспансера"),
    ("pf_tb_cert", "Справка из противотуберкулёзного диспансера"),
)


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    for order, (code, name) in enumerate(TYPES, start=FIRST_ORDER):
        row, created = FileType.objects.get_or_create(code=code, defaults={
            "owner_type": OWNER, "name": name, "formats": SCANS,
            "max_mb": MAX_MB, "sort_order": order})
        if not created:
            row.owner_type, row.name, row.formats, row.sort_order = (
                OWNER, name, SCANS, order)
            row.save(update_fields=["owner_type", "name", "formats", "sort_order"])


def unseed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    FileType.objects.filter(code__in=[code for code, _name in TYPES],
                            files__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("files", "0009_hr_personnel_file_types")]
    operations = [migrations.RunPython(seed, unseed)]
