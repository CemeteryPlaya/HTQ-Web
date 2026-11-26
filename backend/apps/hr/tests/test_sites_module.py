"""Модуль «Объекты» (25.11): объекты, где работают люди вне ЦО.

Узел ``hr.sites`` (``access/0035``): junior смотрит, middle и senior заводят и
правят, lead — всё, прочим системным ролям — явный запрет. Справочник один —
``tasks.Site`` (через ``tasks.interface``); численность и люди объекта — в
области кадровика. Реестр «Сотрудники» делится на «ЦО» и «Объекты».
"""
from __future__ import annotations

import datetime as dt

import pytest
from django.utils import timezone

from apps.access.models import RolePermission
from apps.hr.models import BusinessTrip, Department, Employee, Position
from apps.hr.tests.test_hr_documents import _headers, _send
from apps.tasks import interface as tasks

pytestmark = pytest.mark.django_db

BASE = "/api/hr/v1"


@pytest.fixture
def org(db):
    office = Department.objects.create(name="ЦО (объекты)", path="sites-office")
    field = Department.objects.create(name="Монтаж (объекты)", path="sites-field")
    pos = Position.objects.create(title="Электромонтажник (объекты)", department=field, weight=4801)
    akk = tasks.create_site(name="Аккудук", region="Кыргызстан", code="AKK-T")["id"]
    egres = tasks.create_site(name="Экибастуз (тест)", region="Павлодарская обл.")["id"]

    def person(last: str, dept, site_id=None) -> Employee:
        return Employee.objects.create(first_name="Тест", last_name=last, email=f"{last}@sites.test",
                                       department=dept, position=pos, site_id=site_id,
                                       hire_date=dt.date(2025, 1, 1))

    return {
        "office": office, "field": field, "akk": akk, "egres": egres,
        "people": [person("Абаев", office), person("Бекова", office),
                   person("Валиев", field, akk), person("Гусев", field, akk),
                   person("Даулет", office, egres)],
    }


def test_node_has_explicit_rows_in_every_system_role():
    rows = {r.role.code: r for r in RolePermission.objects.filter(node="hr.sites")
            .select_related("role")}
    assert rows["hr-junior"].can_view and not rows["hr-junior"].can_create
    assert rows["hr-middle"].can_create and rows["hr-middle"].can_edit
    assert not rows["hr-middle"].can_delete and rows["hr-lead"].can_delete
    assert not rows["employee-basic"].can_view
    assert "platform-admin" not in rows


def test_overview_counts_office_and_sites(company_row, org):
    junior = _headers(company_row, "hr-junior", "sites-junior@htq.test")
    body = _send("get", f"{BASE}/sites", junior).json()
    assert body["available"] is True
    assert body["totals"] == {"office": 2, "sites": 3, "total": 5, "on_trips": 0}
    counts = {item["name"]: item["headcount"] for item in body["items"]}
    assert counts["Аккудук"] == 2 and counts["Экибастуз (тест)"] == 1
    assert body["can_create"] is False and body["can_edit"] is False
    assert _send("post", f"{BASE}/sites", junior, {"name": "Новый"}).status_code == 403

    basic = _headers(company_row, "employee-basic", "sites-basic@htq.test")
    assert _send("get", f"{BASE}/sites", basic).status_code == 403


def test_card_lists_people_in_callers_area(company_row, org):
    lead = _headers(company_row, "hr-lead", "sites-lead@htq.test")
    card = _send("get", f"{BASE}/sites/{org['akk']}", lead).json()
    assert card["name"] == "Аккудук" and card["code"] == "AKK-T"
    assert [e["last_name"] for e in card["employees"]] == ["Валиев", "Гусев"]

    # Кадровик отдела видит людей только своего отдела — и численность тоже.
    scoped = _headers(company_row, "hr-middle", "sites-scoped@htq.test", department=org["office"])
    own = _send("get", f"{BASE}/sites/{org['akk']}", scoped).json()
    assert own["employees"] == [] and own["headcount"] == 0
    totals = _send("get", f"{BASE}/sites", scoped).json()["totals"]
    assert totals == {"office": 2, "sites": 1, "total": 3, "on_trips": 0}
    assert _send("get", f"{BASE}/sites/999999", lead).status_code == 404


def test_create_and_edit_with_unique_name_and_code(company_row, org):
    middle = _headers(company_row, "hr-middle", "sites-middle@htq.test")
    made = _send("post", f"{BASE}/sites", middle, {
        "name": "  ПС 500 кВ «Шымкент» ", "code": "SHM-500", "region": "Туркестанская обл.",
        "status": "suspended"})
    assert made.status_code == 201, made.content
    site = made.json()
    assert site["name"] == "ПС 500 кВ «Шымкент»" and site["status"] == "suspended"
    assert site["headcount"] == 0

    assert _send("post", f"{BASE}/sites", middle, {"name": "аккудук"}).status_code == 409
    assert _send("post", f"{BASE}/sites", middle,
                 {"name": "Другой", "code": "akk-t"}).status_code == 409
    assert _send("post", f"{BASE}/sites", middle, {"name": "  "}).status_code == 422

    url = f"{BASE}/sites/{site['id']}"
    closed = _send("patch", url, middle, {"status": "closed", "address": "Сайрамский р-н"})
    assert closed.status_code == 200, closed.content
    assert closed.json()["status"] == "closed" and closed.json()["address"] == "Сайрамский р-н"
    assert _send("patch", url, middle, {"name": "Аккудук"}).status_code == 409
    assert _send("patch", url, middle, {"status": None}).status_code == 422
    # Код не трогали — остаётся прежним.
    assert _send("get", url, middle).json()["code"] == "SHM-500"


def test_office_employee_goes_on_a_trip_to_a_site(company_row, org):
    """Связь ЦО и объектов: командировка на объект — место назначения из
    объекта, в карточке объекта — командированные по состоянию."""
    lead = _headers(company_row, "hr-lead", "sites-trips@htq.test")
    office_person = org["people"][0]
    today = timezone.localdate()

    def trip(days_from: int, days_to: int, state: str, **extra) -> dict:
        body = {"employee_id": office_person.pk, "site_id": org["akk"],
                "date_from": (today + dt.timedelta(days=days_from)).isoformat(),
                "date_to": (today + dt.timedelta(days=days_to)).isoformat(), **extra}
        made = _send("post", f"{BASE}/business-trips", lead, body)
        assert made.status_code == 201, made.content
        BusinessTrip.objects.filter(pk=made.json()["id"]).update(approval_state=state)
        return made.json()

    now = trip(-1, 3, "approved", purpose="Технадзор")
    assert now["destination"] == "Аккудук (Кыргызстан)" and now["site_id"] == org["akk"]
    planned = trip(10, 12, "approved")
    pending = trip(20, 22, "pending")
    trip(30, 31, "draft")                     # черновик на объекте не виден
    trip(-20, -15, "approved")                # прошедшая — тоже
    own = trip(40, 41, "approved", destination="Ош, совещание у заказчика")
    assert own["destination"] == "Ош, совещание у заказчика"

    assert _send("post", f"{BASE}/business-trips", lead, {
        "employee_id": office_person.pk, "date_from": today.isoformat(),
        "date_to": today.isoformat()}).status_code == 422
    assert _send("post", f"{BASE}/business-trips", lead, {
        "employee_id": office_person.pk, "site_id": 999999, "date_from": today.isoformat(),
        "date_to": today.isoformat()}).status_code == 422

    card = _send("get", f"{BASE}/sites/{org['akk']}", lead).json()
    states = [(t["id"], t["state"]) for t in card["trips"]]
    assert states == [(now["id"], "now"), (planned["id"], "planned"),
                      (pending["id"], "pending"), (own["id"], "planned")]
    assert card["trips"][0]["home_site_id"] is None and card["trips"][0]["purpose"] == "Технадзор"
    assert card["can_send_trip"] is True

    overview = _send("get", f"{BASE}/sites", lead).json()
    assert {i["name"]: i["on_trip"] for i in overview["items"]}["Аккудук"] == 1
    assert overview["totals"]["on_trips"] == 1
    # Сотрудник ЦО остаётся в ЦО — командировка места работы не меняет.
    assert overview["totals"]["office"] == 2


def test_project_to_project_trip_shows_on_both_sites(company_row, org):
    """Основной случай (решение руководства 25.11): человек с одного объекта
    едет на другой — у объекта назначения он «приехал», у своего — «уехал»."""
    lead = _headers(company_row, "hr-lead", "sites-p2p@htq.test")
    mover = org["people"][4]                      # работает на «Экибастузе»
    today = timezone.localdate()
    made = _send("post", f"{BASE}/business-trips", lead, {
        "employee_id": mover.pk, "site_id": org["akk"], "purpose": "Усиление бригады",
        "date_from": today.isoformat(), "date_to": (today + dt.timedelta(days=5)).isoformat()})
    assert made.status_code == 201, made.content
    BusinessTrip.objects.filter(pk=made.json()["id"]).update(approval_state="approved")

    incoming = _send("get", f"{BASE}/sites/{org['akk']}", lead).json()["trips"]
    assert [(t["full_name"], t["home_site_name"], t["state"]) for t in incoming] == [
        ("Даулет Тест", "Экибастуз (тест)", "now")]

    home = _send("get", f"{BASE}/sites/{org['egres']}", lead).json()
    assert [(t["full_name"], t["to_site_id"], t["destination"]) for t in home["outgoing"]] == [
        ("Даулет Тест", org["akk"], "Аккудук (Кыргызстан)")]
    # Место работы не меняется: в штате «Экибастуза» он остаётся, с отметкой отсутствия.
    staff = {e["last_name"]: e for e in home["employees"]}
    assert "Аккудук (Кыргызстан)" in staff["Даулет"]["absence"]["label"]
    assert home["trips"] == []


def test_personnel_files_registry_names_the_site(company_row, org):
    lead = _headers(company_row, "hr-lead", "sites-pf@htq.test")
    rows = {r["full_name"]: r for r in _send("get", f"{BASE}/personnel-files", lead).json()}
    assert rows["Валиев Тест"]["site_id"] == org["akk"]
    assert rows["Валиев Тест"]["site_name"] == "Аккудук"
    assert rows["Абаев Тест"]["site_id"] is None and rows["Абаев Тест"]["site_name"] is None


def test_employee_registry_splits_office_and_sites(company_row, org):
    lead = _headers(company_row, "hr-lead", "sites-registry@htq.test")
    every = _send("get", f"{BASE}/employees?limit=50", lead).json()
    assert every["total"] == 5
    assert every["placement_counts"] == {"all": 5, "office": 2, "site": 3}

    office = _send("get", f"{BASE}/employees?placement=office", lead).json()
    assert sorted(e["last_name"] for e in office["items"]) == ["Абаев", "Бекова"]
    on_sites = _send("get", f"{BASE}/employees?placement=site", lead).json()
    assert on_sites["total"] == 3
    one = _send("get", f"{BASE}/employees?site_id={org['egres']}", lead).json()
    assert [e["last_name"] for e in one["items"]] == ["Даулет"]
    # Счётчики вкладок — тем же отбором, но без места работы.
    searched = _send("get", f"{BASE}/employees?placement=office&search=Валиев", lead).json()
    assert searched["total"] == 0
    assert searched["placement_counts"] == {"all": 1, "office": 0, "site": 1}
    assert _send("get", f"{BASE}/employees?placement=moon", lead).status_code == 422


# ── «Объекты» ↔ «Проекты» (26.11) ───────────────────────────────────────────


def _bpp_project(code: str = "П-501", name: str = "ЖК Аккудук", **over):
    from apps.project.models import Project

    return Project.objects.create(code=code, name=name, country_code="KZ", **over)


def test_site_projects_are_set_from_the_objects_module(company_row, org):
    """Объект связывается с «Проектом» через его доску задач; у «Проекта» без
    доски она заводится сама; снять связь — пустой набор, доска остаётся."""
    from apps.tasks.models import Project as Board, ProjectSite

    lead = _headers(company_row, "hr-lead", "sites-projects@htq.test")
    project = _bpp_project()

    options = _send("get", f"{BASE}/sites/project-options", lead).json()
    assert options["available"] is True
    assert [(item["code"], item["name"]) for item in options["items"]] == [("П-501", "ЖК Аккудук")]

    linked = _send("patch", f"{BASE}/sites/{org['akk']}", lead, {"project_refs": [str(project.id)]})
    assert linked.status_code == 200, linked.content
    assert [p["label"] for p in linked.json()["projects"]] == ["П-501 ЖК Аккудук"]
    board = Board.objects.get(project_ref=str(project.id))
    assert ProjectSite.objects.filter(project=board, site_id=org["akk"]).exists()

    overview = _send("get", f"{BASE}/sites", lead).json()
    row = next(item for item in overview["items"] if item["id"] == org["akk"])
    assert row["projects"][0]["code"] == "П-501"
    card = _send("get", f"{BASE}/sites/{org['akk']}", lead).json()
    assert card["projects"][0]["ref"] == str(project.id)

    # Правка без project_refs набор не трогает; пустой набор — снимает связь.
    assert _send("patch", f"{BASE}/sites/{org['akk']}", lead,
                 {"region": "Кыргызстан, Нарын"}).json()["projects"][0]["code"] == "П-501"
    cleared = _send("patch", f"{BASE}/sites/{org['akk']}", lead, {"project_refs": []}).json()
    assert cleared["projects"] == []
    assert Board.objects.filter(pk=board.pk).exists()


def test_legacy_board_link_is_kept(company_row, org):
    """Связь с доской без «Проекта» (до связи с «Проектами») ведут в «Задачах»
    — набор «Проектов» из «Объектов» её не трогает."""
    from apps.tasks.models import Project as Board, ProjectSite

    lead = _headers(company_row, "hr-lead", "sites-legacy@htq.test")
    legacy = Board.objects.create(name="Старая доска (объекты)")
    ProjectSite.objects.create(project=legacy, site_id=org["akk"])

    body = _send("patch", f"{BASE}/sites/{org['akk']}", lead, {"project_refs": []}).json()

    assert [p["label"] for p in body["projects"]] == ["Старая доска (объекты)"]


def test_new_site_with_an_archived_project_is_not_created(company_row, org):
    from apps.tasks.models import Site

    lead = _headers(company_row, "hr-lead", "sites-archived@htq.test")
    archived = _bpp_project(code="П-502", name="Закрытый склад", status="archived")
    refused = _send("post", f"{BASE}/sites", lead,
                    {"name": "Новая площадка", "project_refs": [str(archived.id)]})
    assert refused.status_code == 409 and "в архиве" in refused.json()["detail"]
    assert not Site.objects.filter(name="Новая площадка").exists()   # откат целиком

    project = _bpp_project()
    made = _send("post", f"{BASE}/sites", lead, {"name": "Новая площадка",
                                                 "project_refs": [str(project.id)]})
    assert made.status_code == 201, made.content
    assert [p["code"] for p in made.json()["projects"]] == ["П-501"]


def test_trips_between_sites_carry_project_codes(company_row, org):
    lead = _headers(company_row, "hr-lead", "sites-trip-codes@htq.test")
    home = _bpp_project(code="П-512", name="ГРЭС-2")
    away = _bpp_project(code="П-515", name="Аккудук")
    tasks.set_site_projects(org["egres"], [str(home.id)])
    tasks.set_site_projects(org["akk"], [str(away.id)])
    today = timezone.localdate()
    BusinessTrip.objects.create(employee=org["people"][4], destination="Аккудук", site_id=org["akk"],
                                date_from=today, date_to=today + dt.timedelta(days=3),
                                approval_state="approved")

    trip = _send("get", f"{BASE}/sites/{org['akk']}", lead).json()["trips"][0]

    assert trip["home_projects"] == ["П-512"] and trip["to_projects"] == ["П-515"]


def test_project_card_lists_its_sites_with_headcount(company_row, org):
    """Карточка «Проекта»: его объекты и сколько людей на каждом — только числа."""
    from django.test import Client

    from apps.access.tests.helpers import assign, token

    project = _bpp_project()
    tasks.set_site_projects(org["akk"], [str(project.id)])
    assign(company_row, 7, "project", "view")
    assign(company_row, 7, "project.all", "view")
    auth = {"HTTP_AUTHORIZATION": f"Bearer {token(company=company_row)}",
            "HTTP_X_HTQ_COMPANY": company_row}

    body = Client().get(f"/api/project/v1/projects/{project.id}/sites", **auth).json()

    assert body["available"] is True
    assert [(s["name"], s["headcount"]) for s in body["items"]] == [("Аккудук", 2)]


# ── закрытый объект (26.11) ─────────────────────────────────────────────────


def test_closed_site_takes_no_new_trips_or_orders(company_row, org):
    """На закрытый объект не командируют и не переводят; командировка, где он
    уже стоит, правится как раньше."""
    lead = _headers(company_row, "hr-lead", "sites-closed@htq.test")
    closed = tasks.create_site(name="Закрытая площадка", status="closed")["id"]
    worker = org["people"][2]

    trip = _send("post", f"{BASE}/business-trips", lead, {
        "employee_id": worker.pk, "site_id": closed, "date_from": "2026-12-01",
        "date_to": "2026-12-05", "purpose": "Демонтаж"})
    assert trip.status_code == 422 and "закрыт" in trip.json()["detail"]

    order = _send("post", f"{BASE}/orders", lead, {
        "kind": "transfer", "employee_id": worker.pk, "position_id": worker.position_id,
        "department_id": worker.department_id, "site_id": closed, "effective_date": "2026-12-01"})
    assert order.status_code == 422 and "закрыт" in order.json()["detail"]

    old = BusinessTrip.objects.create(employee=worker, destination="Закрытая площадка",
                                      site_id=closed, date_from=dt.date(2026, 12, 1),
                                      date_to=dt.date(2026, 12, 5))
    kept = _send("patch", f"{BASE}/business-trips/{old.pk}", lead, {"purpose": "Вывоз техники"})
    assert kept.status_code == 200, kept.content


def test_transfer_to_a_site_closed_after_the_order_warns_and_refuses(company_row, org):
    from apps.hr.models import PersonnelOrder

    lead = _headers(company_row, "hr-lead", "sites-closed-order@htq.test")
    worker = org["people"][0]
    made = _send("post", f"{BASE}/orders", lead, {
        "kind": "transfer", "employee_id": worker.pk, "position_id": worker.position_id,
        "department_id": worker.department_id, "site_id": org["egres"],
        "effective_date": "2026-12-01"})
    assert made.status_code == 201, made.content
    order_id = made.json()["id"]
    PersonnelOrder.objects.filter(pk=order_id).update(approval_state="approved")
    tasks.update_site(org["egres"], {"status": "closed"})

    preview = _send("get", f"{BASE}/orders/{order_id}/apply", lead).json()
    assert any("закрыт" in w and "поправьте объект в приказе" in w for w in preview["warnings"])
    applied = _send("post", f"{BASE}/orders/{order_id}/apply", lead)
    assert applied.status_code == 409 and "закрыт" in applied.json()["detail"]
