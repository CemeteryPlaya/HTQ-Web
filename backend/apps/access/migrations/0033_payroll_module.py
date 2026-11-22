"""«Начисления» (docs/plans/2026-11-20-hr-docs-accounting-plan.md, этап B):
модуль ``payroll`` роли «Администратор платформы» и строки узла
``payroll.items`` у системных ролей.

* ``platform-admin`` — модуль целиком, все четыре признака (приём ``0026``):
  роль из ``0002`` заморожена литералом и новый модуль сама не получит.
* Явная строка ``payroll.items`` у КАЖДОЙ системной роли, кроме модульной
  ``platform-admin`` (приём ``0032``): бухгалтер ``bpp-buh`` — смотрит и
  отмечает «начислено» (``view``, ``edit``), финансовый директор ``bpp-fd``,
  ``hr-lead`` и ``hr-senior`` — смотрят (подтвердить у ФД), остальным — пустая
  строка, то есть явный запрет.

Строк на самом модуле ``payroll`` у ролей нет: уровень модуля — агрегат по
поддереву (``resolve.permissions_for``), строка узла его и даёт — бухгалтеру
«write», смотрящим — «read». Кадровый уровень бухгалтера при этом остаётся
«нет»: ради этого «Начисления» — отдельная аппка, а не узел ``hr``.

Литералы ЗАМОРОЖЕНЫ: миграция не читает реестр. Уже выданное вручную не
затирается (``get_or_create``).
"""

from django.db import migrations

ADMIN_ROLE = "platform-admin"
MODULE = "payroll"
NODE = "payroll.items"
FLAGS = ("can_view", "can_create", "can_edit", "can_delete")

GRANTS = {
    "bpp-buh": ("can_view", "can_edit"),
    "bpp-fd": ("can_view",),
    "hr-lead": ("can_view",),
    "hr-senior": ("can_view",),
}


def seed(apps, schema_editor):
    Role = apps.get_model("access", "Role")
    RolePermission = apps.get_model("access", "RolePermission")
    admin = Role.objects.filter(code=ADMIN_ROLE).first()
    if admin is not None:
        RolePermission.objects.update_or_create(
            role=admin, node=MODULE, defaults={flag: True for flag in FLAGS})
    for role in Role.objects.filter(is_system=True).exclude(code=ADMIN_ROLE):
        granted = GRANTS.get(role.code, ())
        RolePermission.objects.get_or_create(
            role=role, node=NODE, defaults={flag: flag in granted for flag in FLAGS})


def unseed(apps, schema_editor):
    RolePermission = apps.get_model("access", "RolePermission")
    RolePermission.objects.filter(role__code=ADMIN_ROLE, node=MODULE).delete()
    RolePermission.objects.filter(node=NODE, role__is_system=True).delete()


class Migration(migrations.Migration):

    dependencies = [("access", "0032_hr_documents_nodes")]

    operations = [migrations.RunPython(seed, unseed)]
