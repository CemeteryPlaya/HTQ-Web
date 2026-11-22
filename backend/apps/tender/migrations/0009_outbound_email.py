"""Outbox писем поставщикам и честный статус приглашения (T4.1; ревью
связности H-24).

Expand: новая таблица ``OutboundEmail`` и новые значения статуса приглашения
(«Ссылка выпущена»; «Отправлено» теперь значит «письмо принято SMTP»).
До этапа 4 писем не было, а выпуск ссылки ставил «Отправлено» и ``sent_at`` —
такие строки получают «Ссылка выпущена» и пустой ``sent_at``: ни одно письмо
не уходило. Откат данных не нужен (старый код читает ``link_issued`` как
незнакомый статус только в подписи), поэтому обратный шаг пустой.

На бою — шагом ``migrate_companies`` (тенантная аппка).
"""

import django.db.models.deletion
import django.db.models.functions.datetime
import uuid
from django.db import migrations, models


def links_were_never_mailed(apps, schema_editor):
    Invitation = apps.get_model("tender", "Invitation")
    Invitation.objects.filter(status="sent").update(status="link_issued", sent_at=None)
    Invitation.objects.filter(sent_at__isnull=False).update(sent_at=None)


class Migration(migrations.Migration):

    dependencies = [
        ('tender', '0008_delivery'),
    ]

    operations = [
        migrations.AlterField(
            model_name='invitation',
            name='status',
            field=models.CharField(choices=[('created', 'Создано'), ('link_issued', 'Ссылка выпущена'), ('sent', 'Письмо отправлено'), ('delivery_error', 'Ошибка отправки'), ('opened', 'Открыто'), ('submitted', 'Предложение подано'), ('declined', 'Отказ от участия'), ('awarded', 'Победитель'), ('not_awarded', 'Не выбран'), ('revoked', 'Отозвано'), ('expired', 'Срок истёк')], default='created', max_length=16),
        ),
        migrations.CreateModel(
            name='OutboundEmail',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('created_at', models.DateTimeField(auto_now_add=True, db_default=django.db.models.functions.datetime.Now())),
                ('created_by', models.IntegerField(blank=True, null=True)),
                ('updated_at', models.DateTimeField(auto_now=True, db_default=django.db.models.functions.datetime.Now())),
                ('updated_by', models.IntegerField(blank=True, null=True)),
                ('kind', models.CharField(choices=[('invitation', 'Приглашение'), ('extension', 'Продление срока'), ('reminder', 'Напоминание о сроке'), ('cancellation', 'Отмена тендера'), ('result_won', 'Итог: выбран'), ('result_lost', 'Итог: не выбран'), ('otp', 'Код подтверждения')], max_length=16)),
                ('to', models.CharField(max_length=254)),
                ('subject', models.CharField(max_length=255)),
                ('body_text', models.TextField()),
                ('body_html', models.TextField(blank=True, default='')),
                ('dedup_key', models.CharField(max_length=160)),
                ('status', models.CharField(choices=[('pending', 'Ожидает отправки'), ('sent', 'Отправлено'), ('failed', 'Не отправлено'), ('cancelled', 'Отменено')], default='pending', max_length=12)),
                ('attempts', models.PositiveSmallIntegerField(db_default=0, default=0)),
                ('last_error', models.TextField(blank=True, default='')),
                ('last_attempt_at', models.DateTimeField(blank=True, null=True)),
                ('sent_at', models.DateTimeField(blank=True, null=True)),
                ('invitation', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='emails', to='tender.invitation')),
            ],
            options={
                'verbose_name': 'Письмо поставщику',
                'verbose_name_plural': 'Письма поставщикам',
                'ordering': ('created_at',),
                'indexes': [models.Index(fields=['status', 'created_at'], name='ix_tender_email_status')],
                'constraints': [models.UniqueConstraint(fields=('dedup_key',), name='uq_tender_email_dedup')],
            },
        ),
        migrations.RunPython(links_were_never_mailed, migrations.RunPython.noop),
    ]
