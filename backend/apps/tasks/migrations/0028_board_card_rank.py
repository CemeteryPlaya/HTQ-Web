"""Ранги карточек на досках (канбан-доски, этап 2, K2.1).

Expand: новая таблица, старый код её не знает. Тенантная аппка: на бою —
шагом ``migrate_companies``.
"""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tasks', '0027_department_link_kind'),
    ]

    operations = [
        migrations.CreateModel(
            name='BoardCardRank',
            fields=[
                ('id', models.AutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('board_kind', models.CharField(choices=[('personal', 'Personal'), ('department', 'Department'), ('project', 'Project')], max_length=12)),
                ('board_id', models.IntegerField()),
                ('rank', models.CharField(db_collation='C', max_length=64)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('task', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='board_ranks', to='tasks.task')),
            ],
            options={
                'verbose_name': 'Ранг карточки на доске',
                'verbose_name_plural': 'Ранги карточек на досках',
                'constraints': [models.UniqueConstraint(fields=('board_kind', 'board_id', 'task'), name='uq_board_card_rank')],
            },
        ),
    ]
