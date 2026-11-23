"""Outbox писем поставщикам: заведение, отправка с повтором, статус доставки
приглашения (T4.1; мастер-план T-25; ревью связности H-24).

- ``enqueue`` — строка ``OutboundEmail`` в транзакции события; отправку
  ставит хук коммита (``tasks.send_email`` с ``company_slug``). Тот же
  ``dedup_key`` второй строки не заводит — повтор события письма не дублирует.
- ``deliver`` — тело задачи: строку берёт под блокировкой и шлёт, только
  если она «Ожидает отправки» (брокер доставил задачу дважды — второе письмо
  не уйдёт). Сбой SMTP — ``attempts``/``last_error`` и ``RetryLater``: задача
  повторит с паузой; после ``MAX_ATTEMPTS`` — «Не отправлено».
- Статус приглашения ведёт только письмо-приглашение: принято SMTP — «Письмо
  отправлено» и ``sent_at`` (раньше их ставил выпуск ссылки, хотя письма не
  было, H-24), отказ — «Ошибка отправки» и текст в ``delivery_error``.
- ``send_now`` — письмо с кодом OTP прямо из запроса: код не хранится нигде
  (T-22), поэтому отложить его отправку не на чем.
- ``requeue_stale`` — подбор застрявших строк (брокер был недоступен на
  коммите или цепочка повторов оборвалась), из beat-задачи приёма (T4.3).
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from functools import partial
from html import escape as html_escape

from django.conf import settings
from django.core.mail import EmailMultiAlternatives, get_connection
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from apps.tender.models import (
    Invitation,
    InvitationStatus,
    OutboundEmail,
    OutboundEmailKind,
    OutboundEmailStatus,
)
from htqweb.fallback import fallback
from htqweb.tenancy import current_company_or_none

from . import sealed
from .templates import Letter

MAX_ATTEMPTS = 5
ERROR_MAX = 500
#: Ни одной попытки дольше этого — задача в очередь не попала (сбой брокера в
#: хуке коммита). Меньше — хук ещё может быть в пути.
REQUEUE_AFTER = timedelta(minutes=5)
#: Попытки были, строка всё ещё ждёт — цепочка повторов (паузы 1…5 мин)
#: заведомо оборвалась.
RETRY_CHAIN_DEAD_AFTER = timedelta(minutes=30)
#: Старше — не досылаем: напоминание о прошедшем сроке уже вредно.
MAX_AGE = timedelta(days=3)
REQUEUE_BATCH = 200

#: Ссылка уже у поставщика или вот-вот уйдёт — письмо-приглашение двигает
#: статус только из этих (открытое и поданное назад не откатываются).
_BEFORE_MAIL = (InvitationStatus.CREATED, InvitationStatus.LINK_ISSUED,
                InvitationStatus.DELIVERY_ERROR)


class RetryLater(Exception):
    """Сбой отправки — повторить позже (текст — без адресов и паролей SMTP)."""


def _key(value) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        return None


def _error_text(exc: Exception) -> str:
    return f"{type(exc).__name__}: {exc}"[:ERROR_MAX]


# ── заведение ───────────────────────────────────────────────────────────

def enqueue(*, kind: str, to: str, letter: Letter, dedup_key: str,
            invitation: Invitation | None = None, actor_id: int | None = None,
            secret_link: str | None = None) -> OutboundEmail | None:
    """Завести письмо и поставить отправку после коммита. ``None`` — письмо
    этого события уже есть (повтор), второе не заводится. ``secret_link`` —
    ссылка портала для ``sealed.LINK_PLACEHOLDER`` в теле: в строку она
    ложится только зашифрованной."""
    row = OutboundEmail(
        invitation=invitation, kind=kind, to=to, subject=letter.subject[:255],
        body_text=letter.text, body_html=letter.html, dedup_key=dedup_key[:160],
        created_by=actor_id, updated_by=actor_id)
    if secret_link:
        row.link_sealed = sealed.seal(secret_link, row.pk)
    try:
        with transaction.atomic():
            row.save(force_insert=True)
    except IntegrityError:
        return None
    transaction.on_commit(partial(schedule, row.pk, current_company_or_none()))
    return row


def schedule(email_id, company_slug: str | None) -> None:
    """Поставить задачу отправки. Брокер недоступен — письмо остаётся «Ожидает»
    и уйдёт с ``requeue_stale``; до первой компании (``public``) задачу
    ставит диспетчер beat, а не хук."""
    if not company_slug:
        return
    from apps.tender import tasks

    try:
        tasks.send_email.delay(company_slug=company_slug, email_id=str(email_id))
    except Exception as exc:
        fallback("tender.mail.schedule_failed", None, exc=exc,
                 reason="задача отправки письма не поставлена — уйдёт при подборе outbox")


def cancel_pending(invitation: Invitation, *, kinds: tuple[str, ...], reason: str) -> int:
    """Неотправленные письма приглашения — «Отменено»: старая ссылка после
    перевыпуска, приглашение после отзыва поставщику не уходят."""
    return OutboundEmail.objects.filter(
        invitation=invitation, status=OutboundEmailStatus.PENDING, kind__in=kinds,
    ).update(status=OutboundEmailStatus.CANCELLED, last_error=reason[:ERROR_MAX],
             link_sealed="", updated_at=timezone.now())


# ── отправка ────────────────────────────────────────────────────────────

def _message(row: OutboundEmail, *, text: str | None = None,
             html: str | None = None) -> EmailMultiAlternatives:
    connection = get_connection(timeout=settings.TENDER_MAIL_TIMEOUT)
    message = EmailMultiAlternatives(
        subject=row.subject, body=text if text is not None else row.body_text,
        from_email=settings.TENDER_FROM_EMAIL, to=[row.to], connection=connection)
    body_html = html if html is not None else row.body_html
    if body_html:
        message.attach_alternative(body_html, "text/html")
    return message


def _final_body(row: OutboundEmail) -> tuple[str, str]:
    """Тело к отправке: заглушка — расшифрованной ссылкой (только здесь)."""
    if not row.link_sealed:
        return row.body_text, row.body_html
    link = sealed.unseal(row.link_sealed, row.pk)
    return (row.body_text.replace(sealed.LINK_PLACEHOLDER, link),
            row.body_html.replace(sealed.LINK_PLACEHOLDER, html_escape(link, quote=True)))


def _obsolete(row: OutboundEmail) -> bool:
    """Приглашение отозвано — письма по нему, кроме письма об отмене, не нужны."""
    inv = row.invitation
    return (inv is not None and inv.revoked_at is not None
            and row.kind != OutboundEmailKind.CANCELLATION)


def _invitation_sent(row: OutboundEmail, now) -> None:
    if row.kind != OutboundEmailKind.INVITATION or row.invitation_id is None:
        return
    Invitation.objects.filter(pk=row.invitation_id).update(
        sent_at=now, delivery_error="", updated_at=now)
    Invitation.objects.filter(pk=row.invitation_id, status__in=_BEFORE_MAIL).update(
        status=InvitationStatus.SENT, updated_at=now)


def _invitation_failed(row: OutboundEmail, now) -> None:
    if row.kind != OutboundEmailKind.INVITATION or row.invitation_id is None:
        return
    Invitation.objects.filter(pk=row.invitation_id).update(
        delivery_error=row.last_error, updated_at=now)
    Invitation.objects.filter(pk=row.invitation_id, status=InvitationStatus.LINK_ISSUED).update(
        status=InvitationStatus.DELIVERY_ERROR, updated_at=now)


def deliver(email_id) -> str:
    """Отправить письмо. ``"sent"`` / ``"skipped"`` (не ожидает — уже ушло,
    отменено) / ``"failed"`` (попытки кончились); сбой с запасом попыток —
    ``RetryLater`` после коммита счётчика."""
    retry: Exception | None = None
    key = _key(email_id)
    with transaction.atomic():
        row = (OutboundEmail.objects.select_for_update(of=("self",))
               .select_related("invitation").filter(pk=key).first() if key else None)
        if row is None or row.status != OutboundEmailStatus.PENDING:
            return "skipped"
        now = timezone.now()
        if row.kind == OutboundEmailKind.OTP:
            # Письмо OTP уходит из запроса (``send_now``); в строке — маска
            # вместо кода, и отправлять её задачей бессмысленно.
            row.status, row.last_error = OutboundEmailStatus.CANCELLED, "код не хранится"
            row.save(update_fields=["status", "last_error", "updated_at"])
            return "skipped"
        if _obsolete(row):
            row.status, row.last_error = OutboundEmailStatus.CANCELLED, "приглашение отозвано"
            row.link_sealed = ""
            row.save(update_fields=["status", "last_error", "link_sealed", "updated_at"])
            return "skipped"
        row.attempts += 1
        row.last_attempt_at = now
        try:
            text, html = _final_body(row)
            _message(row, text=text, html=html).send(fail_silently=False)
        except Exception as exc:
            row.last_error = _error_text(exc)
            # Не расшифровалось (сменился SECRET_KEY) — повтор не поможет.
            gave_up = row.attempts >= MAX_ATTEMPTS or isinstance(exc, sealed.SealError)
            if gave_up:
                row.status = OutboundEmailStatus.FAILED
                row.link_sealed = ""
            row.save(update_fields=["attempts", "last_attempt_at", "last_error", "status",
                                    "link_sealed", "updated_at"])
            _invitation_failed(row, now)
            if gave_up:
                fallback("tender.mail.gave_up", None, exc=exc, expected=True,
                         reason="письмо поставщику не отправлено", kind=row.kind)
                return "failed"
            # Счётчик и ошибка сохраняются в этой транзакции, RetryLater —
            # ПОСЛЕ неё: raise внутри atomic() откатил бы save.
            retry = exc
        else:
            row.status, row.sent_at, row.last_error = OutboundEmailStatus.SENT, now, ""
            row.link_sealed = ""
            row.save(update_fields=["attempts", "last_attempt_at", "status", "sent_at",
                                    "last_error", "link_sealed", "updated_at"])
            _invitation_sent(row, now)
            return "sent"
    raise RetryLater(row.last_error) from retry


def send_now(row: OutboundEmail, *, text: str, html: str) -> bool:
    """Отправить письмо сразу, телом ``text``/``html`` вместо сохранённого
    (письмо OTP: в строке — замаскированный код). ``True`` — SMTP принял.
    Строка — уже закоммиченная; итог пишется в неё же."""
    now = timezone.now()
    try:
        _message(row, text=text, html=html).send(fail_silently=False)
    except Exception as exc:
        OutboundEmail.objects.filter(pk=row.pk).update(
            status=OutboundEmailStatus.FAILED, attempts=1, last_attempt_at=now,
            last_error=_error_text(exc), updated_at=now)
        fallback("tender.mail.otp_send_failed", None, exc=exc, expected=True,
                 reason="письмо с кодом подтверждения не отправлено")
        return False
    OutboundEmail.objects.filter(pk=row.pk).update(
        status=OutboundEmailStatus.SENT, attempts=1, last_attempt_at=now, sent_at=now,
        updated_at=now)
    return True


# ── подбор застрявших ───────────────────────────────────────────────────

def requeue_stale(*, limit: int = REQUEUE_BATCH) -> int:
    """Поставить в очередь застрявшие «Ожидает»; число поставленных. Двойной
    отправки нет: ``deliver`` шлёт только строку «Ожидает» под блокировкой.
    Письма OTP сюда не попадают — их отправляют из запроса."""
    now = timezone.now()
    ids = list(OutboundEmail.objects.filter(
        status=OutboundEmailStatus.PENDING, created_at__gte=now - MAX_AGE,
    ).exclude(kind=OutboundEmailKind.OTP).filter(
        Q(attempts=0, created_at__lt=now - REQUEUE_AFTER)
        | Q(attempts__gt=0, last_attempt_at__lt=now - RETRY_CHAIN_DEAD_AFTER),
    ).order_by("created_at").values_list("pk", flat=True)[:limit])
    slug = current_company_or_none()
    if not slug:
        # До первой компании задачам негде взять company_slug — шлём прямо здесь.
        for email_id in ids:
            try:
                deliver(email_id)
            except RetryLater:
                continue
        return len(ids)
    from apps.tender import tasks

    for done, email_id in enumerate(ids):
        try:
            tasks.send_email.delay(company_slug=slug, email_id=str(email_id))
        except Exception as exc:
            fallback("tender.mail.requeue_failed", None, exc=exc,
                     reason="застрявшие письма поставщикам не поставлены в очередь",
                     left=len(ids) - done)
            return done
    return len(ids)
