"""Связи кадровых документов с личным делом и договором (25.11).

* Подписанный экземпляр кадрового документа закрывает свой пункт дела (приём,
  перевод, увольнение, поощрения, взыскания), попадает во внутреннюю опись
  строкой с реквизитами регистрации и считается в реестре дел — без второй
  загрузки того же скана. Черновик не засчитывается.
"""
from __future__ import annotations


import pytest
from django.test import Client

from apps.bpp.tests.test_files import PDF, memory_storage  # noqa: F401  (фикстура)
from apps.files import interface as files
from apps.hr.models import Bonus, PersonnelFileEntry, PersonnelOrder
from apps.hr.personnel_file import archive
from apps.hr.tests.test_hr_documents import _headers, _send, org  # noqa: F401
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"


def _item(body: dict, code: str) -> dict:
    return next(i for block in body["blocks"] for i in block["items"] if i["code"] == code)


def _sign(owner: str, obj_id: int, file_type: str, name: str) -> None:
    files.attach_bytes(owner, obj_id, file_type=file_type, data=PDF, filename=name,
                       mime="application/pdf", actor_id=1)


def test_signed_hr_documents_close_personnel_file_items(company_row, org):
    lead = _headers(company_row, "hr-lead", "link-lead@htq.test")
    clerk = org["clerk"]

    def order(kind: str, approved: bool) -> int:
        made = _send("post", f"{BASE}/orders", lead, {
            "kind": kind, "employee_id": clerk.pk, "position_id": org["pos"].pk,
            "department_id": org["store"].pk, "effective_date": "2026-12-01"})
        assert made.status_code == 201, made.content
        if approved:
            PersonnelOrder.objects.filter(pk=made.json()["id"]).update(approval_state="approved")
        return made.json()["id"]

    transfer = order("transfer", approved=True)
    assert _send("post", f"{BASE}/orders/{transfer}/register", lead,
                 {"reg_date": "2026-11-20"}).status_code == 200
    draft = order("transfer", approved=False)
    bonus = _send("post", f"{BASE}/bonuses", lead, {
        "employee_id": clerk.pk, "kind": "kpi", "amount": "100000"}).json()["id"]
    Bonus.objects.filter(pk=bonus).update(approval_state="approved")

    with use_company(company_row):
        _sign("hr.personnel_order", transfer, "hr_order_signed", "perevod.pdf")
        _sign("hr.personnel_order", draft, "hr_order_signed", "proekt.pdf")
        _sign("hr.bonus", bonus, "hr_bonus_signed", "premiya.pdf")

    body = _send("get", f"{BASE}/employees/{clerk.pk}/personnel-file", lead).json()
    moved = _item(body, "pf_transfer")
    assert moved["status"] == "present"
    assert len(moved["documents"]) == 1                 # черновик не засчитан
    doc = moved["documents"][0]
    assert doc["source"]["url"] == f"/hr/orders/{transfer}"
    assert doc["entry"]["doc_number"] == "1-к" and doc["entry"]["doc_date"] == "2026-11-20"
    assert "О переводе работника" in doc["source"]["caption"]
    assert _item(body, "pf_award")["documents"][0]["source"]["doc"] == "bonuses"
    assert _item(body, "pf_discipline")["documents"] == []

    # Реквизиты строки описи правятся как у загруженного в дело документа.
    entry_id = doc["entry"]["id"]
    patched = _send("patch", f"{BASE}/employees/{clerk.pk}/personnel-file/entries/{entry_id}",
                    lead, {"sheets": 1})
    assert patched.status_code == 200, patched.content
    assert PersonnelFileEntry.objects.get(pk=entry_id).sheets == 1

    # Опись: связанные документы — строками дела.
    with use_company(company_row):
        titles = [d["title"] for d in archive.file_documents(
            clerk, files.current_files("hr.employee", clerk.pk), sensitive_visible=True)]
    assert any("О переводе работника" in t for t in titles)
    assert any("О премировании" in t for t in titles)

    # Реестр дел считает пункт закрытым тем же правилом.
    rows = {r["employee_id"]: r for r in _send("get", f"{BASE}/personnel-files", lead).json()}
    assert rows[clerk.pk]["present"] >= 2
