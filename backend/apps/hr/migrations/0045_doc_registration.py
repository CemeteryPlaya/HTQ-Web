"""Журналы регистрации кадровых документов (учёт по запросу ФД, 20.11).

Только expand: две новые таблицы, существующие не трогаются. На бою — шаг
``migrate_companies`` (тенантная аппка ``hr``).
"""

import django.db.models.deletion
import django.db.models.functions.datetime
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0044_personnel_file_entry_title'),
    ]

    operations = [
        migrations.CreateModel(
            name='DocSequence',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('journal', models.CharField(choices=[('personnel', 'Приказы по личному составу'), ('leave', 'Отпуска'), ('trip', 'Командировки'), ('incentive', 'Поощрения'), ('discipline', 'Взыскания')], max_length=16)),
                ('year', models.PositiveSmallIntegerField()),
                ('last', models.PositiveIntegerField(db_default=0, default=0)),
                ('base', models.PositiveIntegerField(db_default=0, default=0)),
            ],
            options={
                'verbose_name': 'Счётчик журнала регистрации',
                'verbose_name_plural': 'Счётчики журналов регистрации',
                'constraints': [models.UniqueConstraint(fields=('journal', 'year'), name='uq_hr_doc_sequence')],
            },
        ),
        migrations.CreateModel(
            name='DocRegistration',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
                ('updated_at', models.DateTimeField(auto_now=True, db_default=django.db.models.functions.datetime.Now())),
                ('journal', models.CharField(choices=[('personnel', 'Приказы по личному составу'), ('leave', 'Отпуска'), ('trip', 'Командировки'), ('incentive', 'Поощрения'), ('discipline', 'Взыскания')], max_length=16)),
                ('year', models.PositiveSmallIntegerField()),
                ('seq', models.PositiveIntegerField()),
                ('number', models.CharField(max_length=32)),
                ('reg_date', models.DateField()),
                ('doc', models.CharField(max_length=32)),
                ('object_id', models.PositiveIntegerField()),
                ('title', models.CharField(blank=True, db_default='', default='', max_length=500)),
                ('registered_by', models.IntegerField(blank=True, null=True)),
                ('manual', models.BooleanField(db_default=False, default=False)),
                ('annulled_at', models.DateTimeField(blank=True, null=True)),
                ('annulled_by', models.IntegerField(blank=True, null=True)),
                ('annul_reason', models.CharField(blank=True, db_default='', default='', max_length=500)),
                ('employee', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='doc_registrations', to='hr.employee')),
            ],
            options={
                'verbose_name': 'Регистрация кадрового документа',
                'verbose_name_plural': 'Журнал регистрации кадровых документов',
                'indexes': [models.Index(fields=['doc', 'object_id'], name='ix_hr_doc_registration_doc')],
                'constraints': [models.UniqueConstraint(fields=('journal', 'year', 'seq'), name='uq_hr_doc_registration_number'), models.UniqueConstraint(condition=models.Q(('annulled_at__isnull', True)), fields=('doc', 'object_id'), name='uq_hr_doc_registration_live')],
            },
        ),
    ]
