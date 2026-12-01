"""Черновик нового сотрудника — ``employees/draft`` и флаг ``discard_draft``
(волна 3, п.16, спека §2.2).

Черновик живёт только на сервере (``EmployeeDraft``, ``hr/0050``): ИИН и
оклад не попадают в браузерное хранилище. Один черновик на автора в компании,
секции Т-2 — только при ``view`` и ``edit`` их узла, предел тела — 256 КиБ
сырых байт, проверка компании — до разбора тела и до любого SQL к ``hr_*``.

Роли — явными строками ``RolePermission``: под-узел ``hr`` без своей строки
наследует глубину предка (``resolve._nearest``), поэтому «без строки» не
значит «без права», и своя роль проверяется тест-предусловием.
"""
from __future__ import annotations

import importlib
import json

import pytest
from django.core.management import call_command
from django.db import connection
from django.db.migrations.operations import CreateModel
from django.test import Client
from django.test.utils import CaptureQueriesContext

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.hr import rbac
from apps.hr.models import Employee, EmployeeDraft
from apps.hr.permissions import EMPLOYEES_CREATE
from apps.hr.services import employee_card_t2_service as card_t2_svc
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import decode_token, issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
DRAFT = f"{BASE}/employees/draft"
TOO_BIG = {"detail": "Черновик слишком большой"}
NO_COMPANY = {"detail": "Доступно только на адресе компании", "code": "company_required"}
FORBIDDEN = {"detail": "Черновик сотрудника доступен тому, кто создаёт сотрудников"}

FORM_FIELDS = ("user", "last_name", "first_name", "middle_name", "email", "phone",
               "department", "position", "date_hired", "status", "notes", "avatar_url",
               "personnel_number")


# ── помощники ───────────────────────────────────────────────────────────────

def _headers(user, slug: str) -> dict:
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _with_role(slug: str, email: str, role: Role):
    user = make_user(email)
    RoleAssignment.objects.create(company_slug=slug, user_id=user.id, role=role,
                                  scope_kind=ScopeKind.COMPANY, scope_id=None)
    return user


def _system(slug: str, email: str, code: str):
    return _with_role(slug, email, Role.objects.get(code=code))


def _no_salary_role() -> Role:
    """«Кадровик без оклада»: создание и паспорт есть, оклад — явный запрет."""
    role = Role.objects.create(code="t-draft-no-salary", title="Кадровик без оклада (тест)")
    RolePermission.objects.create(role=role, node="hr.employees",
                                  can_view=True, can_create=True, can_edit=True)
    RolePermission.objects.create(role=role, node="hr.employees.salary")
    RolePermission.objects.create(role=role, node="hr.employees.passport",
                                  can_view=True, can_edit=True)
    return role


def _put(headers: dict, body, *, ensure_ascii: bool = False):
    raw = json.dumps(body, ensure_ascii=ensure_ascii)
    if not ensure_ascii:
        raw = raw.encode("utf-8")
    return Client().put(DRAFT, data=raw, content_type="application/json", **headers)


def _access(user, slug: str) -> rbac.NodeAccess:
    payload = decode_token(issue_token_pair(user, company_slug=slug)["access"])
    return rbac.NodeAccess(payload, slug)


@pytest.fixture
def senior(company_row):
    user = _system(company_row, "draft-senior@htq.test", "hr-senior")
    return user, _headers(user, company_row)


@pytest.fixture
def no_salary(company_row):
    user = _with_role(company_row, "draft-nosalary@htq.test", _no_salary_role())
    return user, _headers(user, company_row)


# ── права ───────────────────────────────────────────────────────────────────

def test_role_without_salary_precondition(company_row, no_salary):
    access = _access(no_salary[0], company_row)
    assert access.has("hr.card.financial.view") is False
    assert access.has("hr.card.personal.edit") is True
    assert access.has(EMPLOYEES_CREATE) is True


# ── чтение, запись, удаление ────────────────────────────────────────────────

def test_get_without_draft_returns_null(senior):
    resp = Client().get(DRAFT, **senior[1])
    assert resp.status_code == 200, resp.content
    assert resp.json() == {"draft": None}


def test_put_then_get_roundtrip(senior):
    body = {"step": 3, "data": {"form": {"last_name": "Иванов", "email": "i@x.kz"}}}
    put = _put(senior[1], body)
    assert put.status_code == 200, put.content
    saved = put.json()["draft"]
    assert saved["step"] == 3
    assert saved["data"] == body["data"]
    assert saved["updated_at"]

    got = Client().get(DRAFT, **senior[1]).json()["draft"]
    assert got["step"] == 3
    assert got["data"] == body["data"]
    assert got["updated_at"]
    row = EmployeeDraft.objects.get(user_id=senior[0].id)
    assert row.data == body["data"]


def test_put_replaces_data_single_row(senior):
    assert _put(senior[1], {"step": 2, "data": {"form": {"last_name": "Иванов",
                                                         "phone": "+7"}}}).status_code == 200
    second = _put(senior[1], {"step": 4, "data": {"form": {"last_name": "Петров"}}})
    assert second.status_code == 200, second.content
    got = Client().get(DRAFT, **senior[1]).json()["draft"]
    assert got["step"] == 4
    assert got["data"] == {"form": {"last_name": "Петров"}}
    assert "phone" not in got["data"]["form"]
    assert EmployeeDraft.objects.count() == 1


def test_drafts_are_per_author(company_row, senior):
    other = _system(company_row, "draft-senior-2@htq.test", "hr-senior")
    other_headers = _headers(other, company_row)
    assert _put(senior[1], {"step": 2, "data": {"form": {"last_name": "Первый"}}}).status_code == 200
    assert _put(other_headers, {"step": 5,
                                "data": {"form": {"last_name": "Второй"}}}).status_code == 200
    mine = Client().get(DRAFT, **senior[1]).json()["draft"]
    theirs = Client().get(DRAFT, **other_headers).json()["draft"]
    assert mine["data"]["form"]["last_name"] == "Первый" and mine["step"] == 2
    assert theirs["data"]["form"]["last_name"] == "Второй" and theirs["step"] == 5
    assert EmployeeDraft.objects.count() == 2


def test_delete_is_idempotent(senior):
    assert _put(senior[1], {"step": 1, "data": {"form": {"last_name": "Иванов"}}}).status_code == 200
    first = Client().delete(DRAFT, **senior[1])
    assert first.status_code == 204
    assert Client().get(DRAFT, **senior[1]).json() == {"draft": None}
    second = Client().delete(DRAFT, **senior[1])
    assert second.status_code == 204
    assert not EmployeeDraft.objects.exists()


def test_without_create_right_403_all_methods(company_row):
    user = _system(company_row, "draft-middle@htq.test", "hr-middle")
    headers = _headers(user, company_row)
    assert _access(user, company_row).has(EMPLOYEES_CREATE) is False
    for resp in (
        Client().get(DRAFT, **headers),
        _put(headers, {"step": 1, "data": {"form": {"last_name": "Иванов"}}}),
        Client().delete(DRAFT, **headers),
    ):
        assert resp.status_code == 403, resp.content
        assert resp.json() == FORBIDDEN
    assert not EmployeeDraft.objects.exists()


# ── секции Т-2 по правам ────────────────────────────────────────────────────

def test_put_drops_section_without_right(no_salary):
    body = {"step": 6, "data": {"form": {"last_name": "Иванов"},
                                "card_t2": {"financial": {"salary": "450000"},
                                            "personal": {"inn": "900101300123"}}}}
    resp = _put(no_salary[1], body)
    assert resp.status_code == 200, resp.content
    card = resp.json()["draft"]["data"]["card_t2"]
    assert "financial" not in card
    assert card["personal"]["inn"] == "900101300123"
    stored = EmployeeDraft.objects.get(user_id=no_salary[0].id).data["card_t2"]
    assert "financial" not in stored
    assert stored["personal"]["inn"] == "900101300123"


def test_get_hides_section_without_right(senior, no_salary):
    data = {"form": {"last_name": "Иванов"},
            "card_t2": {"financial": {"salary": "450000"},
                        "personal": {"inn": "900101300123"}}}
    EmployeeDraft.objects.create(user_id=no_salary[0].id, step=6, data=data)
    EmployeeDraft.objects.create(user_id=senior[0].id, step=6, data=data)

    hidden = Client().get(DRAFT, **no_salary[1]).json()["draft"]["data"]["card_t2"]
    assert "financial" not in hidden
    assert hidden["personal"] == {"inn": "900101300123"}

    full = Client().get(DRAFT, **senior[1]).json()["draft"]["data"]["card_t2"]
    assert full == data["card_t2"]


# ── проверка тела ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("body", [
    {"step": 0, "data": {"form": {}}},
    {"step": 8, "data": {"form": {}}},
    {"step": 2, "data": {"form": {"password": "secret"}}},
    {"step": 2, "data": {"form": {}, "card_t2": {"contacts": {"phone": "1"}}}},
    {"step": 2, "data": {"form": {}, "card_t2": {"financial": {"iban": "KZ1"}}}},
    {"step": 2, "data": {"form": {"last_name": "я" * 501}}},
    {"step": 2, "data": {"form": {}, "card_t2": {"personal": {"inn": "1" * 2001}}}},
], ids=["step-0", "step-8", "form-unknown", "section-unknown", "section-field-unknown",
        "form-501", "section-2001"])
def test_validation_422(senior, body):
    resp = _put(senior[1], body)
    assert resp.status_code == 422, resp.content
    assert resp.json()["detail"]
    assert not EmployeeDraft.objects.exists()


def test_draft_sections_mirror_card_t2():
    from apps.hr import schemas

    assert set(schemas.EmployeeDraftFinancial.model_fields) == set(
        card_t2_svc._SECTIONS["financial"][0])
    assert set(schemas.EmployeeDraftPersonal.model_fields) == set(
        card_t2_svc._SECTIONS["personal"][0])
    assert set(schemas.EmployeeDraftCardT2.model_fields) == set(card_t2_svc._SECTIONS)
    assert set(schemas.EmployeeDraftForm.model_fields) == set(FORM_FIELDS)


def _full_body(char: str) -> dict:
    form = {key: char * (10000 if key == "notes" else 500) for key in FORM_FIELDS}
    card = {section: {field: char * 2000 for field in fields}
            for section, (fields, _v, _e) in card_t2_svc._SECTIONS.items()}
    return {"step": 7, "data": {"form": form, "card_t2": card}}


def test_body_over_256k_rejected_before_parse(senior):
    resp = _put(senior[1], {"step": 2, "data": {"form": {"notes": "a" * 300000}}})
    assert resp.status_code == 422
    assert resp.json() == TOO_BIG
    assert not EmployeeDraft.objects.exists()


def test_body_at_schema_limit_utf8_passes(senior):
    body = _full_body("\U0001d11e")  # «𝄞»: 4 байта в UTF-8, один символ для Pydantic
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
    assert 200000 < len(raw) < 262144
    resp = Client().put(DRAFT, data=raw, content_type="application/json", **senior[1])
    assert resp.status_code == 200, resp.content[:300]
    assert EmployeeDraft.objects.get(user_id=senior[0].id).step == 7


def test_escaped_body_over_limit_422(senior):
    body = _full_body("€")
    raw = json.dumps(body)  # ensure_ascii=True: «€» → «€», 6 байт
    assert len(raw) > 262144
    resp = Client().put(DRAFT, data=raw, content_type="application/json", **senior[1])
    assert resp.status_code == 422
    assert resp.json() == TOO_BIG
    assert not EmployeeDraft.objects.exists()


# ── сначала компания (G-18) ─────────────────────────────────────────────────

def _superuser_no_company() -> dict:
    user = make_user("draft-root@htq.test", is_superuser=True, is_staff=True)
    return {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(user)['access']}"}


def test_no_company_403_without_hr_sql():
    headers = _superuser_no_company()
    Client().get(DRAFT, **headers)  # прогрев кэша ServiceStatus (G-11)
    calls = [
        lambda: Client().get(DRAFT, **headers),
        lambda: _put(headers, {"step": 1, "data": {"form": {"last_name": "Иванов"}}}),
        lambda: Client().delete(DRAFT, **headers),
    ]
    for call in calls:
        with CaptureQueriesContext(connection) as ctx:
            resp = call()
        assert resp.status_code == 403, resp.content
        assert resp.json() == NO_COMPANY
        assert [q["sql"] for q in ctx.captured_queries if '"hr_' in q["sql"]] == []
    assert not EmployeeDraft.objects.exists()


def test_no_company_invalid_json_still_403():
    headers = _superuser_no_company()
    resp = Client().put(DRAFT, data=b"{not json", content_type="application/json", **headers)
    assert resp.status_code == 403
    assert resp.json() == NO_COMPANY


def test_without_jwt_401(company_row):
    headers = {"HTTP_X_HTQ_COMPANY": company_row}
    assert Client().get(DRAFT, **headers).status_code == 401
    assert Client().put(DRAFT, data=b"{}", content_type="application/json",
                        **headers).status_code == 401
    assert Client().delete(DRAFT, **headers).status_code == 401


# ── миграция ────────────────────────────────────────────────────────────────

def test_migration_0050_only_create_model():
    call_command("makemigrations", "hr", "--check", "--dry-run", verbosity=0)
    module = importlib.import_module("apps.hr.migrations.0050_employee_draft")
    operations = module.Migration.operations
    assert operations
    assert all(isinstance(op, CreateModel) for op in operations)


# ── discard_draft в POST employees/ ─────────────────────────────────────────

def _create_body(department, position, email: str, **over) -> dict:
    body = {"first_name": "Асель", "last_name": "Жанова", "email": email,
            "department_id": department.pk, "position_id": position.pk,
            "hire_date": "2026-12-01"}
    body.update(over)
    return body


def _post_employee(headers: dict, body: dict):
    return Client().post(f"{BASE}/employees/", data=json.dumps(body, ensure_ascii=False),
                         content_type="application/json", **headers)


def test_discard_draft_deletes_own_only(company_row, senior, department, position):
    other = _system(company_row, "draft-other-author@htq.test", "hr-senior")
    EmployeeDraft.objects.create(user_id=senior[0].id, step=7, data={"form": {}})
    EmployeeDraft.objects.create(user_id=other.id, step=3, data={"form": {}})
    resp = _post_employee(senior[1], _create_body(department, position, "draft-new-1@htq.test",
                                                  discard_draft=True))
    assert resp.status_code == 201, resp.content
    assert not EmployeeDraft.objects.filter(user_id=senior[0].id).exists()
    assert EmployeeDraft.objects.filter(user_id=other.id).exists()


def test_discard_draft_kept_on_conflict(senior, department, position):
    Employee.objects.create(first_name="Занят", last_name="Адресом", email="draft-taken@htq.test",
                            department=department, position=position, hire_date="2024-01-01")
    EmployeeDraft.objects.create(user_id=senior[0].id, step=7, data={"form": {}})
    resp = _post_employee(senior[1], _create_body(department, position, "draft-taken@htq.test",
                                                  discard_draft=True))
    assert resp.status_code == 409, resp.content
    assert EmployeeDraft.objects.filter(user_id=senior[0].id).exists()


def test_without_flag_draft_kept(senior, department, position):
    EmployeeDraft.objects.create(user_id=senior[0].id, step=7, data={"form": {}})
    resp = _post_employee(senior[1], _create_body(department, position, "draft-new-2@htq.test"))
    assert resp.status_code == 201, resp.content
    assert EmployeeDraft.objects.filter(user_id=senior[0].id).exists()


def test_discard_draft_invalid_value_422(senior, department, position):
    EmployeeDraft.objects.create(user_id=senior[0].id, step=7, data={"form": {}})
    resp = _post_employee(senior[1], _create_body(department, position, "draft-new-3@htq.test",
                                                  discard_draft="maybe"))
    assert resp.status_code == 422, resp.content
    assert not Employee.objects.filter(email="draft-new-3@htq.test").exists()
    assert EmployeeDraft.objects.filter(user_id=senior[0].id).exists()
