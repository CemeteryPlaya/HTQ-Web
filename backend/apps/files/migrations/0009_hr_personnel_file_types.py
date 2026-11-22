"""Типы файлов личного дела сотрудника — владелец ``hr.employee``.

Владелец — ``apps/hr/file_owners.py``; перечень пунктов дела —
``apps/hr/personnel_file/catalog.py`` (пункты с файлом). Коды и названия
здесь — ЗАМОРОЖЕННЫЕ литералы: миграция не вправе импортировать чужую аппку
и обязана давать один результат, как бы ни менялся каталог после неё.
Совпадение каталога и справочника стережёт
``apps/hr/tests/test_personnel_file.py``.

Справочник живёт в ``public`` — поэтому строки здесь, а не в миграции ``hr``
(та идёт по схемам компаний). Копии удостоверения личности среди типов нет
намеренно: бумажные копии запрещены п. 10 ст. 7 Закона РК о ПД.
"""

from django.db import migrations

OWNER = "hr.employee"
SCANS = [".pdf", ".jpg", ".jpeg", ".png"]
MAX_MB = 20

TYPES = (
    # (код, название) — порядок = порядок в деле
    ("pf_personal_sheet", "Личный листок по учёту кадров (анкета)"),
    ("pf_image_consent", "Согласие на использование изображения и биометрии"),
    ("pf_pd_consent", "Согласие на сбор и обработку персональных данных"),
    ("pf_resume", "Резюме, рекомендации, характеристики"),
    ("pf_id_check", "Листок сверки удостоверения личности"),
    ("pf_education", "Документы об образовании и квалификации"),
    ("pf_work_record", "Документы, подтверждающие трудовой стаж"),
    ("pf_hire_application", "Заявление о приёме на работу"),
    ("pf_contract", "Трудовой договор"),
    ("pf_hire_order", "Выписка из приказа о приёме на работу"),
    ("pf_acquaintance", "Листы ознакомления с должностной инструкцией и актами"),
    ("pf_material_liability", "Договор о полной материальной ответственности"),
    ("pf_nda", "Соглашение о неразглашении коммерческой тайны (NDA)"),
    ("pf_noncompete", "Договор о неконкуренции"),
    ("pf_main_job_cert", "Справка об условиях труда по основному месту работы"),
    ("pf_criminal_record", "Справка о наличии либо отсутствии судимости"),
    ("pf_foreign_docs", "Документы иностранца, лица без гражданства или кандаса"),
    ("pf_remote_terms", "Условия дистанционной работы"),
    ("pf_amendment", "Дополнительные соглашения к трудовому договору"),
    ("pf_transfer", "Заявления и выписки из приказов о переводе"),
    ("pf_pd_change", "Изменение персональных данных"),
    ("pf_training", "Договоры об обучении, сертификаты, повышение квалификации"),
    ("pf_attestation", "Аттестационные листы и выписки из протоколов"),
    ("pf_award", "Поощрения и награды"),
    ("pf_discipline", "Дисциплинарные взыскания"),
    ("pf_other", "Прочие документы дела"),
    ("pf_dismissal_basis", "Основание прекращения трудового договора"),
    ("pf_dismissal_order", "Выписка из приказа о прекращении трудового договора"),
)


def seed(apps, schema_editor):
    FileType = apps.get_model("files", "FileType")
    for order, (code, name) in enumerate(TYPES, start=1):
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
    dependencies = [("files", "0008_tender_receipt_types")]
    operations = [migrations.RunPython(seed, unseed)]
