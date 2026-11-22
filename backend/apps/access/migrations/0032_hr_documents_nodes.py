"""Узлы кадровых документов (личное дело, этап 4):

* ``hr.orders`` — кадровые приказы (приём, перевод, увольнение);
* ``hr.incentives`` — премии, поощрения и дисциплинарные взыскания;
* ``hr.absences`` — заявления на отпуск, командировки, график отпусков.

Явная строка у КАЖДОЙ системной роли, кроме модульной ``platform-admin``
(приём ``0024``/``0030``): без строки узел унаследовал бы глубину предка
(модуля ``hr``), и тот, кто видит кадры вообще, увидел бы взыскания и премии.

Глубина у четырёх кадровых ролей — как у личного дела (``0030``): junior
смотрит, middle и senior ведут, lead ещё и удаляет. Остальным системным ролям —
пустая строка, то есть явный запрет. Литералы ЗАМОРОЖЕНЫ: миграция не зависит
от того, как изменятся роли после неё. Уже выданное вручную не затирается
(``get_or_create``).
"""

from django.db import migrations

NODES = ("hr.orders", "hr.incentives", "hr.absences")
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
        for node in NODES:
            RolePermission.objects.get_or_create(
                role=role, node=node, defaults={flag: flag in granted for flag in FLAGS})


def unseed(apps, schema_editor):
    RolePermission = apps.get_model("access", "RolePermission")
    RolePermission.objects.filter(node__in=NODES, role__is_system=True).delete()


class Migration(migrations.Migration):

    dependencies = [("access", "0031_hr_military_node")]

    operations = [migrations.RunPython(seed, unseed)]
