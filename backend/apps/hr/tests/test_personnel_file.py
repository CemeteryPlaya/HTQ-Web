"""Личное дело сотрудника: перечень, чек-лист, права и файлы дела.

Перечень — ``apps/hr/personnel_file/catalog.py``; файлы — владелец
``hr.employee`` в ``apps.files`` (``apps/hr/file_owners.py``); ручки —
``/api/hr/v1/employees/<id>/personnel-file`` и ``/personnel-file/settings``.
"""

from __future__ import annotations

import datetime as dt
import json

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.bpp.tests.test_files import PDF, memory_storage  # noqa: F401  (фикстура)
from apps.files.models import FileType
from apps.hr.models import (
    Department, Employee, EmployeeStatus, PersonnelFile, PersonnelFileEntry, Position,
)
from apps.hr.personnel_file import catalog
from apps.hr.personnel_file import service as pf_svc
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
FILES = "/api/files/v1"


@pytest.fixture
def person(db):
    dep = Department.objects.create(name="Склад (личное дело)", path="pf-store")
    pos = Position.objects.create(title="Кладовщик (личное дело)", department=dep, weight=4101)
    return Employee.objects.create(
        first_name="Айдар", last_name="Сейтов", email="seitov-pf@htq.test",
        department=dep, position=pos, hire_date=dt.date(2025, 3, 3))


def _headers(slug: str, role_code: str, email: str) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _items(body: dict) -> dict[str, dict]:
    return {item["code"]: item for block in body["blocks"] for item in block["items"]}


def _get(employee_id: int, headers: dict):
    return Client().get(f"{BASE}/employees/{employee_id}/personnel-file", **headers)


def _patch(employee_id: int, headers: dict, body: dict):
    return Client().patch(f"{BASE}/employees/{employee_id}/personnel-file",
                          data=json.dumps(body), content_type="application/json", **headers)


def _upload(employee_id: int, headers: dict, file_type: str, name: str = "scan.pdf"):
    return Client().post(f"{FILES}/{catalog.OWNER_TYPE}/{employee_id}/files/", data={
        "file_type": file_type,
        "file": SimpleUploadedFile(name, PDF, content_type="application/pdf"),
    }, **headers)


# ── перечень ⇔ справочник типов файлов ──────────────────────────────────────

def test_every_file_item_has_its_file_type_and_back():
    """Справочник сеет миграция ``files/0009`` замороженными литералами —
    расхождение с перечнем в коде должно валить сборку, а не тихо терять
    тип файла."""
    rows = dict(FileType.objects.filter(owner_type=catalog.OWNER_TYPE)
                .values_list("code", "name"))
    assert rows == {item.code: item.title for item in catalog.file_items()}


def test_owner_declares_exactly_the_file_items():
    from apps.files.services.registry import get_owner

    entry = get_owner(catalog.OWNER_TYPE)
    assert entry.tenant is True and entry.service == "hr"
    assert {spec.code for spec in entry.file_types} == {i.code for i in catalog.file_items()}
    assert entry.was_sent(1) is True  # дело хранится 75 лет: удаление только мягкое


def test_catalog_is_consistent():
    codes = [item.code for item in catalog.ITEMS]
    assert len(codes) == len(set(codes))
    for item in catalog.ITEMS:
        assert item.block in catalog.BLOCKS, item.code
        assert item.rule in catalog.RULES, item.code
        assert (item.rule == catalog.CATEGORY) == (item.category is not None), item.code
        if item.category:
            assert item.category in catalog.CATEGORY_CODES, item.code
    used = {item.category for item in catalog.ITEMS if item.category}
    assert used == catalog.CATEGORY_CODES, "категория без пункта — галочка ни о чём"
    # Копии удостоверения личности в перечне быть не должно (п. 10 ст. 7 Закона о ПД):
    # единственный пункт про него — «листок сверки». «Удостоверения о проверке
    # знаний по охране труда» — документ о квалификации, а не личности.
    identity = [item.code for item in catalog.ITEMS
                if "удостоверени" in item.title.lower() and "личност" in item.title.lower()]
    assert identity == ["pf_id_check"]


# ── чек-лист ────────────────────────────────────────────────────────────────

def test_new_employee_checklist(person):
    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))

    assert items["pf_pd_consent"]["status"] == pf_svc.MISSING
    assert items["pf_contract"]["status"] == pf_svc.MISSING
    assert items["pf_inventory"]["status"] == pf_svc.GENERATED
    assert items["pf_resume"]["status"] == pf_svc.NONE
    # По решению ТОО — пока компания не включила пункт, он не требуется.
    assert items["pf_personal_sheet"]["status"] == pf_svc.NOT_REQUIRED
    # Категории не заданы — блок 2 не требуется.
    assert items["pf_material_liability"]["status"] == pf_svc.NOT_REQUIRED
    # Не уволен — блок 4 не требуется.
    assert items["pf_dismissal_order"]["status"] == pf_svc.NOT_REQUIRED
    assert items["pf_certification_sheet"]["status"] == pf_svc.NOT_REQUIRED


def test_dismissal_turns_the_closing_block_on(person):
    person.status = EmployeeStatus.TERMINATED
    person.termination_date = dt.date(2026, 10, 30)
    person.save()

    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))
    assert items["pf_dismissal_basis"]["status"] == pf_svc.MISSING
    assert items["pf_dismissal_order"]["status"] == pf_svc.MISSING
    assert items["pf_certification_sheet"]["status"] == pf_svc.GENERATED


def test_categories_turn_on_their_items(person):
    """МОЛ — договор о матответственности; медосмотр — справка 075/у;
    диспансеры — справки ПНД, НД и ПТД. Медицинские справки — сведения о
    здоровье: без права на паспортные данные пункт скрыт, а хранятся они вне
    личного дела (п. 466 Перечня № 279-НҚ)."""
    pf_svc.update(person, {"categories": ["mol", "medical", "dispensary"]})
    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))
    assert items["pf_material_liability"]["status"] == pf_svc.MISSING
    for code in ("pf_med_075", "pf_psych_cert", "pf_narc_cert", "pf_tb_cert"):
        assert items[code]["status"] == pf_svc.MISSING, code
        assert items[code]["in_file"] is False, code
    assert items["pf_contract"]["in_file"] is True

    hidden = _items(pf_svc.build(person, can_edit=True, sensitive_visible=False))
    assert hidden["pf_tb_cert"]["status"] == pf_svc.RESTRICTED

    pf_svc.update(person, {"categories": []})
    assert _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))[
        "pf_narc_cert"]["status"] == pf_svc.NOT_REQUIRED
    assert PersonnelFile.objects.get(employee=person).categories == []


def test_underage_and_minors_are_different_categories(person):
    """«Работник младше 18 лет» требует согласие родителя (ст. 31 ТК РК), а
    «работа с несовершеннолетними» — справку о судимости (п. 2 ст. 32): это
    разные люди, и одна категория другую не включает."""
    pf_svc.update(person, {"categories": ["underage"]})
    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))
    assert items["pf_minor_consent"]["status"] == pf_svc.MISSING
    assert items["pf_criminal_record"]["status"] == pf_svc.NOT_REQUIRED

    pf_svc.update(person, {"categories": ["minors"]})
    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))
    assert items["pf_minor_consent"]["status"] == pf_svc.NOT_REQUIRED
    assert items["pf_criminal_record"]["status"] == pf_svc.MISSING
    # Допуски по охране труда и льготы — «при наличии», их отсутствие не ошибка.
    assert items["pf_safety_permits"]["status"] == pf_svc.NONE
    assert items["pf_benefits"]["status"] == pf_svc.NONE
    assert catalog.get("pf_benefits").sensitive is True


def test_medical_certificates_live_outside_the_file_and_are_sensitive():
    block5 = [item for item in catalog.ITEMS if item.block == 5]
    assert {item.code for item in block5} == {
        "pf_med_075", "pf_psych_cert", "pf_narc_cert", "pf_tb_cert"}
    assert all(item.sensitive and not item.in_file and item.has_file for item in block5)
    # Вне блока 5 вне дела ничего нет: опись дела строится по in_file.
    assert all(item.in_file for item in catalog.ITEMS if item.block != 5)


def test_first_edit_opens_the_file_on_the_hire_date(person):
    pf = pf_svc.update(person, {"number": "  ЛД-001 "})
    assert pf.number == "ЛД-001"
    assert pf.opened_at == person.hire_date


def test_optional_items_follow_the_company_setting(person):
    pf_svc.set_optional_enabled(["pf_personal_sheet"])
    items = _items(pf_svc.build(person, can_edit=True, sensitive_visible=True))
    assert items["pf_personal_sheet"]["status"] == pf_svc.MISSING
    assert items["pf_hire_application"]["status"] == pf_svc.NOT_REQUIRED

    with pytest.raises(pf_svc.PersonnelFileError):
        pf_svc.set_optional_enabled(["pf_contract"])  # обязателен всегда — не настраивается


def test_unknown_category_and_mark_are_refused(person):
    with pytest.raises(pf_svc.PersonnelFileError):
        pf_svc.update(person, {"categories": ["astronaut"]})
    with pytest.raises(pf_svc.PersonnelFileError):
        pf_svc.update(person, {"marks": {"pf_contract": dt.date(2026, 1, 1)}})


# ── HTTP и права ────────────────────────────────────────────────────────────

def test_lead_reads_and_edits_the_file(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")

    got = _get(person.id, lead)
    assert got.status_code == 200, got.content
    body = got.json()
    assert body["file"]["exists"] is False and body["can_edit"] is True
    assert body["owner_type"] == "hr.employee"

    patched = _patch(person.id, lead, {"categories": ["mol"], "number": "ЛД-7"})
    assert patched.status_code == 200, patched.content
    body = patched.json()
    assert body["file"]["number"] == "ЛД-7"
    assert _items(body)["pf_material_liability"]["status"] == pf_svc.MISSING


def test_file_number_is_unique(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    other = Employee.objects.create(
        first_name="Ербол", last_name="Нуров", email="nurov-pf@htq.test",
        department=person.department, position=person.position,
        hire_date=dt.date(2024, 1, 1))
    assert _patch(person.id, lead, {"number": "ЛД-1"}).status_code == 200
    taken = _patch(other.id, lead, {"number": "ЛД-1"})
    assert taken.status_code == 409
    assert "ЛД-1" in taken.json()["detail"]


def test_bad_category_is_422(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    assert _patch(person.id, lead, {"categories": ["astronaut"]}).status_code == 422


def test_junior_reads_but_does_not_edit(company_row, person):
    junior = _headers(company_row, "hr-junior", "pf-junior@htq.test")
    got = _get(person.id, junior)
    assert got.status_code == 200
    assert got.json()["can_edit"] is False
    assert _patch(person.id, junior, {"number": "ЛД-2"}).status_code == 403


def test_role_without_the_node_is_refused(company_row, person):
    """Кадровый доступ к сотрудникам ещё не открывает личное дело: узел
    ``hr.personnel_file`` не наследуется от ``hr.employees``."""
    role = Role.objects.create(code="pf-test-employees-only", title="Только сотрудники")
    RolePermission.objects.create(role=role, node="hr.employees", can_view=True)
    user = make_user("pf-viewer@htq.test")
    RoleAssignment.objects.create(company_slug=company_row, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=company_row)["access"]
    headers = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}

    assert _get(person.id, headers).status_code == 403
    folder = Client().get(f"{FILES}/{catalog.OWNER_TYPE}/{person.id}/files/", **headers)
    assert folder.status_code == 404


def test_every_system_role_has_an_explicit_row_on_the_node():
    rows = dict(RolePermission.objects.filter(node="hr.personnel_file", role__is_system=True)
                .values_list("role__code", "can_edit"))
    for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
        assert role.code in rows, f"{role.code}: нет явной строки hr.personnel_file"
    assert rows["hr-junior"] is False and rows["hr-lead"] is True
    assert "platform-admin" not in rows


# ── файлы дела ──────────────────────────────────────────────────────────────

def test_uploaded_document_appears_with_an_inventory_entry(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    added = _upload(person.id, lead, "pf_contract", "td.pdf")
    assert added.status_code == 201, added.content

    body = _get(person.id, lead).json()
    contract = _items(body)["pf_contract"]
    assert contract["status"] == pf_svc.PRESENT
    [doc] = contract["documents"]
    assert doc["name"] == "td.pdf"
    assert doc["entry"]["doc_date"] == timezone.localdate().isoformat()

    entry_id = doc["entry"]["id"]
    patched = Client().patch(
        f"{BASE}/employees/{person.id}/personnel-file/entries/{entry_id}",
        data=json.dumps({"doc_date": "2025-03-03", "doc_number": "ТД-15", "sheets": 4}),
        content_type="application/json", **lead)
    assert patched.status_code == 200, patched.content
    assert patched.json() == {"id": entry_id, "title": "", "doc_date": "2025-03-03",
                              "doc_number": "ТД-15", "sheets": 4, "extracted_at": None}


def test_deleted_document_is_soft_and_drops_its_entry(company_row, person):
    from apps.files.models import FileObject

    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    document_id = _upload(person.id, lead, "pf_education").json()["document_id"]
    assert PersonnelFileEntry.objects.filter(file_document_id=document_id).exists()

    removed = Client().delete(
        f"{FILES}/{catalog.OWNER_TYPE}/{person.id}/files/{document_id}/", **lead)
    assert removed.status_code in (200, 204), removed.content
    assert not PersonnelFileEntry.objects.filter(file_document_id=document_id).exists()
    # Дело хранится 75 лет: строка версии остаётся с отметкой удаления.
    assert FileObject.objects.filter(document_id=document_id,
                                     deleted_at__isnull=False).exists()


def test_sensitive_documents_need_passport_rights(company_row, person):
    """Справку о судимости видит держатель ``hr.employees.passport`` (lead),
    но не middle: ни документа, ни факта его наличия."""
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "pf-middle@htq.test")
    assert _upload(person.id, lead, "pf_criminal_record").status_code == 201

    seen_by_lead = _items(_get(person.id, lead).json())["pf_criminal_record"]
    assert seen_by_lead["status"] == pf_svc.PRESENT and seen_by_lead["documents"]

    seen_by_middle = _items(_get(person.id, middle).json())["pf_criminal_record"]
    assert seen_by_middle["status"] == pf_svc.RESTRICTED
    assert seen_by_middle["documents"] == []
    folder = Client().get(f"{FILES}/{catalog.OWNER_TYPE}/{person.id}/files/", **middle)
    assert folder.status_code == 200
    assert all(doc["file_type"] != "pf_criminal_record" for doc in folder.json()["documents"])


# ── этап 2: анкета Т-2, воинский учёт, обучение, выгрузка Т-2 ──────────────

def _json(method: str, url: str, headers: dict, body: dict):
    return getattr(Client(), method)(url, data=json.dumps(body),
                                      content_type="application/json", **headers)


def test_personal_section_takes_the_t2_questionnaire(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    url = f"{BASE}/employees/{person.id}/card/t2"
    saved = _json("patch", url, lead, {"personal": {
        "gender": "male", "marital_status": "married",
        "registration_address": "Астана, ул. Кенесары, 1",
        "id_doc_kind": "id_card", "id_doc_number": "045678912",
        "id_doc_issued_by": "МВД РК", "id_doc_issued_at": "2020-05-01",
        "id_doc_valid_to": "2030-05-01"}})
    assert saved.status_code == 200, saved.content
    personal = Client().get(url, **lead).json()["personal"]
    assert personal["gender"] == "male" and personal["id_doc_kind"] == "id_card"
    assert personal["id_doc_valid_to"] == "2030-05-01"

    assert _json("patch", url, lead, {"personal": {"gender": "other"}}).status_code == 422
    reversed_dates = _json("patch", url, lead, {"personal": {
        "id_doc_issued_at": "2030-01-01", "id_doc_valid_to": "2020-01-01"}})
    assert reversed_dates.status_code == 422


def test_military_record_defaults_and_roundtrip(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    url = f"{BASE}/employees/{person.id}/military"
    empty = Client().get(url, **lead)
    assert empty.status_code == 200, empty.content
    assert empty.json()["exists"] is False and empty.json()["status"] == "not_liable"

    saved = Client().put(url, data=json.dumps({
        "status": "liable", "rank": "сержант", "specialty_code": "123456",
        "commissariat": "Управление по делам обороны г. Астаны", "fitness": "А"}),
        content_type="application/json", **lead)
    assert saved.status_code == 200, saved.content
    body = saved.json()
    assert body["exists"] is True and body["status_label"] == "Военнообязанный"
    assert body["rank"] == "сержант" and body["removed_at"] is None


def test_military_is_closed_to_middle(company_row, person):
    middle = _headers(company_row, "hr-middle", "pf-middle@htq.test")
    assert Client().get(f"{BASE}/employees/{person.id}/military", **middle).status_code == 403


def test_every_system_role_has_an_explicit_military_row():
    rows = dict(RolePermission.objects.filter(node="hr.employees.military",
                                              role__is_system=True)
                .values_list("role__code", "can_view"))
    for role in Role.objects.filter(is_system=True).exclude(code="platform-admin"):
        assert role.code in rows, f"{role.code}: нет явной строки hr.employees.military"
    assert rows["hr-middle"] is False and rows["hr-senior"] is True and rows["hr-lead"] is True


def test_groups_keep_education_details_and_refuse_old_trainings(company_row, person):
    """Обучение с этапа C учёта — модель ``Training``: анкета групп его не
    пишет, а старый экран с непустым списком получает 409, а не молча теряет
    введённое (``employee_groups_service.TrainingsMoved``)."""
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    url = f"{BASE}/employees/{person.id}/card/groups"
    saved = Client().put(url, data=json.dumps({
        "education": [{"institution": "ЕНУ", "kind": "Высшее", "qualification": "Инженер",
                       "document": "Диплом ЖБ-Б 0123456", "year_from": 2010, "year_to": 2014}],
        "trainings": []}),
        content_type="application/json", **lead)
    assert saved.status_code == 200, saved.content
    body = Client().get(url, **lead).json()
    assert body["education"][0]["qualification"] == "Инженер"
    assert "trainings" not in body
    old = Client().put(url, data=json.dumps({"trainings": [
        {"course": "Охрана труда", "organization": "УЦ «Безопасность»"}]}),
        content_type="application/json", **lead)
    assert old.status_code == 409 and "Обучение" in old.json()["detail"]
    bad = Client().put(url, data=json.dumps({"trainings": [
        {"course": "x", "date_from": "2025-02-05", "date_to": "2025-02-01"}]}),
        content_type="application/json", **lead)
    assert bad.status_code == 422


def _t2_rows(response) -> list[str]:
    """Первая ячейка каждой непустой строки — заголовки разделов и подписи."""
    return [row[0] for row in _t2_cells(response) if row]


def _t2_cells(response) -> list[list[str]]:
    import io

    from openpyxl import load_workbook

    sheet = load_workbook(io.BytesIO(response.content), read_only=True)["Т-2"]
    return [[str(v) for v in row if v not in (None, "")]
            for row in sheet.iter_rows(values_only=True)]


def test_t2_export_follows_the_section_rights(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    middle = _headers(company_row, "hr-middle", "pf-middle@htq.test")
    url = f"{BASE}/employees/{person.id}/personnel-file/t2.xlsx"

    full = Client().get(url, **lead)
    assert full.status_code == 200, full.content
    assert full["Content-Type"].startswith("application/vnd.openxmlformats")
    rows = _t2_rows(full)
    assert ["Фамилия, имя, отчество", "Сейтов Айдар"] in _t2_cells(full)
    assert "2. Личные данные" in rows and "7. Сведения о воинском учёте" in rows

    partial = _t2_rows(Client().get(url, **middle))
    assert "3. Образование" in partial
    assert "2. Личные данные" not in partial
    assert "7. Сведения о воинском учёте" not in partial


def test_registry_counts_documents_like_the_checklist(company_row, person):
    """Реестр «Личные дела»: у нового сотрудника не хватает пяти обязательных
    пунктов с файлом (согласие ПД, образование, договор, приказ о приёме,
    листы ознакомления); загруженный договор — минус один и плюс «есть»."""
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    assert _upload(person.id, lead, "pf_contract").status_code == 201

    got = Client().get(f"{BASE}/personnel-files", **lead)
    assert got.status_code == 200, got.content
    row = next(r for r in got.json() if r["employee_id"] == person.id)
    assert row["present"] == 1 and row["missing"] == 4
    assert row["full_name"] == "Сейтов Айдар" and row["dismissed"] is False


def test_registry_needs_the_node(company_row, person):
    role = Role.objects.create(code="pf-test-registry", title="Только сотрудники")
    RolePermission.objects.create(role=role, node="hr.employees", can_view=True)
    user = make_user("pf-registry@htq.test")
    RoleAssignment.objects.create(company_slug=company_row, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=company_row)["access"]
    headers = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    assert Client().get(f"{BASE}/personnel-files", **headers).status_code == 403


def test_settings_roundtrip(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-lead@htq.test")
    put = Client().put(f"{BASE}/personnel-file/settings",
                       data=json.dumps({"optional_items": ["pf_id_check"]}),
                       content_type="application/json", **lead)
    assert put.status_code == 200, put.content
    enabled = {i["code"] for i in put.json()["optional_items"] if i["enabled"]}
    assert enabled == {"pf_id_check"}

    junior = _headers(company_row, "hr-junior", "pf-junior@htq.test")
    assert Client().get(f"{BASE}/personnel-file/settings", **junior).status_code == 200
    refused = Client().put(f"{BASE}/personnel-file/settings",
                           data=json.dumps({"optional_items": []}),
                           content_type="application/json", **junior)
    assert refused.status_code == 403
