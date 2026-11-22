"""Коды подтверждения для перепривязки устройства (T4.2; мастер-план T-22).

Expand: новая таблица ``OtpCode`` (в ней только HMAC кода) и новые виды
событий журнала портала. На бою — шагом ``migrate_companies``.
"""

import django.db.models.deletion
import django.db.models.functions.datetime
import uuid
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tender', '0009_outbound_email'),
    ]

    operations = [
        migrations.AlterField(
            model_name='portalevent',
            name='kind',
            field=models.CharField(choices=[('bound', 'Устройство привязано'), ('bind_refused', 'Привязка отклонена'), ('offer_saved', 'Черновик предложения сохранён'), ('offer_submitted', 'Предложение отправлено'), ('offer_withdrawn', 'Предложение отозвано'), ('declined', 'Отказ от участия'), ('file_uploaded', 'Файл загружен'), ('file_removed', 'Файл удалён'), ('device_reset', 'Привязка устройства сброшена'), ('otp_sent', 'Код подтверждения отправлен'), ('otp_send_failed', 'Код подтверждения не отправлен'), ('otp_rejected', 'Неверный код подтверждения'), ('device_rebound', 'Устройство перепривязано кодом')], max_length=24),
        ),
        migrations.CreateModel(
            name='OtpCode',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('code_hash', models.CharField(max_length=64)),
                ('created_at', models.DateTimeField(auto_now_add=True, db_default=django.db.models.functions.datetime.Now())),
                ('expires_at', models.DateTimeField()),
                ('attempts', models.PositiveSmallIntegerField(db_default=0, default=0)),
                ('used_at', models.DateTimeField(blank=True, null=True)),
                ('superseded_at', models.DateTimeField(blank=True, null=True)),
                ('ip', models.GenericIPAddressField(blank=True, null=True)),
                ('invitation', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='otp_codes', to='tender.invitation')),
            ],
            options={
                'verbose_name': 'Код подтверждения',
                'verbose_name_plural': 'Коды подтверждения',
                'ordering': ('created_at',),
                'indexes': [models.Index(fields=['invitation', 'created_at'], name='ix_tender_otp')],
            },
        ),
    ]
