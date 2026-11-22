"""Личное дело, этап 5: заголовок документа в описи.

Только expand: столбец с умолчанием на уровне БД (``db_default=""``) — код,
который о нём ещё не знает, вставляет строки как раньше. На бою — шаг
``migrate_companies`` (тенантная аппка ``hr``).
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("hr", "0043_awards"),
    ]

    operations = [
        migrations.AddField(
            model_name="personnelfileentry",
            name="title",
            field=models.CharField(blank=True, db_default="", default="", max_length=500),
        ),
    ]
