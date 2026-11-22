"""Рекрутинг от задачи (22.11, ``apps/hr/recruitment``).

Только expand: новые столбцы с умолчаниями, новая таблица журнала кандидата,
у почты кандидата — умолчание пустой строкой (колонка была NOT NULL без
умолчания, а почта стала необязательной).

* ``Vacancy`` — ``task_id`` (задача «Подбор сотрудника», уникальна среди
  заданных), ``headcount``, ``desired_start``, ``requested_by``,
  ``close_reason``;
* ``Application`` — ФИО раздельно, источник, согласие на ПДн, собеседование
  и его подзадача, дата выхода и подзадача «Выход сотрудника», карточка
  сотрудника, причина отказа;
* ``ApplicationEvent`` — журнал кандидата.

Тенантная: на бою — шаг ``migrate_companies``.
"""

import django.db.models.deletion
import django.db.models.functions.datetime
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('hr', '0047_training_from_groups'),
    ]

    operations = [
        migrations.CreateModel(
            name='ApplicationEvent',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('kind', models.CharField(choices=[('created', 'Кандидат добавлен'), ('stage', 'Смена этапа'), ('interview', 'Собеседование назначено'), ('edited', 'Анкета изменена'), ('employee', 'Карточка сотрудника')], max_length=20)),
                ('from_status', models.CharField(blank=True, db_default='', default='', max_length=30)),
                ('to_status', models.CharField(blank=True, db_default='', default='', max_length=30)),
                ('comment', models.TextField(blank=True, db_default='', default='')),
                ('actor_id', models.IntegerField(blank=True, null=True)),
                ('created_at', models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
            ],
            options={
                'verbose_name': 'Событие кандидата',
                'verbose_name_plural': 'События кандидатов',
                'ordering': ['created_at', 'id'],
            },
        ),
        migrations.AddField(
            model_name='application',
            name='created_by',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='employee',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='from_applications', to='hr.employee'),
        ),
        migrations.AddField(
            model_name='application',
            name='first_name',
            field=models.CharField(blank=True, db_default='', default='', max_length=100),
        ),
        migrations.AddField(
            model_name='application',
            name='interview_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='interview_place',
            field=models.CharField(blank=True, db_default='', default='', max_length=255),
        ),
        migrations.AddField(
            model_name='application',
            name='interview_task_id',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='interviewer_id',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='last_name',
            field=models.CharField(blank=True, db_default='', default='', max_length=100),
        ),
        migrations.AddField(
            model_name='application',
            name='middle_name',
            field=models.CharField(blank=True, db_default='', default='', max_length=100),
        ),
        migrations.AddField(
            model_name='application',
            name='onboarding_task_id',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='pd_consent_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='rejection_reason',
            field=models.TextField(blank=True, db_default='', default=''),
        ),
        migrations.AddField(
            model_name='application',
            name='source',
            field=models.CharField(blank=True, choices=[('hh', 'hh.kz'), ('referral', 'Рекомендация'), ('site', 'Сайт компании'), ('social', 'Соцсети'), ('agency', 'Кадровое агентство'), ('other', 'Другое')], db_default='', default='', max_length=20),
        ),
        migrations.AddField(
            model_name='application',
            name='start_date',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='application',
            name='status_changed_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='vacancy',
            name='close_reason',
            field=models.CharField(blank=True, choices=[('filled', 'Укомплектована'), ('cancelled', 'Отменена'), ('manual', 'Закрыта')], db_default='', default='', max_length=20),
        ),
        migrations.AddField(
            model_name='vacancy',
            name='desired_start',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='vacancy',
            name='headcount',
            field=models.PositiveSmallIntegerField(db_default=1, default=1),
        ),
        migrations.AddField(
            model_name='vacancy',
            name='requested_by',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='vacancy',
            name='task_id',
            field=models.IntegerField(blank=True, null=True),
        ),
        migrations.AlterField(
            model_name='application',
            name='candidate_email',
            field=models.CharField(blank=True, db_default='', default='', max_length=255),
        ),
        migrations.AddConstraint(
            model_name='vacancy',
            constraint=models.UniqueConstraint(condition=models.Q(('task_id__isnull', False)), fields=('task_id',), name='uq_hr_vacancy_task'),
        ),
        migrations.AddConstraint(
            model_name='vacancy',
            constraint=models.CheckConstraint(condition=models.Q(('headcount__gte', 1), ('headcount__lte', 100)), name='ck_hr_vacancy_headcount'),
        ),
        migrations.AddConstraint(
            model_name='vacancy',
            constraint=models.CheckConstraint(condition=models.Q(('close_reason__in', ['', 'filled', 'cancelled', 'manual'])), name='ck_hr_vacancy_close_reason'),
        ),
        migrations.AddField(
            model_name='applicationevent',
            name='application',
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='events', to='hr.application'),
        ),
    ]
