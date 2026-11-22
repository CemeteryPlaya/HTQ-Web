"""Узел ``hr.recruitment`` — «Подбор: вакансии, кандидаты» (рекрутинг, 22.11).

Узел был объявлен ещё при переносе кадров (``apps/hr/access_functions.py``),
но ни одна ручка его не проверяла и строк в ролях у него не было: ручки
подбора стояли открытыми любому вошедшему. С рекрутингом от задачи они под
гейтом модуля ``hr`` и проверяют этот узел, а в анкетах — персональные данные
кандидатов, поэтому явная строка у КАЖДОЙ системной роли, кроме модульной
``platform-admin`` (приём ``0030``): без строки узел унаследовал бы глубину
предка.

Глубина у кадровых ролей — как у личного дела (``0030``): junior смотрит,
middle и senior ведут подбор, lead ещё и удаляет анкеты (удаление
физическое — данных кандидата не копим) и задаёт настройки. Остальным
системным ролям — пустая строка, явный запрет: руководитель, поставивший
заявку, видит ход подбора на карточке своей задачи, а не в разделе.
Литералы ЗАМОРОЖЕНЫ. Уже выданное вручную не затирается (``get_or_create``).
"""

from django.db import migrations

NODE = "hr.recruitment"
FLAGS = ("can_view", "can_create", "can_edit", "can_delete")

VIEW = ("can_view",)
FULL = ("can_view", "can_create", "can_edit")
ADMIN = FLAGS

HR_ROLES = {
    "hr-junior": VIEW,
    "hr-middle": FULL,
    "hr-senior": FULL,
    "hr-lead": ADMIN,
}


def seed(apps, schema_editor):
    Role = apps.get_model("access", "Role")
    RolePermission = apps.get_model("access", "RolePermission")
    for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
        granted = HR_ROLES.get(role.code, ())
        RolePermission.objects.get_or_create(
            role=role, node=NODE, defaults={flag: flag in granted for flag in FLAGS})


def unseed(apps, schema_editor):
    RolePermission = apps.get_model("access", "RolePermission")
    RolePermission.objects.filter(node=NODE, role__is_system=True).delete()


class Migration(migrations.Migration):

    dependencies = [("access", "0033_payroll_module")]

    operations = [migrations.RunPython(seed, unseed)]
