"""Перепривязка устройства кодом из письма (T4.2; мастер-план T-22, T-23).

Ссылка закреплена за устройством (T-21). Сменил поставщик телефон — раньше
только закупщик мог сбросить привязку; теперь поставщик сам получает код на
адрес приглашения и переносит ссылку на новое устройство — в том числе
после итога тендера (ревью связности M-03).

- ``send`` — шесть цифр, письмом сразу (``outbox.send_now``): код не
  хранится нигде, ни в таблице кодов (там HMAC), ни в outbox (там маска),
  поэтому отложить отправку на Celery не на чем. Новый код гасит прежние.
  Лимиты — 3 отправки в час на приглашение и N в час на IP;
- ``verify`` — живой код (не использован, не погашен, не истёк — 10 минут);
  неверный ввод увеличивает счётчик попыток, пятая неудача гасит код, шестая
  попытка — 429, даже с верным кодом. Верный код используется один раз:
  прежние привязки приглашения отзываются (старое устройство получает
  403 ``E-TND-06``), это устройство привязывается и получает cookie.

Лимиты — fail-closed (T-23): хранилище счётчиков не ответило — отказ 429,
а не пропуск: перебор кода и есть то, от чего лимит защищает. Неизвестный,
отозванный, перевыпущенный токен — тот же единый 404, что у всего портала.
В журнал портала пишутся отправка, неудача ввода и перепривязка — без кода
и его хэша (``access._clean_meta`` отбрасывает и случайно положенные).
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.tender.models import (
    DeviceBinding,
    Invitation,
    InvitationStatus,
    OtpCode,
    OutboundEmail,
    OutboundEmailKind,
    PortalEventKind,
    Tender,
)
from apps.tender import schemas
from apps.tender.services.mail import outbox, supplier_mail, templates
from htqweb import ratelimit
from htqweb.errors import DomainError

from . import access
from .binding import OPENS

DIGITS = 6
TTL = timedelta(minutes=10)
MAX_ATTEMPTS = 5
#: Строки кодов старше этого удаляет beat (``tasks.cleanup``).
KEEP = timedelta(days=1)
_CODE = re.compile(r"^\d{6}$")


# ── код и хэш ───────────────────────────────────────────────────────────

def _hmac_key() -> bytes:
    return hashlib.sha256(f"tender-otp:{settings.SECRET_KEY}".encode()).digest()


def code_hash(invitation_id, code: str) -> str:
    """HMAC-SHA256 «приглашение:код»: хэш одного приглашения к другому не
    подходит, а без ``SECRET_KEY`` перебрать миллион кодов по таблице нельзя."""
    message = f"{invitation_id}:{code}".encode()
    return hmac.new(_hmac_key(), message, hashlib.sha256).hexdigest()


def new_code() -> str:
    return f"{secrets.randbelow(10 ** DIGITS):0{DIGITS}d}"


def mask_email(email: str) -> str:
    """``s***@alfa.kz`` — поставщик узнаёт свой адрес, посторонний — нет."""
    local, _, domain = (email or "").partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"


# ── ошибки ──────────────────────────────────────────────────────────────

def _invalid() -> DomainError:
    return DomainError("E-TND-15", "Код недействителен или устарел. Запросите новый код.",
                       fields=[{"field": "code", "message": "Код недействителен"}])


def _wrong(left: int) -> DomainError:
    text = (f"Неверный код. Осталось попыток: {left}." if left
            else "Неверный код. Попытки исчерпаны — запросите новый код.")
    return DomainError("E-TND-15", text, details={"attempts_left": left},
                       fields=[{"field": "code", "message": "Неверный код"}])


def _limit_closed(bucket: str, key: str, limit: int, window: int) -> None:
    if not ratelimit.hit(bucket, key, limit=limit, window=window, fail_closed=True):
        raise access.rate_limited(bucket, key, window)


def _same_link(invitation: Invitation) -> Invitation:
    """Приглашение под блокировкой — с той же ссылкой и не отозвано: отзыв и
    перевыпуск закупщик делает под той же блокировкой."""
    inv = Invitation.objects.select_for_update().get(pk=invitation.pk)
    if inv.revoked_at is not None or inv.token_hash != invitation.token_hash:
        raise access.dead_link()
    return inv


# ── отправка ────────────────────────────────────────────────────────────

def send(request, token: str) -> dict:
    """Отправить код на адрес приглашения. Ответ — маска адреса и срок."""
    access.check_write(request)
    invitation, tender = access.resolve(request, token)
    ip, agent = access.client_ip(request), access.user_agent(request)
    _limit_closed("tender_portal_otp_send", str(invitation.pk),
                  settings.TENDER_PORTAL_OTP_SEND_LIMIT, access.HOUR)
    if ip:
        _limit_closed("tender_portal_otp_ip", ip, settings.TENDER_PORTAL_OTP_IP_LIMIT,
                      access.HOUR)
    code, minutes = new_code(), int(TTL.total_seconds() // 60)
    customer = supplier_mail.customer()
    with transaction.atomic():
        inv = _same_link(invitation)
        now = timezone.now()
        OtpCode.objects.filter(invitation=inv, used_at__isnull=True,
                               superseded_at__isnull=True).update(superseded_at=now)
        otp = OtpCode.objects.create(invitation=inv, code_hash=code_hash(inv.pk, code),
                                     expires_at=now + TTL, ip=ip)
        masked = templates.otp(customer=customer, number=tender.number,
                               code=templates.CODE_MASK, minutes=minutes)
        row = OutboundEmail.objects.create(
            invitation=inv, kind=OutboundEmailKind.OTP, to=inv.email,
            subject=masked.subject, body_text=masked.text, body_html=masked.html,
            dedup_key=f"otp:{otp.pk}")
    letter = templates.otp(customer=customer, number=tender.number, code=code,
                           minutes=minutes)
    if not outbox.send_now(row, text=letter.text, html=letter.html):
        OtpCode.objects.filter(pk=otp.pk).update(superseded_at=timezone.now())
        access.log_event(inv, PortalEventKind.OTP_SEND_FAILED, ip=ip, user_agent=agent,
                         meta={"otp": str(otp.pk)})
        raise DomainError("E-SYS-01", "Не удалось отправить код. Повторите попытку позже.",
                          status=503)
    access.log_event(inv, PortalEventKind.OTP_SENT, ip=ip, user_agent=agent,
                     meta={"otp": str(otp.pk)})
    return {"sent": True, "email": mask_email(inv.email),
            "expires_in": int(TTL.total_seconds())}


# ── проверка ────────────────────────────────────────────────────────────

def _latest(inv: Invitation) -> OtpCode | None:
    return (OtpCode.objects.select_for_update().filter(invitation=inv)
            .order_by("-created_at").first())


def _rebind(inv: Invitation, request, *, ip, agent, now) -> tuple[DeviceBinding, str]:
    """Прежние привязки — отозваны, это устройство — привязано."""
    revoked = DeviceBinding.objects.filter(invitation=inv, revoked_at__isnull=True).update(
        revoked_at=now, updated_at=now)
    secret = access.device_secret(request) or secrets.token_urlsafe(32)
    binding = DeviceBinding.objects.create(invitation=inv, secret_hash=access.digest(secret),
                                           user_agent=agent, ip=ip)
    fields = ["updated_at"]
    if inv.first_opened_at is None:
        inv.first_opened_at = now
        fields.append("first_opened_at")
    if inv.status in OPENS:
        inv.status = InvitationStatus.OPENED
        fields.append("status")
    inv.save(update_fields=fields)
    access.log_event(inv, PortalEventKind.DEVICE_REBOUND, ip=ip, user_agent=agent,
                     meta={"binding": str(binding.pk), "devices_revoked": revoked,
                           "reused_cookie": secret == access.device_secret(request)})
    return binding, secret


def verify(request, token: str) -> tuple[Tender, str]:
    """Проверить код и перепривязать устройство. Ответ — тендер (для карточки)
    и секрет для cookie. Тело разбирается после ссылки и лимитов, как у всех
    ручек портала. Отказ — ``DomainError`` ПОСЛЕ коммита счётчика попыток:
    откат транзакции вернул бы попытку перебирающему."""
    access.check_write(request)
    invitation, tender = access.resolve(request, token)
    ip, agent = access.client_ip(request), access.user_agent(request)
    if ip:
        _limit_closed("tender_portal_otp_verify_ip", ip,
                      settings.TENDER_PORTAL_OTP_VERIFY_IP_LIMIT, access.HOUR)
    code = (access.parse_body(request, schemas.PortalOtpVerifyIn).code or "").strip()
    refusal: DomainError | None = None
    secret = ""
    with transaction.atomic():
        inv = _same_link(invitation)
        now = timezone.now()
        otp = _latest(inv)
        if otp is None or otp.used_at is not None or otp.expires_at <= now:
            refusal = _invalid()
        elif otp.attempts >= MAX_ATTEMPTS:
            refusal = access.rate_limited("tender_portal_otp_verify", str(otp.pk),
                                          int(TTL.total_seconds()))
        elif otp.superseded_at is not None:
            refusal = _invalid()
        elif not ratelimit.hit("tender_portal_otp_verify", str(otp.pk), limit=MAX_ATTEMPTS,
                               window=int(TTL.total_seconds()), fail_closed=True):
            refusal = access.rate_limited("tender_portal_otp_verify", str(otp.pk),
                                          int(TTL.total_seconds()))
        elif not (_CODE.match(code)
                  and hmac.compare_digest(otp.code_hash, code_hash(inv.pk, code))):
            otp.attempts += 1
            if otp.attempts >= MAX_ATTEMPTS:
                otp.superseded_at = now
            otp.save(update_fields=["attempts", "superseded_at"])
            access.log_event(inv, PortalEventKind.OTP_REJECTED, ip=ip, user_agent=agent,
                             meta={"otp": str(otp.pk), "attempts": otp.attempts})
            refusal = _wrong(MAX_ATTEMPTS - otp.attempts)
        else:
            otp.used_at = now
            otp.save(update_fields=["used_at"])
            _binding, secret = _rebind(inv, request, ip=ip, agent=agent, now=now)
    if refusal is not None:
        raise refusal
    return tender, secret


# ── уборка ──────────────────────────────────────────────────────────────

def purge(now=None) -> int:
    """Удалить коды старше суток (beat): живых среди них нет — срок 10 минут."""
    now = now or timezone.now()
    deleted, _ = OtpCode.objects.filter(created_at__lt=now - KEEP).delete()
    return deleted
