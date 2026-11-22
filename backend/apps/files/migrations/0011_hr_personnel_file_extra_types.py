"""Личное дело: удостоверения по охране труда, документы на льготы, согласие
родителя — ещё три типа файлов владельца ``hr.employee``.

* ``pf_safety_permits`` — удостоверения о проверке знаний по охране труда и
  допуски (электробезопасность, высота, стропальщик, машинист крана), ст. 182
  ТК РК; для строительных компаний — основной документ допуска к работе;
* ``pf_benefits`` — документы на льготы и гарантии (инвалидность, дети,
  многодетность), сведения о здоровье и семье — чувствительный пункт;
* ``pf_minor_consent`` — согласие родителя (законного представителя) на
  трудовой договор с работником до 16 лет, ст. 31 ТК РК.

Литералы заморожены, как в ``0009``/``0010``; порядок продолжает нумерацию.
"""

from django.db import migrations

OWNER = "hr.employee"
SCANS = [".pdf", ".jpg", ".jpeg", ".png"]
MAX_MB = 20
FIRST_ORDER = 33  # после 32 типов 0009 и 0010

TYPES = (
    ("pf_safety_permits", "Удостоверения о проверке знаний по охране труда, допуски"),
    ("pf_benefits", "Документы на льготы и гарантии"),
    ("pf_minor_consent", "Согласие родителя (законного представителя) на трудовой договор"),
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
    dependencies = [("files", "0010_hr_medical_cert_types")]
    operations = [migrations.RunPython(seed, unseed)]
