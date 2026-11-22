"""Письма поставщикам по событиям тендера (T4.1): какие приглашения получают
письмо и с каким ключом повтора. Зовутся из транзакции события — строка
outbox коммитится вместе с ним, отправка идёт после коммита.

Ключи повтора (``dedup_key``):

- приглашение — ``invitation:<приглашение>:<выпуск>``: выпуск — производная
  от хэша токена (не сам хэш), новая ссылка (перевыпуск) — новое письмо;
- продление и напоминание — ``…:<приглашение>:<срок>``: новый срок — новое
  письмо, повтор beat в том же сроке — нет;
- отмена — ``cancellation:<приглашение>``, итог — ``result:<приглашение>``.
"""

from __future__ import annotations

import hashlib

from django.db.models import Exists, OuterRef

from apps.companies import interface as companies
from apps.tender.models import (
    Invitation,
    InvitationStatus,
    OutboundEmail,
    OutboundEmailKind,
    Tender,
)
from htqweb.tenancy import current_company_or_none

from . import outbox, sealed, templates

#: Ссылка у поставщика (или уходит ему) и он не отказался — ему пишут о
#: продлении, напоминают о сроке, сообщают об отмене.
LINKED = (InvitationStatus.LINK_ISSUED, InvitationStatus.SENT,
          InvitationStatus.DELIVERY_ERROR, InvitationStatus.OPENED,
          InvitationStatus.SUBMITTED)
#: Напоминание — тем, кто ещё не подал предложение.
NOT_ANSWERED = (InvitationStatus.LINK_ISSUED, InvitationStatus.SENT,
                InvitationStatus.DELIVERY_ERROR, InvitationStatus.OPENED)


def customer() -> str:
    """Имя заказчика — компании, чья схема сейчас в контексте."""
    slug = current_company_or_none()
    company = companies.get_company(slug) if slug else None
    return (company or {}).get("name") or "Заказчик"


def _issue_mark(token_hash: str) -> str:
    return hashlib.sha256(f"tender-mail:{token_hash}".encode()).hexdigest()[:16]


def _deadline_mark(tender: Tender) -> str:
    return tender.deadline_at.isoformat() if tender.deadline_at else "-"


def _linked(tender: Tender, statuses=LINKED):
    return tender.invitations.filter(revoked_at__isnull=True, token_hash__isnull=False,
                                     status__in=statuses)


def invitation_link(invitation: Invitation, tender: Tender, link: str, *,
                    actor_id: int | None) -> None:
    """Письмо со ссылкой — в той же транзакции, где выпущен сырой токен. В теле —
    заглушка, ссылка — зашифрованной (``sealed``): сырого токена в таблице нет.
    Письмо прежней ссылки, если не ушло, отменяется: поставщик получит только
    живую."""
    outbox.cancel_pending(invitation, kinds=(OutboundEmailKind.INVITATION,),
                          reason="ссылка перевыпущена")
    outbox.enqueue(
        kind=OutboundEmailKind.INVITATION, to=invitation.email, invitation=invitation,
        letter=templates.invitation(customer=customer(), name=invitation.name,
                                    number=tender.number, deadline_at=tender.deadline_at,
                                    link=sealed.LINK_PLACEHOLDER),
        dedup_key=f"invitation:{invitation.pk}:{_issue_mark(invitation.token_hash or '')}",
        actor_id=actor_id, secret_link=link)


def extension(tender: Tender, *, actor_id: int | None) -> int:
    name, count = customer(), 0
    for inv in _linked(tender):
        count += bool(outbox.enqueue(
            kind=OutboundEmailKind.EXTENSION, to=inv.email, invitation=inv,
            letter=templates.extension(customer=name, name=inv.name, number=tender.number,
                                       deadline_at=tender.deadline_at),
            dedup_key=f"extension:{inv.pk}:{_deadline_mark(tender)}", actor_id=actor_id))
    return count


def reminder(tender: Tender, *, invited_before=None) -> int:
    """Напоминание за сутки тем, кто не подал и не отказался (beat, T4.3).
    ``invited_before`` — письмо-приглашение заведено позже — не напоминаем:
    приглашение пришло только что."""
    name, count = customer(), 0
    rows = _linked(tender, NOT_ANSWERED)
    if invited_before is not None:
        # Одно и то же письмо — и приглашение, и позднее срока (Exists, а не
        # exclude по связи: тот сравнил бы разные письма).
        rows = rows.exclude(Exists(OutboundEmail.objects.filter(
            invitation=OuterRef("pk"), kind=OutboundEmailKind.INVITATION,
            created_at__gt=invited_before)))
    for inv in rows:
        count += bool(outbox.enqueue(
            kind=OutboundEmailKind.REMINDER, to=inv.email, invitation=inv,
            letter=templates.reminder(customer=name, name=inv.name, number=tender.number,
                                      deadline_at=tender.deadline_at),
            dedup_key=f"reminder:{inv.pk}:{_deadline_mark(tender)}"))
    return count


def cancellation(tender: Tender, invitations: list[Invitation], *,
                 actor_id: int | None) -> int:
    """Отмена тендера — тем, у кого была ссылка (список берётся ДО отзыва)."""
    name, count = customer(), 0
    for inv in invitations:
        count += bool(outbox.enqueue(
            kind=OutboundEmailKind.CANCELLATION, to=inv.email, invitation=inv,
            letter=templates.cancellation(customer=name, name=inv.name,
                                          number=tender.number,
                                          reason=tender.cancel_reason),
            dedup_key=f"cancellation:{inv.pk}", actor_id=actor_id))
    return count


def cancellation_recipients(tender: Tender) -> list[Invitation]:
    return list(_linked(tender))


def results(tender: Tender) -> int:
    """Итог после утверждения выбора: победителям и не выбранным (S5-17)."""
    name, count = customer(), 0
    rows = tender.invitations.filter(
        revoked_at__isnull=True,
        status__in=(InvitationStatus.AWARDED, InvitationStatus.NOT_AWARDED))
    for inv in rows:
        won = inv.status == InvitationStatus.AWARDED
        count += bool(outbox.enqueue(
            kind=OutboundEmailKind.RESULT_WON if won else OutboundEmailKind.RESULT_LOST,
            to=inv.email, invitation=inv,
            letter=templates.result(customer=name, name=inv.name, number=tender.number,
                                    won=won),
            dedup_key=f"result:{inv.pk}"))
    return count
