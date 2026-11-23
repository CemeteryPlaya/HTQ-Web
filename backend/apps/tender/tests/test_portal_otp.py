"""Перепривязка устройства кодом из письма (T4.2; мастер-план T-22, T-23;
ревью связности M-03).

Приёмка: 6-я попытка — 429; верный код после 5 неудач — отказ; повтор кода
— отказ; старое устройство после перепривязки — отказ. Код не хранится:
в таблице — HMAC, в outbox — маска. Лимиты fail-closed.
"""

from __future__ import annotations

import json
import re
import smtplib
from datetime import timedelta

import pytest
from django.core import mail
from django.core.cache import cache
from django.core.mail.backends.base import BaseEmailBackend
from django.test import Client
from django.utils import timezone

from apps.tender.models import (
    DeviceBinding,
    Invitation,
    OtpCode,
    OutboundEmail,
    PortalEvent,
    Tender,
)
from apps.tender.services.portal import otp
from apps.tender.tests import helpers as h
from apps.tender.tests.test_portal_access import build, cookie_name, get, post
from htqweb import ratelimit
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db

CODE_IN_LETTER = re.compile(r"устройстве: (\d{6})")


class RefusingBackend(BaseEmailBackend):
    def send_messages(self, email_messages):
        raise smtplib.SMTPServerDisconnected("connection lost")


@pytest.fixture(autouse=True)
def _env(settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def world(company_context):
    w = build(company_context["slug"])
    w.phone = Client()
    assert post(w.phone, w.slug, f"{w.token}/bind").status_code == 200
    w.laptop = Client()
    return w


def _send(world, client=None):
    return post(client or world.laptop, world.slug, f"{world.token}/otp/send")


def _verify(world, code, client=None):
    return post(client or world.laptop, world.slug, f"{world.token}/otp/verify",
                {"code": code})


def _last_code() -> str:
    match = CODE_IN_LETTER.search(mail.outbox[-1].body)
    assert match, mail.outbox[-1].body
    return match.group(1)


def _wrong(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


# ── отправка ───────────────────────────────────────────────────────────────

def test_send_mails_a_code_that_is_stored_nowhere(world):
    resp = _send(world)
    assert resp.status_code == 200, resp.content
    assert resp.json() == {"sent": True, "email": "s***@alfa.kz", "expires_in": 600}
    [letter] = mail.outbox
    assert letter.to == [world.inv.email] and letter.from_email == "tender@htq.group"
    code = _last_code()
    with use_company(world.slug):
        [row] = OtpCode.objects.all()
        assert row.code_hash == otp.code_hash(world.inv.pk, code) and code not in row.code_hash
        [email] = OutboundEmail.objects.filter(kind="otp")
        assert email.status == "sent"
        assert code not in email.body_text and code not in email.body_html
        assert "••••••" in email.body_text
        # Ни ссылки, ни токена в строке письма OTP (ревью безопасности этапа 4).
        stored = json.dumps(OutboundEmail.objects.filter(pk=email.pk).values().get(),
                            default=str)
        assert email.link_sealed == "" and world.token not in stored and code not in stored
        events = list(PortalEvent.objects.filter(kind="otp_sent"))
        assert len(events) == 1 and code not in json.dumps(events[0].meta)


def test_send_needs_origin_and_a_live_link(world):
    assert post(world.laptop, world.slug, f"{world.token}/otp/send",
                with_origin=False).status_code == 403
    assert post(world.laptop, world.slug, "tok-unknown-0123456789abcdef/otp/send"
                ).status_code == 404
    with use_company(world.slug):
        Invitation.objects.filter(pk=world.inv.pk).update(revoked_at=timezone.now())
    assert _send(world).status_code == 404
    assert not mail.outbox


def test_three_sends_an_hour_per_invitation(world):
    for _ in range(3):
        assert _send(world).status_code == 200
    resp = _send(world)
    assert resp.status_code == 429 and resp.json()["code"] == "E-RATE-01"
    assert resp["Retry-After"]
    assert len(mail.outbox) == 3


def test_sends_are_limited_per_ip(world, settings):
    settings.TENDER_PORTAL_OTP_IP_LIMIT = 1
    other = build(world.slug)
    assert _send(world).status_code == 200
    assert post(Client(), other.slug, f"{other.token}/otp/send").status_code == 429


def test_smtp_failure_is_503_and_the_code_dies(world, settings):
    settings.EMAIL_BACKEND = "apps.tender.tests.test_portal_otp.RefusingBackend"
    resp = _send(world)
    assert resp.status_code == 503 and resp.json()["code"] == "E-SYS-01"
    with use_company(world.slug):
        assert OtpCode.objects.get().superseded_at is not None
        assert OutboundEmail.objects.get(kind="otp").status == "failed"
        assert PortalEvent.objects.filter(kind="otp_send_failed").count() == 1


# ── проверка ───────────────────────────────────────────────────────────────

def test_right_code_moves_the_link_to_the_new_device(world):
    assert get(world.laptop, world.slug, f"{world.token}/tender").status_code == 403
    _send(world)
    resp = _verify(world, _last_code())
    assert resp.status_code == 200, resp.content
    assert resp.json()["bound"] is True
    assert cookie_name() in resp.cookies
    assert get(world.laptop, world.slug, f"{world.token}/tender").status_code == 200
    # Старое устройство — отказ.
    old = get(world.phone, world.slug, f"{world.token}/tender")
    assert old.status_code == 403 and old.json()["code"] == "E-TND-06"
    with use_company(world.slug):
        assert DeviceBinding.objects.filter(revoked_at__isnull=True).count() == 1
        assert PortalEvent.objects.filter(kind="device_rebound").count() == 1


def test_a_code_works_once(world):
    _send(world)
    code = _last_code()
    assert _verify(world, code).status_code == 200
    again = _verify(world, code, Client())
    assert again.status_code == 422 and again.json()["code"] == "E-TND-15"


def test_new_code_supersedes_the_old(world):
    _send(world)
    first = _last_code()
    _send(world)
    second = _last_code()
    if first == second:          # совпадение 1 из миллиона — проверка теряет смысл
        pytest.skip("коды совпали")
    assert _verify(world, first).status_code == 422
    assert _verify(world, second).status_code == 200


def test_expired_code_is_refused(world):
    _send(world)
    code = _last_code()
    with use_company(world.slug):
        OtpCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
    assert _verify(world, code).status_code == 422


def test_five_misses_burn_the_code_and_the_sixth_try_is_429(world):
    _send(world)
    code = _last_code()
    for left in (4, 3, 2, 1, 0):
        resp = _verify(world, _wrong(code))
        assert resp.status_code == 422, resp.content
        assert resp.json()["details"] == {"attempts_left": left}
    sixth = _verify(world, code)                       # верный — уже поздно
    assert sixth.status_code == 429 and sixth.json()["code"] == "E-RATE-01"
    cache.clear()                                      # и без счётчика кэша — отказ
    assert _verify(world, code).status_code == 429
    with use_company(world.slug):
        assert OtpCode.objects.get().attempts == otp.MAX_ATTEMPTS
        assert PortalEvent.objects.filter(kind="otp_rejected").count() == 5
    assert get(world.laptop, world.slug, f"{world.token}/tender").status_code == 403
    assert get(world.phone, world.slug, f"{world.token}/tender").status_code == 200


def test_garbage_code_counts_as_a_miss(world):
    _send(world)
    resp = _verify(world, "12ab")
    assert resp.status_code == 422 and resp.json()["details"] == {"attempts_left": 4}


def test_limits_fail_closed_when_the_store_is_down(world, monkeypatch):
    real = ratelimit.hit

    def store_down(bucket, key, *, limit, window, fail_closed=False):
        if fail_closed:
            return False
        return real(bucket, key, limit=limit, window=window)

    monkeypatch.setattr(ratelimit, "hit", store_down)
    assert _send(world).status_code == 429
    assert not mail.outbox
    with use_company(world.slug):
        OtpCode.objects.create(invitation_id=world.inv.pk, code_hash=otp.code_hash(
            world.inv.pk, "123456"), expires_at=timezone.now() + otp.TTL)
    assert _verify(world, "123456").status_code == 429


# ── после итога (M-03) ─────────────────────────────────────────────────────

def test_new_device_sees_the_result_after_the_award(world):
    with use_company(world.slug):
        Tender.objects.filter(pk=world.tender.pk).update(status="awarded")
        Invitation.objects.filter(pk=world.inv.pk).update(status="not_awarded")
    assert get(world.laptop, world.slug, f"{world.token}/tender").status_code == 403
    assert _send(world).status_code == 200
    assert _verify(world, _last_code()).status_code == 200
    resp = get(world.laptop, world.slug, f"{world.token}/tender")
    assert resp.status_code == 200 and resp.json()["result"] == "not_awarded"
    assert h.portal_forbidden_keys(resp.json()) == []
    with use_company(world.slug):
        assert Invitation.objects.get(pk=world.inv.pk).status == "not_awarded"


def test_purge_removes_day_old_codes(world):
    _send(world)
    with use_company(world.slug):
        assert otp.purge() == 0
        OtpCode.objects.update(created_at=timezone.now() - timedelta(days=2))
        assert otp.purge() == 1
