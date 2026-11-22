"""Приём предложений по часам (T4.3; ревью связности H-24): beat раз в 5
минут закрывает приём по сроку, напоминает поставщикам за сутки и подбирает
застрявшие письма outbox.

Закрытие по сроку — тот же переход, что ручное «Вскрыть»
(``comparison.opening.open_tender`` с ``ctx=None``: действует служебная
учётка портала): приглашения без отправленной версии — «Срок истёк», ни
одного предложения — «Не состоялся» и заявка снова «Утверждена». Каждый
тендер — своей транзакцией: сбой одного не останавливает остальные.
Напоминание — тем, кто не подал и не отказался, по одному на срок (ключ
повтора outbox), и не тем, кого пригласили меньше чем за сутки до срока:
приглашение и так пришло только что.
"""

from __future__ import annotations

import logging
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.tender.models import Tender, TenderStatus
from apps.tender.services.comparison import opening
from apps.tender.services.mail import outbox, supplier_mail
from htqweb.errors import DomainError

from . import notices

logger = logging.getLogger(__name__)

REMIND_BEFORE = timedelta(hours=24)


def close_expired(now=None) -> list[str]:
    """Вскрыть тендеры, чей срок приёма прошёл; номера вскрытых."""
    now = now or timezone.now()
    due = list(Tender.objects.filter(status=TenderStatus.INTAKE, deadline_at__lte=now)
               .order_by("deadline_at").values_list("pk", flat=True))
    closed = []
    for tender_id in due:
        try:
            with transaction.atomic():
                tender = opening.open_tender(None, tender_id)
                notices.intake_closed(tender)
        except DomainError as exc:
            # Закупщик вскрыл или отменил тендер между выборкой и блокировкой.
            logger.info("tender intake close skipped %s: %s", tender_id, exc)
            continue
        closed.append(tender.number)
    return closed


def remind(now=None) -> int:
    """Напоминания за сутки до срока; число заведённых писем."""
    now = now or timezone.now()
    count = 0
    rows = Tender.objects.filter(status=TenderStatus.INTAKE, deadline_at__gt=now,
                                 deadline_at__lte=now + REMIND_BEFORE)
    for tender in rows:
        with transaction.atomic():
            count += supplier_mail.reminder(
                tender, invited_before=tender.deadline_at - REMIND_BEFORE)
    return count


def tick(now=None) -> dict:
    now = now or timezone.now()
    return {"closed": close_expired(now), "reminders": remind(now),
            "requeued": outbox.requeue_stale()}
