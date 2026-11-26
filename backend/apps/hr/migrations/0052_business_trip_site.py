"""Объект командировки (25.11): сотрудник ЦО едет на объект компании —
``BusinessTrip.site_id`` (голый id ``tasks.Site``). Тенантная таблица: на
бою — шаг ``migrate_companies``.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0051_doc_acknowledgement'),
    ]

    operations = [
        migrations.AddField(
            model_name='businesstrip',
            name='site_id',
            field=models.IntegerField(blank=True, db_index=True, null=True),
        ),
    ]
