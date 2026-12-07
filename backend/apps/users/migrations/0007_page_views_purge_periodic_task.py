"""Уборка статистики открытий страниц, ежедневно в 03:20 по Алматы (волна 6, п.4).

Задача ``apps.users.tasks.purge_page_views`` удаляет строки
``users_pageviewdaily`` с датой раньше «сегодня − 400 дней». Общая аппка:
миграцию выполняет ``migrate_shared``, в реестр ``apps/core/periodic_tasks.py``
(тенантная периодика) она не входит — образец ``notifications/0003``.
"""
from django.db import migrations

TASK_NAME = "users.purge_page_views"


def create_periodic_task(apps, schema_editor):
    CrontabSchedule = apps.get_model("django_celery_beat", "CrontabSchedule")
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")

    schedule, _ = CrontabSchedule.objects.get_or_create(
        minute="20", hour="3", day_of_week="*",
        day_of_month="*", month_of_year="*",
        timezone="Asia/Almaty",
    )
    # get_or_create, а не update_or_create: повтор миграции не должен
    # откатывать выключение или расписание, выставленные оператором.
    PeriodicTask.objects.get_or_create(
        name=TASK_NAME,
        defaults={
            "task": "apps.users.tasks.purge_page_views",
            "crontab": schedule,
            "enabled": True,
            "description": (
                "Уборка статистики открытий страниц старше 400 дней (волна 6, п.4): "
                "строки users_pageviewdaily с датой раньше «сегодня − 400» по Алматы."
            ),
        },
    )


def remove_periodic_task(apps, schema_editor):
    PeriodicTask = apps.get_model("django_celery_beat", "PeriodicTask")
    PeriodicTask.objects.filter(name=TASK_NAME).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("users", "0006_pageviewdaily"),
        ("django_celery_beat", "__latest__"),
    ]

    operations = [migrations.RunPython(create_periodic_task, remove_periodic_task)]
