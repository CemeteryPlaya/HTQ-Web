"""Узел ``hr.personnel_file`` — «Личное дело» сотрудника.

Явная строка у КАЖДОЙ системной роли, кроме модульной ``platform-admin``
(приём ``0024``/``0028``): без строки узел унаследовал бы глубину предка
(модуля ``hr``), а личное дело — документы с персональными данными, и
открывать его тому, кто видит кадры вообще, нельзя.

Глубина у четырёх кадровых ролей — как у их строки ``hr.documents``
(``0005``): junior смотрит, middle и senior ведут дело, lead ещё и удаляет
документы (удаление мягкое — дело хранится 75 лет). Остальным системным
ролям — пустая строка, то есть явный запрет. Литералы ЗАМОРОЖЕНЫ, как в
``0005``: миграция не зависит от того, как изменятся роли после неё.

Уже выданное вручную не затирается (``get_or_create``).
"""

from django.db import migrations

NODE = "hr.personnel_file"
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

    dependencies = [("access", "0029_tasks_boards_admin")]

    operations = [migrations.RunPython(seed, unseed)]
