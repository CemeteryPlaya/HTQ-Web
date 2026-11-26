"""Файлы кадровых документов (24.11): подписанный экземпляр и приложения.

У каждого из семи типов свой владелец ``apps.files`` (ключ — предмет
согласования, у поощрения — ``hr.award``), по два типа файла. Видит тот,
кто видит документ (узел типа и область отдела), меняет — держатель ``edit``;
прикладывать можно и после утверждения — подписанный экземпляр появляется
именно тогда.
"""
from __future__ import annotations

import datetime as dt
import json

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.bpp.tests.test_files import PDF, memory_storage  # noqa: F401  (фикстура)
from apps.files.models import FileType
from apps.files.services.registry import registered_owners
from apps.hr.models import Department, Employee, PersonnelOrder, Position
from apps.hr.services import hr_documents_service as docs
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
FILES = "/api/files/v1"
OWNER = "hr.personnel_order"


@pytest.fixture
def org(db):
    store = Department.objects.create(name="Склад (файлы)", path="docfiles-store")
    office = Department.objects.create(name="Офис (файлы)", path="docfiles-office")
    pos = Position.objects.create(title="Кладовщик (файлы)", department=store, weight=4701)
    clerk = Employee.objects.create(first_name="Айдар", last_name="Сейтов",
                                    email="seitov-docfiles@htq.test", department=store,
                                    position=pos, hire_date=dt.date(2025, 3, 3))
    return {"store": store, "office": office, "pos": pos, "clerk": clerk}


def _headers(slug: str, role_code: str, email: str, *, department=None) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.DEPARTMENT if department else ScopeKind.COMPANY,
        scope_id=department.pk if department else None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _order(headers: dict, org, *, approve: bool = True) -> int:
    resp = Client().post(f"{BASE}/orders", data=json.dumps({
        "kind": "dismiss", "employee_id": org["clerk"].pk, "position_id": org["pos"].pk,
        "department_id": org["store"].pk, "effective_date": "2026-12-01"}),
        content_type="application/json", **headers)
    assert resp.status_code == 201, resp.content
    order_id = resp.json()["id"]
    if approve:
        PersonnelOrder.objects.filter(pk=order_id).update(approval_state="approved")
    return order_id


def _upload(order_id: int, headers: dict, file_type: str, name: str = "prikaz.pdf"):
    return Client().post(f"{FILES}/{OWNER}/{order_id}/files/", data={
        "file_type": file_type,
        "file": SimpleUploadedFile(name, PDF, content_type="application/pdf"),
    }, **headers)


def test_every_document_type_has_its_owner_and_file_types():
    """Справочник сеет ``files/0013`` замороженными литералами — расхождение с
    реестром типов в коде должно валить сборку, а не терять папку файлов."""
    owners = registered_owners()
    for key, spec in docs.SPECS.items():
        owner = docs.files_owner(spec)
        prefix = docs.FILE_PREFIX[key]
        entry = owners[owner]
        assert {t.code for t in entry.file_types} == {f"{prefix}_signed", f"{prefix}_file"}
        rows = dict(FileType.objects.filter(owner_type=owner).values_list("code", "name"))
        assert set(rows) == {f"{prefix}_signed", f"{prefix}_file"}, key
        assert rows[f"{prefix}_signed"] == "Подписанный экземпляр"


def test_signed_copy_is_attached_after_approval_and_listed(company_row, org):
    lead = _headers(company_row, "hr-lead", "docfiles-lead@htq.test")
    order_id = _order(lead, org)
    assert Client().get(f"{BASE}/orders/{order_id}", **lead).json()["files_owner"] == OWNER

    added = _upload(order_id, lead, "hr_order_signed")
    assert added.status_code == 201, added.content
    # Подписанный экземпляр — один: второй документ того же типа не принимается.
    assert _upload(order_id, lead, "hr_order_signed", "again.pdf").status_code in (409, 422)
    assert _upload(order_id, lead, "hr_order_file", "zayavlenie.pdf").status_code == 201

    junior = _headers(company_row, "hr-junior", "docfiles-junior@htq.test")
    folder = Client().get(f"{FILES}/{OWNER}/{order_id}/files/", **junior)
    assert folder.status_code == 200, folder.content
    names = sorted(d["current"]["name"] for d in folder.json()["documents"])
    assert names == ["prikaz.pdf", "zayavlenie.pdf"]
    assert folder.json()["can_modify"] is False
    # Смотреть может, прикладывать — нет.
    assert _upload(order_id, junior, "hr_order_file", "x.pdf").status_code == 403


def test_other_department_does_not_see_the_files(company_row, org):
    lead = _headers(company_row, "hr-lead", "docfiles-lead2@htq.test")
    order_id = _order(lead, org)
    assert _upload(order_id, lead, "hr_order_file").status_code == 201
    stranger = _headers(company_row, "hr-middle", "docfiles-middle@htq.test",
                        department=org["office"])
    assert Client().get(f"{FILES}/{OWNER}/{order_id}/files/", **stranger).status_code == 404
