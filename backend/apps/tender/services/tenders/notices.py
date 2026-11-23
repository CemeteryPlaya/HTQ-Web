"""Уведомления закупщику — автору тендера (T4.3; мастер-план T-25: внутренним
пользователям — ``notifications.interface.notify``).

- пришло предложение — без письма (на каждую версию КП было бы шумом;
  Telegram — по выбранным разделам получателя);
- ответили все приглашённые — можно вскрыть досрочно (S5-02), с письмом;
- приём закрыт по сроку — вскрыт или «Не состоялся», с письмом.

Запись — под своей точкой сохранения: сбой центра не роняет ни отправку
предложения поставщиком, ни закрытие приёма beat-задачей, но и не глотается
молча (``fallback``). Центр выключен — предусмотренная деградация.
"""

from __future__ import annotations

from django.apps import apps as registry
from django.db import transaction

from apps.core.services import ServiceDisabled
from apps.tender.models import Invitation, Offer, Tender, TenderStatus
from htqweb.fallback import fallback
from htqweb.tenancy import current_company_or_none

from . import tenders

EVENT_OFFER = "tender.offer_received"
EVENT_ANSWERED = "tender.all_answered"
EVENT_CLOSED = "tender.intake_closed"
TARGET = "tender.tender"
#: Окно без дублей «ответили все»: поставщик отозвал и подал снова — второе
#: такое же уведомление за сутки не нужно.
ANSWERED_DEDUPE_SECONDS = 24 * 3600


def url_of(tender: Tender) -> str:
    return f"/tender/tenders/{tender.pk}"


def _notify(tender: Tender, *, event: str, title: str, text: str = "",
            deliver: bool, dedupe: int | None = None) -> None:
    if not registry.is_installed("apps.notifications"):
        return
    company = current_company_or_none()
    if company is None:
        fallback("tender.notices.no_company", None, expected=True,
                 reason="нет контекста компании — закупщик не уведомлён", event=event)
        return
    from apps.notifications import interface as notifications

    try:
        with transaction.atomic():
            notifications.notify(
                recipients=[tender.author_id], event=event, title=title, text=text,
                url=url_of(tender), company_slug=company, target_type=TARGET,
                target_id=str(tender.pk), deliver=deliver, dedupe_window_seconds=dedupe)
    except ServiceDisabled as exc:
        fallback("tender.notices.disabled", None, expected=True, exc=exc,
                 reason="центр уведомлений выключен — закупщик не уведомлён", event=event)
    except Exception as exc:
        fallback("tender.notices.failed", None, exc=exc,
                 reason="центр уведомлений не принял уведомление закупщику", event=event)


def offer_received(tender: Tender, invitation: Invitation, offer: Offer) -> None:
    version = f" (версия {offer.number})" if offer.number and offer.number > 1 else ""
    _notify(tender, event=EVENT_OFFER, deliver=False,
            title=f"Тендер {tender.number}: предложение от {invitation.name}{version}")


def after_answer(tender: Tender) -> None:
    """После подачи или отказа: ответили все, а срок ещё идёт — можно вскрыть."""
    if tenders.intake_open(tender) and tenders.everyone_answered(tender):
        _notify(tender, event=EVENT_ANSWERED, deliver=True, dedupe=ANSWERED_DEDUPE_SECONDS,
                title=f"Тендер {tender.number}: ответили все участники — можно вскрыть",
                text="Приём ещё идёт, но все приглашённые подали предложения или "
                     "отказались: вскрыть тендер можно досрочно.")


def intake_closed(tender: Tender) -> None:
    if tender.status == TenderStatus.FAILED:
        _notify(tender, event=EVENT_CLOSED, deliver=True,
                title=f"Тендер {tender.number} не состоялся: к сроку нет предложений",
                text="Заявка снова «Утверждена» — объявите новый тендер или верните "
                     "позиции в План.")
        return
    offers = tender.invitations.filter(status="submitted").count()
    _notify(tender, event=EVENT_CLOSED, deliver=True,
            title=f"Тендер {tender.number}: приём закрыт по сроку — выберите поставщиков",
            text=f"Предложений к сроку: {offers}. Тендер вскрыт, сравнение открыто.")
