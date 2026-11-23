"""Периодика тендерного модуля (T4.3; ревью связности H-24).

- ``tender.intake_tick`` — раз в 5 минут: закрытие приёма по сроку,
  напоминания поставщикам за сутки, подбор застрявших писем;
- ``tender.cleanup`` — раз в час: удаление кодов OTP старше суток.

Обе — диспетчеры без компании, веером по компаниям с включённым модулем
(``apps/tender/tasks.py``). Data-миграция в ``public`` (``django_celery_beat``
живёт там) — перечислена в ``SHARED_EFFECT_MIGRATIONS``
(``apps/companies/services/migration_service.py``): при прогоне по схемам
компаний помечается применённой, но не выполняется. На живом стеке строки
заводит ``ensure_periodic_tasks`` (реестр ``apps/core/periodic_tasks.py``)
в конце ``migrate_shared``. Откат строки расписания убирает.
"""
from django.db import migrations

TASKS = (
    ("tender.intake_tick", "apps.tender.tasks.intake_tick_dispatch", 5, "minutes",
     "Приём предложений по часам: закрытие по сроку (вскрытие), напоминания "
     "поставщикам за сутки, подбор застрявших писем; диспетчер без компании, "
     "веером по компаниям с модулем tender."),
    ("tender.cleanup", "apps.tender.tasks.cleanup_dispatch", 1, "hours",
     "Уборка тендерного модуля: коды подтверждения устройства старше суток; "
     "диспетчер без компании, веером по компаниям с модулем tender."),
)


def create_periodic_tasks(apps, schema_editor):
    IntervalSchedule = apps.get_model("django_celery_beat", "IntervalSchedule")
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")

    for name, task, every, period, description in TASKS:
        schedule, _ = IntervalSchedule.objects.get_or_create(every=every, period=period)
        PeriodicTask.objects.update_or_create(
            name=name,
            defaults={"task": task, "interval": schedule, "enabled": True,
                      "description": description},
        )


def remove_periodic_tasks(apps, schema_editor):
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")
    PeriodicTask.objects.filter(name__in=[row[0] for row in TASKS]).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("tender", "0010_otp_codes"),
        ("django_celery_beat", "__latest__"),
    ]

    operations = [
        migrations.RunPython(create_periodic_tasks, remove_periodic_tasks),
    ]
