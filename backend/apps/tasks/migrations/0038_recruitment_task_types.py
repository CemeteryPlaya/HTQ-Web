"""Системные типы задач рекрутинга (22.11): «Подбор сотрудника», «Собеседование»,
«Выход сотрудника».

Их ведут кадры (``apps/hr/recruitment/task_bridge.py``) через точку
расширения ``services/type_handlers.py``: заявку на подбор ставит руководитель
из окна «Создать задачу», две другие — сам рекрутинг. ``is_system=True`` —
API не удаляет такие типы (``reference_service.delete_task_type`` → 403), а
обработчик ищет тип по slug, поэтому slug не меняется.

Тенантная миграция: ``TaskType`` живёт в схеме компании, на бою — шаг
``migrate_companies``. ``update_or_create`` по slug, как ``0002``: повтор
чинит отображаемые поля, а не падает на уникальном индексе; тип, заведённый
вручную с тем же slug, становится системным.
"""

from django.db import migrations

# (slug, name, color, icon)
SEED_TYPES = [
    ("recruitment", "Подбор сотрудника", "#0ea5e9", "user-search"),
    ("interview", "Собеседование", "#f59e0b", "messages-square"),
    ("onboarding", "Выход сотрудника", "#10b981", "user-check"),
]


def seed(apps, schema_editor):
    TaskType = apps.get_model("tasks", "TaskType")
    for slug, name, color, icon in SEED_TYPES:
        TaskType.objects.update_or_create(
            slug=slug,
            defaults={"name": name, "color": color, "icon": icon, "is_system": True},
        )


def unseed(apps, schema_editor):
    TaskType = apps.get_model("tasks", "TaskType")
    TaskType.objects.filter(slug__in=[slug for slug, *_ in SEED_TYPES],
                            is_system=True).delete()


class Migration(migrations.Migration):

    dependencies = [("tasks", "0037_automation_logic")]

    operations = [migrations.RunPython(seed, unseed)]
