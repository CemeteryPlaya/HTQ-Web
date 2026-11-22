"""Отзыв согласования из карточки процесса ``signoff`` (H-03, план ревью 1.8).

Общий «Отозвать» (``POST signoff/v1/processes/<id>/cancel``) закрывает процесс
мимо доменной ручки документа. Документ модуля обязан прийти туда же, куда
приводит доменный отзыв, — в черновик автора, откуда его можно отправить
снова; доменные «Отменить счёт» и «Выбрать альтернативу» отзывают процесс
сами, и колбэк их результат не перетирает. Зависшие до исправления документы
чинит ``bpp_repair_cancelled``.
"""

from __future__ import annotations

from io import StringIO

import pytest
from django.core.management import call_command
from django.test import Client

from apps.bpp.models import AuditLog, Invoice, InvoiceStatus, PurchaseRequest, RequestStatus
from apps.bpp.services.invoices import invoices as service
from apps.bpp.services.requests import requests as request_service
from apps.bpp.tests import stage2 as s
from apps.bpp.tests.test_files import memory_storage  # noqa: F401  (фикстура)
from apps.bpp.tests.test_invoices import _submitted
from apps.signoff import interface as signoff
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db


def _process(inv) -> dict:
    return signoff.get_process_for("bpp.invoice", str(inv.pk))


def _engine_cancel(subject_type: str, subject_id, actor_id: int) -> None:
    process = signoff.get_process_for(subject_type, str(subject_id))
    signoff.cancel_process(process_id=process["id"], actor_id=actor_id)


def test_engine_cancel_returns_invoice_to_draft_and_it_can_be_resubmitted(company_context):
    slug = company_context["slug"]
    sn, _, inv = _submitted(slug, 100)
    assert inv.status == InvoiceStatus.UNDER_REVIEW

    _engine_cancel("bpp.invoice", inv.pk, s.SN)

    inv.refresh_from_db()
    assert inv.status == InvoiceStatus.DRAFT
    assert inv.approval_state == signoff.ApprovalState.DRAFT
    actions = service.allowed_actions(sn, inv)
    assert "submit" in actions and "save" in actions
    assert AuditLog.objects.filter(object_id=str(inv.pk), action="withdrawn").exists()

    again = service.submit(sn, inv.id, expected_version=None)
    assert again.status == InvoiceStatus.UNDER_REVIEW
    assert _process(again)["state"] == "pending"


def test_http_cancel_from_process_card_unlocks_invoice(company_context):
    """Ровно сценарий дефекта: «Действия → Отозвать» на /signoff/processes/<id>."""
    slug = company_context["slug"]
    _, _, inv = _submitted(slug, 100)
    process_id = _process(inv)["id"]

    resp = Client().post(f"/api/signoff/v1/processes/{process_id}/cancel", **s.auth(slug, s.SN))
    assert resp.status_code == 200, resp.content
    assert resp.json()["state"] == "cancelled"

    with use_company(slug):   # клиент после ответа возвращает search_path на public
        inv.refresh_from_db()
    assert inv.status == InvoiceStatus.DRAFT


def test_domain_cancel_still_ends_cancelled_without_withdraw_record(company_context):
    slug = company_context["slug"]
    sn, _, inv = _submitted(slug, 100)

    inv = service.cancel(sn, inv.id, expected_version=None, comment="Поставщик отказался")

    inv.refresh_from_db()
    assert inv.status == InvoiceStatus.CANCELLED
    assert _process(inv)["state"] == "cancelled"
    actions = set(AuditLog.objects.filter(object_id=str(inv.pk)).values_list("action", flat=True))
    assert "cancelled" in actions and "withdrawn" not in actions


def test_engine_cancel_returns_purchase_request_to_draft(company_context):
    slug = company_context["slug"]
    s.user(s.SN)
    proj = s.project(members=[s.SN])
    s.approved_budget(slug, proj, {s.metal(): 1_000_000})
    s.request_route()
    sn = s.actor(slug, s.SN, "bpp-sn")
    req = request_service.create_draft(sn, {**s.header(proj, s.metal()), "items": s.items((1, 100))})
    req = request_service.submit(sn, req.id, expected_version=None)
    assert req.status == RequestStatus.IN_APPROVAL

    _engine_cancel("bpp.purchase_request", req.pk, s.SN)

    req.refresh_from_db()
    assert req.status == RequestStatus.DRAFT
    assert request_service.submit(sn, req.id, expected_version=None).status == \
        RequestStatus.IN_APPROVAL


# ── ремонт зависших документов ─────────────────────────────────────────

def _stuck_invoice(slug, *amounts, **kwargs):
    """Счёт в состоянии дефекта: процесс отозван, статус остался «На рассмотрении ФД»."""
    sn, proj, inv = _submitted(slug, *amounts, **kwargs)
    _engine_cancel("bpp.invoice", inv.pk, s.SN)
    Invoice.objects.filter(pk=inv.pk).update(status=InvoiceStatus.UNDER_REVIEW)
    return sn, proj, inv


def _repair(slug, *extra) -> str:
    out = StringIO()
    call_command("bpp_repair_cancelled", "--company", slug, *extra, stdout=out)
    return out.getvalue()


def test_repair_dry_run_lists_and_real_run_fixes_stuck_invoice(company_context):
    from apps.bpp.tests.test_invoices import _counterparty

    slug = company_context["slug"]
    sn, proj, stuck = _stuck_invoice(slug, 100)
    _, _, running = _submitted(slug, 50, proj=proj, sn=sn,
                               counterparty=_counterparty("100000000009"))

    out = _repair(slug, "--dry-run")
    assert stuck.number in out and running.number not in out
    stuck.refresh_from_db()
    assert stuck.status == InvoiceStatus.UNDER_REVIEW        # dry-run ничего не пишет

    out = _repair(slug)
    assert stuck.number in out
    stuck.refresh_from_db(), running.refresh_from_db()
    assert stuck.status == InvoiceStatus.DRAFT
    assert running.status == InvoiceStatus.UNDER_REVIEW      # идущее согласование не тронуто
    assert service.submit(sn, stuck.id, expected_version=None).status == \
        InvoiceStatus.UNDER_REVIEW

    assert stuck.number not in _repair(slug)                 # повтор — ничего


def test_repair_fixes_stuck_purchase_request(company_context):
    slug = company_context["slug"]
    s.user(s.SN)
    proj = s.project(members=[s.SN])
    s.approved_budget(slug, proj, {s.metal(): 1_000_000})
    s.request_route()
    sn = s.actor(slug, s.SN, "bpp-sn")
    req = request_service.create_draft(sn, {**s.header(proj, s.metal()), "items": s.items((1, 100))})
    req = request_service.submit(sn, req.id, expected_version=None)
    _engine_cancel("bpp.purchase_request", req.pk, s.SN)
    PurchaseRequest.objects.filter(pk=req.pk).update(status=RequestStatus.IN_APPROVAL)

    assert req.number in _repair(slug)
    req.refresh_from_db()
    assert req.status == RequestStatus.DRAFT
