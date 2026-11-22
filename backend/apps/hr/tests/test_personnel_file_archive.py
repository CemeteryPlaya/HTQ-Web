"""Личное дело, этап 5: закрытие дела, изъятие временных документов, архив,
срок хранения, выгрузки для архива, журнал учёта и перенос старого реестра
«Документы».

Правила — ``apps/hr/personnel_file/archive.py``, бланки — ``exports.py``,
перенос — ``legacy_import.py`` и ``manage.py hr_personnel_files_import``.
"""

from __future__ import annotations

import datetime as dt
import io
import json
from types import SimpleNamespace

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import Client
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.bpp.tests.test_files import PDF, memory_storage  # noqa: F401  (фикстура)
from apps.files.models import FileObject
from apps.hr.models import (
    Award, AwardKind, Document, EmployeeStatus, PersonnelFile, PersonnelFileEntry,
)
from apps.hr.personnel_file import archive, catalog, digest, legacy_import, words
from apps.hr.services import document_service as doc_svc
from apps.hr.tests.conftest import make_user
from apps.hr.tests.test_personnel_file import (  # noqa: F401  (фикстура person)
    BASE, _get, _patch, _upload, person,
)
from htqweb.authn.jwt import issue_token_pair
from htqweb.tenancy.db import use_company

pytestmark = pytest.mark.django_db


def _who(slug: str, role_code: str, email: str):
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return user, {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _act(employee_id: int, headers: dict, action: str, body: dict | None = None):
    return Client().post(f"{BASE}/employees/{employee_id}/personnel-file/{action}",
                         data=json.dumps(body or {}), content_type="application/json",
                         **headers)


def _dismiss(employee, days_ago: int = 10) -> None:
    employee.status = EmployeeStatus.TERMINATED
    employee.termination_date = timezone.localdate() - dt.timedelta(days=days_ago)
    employee.save()


def _entry(document_id: str) -> PersonnelFileEntry:
    return PersonnelFileEntry.objects.get(file_document_id=document_id)


def _cells(response) -> list[list[str]]:
    from openpyxl import load_workbook

    sheet = load_workbook(io.BytesIO(response.content), read_only=True).active
    return [[str(v) for v in row if v not in (None, "")]
            for row in sheet.iter_rows(values_only=True)]


def _lines(response) -> list[str]:
    return [row[0] for row in _cells(response) if row]


# ── числа прописью ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("n, text", [
    (0, "ноль"), (1, "один"), (2, "два"), (11, "одиннадцать"), (21, "двадцать один"),
    (48, "сорок восемь"), (100, "сто"), (215, "двести пятнадцать"),
    (1000, "одна тысяча"), (1001, "одна тысяча один"), (2005, "две тысячи пять"),
    (21000, "двадцать одна тысяча"), (999999, "девятьсот девяносто девять тысяч "
                                              "девятьсот девяносто девять"),
])
def test_numbers_in_words(n, text):
    assert words.in_words(n) == text


@pytest.mark.parametrize("n, form", [
    (1, "документ"), (2, "документа"), (4, "документа"), (5, "документов"),
    (11, "документов"), (12, "документов"), (14, "документов"), (21, "документ"),
    (22, "документа"), (111, "документов"), (101, "документ"),
])
def test_plural_forms(n, form):
    assert words.plural(n, words.DOCUMENTS) == form


def test_counted_record_and_range():
    assert words.counted(12, words.SHEETS) == "12 (двенадцать) листов"
    assert words.counted(1, words.DOCUMENTS) == "1 (один) документ"
    with pytest.raises(ValueError):
        words.in_words(1_000_000)


def test_sheet_ranges_stop_at_the_first_unknown_count():
    docs = [{"sheets": 2}, {"sheets": 1}, {"sheets": 3}]
    assert archive.sheet_ranges(docs) == (["1–2", "3", "4–6"], 6)
    gap = [{"sheets": 2}, {"sheets": None}, {"sheets": 3}]
    assert archive.sheet_ranges(gap) == (["1–2", "", ""], None)
    assert archive.sheet_ranges([]) == ([], 0)


def test_a_year_after_the_leap_day():
    assert archive.add_year(dt.date(2024, 2, 29)) == dt.date(2025, 2, 28)
    assert archive.add_year(dt.date(2025, 11, 3)) == dt.date(2026, 11, 3)


# ── закрытие дела ───────────────────────────────────────────────────────────

def test_close_needs_a_dismissed_employee(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    working = _act(person.id, lead, "close")
    assert working.status_code == 409, working.content

    # Увольнение назначено, но ещё не наступило — дело пополняется.
    person.termination_date = timezone.localdate() + dt.timedelta(days=5)
    person.save()
    planned = _act(person.id, lead, "close")
    assert planned.status_code == 409 and "работает до" in planned.json()["detail"]

    _dismiss(person, days_ago=10)
    closed = _act(person.id, lead, "close")
    assert closed.status_code == 200, closed.content
    body = closed.json()
    assert body["file"]["closed_at"] == person.termination_date.isoformat()
    assert body["archive"]["state"] == archive.CLOSED
    assert body["archive"]["due_at"] == archive.add_year(person.termination_date).isoformat()
    assert body["archive"]["due"] is False

    tomorrow = (timezone.localdate() + dt.timedelta(days=1)).isoformat()
    assert _act(person.id, lead, "close", {"on": tomorrow}).status_code == 422
    # Раньше даты открытия (приёма 03.03.2025) дело не закрыть.
    assert _act(person.id, lead, "close", {"on": "2025-01-01"}).status_code == 422


def test_junior_cannot_close_the_file(company_row, person):
    _user, junior = _who(company_row, "hr-junior", "pf-arch-junior@htq.test")
    _dismiss(person)
    assert _act(person.id, junior, "close").status_code == 403


def test_archived_file_is_read_only_until_taken_back(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    document_id = _upload(person.id, lead, "pf_contract").json()["document_id"]
    _dismiss(person)

    assert _act(person.id, lead, "archive").status_code == 409  # дело не закрыто
    assert _act(person.id, lead, "close").status_code == 200
    before_close = (person.termination_date - dt.timedelta(days=1)).isoformat()
    assert _act(person.id, lead, "archive", {"on": before_close}).status_code == 422
    archived = _act(person.id, lead, "archive")
    assert archived.status_code == 200, archived.content
    assert archived.json()["archive"]["state"] == archive.ARCHIVED
    assert archived.json()["file"]["handed_to_archive_at"] == timezone.localdate().isoformat()

    # В архиве не меняется ничего: реквизиты, строки описи, файлы.
    assert _patch(person.id, lead, {"note": "поправка"}).status_code == 409
    entry_url = f"{BASE}/employees/{person.id}/personnel-file/entries/{_entry(document_id).id}"
    patched = Client().patch(entry_url, data=json.dumps({"sheets": 3}),
                             content_type="application/json", **lead)
    assert patched.status_code == 409
    upload = _upload(person.id, lead, "pf_other")
    assert upload.status_code == 409, upload.content
    removed = Client().delete(
        f"/api/files/v1/{catalog.OWNER_TYPE}/{person.id}/files/{document_id}/", **lead)
    assert removed.status_code == 409
    assert _act(person.id, lead, "reopen").status_code == 409
    assert _act(person.id, lead, "extract").status_code == 409

    back = _act(person.id, lead, "unarchive")
    assert back.status_code == 200 and back.json()["archive"]["state"] == archive.CLOSED
    reopened = _act(person.id, lead, "reopen")
    assert reopened.status_code == 200
    assert reopened.json()["archive"]["state"] == archive.TO_CLOSE
    assert _upload(person.id, lead, "pf_other").status_code == 201


# ── изъятие документов временного хранения ─────────────────────────────────

def test_extract_takes_temporary_documents_out_of_the_inventory(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    consent = _upload(person.id, lead, "pf_pd_consent").json()["document_id"]
    contract = _upload(person.id, lead, "pf_contract").json()["document_id"]
    PersonnelFileEntry.objects.filter(file_document_id=consent).update(sheets=1)
    PersonnelFileEntry.objects.filter(file_document_id=contract).update(sheets=4)

    open_file = _get(person.id, lead).json()["archive"]
    assert open_file["documents"] == 2 and open_file["sheets_total"] == 5
    assert open_file["to_extract"] == 1
    assert _act(person.id, lead, "extract").status_code == 409  # дело не закрыто

    _dismiss(person)
    assert _act(person.id, lead, "close").status_code == 200
    done = _act(person.id, lead, "extract")
    assert done.status_code == 200, done.content
    summary = done.json()["archive"]
    assert summary["to_extract"] == 0 and summary["extracted"] == 1
    assert summary["documents"] == 1 and summary["sheets_total"] == 4
    assert _entry(consent).extracted_at == timezone.localdate()
    assert _entry(contract).extracted_at is None

    url = f"{BASE}/employees/{person.id}/personnel-file/entries"
    returned = Client().patch(f"{url}/{_entry(consent).id}",
                              data=json.dumps({"extracted_at": None}),
                              content_type="application/json", **lead)
    assert returned.status_code == 200 and returned.json()["extracted_at"] is None
    # Документ, который хранится весь срок дела, не изымается.
    kept = Client().patch(f"{url}/{_entry(contract).id}",
                          data=json.dumps({"extracted_at": timezone.localdate().isoformat()}),
                          content_type="application/json", **lead)
    assert kept.status_code == 422


# ── срок хранения ───────────────────────────────────────────────────────────

def test_awards_make_the_storage_permanent(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    assert _get(person.id, lead).json()["storage"]["permanent"] is False

    Award.objects.create(employee=person, kind=AwardKind.GRATITUDE, title="Благодарность",
                         awarded_at=dt.date(2025, 12, 1))
    assert _get(person.id, lead).json()["storage"]["label"] == "75 лет"

    Award.objects.create(employee=person, kind=AwardKind.HONORARY_TITLE,
                         title="Заслуженный строитель", awarded_at=dt.date(2026, 5, 1))
    storage = _get(person.id, lead).json()["storage"]
    assert storage["permanent"] is True and storage["label"] == "Постоянно"
    # Без названий наград: держатель дела может не видеть поощрений.
    assert "Заслуженный" not in storage["reason"]
    row = next(r for r in Client().get(f"{BASE}/personnel-files", **lead).json()
               if r["employee_id"] == person.id)
    assert row["storage_permanent"] is True


# ── реестр и утренняя сводка ────────────────────────────────────────────────

def test_closed_file_waits_for_the_archive_after_a_year(company_row, person):
    lead_user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    junior_user, _junior = _who(company_row, "hr-junior", "pf-arch-junior@htq.test")
    _dismiss(person, days_ago=800)
    closed_on = timezone.localdate() - dt.timedelta(days=400)
    PersonnelFile.objects.create(employee=person, opened_at=person.hire_date,
                                 closed_at=closed_on, number="ЛД-7")

    row = next(r for r in Client().get(f"{BASE}/personnel-files", **lead).json()
               if r["employee_id"] == person.id)
    assert row["archive_state"] == archive.CLOSED and row["archive_due"] is True
    assert row["archive_due_at"] == archive.add_year(closed_on).isoformat()

    with use_company(company_row):
        items = digest.archive_items(lead_user.id)
        assert digest.archive_items(junior_user.id) == []  # junior дела не ведёт
    assert [i["title"] for i in items] == [
        f"Сейтов Айдар: дело № ЛД-7 закрыто {closed_on:%d.%m.%Y}"]
    assert items[0]["url"] == f"/hr/employees/{person.id}?tab=personnel-file"

    # Переданное в архив дело сводка больше не называет.
    PersonnelFile.objects.filter(employee=person).update(
        handed_to_archive_at=timezone.localdate())
    with use_company(company_row):
        assert digest.archive_items(lead_user.id) == []


def test_recently_closed_file_is_not_due_yet(company_row, person):
    lead_user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    _dismiss(person, days_ago=30)
    PersonnelFile.objects.create(employee=person, opened_at=person.hire_date,
                                 closed_at=timezone.localdate() - dt.timedelta(days=20))
    row = next(r for r in Client().get(f"{BASE}/personnel-files", **lead).json()
               if r["employee_id"] == person.id)
    assert row["archive_state"] == archive.CLOSED and row["archive_due"] is False
    with use_company(company_row):
        assert digest.archive_items(lead_user.id) == []


# ── бланки для архива ───────────────────────────────────────────────────────

def _fill_two_documents(employee, lead) -> None:
    consent = _upload(employee.id, lead, "pf_pd_consent").json()["document_id"]
    contract = _upload(employee.id, lead, "pf_contract").json()["document_id"]
    PersonnelFileEntry.objects.filter(file_document_id=consent).update(
        doc_date=dt.date(2025, 3, 3), sheets=1)
    PersonnelFileEntry.objects.filter(file_document_id=contract).update(
        doc_date=dt.date(2025, 3, 1), doc_number="ТД-15", sheets=4)


def test_inventory_lists_documents_in_chronological_order(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    _fill_two_documents(person, lead)
    PersonnelFile.objects.create(employee=person, opened_at=person.hire_date, number="ЛД-12")

    got = Client().get(f"{BASE}/employees/{person.id}/personnel-file/inventory.xlsx", **lead)
    assert got.status_code == 200, got.content
    assert got["Content-Type"].startswith("application/vnd.openxmlformats")
    cells = _cells(got)
    assert ["ВНУТРЕННЯЯ ОПИСЬ"] in cells
    assert ["документов дела № ЛД-12"] in cells
    assert ["1", "ТД-15", "01.03.2025", "Трудовой договор", "1–4"] in cells
    assert ["2", "03.03.2025", "Согласие на сбор и обработку персональных данных", "5"] in cells
    assert "Итого 2 (два) документа." in _lines(got)


def test_certification_sheet_counts_sheets_in_words(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    _fill_two_documents(person, lead)
    got = Client().get(f"{BASE}/employees/{person.id}/personnel-file/certification.xlsx",
                       **lead)
    assert got.status_code == 200, got.content
    lines = _lines(got)
    assert "В деле подшито и пронумеровано 5 (пять) листов, в том числе:" in lines
    assert "ЛИСТ-ЗАВЕРИТЕЛЬ ДЕЛА № ________" in lines


def test_archive_forms_need_passport_rights_but_the_cover_does_not(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    _user2, middle = _who(company_row, "hr-middle", "pf-arch-middle@htq.test")
    _fill_two_documents(person, lead)
    url = f"{BASE}/employees/{person.id}/personnel-file"
    assert Client().get(f"{url}/inventory.xlsx", **middle).status_code == 403
    assert Client().get(f"{url}/certification.xlsx", **middle).status_code == 403

    for_middle = _lines(Client().get(f"{url}/cover.xlsx", **middle))
    assert "ЛИЧНОЕ ДЕЛО" in for_middle and "Сейтов Айдар" in for_middle
    assert "На ________ листах" in for_middle  # без права — без счёта листов
    for_lead = _lines(Client().get(f"{url}/cover.xlsx", **lead))
    assert "На 5 листах" in for_lead
    assert "Срок хранения: 75 лет" in for_lead
    assert "Начато: 03.03.2025" in for_lead and "Окончено: ________" in for_lead


def test_requisites_live_in_the_company_settings(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    settings_url = f"{BASE}/personnel-file/settings"

    def put(body):
        return Client().put(settings_url, data=json.dumps(body),
                            content_type="application/json", **lead)

    assert put({"optional_items": ["pf_id_check"]}).status_code == 200
    saved = put({"nomenclature_index": "05-12", "keeper_unit": "Служба персонала"})
    assert saved.status_code == 200, saved.content
    body = saved.json()
    assert body["nomenclature_index"] == "05-12" and body["keeper_unit"] == "Служба персонала"
    # Реквизиты не трогают состав дела, и наоборот.
    assert {i["code"] for i in body["optional_items"] if i["enabled"]} == {"pf_id_check"}
    assert _get(person.id, lead).json()["requisites"]["nomenclature_index"] == "05-12"

    cover = _lines(Client().get(f"{BASE}/employees/{person.id}/personnel-file/cover.xlsx",
                                **lead))
    assert "Индекс дела по номенклатуре: 05-12" in cover and "Служба персонала" in cover
    assert put({"keeper_unit": ""}).json()["keeper_unit"] == archive.DEFAULT_KEEPER


def test_journal_lists_the_files_of_the_scope(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    PersonnelFile.objects.create(employee=person, opened_at=person.hire_date, number="ЛД-1")
    got = Client().get(f"{BASE}/personnel-files/journal.xlsx", **lead)
    assert got.status_code == 200, got.content
    cells = _cells(got)
    assert "ЖУРНАЛ УЧЁТА ЛИЧНЫХ ДЕЛ" in _lines(got)
    assert any("ЛД-1" in row and "Сейтов Айдар" in row and "75 лет" in row for row in cells)

    role = Role.objects.create(code="pf-test-journal", title="Только сотрудники")
    RolePermission.objects.create(role=role, node="hr.employees", can_view=True)
    user = make_user("pf-journal@htq.test")
    RoleAssignment.objects.create(company_slug=company_row, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=company_row)["access"]
    outsider = {"HTTP_X_HTQ_COMPANY": company_row, "HTTP_AUTHORIZATION": f"Bearer {token}"}
    assert Client().get(f"{BASE}/personnel-files/journal.xlsx", **outsider).status_code == 403


def test_entry_title_names_the_document_in_the_inventory(company_row, person):
    _user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    document_id = _upload(person.id, lead, "pf_other").json()["document_id"]
    url = f"{BASE}/employees/{person.id}/personnel-file/entries/{_entry(document_id).id}"
    saved = Client().patch(url, data=json.dumps({"title": "Справка с места жительства"}),
                           content_type="application/json", **lead)
    assert saved.status_code == 200 and saved.json()["title"] == "Справка с места жительства"
    inventory = Client().get(f"{BASE}/employees/{person.id}/personnel-file/inventory.xlsx",
                             **lead)
    assert any("Справка с места жительства" in row for row in _cells(inventory))


# ── перенос старого реестра «Документы» ─────────────────────────────────────

def _legacy_document(user, employee, title: str, doc_type: str) -> Document:
    out = doc_svc.create_document_from_upload(
        SimpleNamespace(user_id=user.id), employee_id=employee.id, title=title,
        doc_type=doc_type,
        file=SimpleUploadedFile("scan.pdf", PDF, content_type="application/pdf"))
    return Document.objects.get(pk=out["id"])


def test_legacy_documents_move_into_the_personnel_file(company_row, person):
    user = make_user("pf-legacy@htq.test")
    contract = _legacy_document(user, person, "Трудовой договор № 15", "contract")
    order = _legacy_document(user, person, "Приказ о приёме", "order")
    bare = Document.objects.create(employee=person, title="Без файла", doc_type="other",
                                   file_path="/old/x.pdf", file_size=1,
                                   mime_type="application/pdf", metadata={})
    files_of_person = FileObject.objects.filter(owner_type=catalog.OWNER_TYPE,
                                                owner_id=str(person.id))

    with use_company(company_row):
        dry = legacy_import.run(dry_run=True)
    assert [r["id"] for r in dry.planned] == [contract.id, order.id]
    assert [r["id"] for r in dry.skipped] == [bare.id]
    assert not files_of_person.exists()

    with use_company(company_row):
        done = legacy_import.run(dry_run=False)
    assert [r["id"] for r in done.moved] == [contract.id, order.id]
    assert done.failed == []
    assert sorted(files_of_person.values_list("file_type_id", flat=True)) == [
        "pf_contract", "pf_other"]

    contract.refresh_from_db()
    mark = contract.metadata[doc_svc.MOVED_MARK]
    assert mark["item_code"] == "pf_contract"
    entry = _entry(mark["document_id"])
    assert entry.title == "Трудовой договор № 15"
    assert entry.doc_date == timezone.localtime(contract.created_at).date()

    with use_company(company_row):
        again = legacy_import.run(dry_run=False)
    assert again.moved == [] and again.already == 2
    assert files_of_person.count() == 2


def test_import_command_closes_the_old_registry(company_row, person, monkeypatch):
    from apps.companies import interface as companies

    monkeypatch.setattr(companies, "schema_exists", lambda slug: True)
    _lead_user, lead = _who(company_row, "hr-lead", "pf-arch-lead@htq.test")
    legacy = _legacy_document(make_user("pf-legacy@htq.test"), person, "Диплом", "certificate")

    out = io.StringIO()
    call_command("hr_personnel_files_import", "--company", company_row, "--dry-run", stdout=out)
    assert "будет перенесено: 1" in out.getvalue()
    assert doc_svc.legacy_readonly() is False

    out = io.StringIO()
    call_command("hr_personnel_files_import", "--company", company_row, stdout=out)
    assert "перенесено: 1" in out.getvalue()
    assert doc_svc.legacy_readonly() is True

    state = Client().get(f"{BASE}/documents/state", **lead)
    assert state.status_code == 200
    assert state.json() == {"readonly": True, "total": 1, "moved": 1}
    upload = Client().post(f"{BASE}/documents/", data={
        "employee": str(person.id), "title": "Ещё один", "doc_type": "other",
        "file": SimpleUploadedFile("a.pdf", PDF, content_type="application/pdf")}, **lead)
    assert upload.status_code == 409, upload.content
    edit = Client().patch(f"{BASE}/documents/{legacy.id}/", data=json.dumps({"title": "x"}),
                          content_type="application/json", **lead)
    assert edit.status_code == 409
    assert Client().delete(f"{BASE}/documents/{legacy.id}/", **lead).status_code == 409
    # Чтение и скачивание остаются.
    assert Client().get(f"{BASE}/documents/{legacy.id}/", **lead).status_code == 200
