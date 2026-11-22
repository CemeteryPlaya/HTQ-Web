"""Журнал портала поставщика (T3.2; план этапа 3, §1 «Журнал портала»).

Каждое действие поставщика по ссылке — строка ``PortalEvent``: что сделано,
с какого IP (только ``X-Real-IP`` шлюза, T-23) и браузера. Журнал только для
записи: правку и удаление запрещает триггер БД (миграция
``0005_portal_events``), как у ``AuditLog``. ``meta`` — без токенов и
секретов: их сюда не пишет ``services/portal/access.record_event``.
"""

from __future__ import annotations

import uuid

from django.db import models
from django.db.models.functions import Now

from .supplier import Invitation

__all__ = ["OtpCode", "PortalEvent", "PortalEventKind"]


class PortalEventKind(models.TextChoices):
    BOUND = "bound", "Устройство привязано"
    BIND_REFUSED = "bind_refused", "Привязка отклонена"
    OFFER_SAVED = "offer_saved", "Черновик предложения сохранён"
    OFFER_SUBMITTED = "offer_submitted", "Предложение отправлено"
    OFFER_WITHDRAWN = "offer_withdrawn", "Предложение отозвано"
    DECLINED = "declined", "Отказ от участия"
    FILE_UPLOADED = "file_uploaded", "Файл загружен"
    FILE_REMOVED = "file_removed", "Файл удалён"
    DEVICE_RESET = "device_reset", "Привязка устройства сброшена"
    OTP_SENT = "otp_sent", "Код подтверждения отправлен"
    OTP_SEND_FAILED = "otp_send_failed", "Код подтверждения не отправлен"
    OTP_REJECTED = "otp_rejected", "Неверный код подтверждения"
    DEVICE_REBOUND = "device_rebound", "Устройство перепривязано кодом"


class PortalEvent(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # PROTECT: журнал переживает всё, что с приглашением происходит; удалить
    # приглашение с событиями нельзя — как и сами события.
    invitation = models.ForeignKey(Invitation, on_delete=models.PROTECT,
                                   related_name="portal_events")
    kind = models.CharField(max_length=24, choices=PortalEventKind.choices)
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=512, default="", blank=True)
    meta = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_default=Now())

    class Meta:
        indexes = [models.Index(fields=["invitation", "created_at"],
                                name="ix_tender_portal_event")]
        ordering = ("created_at",)
        verbose_name = "Событие портала"
        verbose_name_plural = "Журнал портала"


class OtpCode(models.Model):
    """Код подтверждения для перепривязки устройства (T4.2; мастер-план T-22).

    Сам код не хранится: ``code_hash`` — HMAC-SHA256 на ключе из
    ``SECRET_KEY`` над «приглашение + код» (``services/portal/otp.py``), так
    что утечка таблицы не даёт ни одного кода, а хэш одного приглашения не
    подходит к другому. Живой код — не использован, не погашен и не истёк;
    новый код гасит прежние (``superseded_at``). Попытки ввода — в
    ``attempts``: после пятой неудачи код гаснет, верный ввод после этого —
    отказ. Строки старше суток удаляет beat (``tasks.cleanup``)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    invitation = models.ForeignKey(Invitation, on_delete=models.CASCADE,
                                   related_name="otp_codes")
    code_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True, db_default=Now())
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0, db_default=0)
    used_at = models.DateTimeField(null=True, blank=True)
    superseded_at = models.DateTimeField(null=True, blank=True)
    ip = models.GenericIPAddressField(null=True, blank=True)

    class Meta:
        indexes = [models.Index(fields=["invitation", "created_at"], name="ix_tender_otp")]
        ordering = ("created_at",)
        verbose_name = "Код подтверждения"
        verbose_name_plural = "Коды подтверждения"
