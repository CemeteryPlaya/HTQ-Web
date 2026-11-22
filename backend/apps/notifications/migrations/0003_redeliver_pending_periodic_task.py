"""Повторная постановка застрявших доставок, раз в 5 минут (хвост H-01).

Сбой брокера в хуке коммита оставляет строку ``Delivery`` в ``pending``, и
сама в очередь она уже не попадёт (``services/delivery.py::redeliver_pending``).
Общая аппка: миграцию выполняет ``migrate_shared``, в реестр
``apps/core/periodic_tasks.py`` (тенантная периодика) она не входит.
"""
from django.db import migrations

TASK_NAME = "notifications.redeliver_pending"


def create_periodic_task(apps, schema_editor):
    IntervalSchedule = apps.get_model("django_celery_beat", "IntervalSchedule")
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")

    schedule, _ = IntervalSchedule.objects.get_or_create(every=5, period="minutes")
    # get_or_create, а не update_or_create: повтор миграции не должен
    # откатывать выключение или расписание, выставленные оператором.
    PeriodicTask.objects.get_or_create(
        name=TASK_NAME,
        defaults={
            "task": "apps.notifications.tasks.redeliver_pending",
            "interval": schedule,
            "enabled": True,
            "description": (
                "Доставки центра уведомлений, застрявшие в outbox «Ожидает» "
                "(брокер не принял постановку после коммита), — снова в очередь, "
                "не больше 200 за проход."
            ),
        },
    )


def remove_periodic_task(apps, schema_editor):
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")
    PeriodicTask.objects.filter(name=TASK_NAME).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("notifications", "0002_digest_periodic_task"),
        ("django_celery_beat", "__latest__"),
    ]

    operations = [migrations.RunPython(create_periodic_task, remove_periodic_task)]
