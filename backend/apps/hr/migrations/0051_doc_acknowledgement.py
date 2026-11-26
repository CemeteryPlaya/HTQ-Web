"""Ознакомление работника с кадровым документом (24.11, пункт 2 плана
доработок «Кадровых документов»): отметка «в системе» — сам работник в
профиле, отметки кадровика — подпись на бумаге, отказ от подписи, копия
заказным письмом (ТК РК ст. 65 п. 5). Тенантная таблица: на бою — шаг
``migrate_companies``.
"""

import django.db.models.deletion
import django.db.models.functions.datetime
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0050_personnel_order_apply'),
    ]

    operations = [
        migrations.CreateModel(
            name='DocAcknowledgement',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
                ('updated_at', models.DateTimeField(auto_now=True, db_default=django.db.models.functions.datetime.Now())),
                ('doc', models.CharField(max_length=32)),
                ('object_id', models.PositiveIntegerField()),
                ('method', models.CharField(choices=[('electronic', 'Ознакомлен(а) в системе'), ('paper', 'Подпись на бумаге'), ('refused', 'Отказ от подписи'), ('mailed', 'Копия заказным письмом')], max_length=16)),
                ('on', models.DateField()),
                ('recorded_by', models.IntegerField(blank=True, null=True)),
                ('note', models.CharField(blank=True, db_default='', default='', max_length=500)),
                ('employee', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='doc_acknowledgements', to='hr.employee')),
            ],
            options={
                'verbose_name': 'Ознакомление с кадровым документом',
                'verbose_name_plural': 'Ознакомления с кадровыми документами',
                'indexes': [models.Index(fields=['doc', 'object_id'], name='ix_hr_doc_ack_doc'), models.Index(fields=['employee', 'doc'], name='ix_hr_doc_ack_employee')],
                'constraints': [models.UniqueConstraint(fields=('doc', 'object_id', 'employee', 'method'), name='uq_hr_doc_ack')],
            },
        ),
    ]
