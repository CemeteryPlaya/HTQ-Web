"""Приём по часам и уведомления закупщику (T4.3; ревью связности H-24).

Приёмка: закрытие по сроку на ``pinned_clock`` (тот же переход, что ручное
«Вскрыть»), напоминание за сутки — по одному на срок, внутренние
уведомления через центр и раздел сводки «Тендеры ждут вашего решения».
Реестр периодики сторожит ``apps/core/tests/test_periodic_tasks.py``.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from django.core.cache import cache
from django.utils import timezone

from apps.companies.models import Company, CompanyModule
from apps.notifications.models import Notification
from apps.tender import digest, tasks
from apps.tender.models import (
    Invitation,
    Offer,
    OutboundEmail,
    Tender,
    TenderRequest,
)
from apps.tender.services.mail import supplier_mail
from apps.tender.services.tenders import intake, notices
from apps.tender.tests import helpers as h
from apps.tender.tests.test_portal_access import build
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _clean_cache():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def world(company_context):
    h.user(h.SN)
    return build(company_context["slug"], deadline_days=2)


def _notes(event: str) -> list[Notification]:
    return list(Notification.objects.filter(recipient_id=h.SN, event=event))


# ── закрытие приёма по сроку ───────────────────────────────────────────────

def test_deadline_opens_the_tender_like_the_manual_open(world, pinned_clock):
    other = build(world.slug, deadline_days=2)
    with use_company(world.slug):
        Invitation.objects.filter(pk=world.inv.pk).update(status="submitted")
        assert intake.close_expired() == []                    # срок ещё не настал
    pinned_clock(world.tender.deadline_at + timedelta(minutes=1), "UTC")
    with use_company(world.slug):
        closed = intake.close_expired()
        assert set(closed) == {world.tender.number, other.tender.number}
        opened = Tender.objects.get(pk=world.tender.pk)
        assert opened.status == "opened" and opened.opened_at and opened.rate_date
        failed = Tender.objects.get(pk=other.tender.pk)
        assert failed.status == "failed"
        assert TenderRequest.objects.get(pk=other.req.pk).status == "approved"
        assert Invitation.objects.get(pk=other.inv.pk).status == "expired"
        assert intake.close_expired() == []                    # повтор — ничего
    titles = sorted(n.title for n in _notes(notices.EVENT_CLOSED))
    assert titles == sorted([
        f"Тендер {world.tender.number}: приём закрыт по сроку — выберите поставщиков",
        f"Тендер {other.tender.number} не состоялся: к сроку нет предложений"])


def test_tick_task_runs_in_the_company(world, pinned_clock):
    pinned_clock(world.tender.deadline_at + timedelta(minutes=1), "UTC")
    result = tasks.intake_tick.delay(company_slug=world.slug).get()
    assert result["closed"] == [world.tender.number]


def test_dispatch_skips_companies_without_the_module(world):
    # Диспетчера beat зовёт без компании — как здесь.
    with use_company(None):
        assert tasks.intake_tick_dispatch.delay().get()["dispatched"] == [world.slug]
        CompanyModule.objects.create(company=Company.objects.get(slug=world.slug),
                                     app_label="tender", enabled=False)
        cache.clear()
        assert tasks.intake_tick_dispatch.delay().get() == {"dispatched": [], "failed": []}
        assert tasks.cleanup_dispatch.delay().get() == {"dispatched": [], "failed": []}


# ── напоминание за сутки ───────────────────────────────────────────────────

def test_reminder_once_per_deadline_to_those_who_have_not_answered(world, pinned_clock):
    answered = build(world.slug, deadline_days=2)
    with use_company(world.slug):
        Invitation.objects.filter(pk=answered.inv.pk).update(status="declined")
        # Приглашение ушло давно — напоминанию не мешает (и после продления).
        supplier_mail.invitation_link(Invitation.objects.get(pk=world.inv.pk), world.tender,
                                      "https://x/supplier/t", actor_id=None)
        OutboundEmail.objects.update(created_at=timezone.now() - timedelta(days=3))
        assert intake.remind() == 0                            # до срока больше суток
    pinned_clock(world.tender.deadline_at - timedelta(hours=20), "UTC")
    with use_company(world.slug):
        assert intake.remind() == 1
        assert intake.remind() == 0                            # повтор beat — без дублей
        [row] = OutboundEmail.objects.filter(kind="reminder")
        assert row.invitation_id == world.inv.pk and "меньше суток" in row.subject
        # Новый срок — новое напоминание.
        Tender.objects.filter(pk=world.tender.pk).update(
            deadline_at=world.tender.deadline_at + timedelta(hours=1))
        assert intake.remind() == 1


def test_no_reminder_for_a_fresh_invitation(world, pinned_clock):
    pinned_clock(world.tender.deadline_at - timedelta(hours=20), "UTC")
    with use_company(world.slug):
        inv = Invitation.objects.get(pk=world.inv.pk)
        supplier_mail.invitation_link(inv, world.tender, "https://x/supplier/t", actor_id=None)
        assert intake.remind() == 0


# ── уведомления закупщику ──────────────────────────────────────────────────

def test_offer_received_and_everyone_answered(world):
    with use_company(world.slug):
        tender = Tender.objects.get(pk=world.tender.pk)
        offer = Offer(invitation=world.inv, number=1)
        notices.offer_received(tender, world.inv, offer)
        notices.after_answer(tender)                           # ещё не ответил
        assert _notes(notices.EVENT_ANSWERED) == []
        Invitation.objects.filter(pk=world.inv.pk).update(status="submitted")
        notices.after_answer(tender)
        notices.after_answer(tender)                           # окно без дублей
    [received] = _notes(notices.EVENT_OFFER)
    assert received.title == f"Тендер {world.tender.number}: предложение от ТОО «Альфа»"
    assert received.url == f"/tender/tenders/{world.tender.pk}"
    assert len(_notes(notices.EVENT_ANSWERED)) == 1


# ── раздел сводки ──────────────────────────────────────────────────────────

def test_digest_lists_tenders_waiting_for_the_buyer(world):
    with use_company(world.slug):
        assert digest.awaiting_items(h.SN) == []               # приём идёт, ответили не все
        Invitation.objects.filter(pk=world.inv.pk).update(status="submitted")
        [early] = digest.awaiting_items(h.SN)
        assert "можно вскрыть" in early["title"]
        Tender.objects.filter(pk=world.tender.pk).update(status="opened",
                                                         opened_at=timezone.now())
        [item] = digest.awaiting_items(h.SN)
        assert item["title"] == f"Тендер {world.tender.number}: вскрыт — выберите поставщиков"
        assert item["url"] == f"/tender/tenders/{world.tender.pk}" and item["since"]
        assert digest.awaiting_items(h.SN2) == []              # чужие тендеры не видны
        CompanyModule.objects.create(company=Company.objects.get(slug=world.slug),
                                     app_label="tender", enabled=False)
        cache.clear()
        assert digest.awaiting_items(h.SN) == []


def test_digest_source_is_registered():
    from apps.notifications.services import digest as center_digest

    fn, tenant, section, landing = center_digest._SOURCES[digest.SOURCE_KEY]
    assert fn is digest.awaiting_items and tenant is True
    assert section == "Тендеры ждут вашего решения" and landing == "/tender/tenders"
