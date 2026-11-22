"""Outbox писем поставщикам (T4.1; мастер-план T-25, §3.2).

Письмо — строка ``OutboundEmail``, заведённая в транзакции события
(публикация, продление, отмена, итог); отправляет её Celery-задача
``apps.tender.tasks.send_email`` после коммита, с повтором. Повтор события
письма не дублирует: ``dedup_key`` уникален (одно письмо на приглашение и
событие), а задача шлёт только строку «Ожидает отправки».

Сырых токенов ссылок и кодов OTP в строке нет. Письмо со ссылкой заводится
там, где сырой токен ещё на руках (публикация, перевыпуск), но тело
хранится с заглушкой вместо ссылки, а сама ссылка — только зашифрованной в
``link_sealed`` (``services/mail/sealed.py``): её расшифровывает задача
отправки, а после приёма SMTP, отмены или последней неудачи поле стирается.
Код OTP в таблицу не попадает вовсе: его письмо отправляется сразу
(``services/mail/outbox.send_now``), а в строке — тело с маской кода.
"""

from __future__ import annotations

from django.db import models

from .core import TenderModel
from .supplier import Invitation

__all__ = ["OutboundEmail", "OutboundEmailKind", "OutboundEmailStatus"]


class OutboundEmailKind(models.TextChoices):
    INVITATION = "invitation", "Приглашение"
    EXTENSION = "extension", "Продление срока"
    REMINDER = "reminder", "Напоминание о сроке"
    CANCELLATION = "cancellation", "Отмена тендера"
    RESULT_WON = "result_won", "Итог: выбран"
    RESULT_LOST = "result_lost", "Итог: не выбран"
    OTP = "otp", "Код подтверждения"


class OutboundEmailStatus(models.TextChoices):
    PENDING = "pending", "Ожидает отправки"
    SENT = "sent", "Отправлено"
    FAILED = "failed", "Не отправлено"
    # Письмо потеряло смысл до отправки: ссылку перевыпустили, приглашение
    # отозвали — старая ссылка поставщику не уходит.
    CANCELLED = "cancelled", "Отменено"


class OutboundEmail(TenderModel):
    invitation = models.ForeignKey(Invitation, on_delete=models.PROTECT, null=True,
                                   blank=True, related_name="emails")
    kind = models.CharField(max_length=16, choices=OutboundEmailKind.choices)
    to = models.CharField(max_length=254)
    subject = models.CharField(max_length=255)
    body_text = models.TextField()
    body_html = models.TextField(default="", blank=True)
    # Ссылка портала для заглушки в теле — AES-GCM (``sealed.seal``); пусто —
    # ссылки нет или письмо уже не отправляется (стёрта).
    link_sealed = models.TextField(default="", blank=True)
    # Одно письмо на событие: «приглашение:<ключ>:<выпуск ссылки>»,
    # «напоминание:<ключ>:<срок>» и т. п. (``services/mail/outbox``).
    dedup_key = models.CharField(max_length=160)
    status = models.CharField(max_length=12, choices=OutboundEmailStatus.choices,
                              default=OutboundEmailStatus.PENDING)
    attempts = models.PositiveSmallIntegerField(default=0, db_default=0)
    last_error = models.TextField(default="", blank=True)
    last_attempt_at = models.DateTimeField(null=True, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["dedup_key"], name="uq_tender_email_dedup"),
        ]
        indexes = [models.Index(fields=["status", "created_at"], name="ix_tender_email_status")]
        ordering = ("created_at",)
        verbose_name = "Письмо поставщику"
        verbose_name_plural = "Письма поставщикам"

    def __str__(self) -> str:
        return f"{self.get_kind_display()} → {self.to}"
