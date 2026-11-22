"""Личное дело сотрудника: реквизиты дела и учёт его документов для описи.

Две новые таблицы — expand-шаг без правки существующих; в схемы компаний
доводится ``manage.py migrate_companies`` (старт контейнера зовёт только
``migrate_shared``). Файлы дела лежат в ``apps.files`` (владелец
``hr.employee``, типы — ``files/0009_hr_personnel_file_types``).
"""

import django.db.models.deletion
import django.db.models.functions.datetime
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0038_acting_assignment'),
    ]

    operations = [
        migrations.CreateModel(
            name='PersonnelFile',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
                ('updated_at', models.DateTimeField(auto_now=True, db_default=django.db.models.functions.datetime.Now())),
                ('number', models.CharField(blank=True, max_length=64, null=True, unique=True)),
                ('opened_at', models.DateField(blank=True, null=True)),
                ('closed_at', models.DateField(blank=True, null=True)),
                ('handed_to_archive_at', models.DateField(blank=True, null=True)),
                ('categories', models.JSONField(db_default=[], default=list)),
                ('marks', models.JSONField(db_default={}, default=dict)),
                ('note', models.TextField(blank=True, db_default='', default='')),
                ('employee', models.OneToOneField(db_index=False, on_delete=django.db.models.deletion.CASCADE, related_name='personnel_file', to='hr.employee')),
            ],
            options={
                'verbose_name': 'Личное дело',
                'verbose_name_plural': 'Личные дела',
            },
        ),
        migrations.CreateModel(
            name='PersonnelFileEntry',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
                ('updated_at', models.DateTimeField(auto_now=True, db_default=django.db.models.functions.datetime.Now())),
                ('file_document_id', models.CharField(max_length=64)),
                ('item_code', models.CharField(max_length=64)),
                ('doc_date', models.DateField(blank=True, null=True)),
                ('doc_number', models.CharField(blank=True, db_default='', default='', max_length=128)),
                ('sheets', models.PositiveIntegerField(blank=True, null=True)),
                ('extracted_at', models.DateField(blank=True, null=True)),
                ('employee', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='personnel_file_entries', to='hr.employee')),
            ],
            options={
                'verbose_name': 'Документ личного дела',
                'verbose_name_plural': 'Документы личных дел',
                'constraints': [models.UniqueConstraint(fields=('file_document_id',), name='uq_personnel_file_entry_document')],
            },
        ),
    ]
