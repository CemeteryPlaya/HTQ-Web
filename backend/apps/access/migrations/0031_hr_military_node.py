"""Узел ``hr.employees.military`` — «Воинский учёт» (раздел личной карточки Т-2).

Под-узел ``hr.employees``: без явной строки он унаследовал бы глубину предка,
и middle (``hr.employees: edit``) правил бы воинский учёт. Поэтому строка у
КАЖДОЙ системной роли, кроме модульной ``platform-admin`` (приём ``0008``,
``0030``): ведут учёт senior и lead — как паспортные данные (``0005``),
junior и middle — явный запрет, прочим ролям — пустая строка. Литералы
заморожены. Уже выданное вручную не затирается (``get_or_create``).
"""

from django.db import migrations

NODE = "hr.employees.military"
FLAGS = ("can_view", "can_create", "can_edit", "can_delete")
EDIT = ("can_view", "can_edit")

HR_ROLES = {
    "hr-junior": (),
    "hr-middle": (),
    "hr-senior": EDIT,
    "hr-lead": EDIT,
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

    dependencies = [("access", "0030_hr_personnel_file_node")]

    operations = [migrations.RunPython(seed, unseed)]
