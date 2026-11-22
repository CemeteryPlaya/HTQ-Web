"""Подбор документов личного дела по данным сотрудника (``personnel_file/profile.py``).

Правило одно: есть данные — решают данные (категория ``locked``), данных нет —
решает ручная отметка. Даты рождения — абсолютные и с запасом: подбор
«младше 18» смотрит на возраст НА ДАТУ ПРИЁМА (фикстура — 03.03.2025), а
«мужчина от 18» — на сегодня, и со временем эти случаи не переворачиваются.
"""

from __future__ import annotations

import datetime as dt
import json
import typing

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from pydantic import ValidationError

from apps.access.models import Role, RoleAssignment, ScopeKind
from apps.hr import schemas
from apps.hr.models import Department, Employee, EmployeeCard, MilitaryRecord, Position
from apps.hr.personnel_file import catalog
from apps.hr.personnel_file import profile as profile_mod
from apps.hr.personnel_file import service as pf_svc
from apps.hr.services import position_service
from apps.hr.tests.conftest import make_user
from htqweb.authn.jwt import issue_token_pair

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"
HIRED = dt.date(2025, 3, 3)


@pytest.fixture
def person(db):
    dep = Department.objects.create(name="Склад (подбор)", path="pf-profile-store")
    pos = Position.objects.create(title="Кладовщик (подбор)", department=dep, weight=4201)
    return Employee.objects.create(
        first_name="Айдар", last_name="Сейтов", email="seitov-profile@htq.test",
        department=dep, position=pos, hire_date=HIRED)


def _card(employee: Employee, **fields) -> EmployeeCard:
    card, _ = EmployeeCard.objects.update_or_create(employee=employee, defaults=fields)
    return card


def _build(employee: Employee, *, visible: bool = True) -> dict:
    # Свежая строка: обратные связи (card, military_record) Django кэширует.
    fresh = Employee.objects.get(pk=employee.pk)
    return pf_svc.build(fresh, can_edit=True, sensitive_visible=visible)


def _items(body: dict) -> dict[str, dict]:
    return {item["code"]: item for block in body["blocks"] for item in block["items"]}


def _cats(body: dict) -> dict[str, dict]:
    return {c["code"]: c for c in body["categories"]}


def _headers(slug: str, role_code: str, email: str) -> dict:
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=Role.objects.get(code=role_code),
        scope_kind=ScopeKind.COMPANY, scope_id=None)
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


# ── возраст ─────────────────────────────────────────────────────────────────

def test_hired_at_15_is_underage_and_needs_the_parent_consent(person):
    _card(person, birth_date=dt.date(2010, 1, 1))  # 15 лет на 03.03.2025
    body = _build(person)
    underage = _cats(body)["underage"]
    assert (underage["selected"], underage["locked"], underage["source"]) == (True, True, "card")
    consent = _items(body)["pf_minor_consent"]
    assert consent["status"] == pf_svc.MISSING
    assert consent["reason"] == "Работник младше 18 лет — по дате рождения"


def test_hired_at_16_is_underage_without_the_consent(person):
    _card(person, birth_date=dt.date(2008, 9, 1))  # 16 лет на 03.03.2025
    body = _build(person)
    assert _cats(body)["underage"]["selected"] is True
    assert _items(body)["pf_minor_consent"]["status"] == pf_svc.NOT_REQUIRED


def test_data_beats_a_stale_manual_mark(person):
    """Отметка «младше 18», поставленная до того, как в карточку внесли дату
    рождения, не держит в деле лишний документ."""
    pf_svc.update(person, {"categories": ["underage"]})
    _card(person, birth_date=dt.date(1995, 5, 5))
    body = _build(person)
    underage = _cats(body)["underage"]
    assert (underage["selected"], underage["locked"]) == (False, True)
    assert _items(body)["pf_minor_consent"]["status"] == pf_svc.NOT_REQUIRED


def test_without_a_birth_date_the_manual_mark_decides(person):
    pf_svc.update(person, {"categories": ["underage"]})
    body = _build(person)
    underage = _cats(body)["underage"]
    assert (underage["selected"], underage["locked"], underage["source"]) == (True, False, "manual")
    assert _items(body)["pf_minor_consent"]["status"] == pf_svc.MISSING


def test_birth_date_after_the_hire_date_is_ignored(person):
    """Опечатка в годе — не младенец на работе: возраст считается неизвестным."""
    _card(person, birth_date=dt.date(2025, 6, 1))
    assert _cats(_build(person))["underage"]["locked"] is False


# ── гражданство ─────────────────────────────────────────────────────────────

def test_foreign_citizenship_asks_for_the_foreigner_documents(person):
    _card(person, citizenship_kind="foreign", citizenship="Россия")
    body = _build(person)
    assert _cats(body)["foreign"]["selected"] is True
    assert _items(body)["pf_foreign_docs"]["status"] == pf_svc.MISSING


@pytest.mark.parametrize("text", ["Республика Казахстан", "казахстан ", "Қазақстан",
                                  "Kazakhstan", "РК", "kz"])
def test_kazakh_text_is_recognized_without_the_kind(person, text):
    _card(person, citizenship=text)
    foreign = _cats(_build(person))["foreign"]
    assert (foreign["selected"], foreign["locked"]) == (False, True)


def test_other_text_is_not_guessed_as_foreign(person):
    """«Россия» без выбранного вида — «не определено», а не иностранец:
    решает ручная отметка."""
    _card(person, citizenship="Россия")
    foreign = _cats(_build(person))["foreign"]
    assert (foreign["selected"], foreign["locked"]) == (False, False)

    pf_svc.update(person, {"categories": ["foreign"]})
    assert _cats(_build(person))["foreign"]["selected"] is True


# ── воинский учёт ───────────────────────────────────────────────────────────

def test_adult_man_without_a_record_has_to_be_registered(person):
    _card(person, gender="male", birth_date=dt.date(2000, 1, 1))
    body = _build(person)
    military = _cats(body)["military"]
    assert (military["selected"], military["source"], military["reason"]) == (
        True, "card", "по полу и возрасту")
    item = _items(body)["pf_military_registered"]
    assert item["status"] == pf_svc.MISSING and item["auto"] == catalog.AUTO_MILITARY
    assert item["has_file"] is False


def test_filled_military_record_closes_the_item(person):
    _card(person, gender="male", birth_date=dt.date(2000, 1, 1))
    MilitaryRecord.objects.create(employee=person, status="liable", document="АБ 1234567")
    body = _build(person)
    assert _cats(body)["military"]["source"] == "military"
    assert _items(body)["pf_military_registered"]["status"] == pf_svc.DONE


def test_not_liable_record_drops_the_item(person):
    _card(person, gender="male", birth_date=dt.date(2000, 1, 1))
    MilitaryRecord.objects.create(employee=person, status="not_liable")
    body = _build(person)
    assert _cats(body)["military"]["selected"] is False
    assert _items(body)["pf_military_registered"]["status"] == pf_svc.NOT_REQUIRED


def test_woman_is_registered_only_by_her_record(person):
    _card(person, gender="female", birth_date=dt.date(1990, 1, 1))
    body = _build(person)
    assert _cats(body)["military"]["locked"] is False
    assert _items(body)["pf_military_registered"]["status"] == pf_svc.NOT_REQUIRED

    MilitaryRecord.objects.create(employee=person, status="liable")
    assert _items(_build(person))["pf_military_registered"]["status"] == pf_svc.MISSING


def test_military_item_is_not_a_manual_mark():
    assert "pf_military_registered" not in catalog.mark_codes()


# ── должность ───────────────────────────────────────────────────────────────

def test_position_categories_reach_everyone_on_it(person):
    Position.objects.filter(pk=person.position_id).update(personnel_file_categories=["mol"])
    body = _build(person)
    mol = _cats(body)["mol"]
    assert (mol["selected"], mol["locked"], mol["source"]) == (True, True, "position")
    item = _items(body)["pf_material_liability"]
    assert item["status"] == pf_svc.MISSING
    assert item["reason"] == ("Материально ответственное лицо — "
                              "по должности «Кладовщик (подбор)»")


def test_position_without_the_category_keeps_the_manual_mark(person):
    pf_svc.update(person, {"categories": ["mol"]})
    mol = _cats(_build(person))["mol"]
    assert (mol["selected"], mol["source"], mol["locked"]) == (True, "manual", False)


def test_position_category_literal_matches_the_catalog():
    assert typing.get_args(schemas.PositionCategoryLiteral) == catalog.POSITION_CATEGORIES
    assert set(catalog.POSITION_CATEGORIES) <= catalog.CATEGORY_CODES
    assert catalog.PERSONAL_CATEGORIES <= catalog.CATEGORY_CODES


def test_position_categories_are_validated_and_ordered(person):
    with pytest.raises(ValidationError):
        schemas.PositionUpdate(personnel_file_categories=["astronaut"])
    data = schemas.PositionUpdate(personnel_file_categories=["medical", "mol", "mol"])
    assert data.personnel_file_categories == ["mol", "medical"]

    pos = position_service.update_position(person.position_id, data)
    assert pos.personnel_file_categories == ["mol", "medical"]
    assert position_service.serialize(pos)["personnel_file_categories"] == ["mol", "medical"]
    # None — не трогать, [] — снять всё.
    pos = position_service.update_position(person.position_id, schemas.PositionUpdate(title=pos.title))
    assert pos.personnel_file_categories == ["mol", "medical"]
    pos = position_service.update_position(
        person.position_id, schemas.PositionUpdate(personnel_file_categories=[]))
    assert pos.personnel_file_categories == []


# ── права и ответ ───────────────────────────────────────────────────────────

def test_profile_values_are_hidden_without_passport_rights(person):
    _card(person, gender="male", birth_date=dt.date(2010, 1, 1), citizenship_kind="kz")
    hidden = _build(person, visible=False)
    assert hidden["profile"]["visible"] is False
    assert hidden["profile"]["birth_date"] is None and hidden["profile"]["gender"] is None
    assert hidden["profile"]["age"] is None
    # Подбор тот же: причина без значений.
    assert _cats(hidden)["underage"]["selected"] is True
    assert _cats(hidden)["underage"]["reason"] == "по дате рождения"

    shown = _build(person)["profile"]
    assert shown["birth_date"] == "2010-01-01" and shown["age_at_hire"] == 15
    assert shown["citizenship_kind"] == "kz" and shown["citizenship_recognized"] is False


def test_middle_sees_the_result_but_not_the_values(company_row, person):
    _card(person, birth_date=dt.date(2010, 1, 1))
    middle = _headers(company_row, "hr-middle", "pf-profile-middle@htq.test")
    got = Client().get(f"{BASE}/employees/{person.id}/personnel-file", **middle)
    assert got.status_code == 200, got.content
    body = got.json()
    assert body["profile"]["visible"] is False and body["profile"]["birth_date"] is None
    assert _cats(body)["underage"]["selected"] is True


def test_card_takes_the_citizenship_kind(company_row, person):
    lead = _headers(company_row, "hr-lead", "pf-profile-lead@htq.test")
    url = f"{BASE}/employees/{person.id}/card/t2"

    def patch(personal: dict):
        return Client().patch(url, data=json.dumps({"personal": personal}),
                              content_type="application/json", **lead)

    assert patch({"citizenship_kind": "kandas"}).status_code == 200
    assert Client().get(url, **lead).json()["personal"]["citizenship_kind"] == "kandas"
    assert patch({"citizenship_kind": "martian"}).status_code == 422
    assert patch({"birth_date": "2999-01-01"}).status_code == 422


# ── реестр ──────────────────────────────────────────────────────────────────

def test_registry_counts_like_the_file(person):
    Position.objects.filter(pk=person.position_id).update(personnel_file_categories=["mol"])
    _card(person, gender="male", birth_date=dt.date(2000, 1, 1), citizenship_kind="foreign")
    employees = pf_svc.registry_queryset(Employee.objects.filter(pk=person.pk))
    [row] = pf_svc.registry(employees, sensitive_visible=True)
    assert row["missing"] == _build(person)["summary"]["missing"]
    assert set(row["categories"]) == {"mol", "foreign", "military"}


def test_registry_reads_profiles_without_a_query_per_employee(person):
    def queries(count: int) -> int:
        for n in range(count):
            other = Employee.objects.create(
                first_name=f"Сотрудник{n}", last_name="Реестров",
                email=f"registry-{count}-{n}@htq.test", department=person.department,
                position=person.position, hire_date=HIRED)
            _card(other, gender="male", birth_date=dt.date(1990, 1, 1))
        employees = pf_svc.registry_queryset(Employee.objects.all())
        with CaptureQueriesContext(connection) as ctx:
            pf_svc.registry(employees, sensitive_visible=True)
        return len(ctx.captured_queries)

    queries(0)  # прогрев: первый вызов заполняет кэши (справочник типов файлов и т. п.)
    assert queries(1) == queries(3)


def test_profile_helpers():
    assert profile_mod.age_on(dt.date(2000, 2, 29), dt.date(2018, 2, 28)) == 17
    assert profile_mod.age_on(dt.date(2000, 2, 29), dt.date(2018, 3, 1)) == 18
    assert profile_mod.recognize_citizenship("Россия") is None
    assert profile_mod.recognize_citizenship(None) is None
