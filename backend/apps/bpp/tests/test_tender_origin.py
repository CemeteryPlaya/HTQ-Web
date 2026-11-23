"""Карточки документов из тендера несут происхождение (ревью 22.11, H-23):
экран показывает плашку «Создано из тендера ТН-… → открыть», поэтому
номер тендера — в карточке договора и счёта, номер тендерной заявки — в
карточке ЗЗ."""

from __future__ import annotations

import pytest
from django.test import Client

from apps.bpp.tests import stage2 as s
from apps.bpp.tests.test_tender_documents import TN, _doc, _handover, quiet, zz  # noqa: F401

pytestmark = pytest.mark.django_db
BASE = "/api/bpp/v1"


def _get(zz, path: str) -> dict:  # noqa: F811
    resp = Client().get(f"{BASE}/{path}", **s.auth(zz["slug"], s.SN))
    assert resp.status_code == 200, resp.content
    return resp.json()


def test_agreement_card_names_its_tender(zz):  # noqa: F811
    [ref] = _handover(zz, _doc(zz, kind="agreement", key="inv-2:x"))
    assert _get(zz, f"agreements/{ref.doc_id}")["source_tender"] == TN


def test_invoice_card_names_its_tender(zz):  # noqa: F811
    [ref] = _handover(zz, _doc(zz))
    assert _get(zz, f"invoices/{ref.doc_id}")["source_tender"] == TN


def test_request_card_names_its_tender_request(zz):  # noqa: F811
    card = _get(zz, f"requests/{zz['req'].pk}")
    assert card["source"] == "tender" and card["tender_number"]
