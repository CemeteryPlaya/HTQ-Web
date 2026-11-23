"""Письма поставщикам через outbox (T4.1; мастер-план T-25; ревью связности
H-24).

Приёмка: в ``mail.outbox`` — приглашение со ссылкой; повтор задачи письма не
дублирует; ошибка SMTP — ``delivery_error`` у приглашения. «Письмо
отправлено» и ``sent_at`` приглашение получает только после того, как SMTP
принял письмо; выпуск ссылки даёт «Ссылка выпущена».
"""

from __future__ import annotations

import smtplib
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.core import mail
from django.core.mail.backends.base import BaseEmailBackend
from django.utils import timezone

from apps.tender import tasks
from apps.tender.models import (
    Invitation,
    OutboundEmail,
    Tender,
)
from apps.tender.services.mail import outbox, sealed, supplier_mail, templates
from apps.tender.tests import helpers as h
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db


class RefusingBackend(BaseEmailBackend):
    """SMTP, который отказывает: релей запрещён."""

    def send_messages(self, email_messages):
        raise smtplib.SMTPRecipientsRefused({"x@y.kz": (550, b"relay denied")})


REFUSING = "apps.tender.tests.test_mail_outbox.RefusingBackend"


@pytest.fixture
def world(company_context, settings):
    settings.PUBLIC_BASE_URL = "https://htq.group"
    settings.TENDER_FROM_EMAIL = "tender@htq.group"
    slug = company_context["slug"]
    h.staff(slug)
    req = h.approved_request(slug)
    with use_company(slug):
        alfa = h.counterparty("100000000001", email="sales@alfa.kz")
        beta = h.counterparty("100000000002", email="office@beta.kz", name="ТОО «Бета»")
    tender = h.call("post", "tenders", slug, h.SN, h.tender_body(req)).json()
    h.call("put", f"tenders/{tender['id']}/payment-scheme", slug, h.SN, {"kind": "prepay"})
    invited = []
    for cp in (alfa, beta):
        resp = h.call("post", f"tenders/{tender['id']}/invitations", slug, h.SN,
                      {"counterparty_id": str(cp.id)})
        assert resp.status_code == 201, resp.content
        invited.append(resp.json())
    return SimpleNamespace(slug=slug, req=req, tender=tender, invited=invited)


def _card(world):
    return h.call("get", f"tenders/{world.tender['id']}", world.slug, h.SN).json()


def _publish(world, capture):
    card = _card(world)
    with capture(execute=True):
        resp = h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
                      {"version": card["version"]})
    assert resp.status_code == 200, resp.content
    return resp.json()["links"]


def _rows(world, **filters):
    with use_company(world.slug):
        return list(OutboundEmail.objects.filter(**filters).order_by("created_at"))


# ── приглашение ────────────────────────────────────────────────────────────

def test_publish_mails_the_link_and_marks_sent_only_after_smtp(
        world, django_capture_on_commit_callbacks):
    links = _publish(world, django_capture_on_commit_callbacks)
    assert len(mail.outbox) == 2
    by_to = {m.to[0]: m for m in mail.outbox}
    link_of = {row["invitation_id"]: row["link"] for row in links}
    for inv in world.invited:
        message = by_to[inv["email"]]
        assert message.from_email == "tender@htq.group"
        assert link_of[inv["id"]] in message.body
        assert link_of[inv["id"]] in message.alternatives[0][0]
        assert world.tender["number"] in message.subject
    card = _card(world)
    assert {row["status"] for row in card["invitations"]} == {"sent"}
    assert all(row["sent_at"] and row["delivery_error"] == "" for row in card["invitations"])
    assert card["counters"]["sent"] == 2
    assert {r.status for r in _rows(world)} == {"sent"}


def test_link_issued_until_the_letter_goes(world):
    """Без отправки (хук коммита не сработал) — «Ссылка выпущена», без sent_at."""
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    card = _card(world)
    assert {row["status"] for row in card["invitations"]} == {"link_issued"}
    assert all(row["sent_at"] is None for row in card["invitations"])
    assert card["counters"]["sent"] == 0
    rows = _rows(world)
    assert [r.status for r in rows] == ["pending", "pending"] and not mail.outbox


def test_repeat_of_the_task_does_not_duplicate(world, django_capture_on_commit_callbacks):
    _publish(world, django_capture_on_commit_callbacks)
    row = _rows(world)[0]
    assert tasks.send_email.delay(company_slug=world.slug,
                                  email_id=str(row.pk)).get() == "skipped"
    assert len(mail.outbox) == 2


def test_repeat_of_the_event_does_not_duplicate(world):
    with use_company(world.slug):
        inv = Invitation.objects.get(pk=world.invited[0]["id"])
        letter = templates.reminder(customer="Х", name=inv.name, number="ТН", deadline_at=None)
        first = outbox.enqueue(kind="reminder", to=inv.email, letter=letter,
                               dedup_key="reminder:x", invitation=inv)
        again = outbox.enqueue(kind="reminder", to=inv.email, letter=letter,
                               dedup_key="reminder:x", invitation=inv)
        assert first is not None and again is None
        assert OutboundEmail.objects.filter(dedup_key="reminder:x").count() == 1


def test_smtp_refusal_is_delivery_error_then_retry_succeeds(world, settings):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    inv_id = world.invited[0]["id"]
    with use_company(world.slug):
        row = OutboundEmail.objects.get(invitation_id=inv_id)
        settings.EMAIL_BACKEND = REFUSING
        with pytest.raises(outbox.RetryLater):
            outbox.deliver(row.pk)
        row.refresh_from_db()
        assert (row.status, row.attempts) == ("pending", 1)
        assert "SMTPRecipientsRefused" in row.last_error
        inv = Invitation.objects.get(pk=inv_id)
        assert inv.status == "delivery_error" and "relay denied" in inv.delivery_error
        assert inv.sent_at is None
    shown = {r["id"]: r for r in _card(world)["invitations"]}[inv_id]
    assert shown["status"] == "delivery_error" and shown["delivery_error"]
    with use_company(world.slug):
        settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
        assert outbox.deliver(row.pk) == "sent"
        inv = Invitation.objects.get(pk=inv_id)
        assert inv.status == "sent" and inv.delivery_error == "" and inv.sent_at
    assert len(mail.outbox) == 1


def test_smtp_gives_up_after_max_attempts(world, settings):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    settings.EMAIL_BACKEND = REFUSING
    with use_company(world.slug):
        row = OutboundEmail.objects.filter(invitation_id=world.invited[0]["id"]).get()
        for _ in range(outbox.MAX_ATTEMPTS - 1):
            with pytest.raises(outbox.RetryLater):
                outbox.deliver(row.pk)
        assert outbox.deliver(row.pk) == "failed"
        row.refresh_from_db()
        assert (row.status, row.attempts) == ("failed", outbox.MAX_ATTEMPTS)
        assert outbox.deliver(row.pk) == "skipped"


def test_opened_invitation_is_not_rolled_back_by_a_late_letter(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    inv_id = world.invited[0]["id"]
    with use_company(world.slug):
        Invitation.objects.filter(pk=inv_id).update(status="opened")
        row = OutboundEmail.objects.get(invitation_id=inv_id)
        assert outbox.deliver(row.pk) == "sent"
        inv = Invitation.objects.get(pk=inv_id)
        assert inv.status == "opened" and inv.sent_at is not None


# ── перевыпуск, отзыв, продление, отмена, итог ─────────────────────────────

def test_reissue_cancels_the_unsent_old_link_and_mails_the_new(
        world, django_capture_on_commit_callbacks):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    inv_id = world.invited[0]["id"]
    with django_capture_on_commit_callbacks(execute=True):
        resp = h.call("post", f"tenders/{world.tender['id']}/invitations/{inv_id}/reissue",
                      world.slug, h.SN, {})
    assert resp.status_code == 200, resp.content
    rows = _rows(world, invitation_id=inv_id)
    assert [r.status for r in rows] == ["cancelled", "sent"]
    [message] = mail.outbox
    assert resp.json()["link"] in message.body


def test_revoke_cancels_pending_letters(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    inv_id = world.invited[0]["id"]
    resp = h.call("post", f"tenders/{world.tender['id']}/invitations/{inv_id}/revoke",
                  world.slug, h.SN, {})
    assert resp.status_code == 200, resp.content
    [row] = _rows(world, invitation_id=inv_id)
    assert row.status == "cancelled"
    with use_company(world.slug):
        assert outbox.deliver(row.pk) == "skipped"
    assert not mail.outbox


def test_extension_and_cancellation_letters(world, django_capture_on_commit_callbacks):
    _publish(world, django_capture_on_commit_callbacks)
    mail.outbox.clear()
    card = _card(world)
    with django_capture_on_commit_callbacks(execute=True):
        resp = h.call("post", f"tenders/{world.tender['id']}/extend", world.slug, h.SN,
                      {"version": card["version"], "deadline_at": h.future(14)})
    assert resp.status_code == 200, resp.content
    assert len(mail.outbox) == 2
    assert all("продлён" in m.subject for m in mail.outbox)
    mail.outbox.clear()
    card = _card(world)
    with django_capture_on_commit_callbacks(execute=True):
        resp = h.call("post", f"tenders/{world.tender['id']}/cancel", world.slug, h.SN,
                      {"version": card["version"], "reason": "Потребность снята заказчиком"})
    assert resp.status_code == 200, resp.content
    assert sorted(m.to[0] for m in mail.outbox) == ["office@beta.kz", "sales@alfa.kz"]
    assert all("отменён" in m.subject and "Потребность снята" in m.body for m in mail.outbox)


def test_result_letters_go_to_winners_and_the_rest(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    won, lost = world.invited
    with use_company(world.slug):
        Invitation.objects.filter(pk=won["id"]).update(status="awarded")
        Invitation.objects.filter(pk=lost["id"]).update(status="not_awarded")
        tender = Tender.objects.get(pk=world.tender["id"])
        assert supplier_mail.results(tender) == 2
        assert supplier_mail.results(tender) == 0          # повтор — без дублей
        kinds = {r.invitation_id.hex: r.kind for r in OutboundEmail.objects.filter(
            kind__startswith="result")}
    assert {kinds[won["id"].replace("-", "")], kinds[lost["id"].replace("-", "")]} == {
        "result_won", "result_lost"}


# ── подбор застрявших ──────────────────────────────────────────────────────

def test_requeue_picks_up_letters_the_broker_lost(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    with use_company(world.slug):
        assert outbox.requeue_stale() == 0                 # хук коммита ещё в пути
        OutboundEmail.objects.update(created_at=timezone.now() - timedelta(minutes=10))
        assert outbox.requeue_stale() == 2
    assert len(mail.outbox) == 2
    assert {r.status for r in _rows(world)} == {"sent"}


# ── шаблоны ────────────────────────────────────────────────────────────────

def test_templates_escape_html_and_keep_the_link():
    letter = templates.invitation(customer="ТОО <Б>", name="A & B", number="ТН-1",
                                  deadline_at=timezone.now(), link="https://x/s/t?a=1&b=2")
    assert "ТОО &lt;Б&gt;" in letter.html and "A &amp; B" in letter.html
    assert 'href="https://x/s/t?a=1&amp;b=2"' in letter.html
    assert "https://x/s/t?a=1&b=2" in letter.text
    assert "(время Алматы)" in letter.text


# ── ссылка в строке — только зашифрованной (ревью безопасности этапа 4) ────

def _row_text(row: OutboundEmail) -> str:
    """Все столбцы строки письма одной строкой — для поиска токена."""
    import json

    return json.dumps(OutboundEmail.objects.filter(pk=row.pk).values().get(), default=str)


def _token(link: str) -> str:
    return link.rsplit("/supplier/", 1)[1]


def test_outbox_row_never_holds_the_raw_token(world, django_capture_on_commit_callbacks):
    links = _publish(world, django_capture_on_commit_callbacks)
    by_inv = {row["invitation_id"]: row["link"] for row in links}
    sent = {m.to[0]: m for m in mail.outbox}
    for inv in world.invited:
        token = _token(by_inv[inv["id"]])
        # Письмо ушло с настоящей ссылкой…
        assert by_inv[inv["id"]] in sent[inv["email"]].body
        assert by_inv[inv["id"]] in sent[inv["email"]].alternatives[0][0]
        with use_company(world.slug):
            [row] = OutboundEmail.objects.filter(invitation_id=inv["id"])
            # …а в строке — ни токена, ни шифротекста после отправки.
            assert token not in _row_text(row)
            assert row.status == "sent" and row.link_sealed == ""
            assert sealed.LINK_PLACEHOLDER in row.body_text


def test_unsent_row_keeps_only_the_sealed_link(world):
    card = _card(world)
    links = h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
                   {"version": card["version"]}).json()["links"]
    with use_company(world.slug):
        for item in links:
            [row] = OutboundEmail.objects.filter(invitation_id=item["invitation_id"])
            assert _token(item["link"]) not in _row_text(row)
            assert row.link_sealed and sealed.unseal(row.link_sealed, row.pk) == item["link"]
            # Шифротекст привязан к строке: в другой строке не расшифруется.
            with pytest.raises(sealed.SealError):
                sealed.unseal(row.link_sealed, "другая-строка")


def test_retry_after_smtp_failure_still_sends_the_link(world, settings):
    card = _card(world)
    links = h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
                   {"version": card["version"]}).json()["links"]
    item = links[0]
    with use_company(world.slug):
        [row] = OutboundEmail.objects.filter(invitation_id=item["invitation_id"])
        settings.EMAIL_BACKEND = REFUSING
        with pytest.raises(outbox.RetryLater):
            outbox.deliver(row.pk)
        row.refresh_from_db()
        assert row.link_sealed                              # повтору ссылка ещё нужна
        settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
        assert outbox.deliver(row.pk) == "sent"
        row.refresh_from_db()
        assert row.link_sealed == "" and _token(item["link"]) not in _row_text(row)
    [message] = mail.outbox
    assert item["link"] in message.body


def test_cancelled_letter_loses_its_sealed_link(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    inv_id = world.invited[0]["id"]
    h.call("post", f"tenders/{world.tender['id']}/invitations/{inv_id}/reissue",
           world.slug, h.SN, {})
    with use_company(world.slug):
        old, new = OutboundEmail.objects.filter(invitation_id=inv_id).order_by("created_at")
        assert old.status == "cancelled" and old.link_sealed == ""
        assert new.status == "pending" and new.link_sealed
    h.call("post", f"tenders/{world.tender['id']}/invitations/{inv_id}/revoke",
           world.slug, h.SN, {})
    with use_company(world.slug):
        new.refresh_from_db()
        assert new.status == "cancelled" and new.link_sealed == ""


def test_undecryptable_link_fails_without_retry(world):
    card = _card(world)
    h.call("post", f"tenders/{world.tender['id']}/publish", world.slug, h.SN,
           {"version": card["version"]})
    with use_company(world.slug):
        row = OutboundEmail.objects.filter(invitation_id=world.invited[0]["id"]).get()
        OutboundEmail.objects.filter(pk=row.pk).update(
            link_sealed=sealed.seal("https://x/supplier/t", "чужая-строка"))
        assert outbox.deliver(row.pk) == "failed"
        row.refresh_from_db()
        assert row.status == "failed" and row.link_sealed == ""
    assert not mail.outbox


def test_migration_seals_unsent_and_scrubs_sent_links(world):
    import importlib

    from django.apps import apps as django_apps

    migration = importlib.import_module("apps.tender.migrations.0012_seal_invitation_links")
    raw = "https://t-fixture.htq.group/supplier/" + "A1b2_C3-" * 5
    with use_company(world.slug):
        inv = Invitation.objects.get(pk=world.invited[0]["id"])
        letter = templates.invitation(customer="Х", name="Y", number="ТН", deadline_at=None,
                                      link=raw)
        pending = OutboundEmail.objects.create(
            invitation=inv, kind="invitation", to=inv.email, subject=letter.subject,
            body_text=letter.text, body_html=letter.html, dedup_key="legacy:pending")
        done = OutboundEmail.objects.create(
            invitation=inv, kind="invitation", to=inv.email, subject=letter.subject,
            body_text=letter.text, body_html=letter.html, dedup_key="legacy:sent",
            status="sent")
        migration.seal_links(django_apps, None)
        pending.refresh_from_db()
        done.refresh_from_db()
        assert raw not in _row_text(pending) and raw not in _row_text(done)
        assert sealed.unseal(pending.link_sealed, pending.pk) == raw
        assert sealed.LINK_PLACEHOLDER in pending.body_html
        assert done.link_sealed == "" and sealed.LINK_REMOVED in done.body_text
        assert outbox.deliver(pending.pk) == "sent"
    assert raw in mail.outbox[-1].body
