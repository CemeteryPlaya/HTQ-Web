"""Починить документы модуля, застрявшие после отзыва согласования (H-03).

До исправления «Отозвать» в карточке процесса signoff закрывал процесс, а
счёт оставался «На рассмотрении ФД»: отправить снова нельзя, решать некому.
Команда находит документы в статусе согласования, у которых последний
процесс отозван (значит, идущего нет), и применяет тот же переход, что
колбэк отзыва ``on_cancelled`` своего типа, — черновик автора.

Идемпотентна: починенный документ уже не в статусе согласования.
``--dry-run`` только перечисляет.

    manage.py bpp_repair_cancelled --company <slug> [--dry-run]
"""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.bpp.models import (
    AccountableFundsRequest,
    AccountableStatus,
    Agreement,
    AgreementStatus,
    Invoice,
    InvoiceStatus,
    PurchaseRequest,
    RequestStatus,
)
from apps.bpp.services.accountable import accountable as accountable_service
from apps.bpp.services.agreements import agreements as agreement_service
from apps.bpp.services.invoices import invoices as invoice_service
from apps.bpp.services.requests import requests as request_service
from apps.signoff import interface as signoff
from htqweb.tenancy.db import use_company

#: (модель, статус «на согласовании», колбэк отзыва, подпись).
DOCUMENTS = (
    (PurchaseRequest, RequestStatus.IN_APPROVAL, request_service.on_cancelled, "заявка"),
    (Agreement, AgreementStatus.ON_REVIEW, agreement_service.on_cancelled, "договор"),
    (Invoice, InvoiceStatus.UNDER_REVIEW, invoice_service.on_cancelled, "счёт"),
    (AccountableFundsRequest, AccountableStatus.ON_REVIEW,
     accountable_service.on_request_back_to_draft, "подотчёт"),
)


def stuck_documents():
    """``[(подпись, документ, колбэк)]`` — в статусе согласования, последний
    процесс отозван."""
    found = []
    for model, status, callback, label in DOCUMENTS:
        for doc in model.objects.filter(status=status).order_by("number"):
            process = signoff.get_process_for(model.SIGNOFF_SUBJECT_TYPE, str(doc.pk))
            if process is not None and process["state"] == "cancelled":
                found.append((label, doc, callback))
    return found


class Command(BaseCommand):
    help = "Вернуть в черновик документы БЗО, чьё согласование отозвано в карточке процесса."

    def add_arguments(self, parser):
        parser.add_argument("--company", required=True)
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, company, dry_run, **options):
        with use_company(company):
            found = stuck_documents()
            for label, doc, callback in found:
                if dry_run:
                    self.stdout.write(f"вернуть в черновик: {label} {doc.number}")
                    continue
                with transaction.atomic():
                    callback(doc.pk)
                self.stdout.write(f"возвращён в черновик: {label} {doc.number}")
        verb = "найдено" if dry_run else "исправлено"
        self.stdout.write(f"{verb}: {len(found)}")
