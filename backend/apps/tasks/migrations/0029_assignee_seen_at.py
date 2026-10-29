"""Признак «новая задача» — ``TaskAssignee.seen_at`` (канбан-доски, этап 2, K2.5).

Expand: столбец допускает ``NULL``, старый код вставляет строки без него.
Тенантная аппка: на бою — шагом ``migrate_companies``.

Порядок (спека этапа 2 §2): столбец → заполнение ``seen_at = assigned_at``
всем существующим строкам (иначе после выкатки все старые задачи у всех стали
бы «новыми»; обратная — ничего) → частичный индекс по непросмотренным. Индекс
последним: строится уже по заполненной таблице и берёт только новые строки.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tasks', '0028_board_card_rank'),
    ]

    operations = [
        migrations.AddField(
            model_name='taskassignee',
            name='seen_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.RunSQL(
            sql="UPDATE tasks_taskassignee SET seen_at = assigned_at WHERE seen_at IS NULL",
            reverse_sql=migrations.RunSQL.noop,
        ),
        migrations.AddIndex(
            model_name='taskassignee',
            index=models.Index(condition=models.Q(('seen_at__isnull', True)),
                               fields=['user_id'], name='ix_task_assignee_unseen'),
        ),
    ]
