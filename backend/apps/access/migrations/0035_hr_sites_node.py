"""Узел ``hr.sites`` — «Объекты: места работы сотрудников» (25.11).

Модуль «Объекты» (пункт верхнего меню): объекты, где работают люди вне
центрального офиса, их численность и состав, заведение и правка объекта.
Справочник объектов один на компанию — ``tasks.Site``; кадры читают и пишут
его через ``tasks.interface``. В карточке объекта — ФИО, должности и отделы
людей, поэтому явная строка у КАЖДОЙ системной роли, кроме модульной
``platform-admin`` (приём ``0030``): без строки узел унаследовал бы глубину
модуля ``hr``.

Глубина — как у остальных кадровых справочников: junior смотрит, middle и
senior заводят и правят объекты, lead — всё. Остальным системным ролям —
пустая строка: руководителю проекта объекты видны в «Задачах», а список
людей объекта — кадровые данные. Выдать шире — в редакторе ролей.
Литералы ЗАМОРОЖЕНЫ. Уже выданное вручную не затирается (``get_or_create``).
"""

from django.db import migrations

NODE = "hr.sites"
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

    dependencies = [("access", "0034_hr_recruitment_node")]

    operations = [migrations.RunPython(seed, unseed)]
