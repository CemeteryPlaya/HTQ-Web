"""Объект вакансии (26.11): где будет работать принятый — ``Vacancy.site_id``
(голый id ``tasks.Site``, как у сотрудника и командировки). Тенантная
таблица: на бою — шаг ``migrate_companies``.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0052_business_trip_site'),
    ]

    operations = [
        migrations.AddField(
            model_name='vacancy',
            name='site_id',
            field=models.IntegerField(blank=True, db_index=True, null=True),
        ),
    ]
