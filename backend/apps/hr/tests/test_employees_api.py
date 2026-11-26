"""Контракт /api/hr/v1/employees/* — паритет с services/hr/app/api/v1/employees.py.

Провенанс формы ответов: app/schemas/employee.py (EmployeeOut), поведение —
app/services/employee_service.py + app/auth/hr_access.py.

16 из 16 эндпойнтов исходника перенесены сейчас (документы — hr-docs, задача
5 плана, см. test_documents_api.py; pmos — под-модуль pmo, см. GET /me/pmos
и GET /{id}/pmos ниже; card — под-модуль employee_card, см. GET /me/card и
GET /{id}/card ниже + отдельно test_employee_card_api.py для card/t2 и
card/groups; users/ — GET/POST через apps.users.interface.{list_users_brief,
create_user}, Р3 без S2S, см. блок ниже).

Зафиксированные ловушки паритета (проверяются тестами ниже):
  * авторизация — ДВА слоя (задача 9 блока I «Единая модель прав»): вход в
    ручку решает модульный гейт (``api_view(module="hr", level=…)``), само
    ДЕЙСТВИЕ — проверка узла реестра ``apps.access`` через
    ``apps.hr.rbac.NodeAccess.has(key)`` (ключ -> узел+признаки,
    ``legacy_roles.KEY_TO_NODE``). Роль — ``RoleAssignment``/``PositionRole``
    ``apps.access``, не эвристика по Employee.position; единственный
    бесплатный обход (без единой роли) — ``is_superuser``, ГОЛЫЙ
    ``is_staff``/``is_admin`` его не даёт (``admin_auth`` ниже выдаёт роль
    ``hr-lead`` явно ради этого);
  * скрытый отдел на detail-эндпойнтах -> 404 "Employee not found" (НЕ 403) —
    намеренная приватность;
  * список без прав на "видеть всё" скоупится на свой отдел, а при чужом
    department_id в query отдаёт ПУСТУЮ страницу (total=0, pages=0), а не 404;
  * PUT + PATCH оба работают на /{id}/;
  * смена department_id/position_id/termination_date или перевод в
    terminated|suspended|rejected требует can_transfer_employee — иначе 403 с
    точным detail исходника;
  * DELETE — мягкое удаление (is_deleted=True И status='terminated' — ОБЕ
    колонки, не только is_deleted), и только карточки без кадровых записей
    (24.11): с договором, приказами, документами — 409 employee_has_records;
  * /me/ отдаёт профиль БЕЗ фильтра is_deleted (мягко удалённый видит себя);
  * transfer игнорирует effective_date (буквальное поведение исходника);
  * все мутации пишут запись в hr_auditlog (create/update/delete), history
    отдаёт последние 100 записей по entity_type="employee" desc.

План: docs/plans/2026-07-20-hr-domain.md
"""
from __future__ import annotations

import datetime

import pytest
from django.test import Client

from apps.hr.models import (
    PMO, AuditLog, Department, Employee, EmployeeCard, PersonnelOrder, PMOMember, Position,
)
from apps.users.models import User, UserStatus
from htqweb.authn.jwt import issue_token_pair

BASE = "/api/hr/v1/employees"
WORK_SITES = "/api/hr/v1/work-sites"


def _dep(name, path, **kw):
    return Department.objects.create(name=name, path=path, **kw)


def _pos(title, dep, weight, **kw):
    return Position.objects.create(title=title, department=dep, weight=weight, **kw)


def _emp(dep, pos, email, **kw):
    kw.setdefault("hire_date", datetime.date(2024, 1, 9))
    kw.setdefault("first_name", "И")
    kw.setdefault("last_name", "И")
    return Employee.objects.create(email=email, department=dep, position=pos, **kw)


def _user_auth(email, *, is_staff=False, company_slug=None):
    user = User.objects.create(
        username=email.split("@")[0], email=email, password="x", status=UserStatus.ACTIVE,
        is_staff=is_staff,
    )
    user.set_password("S3cret!Pass1")
    user.save()
    token = issue_token_pair(user, company_slug=company_slug)["access"]
    headers = {"HTTP_AUTHORIZATION": f"Bearer {token}"}
    if company_slug is not None:
        headers["HTTP_X_HTQ_COMPANY"] = company_slug
    return user, headers


def _grant_seeded_role(company_slug: str, user_id: int, code: str, *,
                       department_id: int | None = None) -> None:
    """Назначить УЖЕ засеянную роль (``access/migrations/0005``) — блок I
    задача 5. Писавшиеся против СТАРОЙ модели (``hr_access.resolve_hr_access``
    по Employee/Position-эвристике) фикстуры ``junior``/``middle``/``senior``/
    ``lead`` этой одной больше не хватает: ``module="hr", level=…`` теперь
    стоит ПОВЕРХ старых проверок и читает РОЛИ ``apps.access``, не
    Employee/Position. Используются РЕАЛЬНЫЕ засеянные роли
    (``hr-junior``/``hr-middle``/``hr-senior``/``hr-lead``), как того требует
    бриф задачи 5 — не выдуманные пресеты.

    ``department_id`` (задача 9): область выдачи. В старой модели «свой отдел
    против всех» решал ключ ``hr.employees.view.all`` (только senior/lead);
    в новой это ОБЛАСТЬ роли (``legacy_roles.KEY_TO_NODE``, решение 1), и
    перенос (``access_backfill_positions``) выдаёт junior/middle с областью
    ``DEPARTMENT``, senior/lead — ``COMPANY``. Фикстуры повторяют это же
    правило, иначе middle с областью «вся компания» видел бы чужие отделы,
    и тесты приватности (404 за чужой отдел) проверяли бы не то.
    """
    from apps.access.models import Role, RoleAssignment, ScopeKind

    if department_id is None:
        scope_kind, scope_id = ScopeKind.COMPANY, None
    else:
        scope_kind, scope_id = ScopeKind.DEPARTMENT, department_id
    RoleAssignment.objects.create(
        company_slug=company_slug, user_id=user_id, role=Role.objects.get(code=code),
        scope_kind=scope_kind, scope_id=scope_id,
    )


def _grant_custom_role(company_slug: str, user_id: int, code: str,
                       nodes: dict[str, str]) -> None:
    """Синтетическая роль с НЕСКОЛЬКИМИ узлами в одной роли — замена старой
    «явной матрицы» ``Position.permissions`` в фикстурах (задача 9).

    Отдельная от ``apps.access.tests.helpers.assign`` (та заводит по роли на
    узел): запрет узла (пресет ``none`` — пустой набор признаков) действует
    только ВНУТРИ той же роли, что выдала право на предка, — роли
    складываются объединением, и запрет в одной не отменяет разрешения в
    другой (``resolve.page_hidden``/``_nearest``). Поэтому «правит
    сотрудников, но не финансы» — это одна роль с ``hr.employees: full`` и
    ``hr.employees.salary: none``, а не две.
    """
    from apps.access.models import Role, RoleAssignment, ScopeKind
    from apps.access.tests.helpers import grant

    role = Role.objects.create(code=code, title=code)
    for node, preset in nodes.items():
        grant(role, node, preset)
    RoleAssignment.objects.create(
        company_slug=company_slug, user_id=user_id, role=role,
        scope_kind=ScopeKind.COMPANY, scope_id=None,
    )


@pytest.fixture
def hr_dep(db):
    return _dep("HR", "hr")


@pytest.fixture
def other_dep(db):
    return _dep("Финансы", "fin")


@pytest.fixture
def auth(db):
    """Обычный вошедший без Employee-профиля — нет HR-доступа вообще.

    Намеренно БЕЗ роли на модуль ``hr`` и без компании: employee-basic не
    несёт ни одного узла ``hr.*`` (докстринг ``apps.access.self_service``),
    и это ровно тот случай — модульный гейт (``api_view(module="hr",
    level=…)``) отказывает ДО того, как запрос доходит до тела вьюхи и её
    внутренней проверки узла (``apps.hr.rbac.NodeAccess.has``).
    """
    _user, headers = _user_auth("plain@htq.test")
    return headers


@pytest.fixture
def admin_auth(db, company_row):
    """``is_staff=True`` — раньше (до задачи 9) elevated-токен коротился в
    ``HRAccess(level='lead', permissions={'*'})`` безусловно.

    Модульный гейт сам по себе голый ``is_staff`` не пропускает (единственный
    бесплатный обход там — ``is_superuser``) — роль ``hr-lead`` выдана явно,
    чтобы существующие ``admin_auth``-тесты не начали падать на гейте раньше
    вьюхи.
    """
    user, headers = _user_auth("hr-admin@htq.test", is_staff=True, company_slug=company_row)
    _grant_seeded_role(company_row, user.id, "hr-lead")
    return headers


@pytest.fixture
def junior(db, hr_dep, company_row):
    pos = _pos("HR Assistant", hr_dep, weight=10)
    user, headers = _user_auth("hr-junior@htq.test", company_slug=company_row)
    emp = _emp(hr_dep, pos, "hr-junior@htq.test", user_id=user.id)
    _grant_seeded_role(company_row, user.id, "hr-junior", department_id=hr_dep.id)
    return emp, headers


@pytest.fixture
def middle(db, hr_dep, company_row):
    pos = _pos("HR Manager", hr_dep, weight=20)
    user, headers = _user_auth("hr-middle@htq.test", company_slug=company_row)
    emp = _emp(hr_dep, pos, "hr-middle@htq.test", user_id=user.id)
    _grant_seeded_role(company_row, user.id, "hr-middle", department_id=hr_dep.id)
    return emp, headers


@pytest.fixture
def senior(db, hr_dep, company_row):
    pos = _pos("Senior HR Manager", hr_dep, weight=30)
    user, headers = _user_auth("hr-senior@htq.test", company_slug=company_row)
    emp = _emp(hr_dep, pos, "hr-senior@htq.test", user_id=user.id)
    _grant_seeded_role(company_row, user.id, "hr-senior")
    return emp, headers


@pytest.fixture
def lead(db, hr_dep, company_row):
    pos = _pos("HR Director", hr_dep, weight=40)
    user, headers = _user_auth("hr-lead@htq.test", company_slug=company_row)
    emp = _emp(hr_dep, pos, "hr-lead@htq.test", user_id=user.id)
    _grant_seeded_role(company_row, user.id, "hr-lead")
    return emp, headers


# ── auth ────────────────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_requires_jwt_on_list():
    assert Client().get(f"{BASE}/").status_code == 401


# ``GET /hr-level/`` снята задачей 9 блока I вместе со старым резолвером —
# её 401/200-контракт теперь покрыт ``test_hr_level_endpoint_is_gone``
# (``apps/hr/tests/test_single_rbac_guards.py``, 404 по обоим написаниям
# пути); свой уровень/область вызывающий узнаёт из ``/api/access/v1/me``.
# Прежние ``test_requires_jwt_on_hr_level``, ``test_hr_level_null_for_user_
# without_employee_profile``, ``test_hr_level_elevated_admin_is_lead_
# wildcard``, ``test_hr_level_reflects_employee_role`` удалены — их предмет
# (сама ручка) больше не существует.


# ── GET /me/ ──────────────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_me_404_when_no_employee_profile(auth):
    resp = Client().get(f"{BASE}/me/", **auth)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee profile not found"


@pytest.mark.django_db
def test_me_returns_own_employee_by_user_id(junior):
    emp, headers = junior
    body = Client().get(f"{BASE}/me/", **headers).json()
    assert body["id"] == emp.id
    assert body["email"] == emp.email
    assert body["department"]["id"] == emp.department_id
    assert body["position"]["id"] == emp.position_id


@pytest.mark.django_db
def test_me_falls_back_to_email_match(hr_dep):
    pos = _pos("HR Assistant", hr_dep, weight=11)
    user, headers = _user_auth("legacy@htq.test")
    emp = _emp(hr_dep, pos, "legacy@htq.test", user_id=None)  # legacy row, no user_id
    body = Client().get(f"{BASE}/me/", **headers).json()
    assert body["id"] == emp.id


@pytest.mark.django_db
def test_me_includes_soft_deleted_employee(junior):
    """Оддость исходника: /me/ НЕ фильтрует is_deleted — мягко удалённый
    (уволенный) видит собственную анкету."""
    emp, headers = junior
    emp.is_deleted = True
    emp.save(update_fields=["is_deleted"])
    resp = Client().get(f"{BASE}/me/", **headers)
    assert resp.status_code == 200
    assert resp.json()["id"] == emp.id


# ── GET / (list) ────────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_list_forbidden_without_any_hr_access(auth):
    resp = Client().get(f"{BASE}/", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_list_scoped_to_own_department(middle, other_dep):
    emp, headers = middle
    other_pos = _pos("Инженер", other_dep, weight=500)
    _emp(other_dep, other_pos, "outsider@htq.test")

    body = Client().get(f"{BASE}/", **headers).json()
    assert {i["id"] for i in body["items"]} == {emp.id}
    assert body["total"] == 1


@pytest.mark.django_db
def test_list_returns_empty_page_for_foreign_department_query(middle, other_dep):
    _owner, headers = middle
    resp = Client().get(f"{BASE}/?department_id={other_dep.id}", **headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body == {"items": [], "total": 0, "page": 1, "pages": 0, "limit": 20,
                    # Вкладки «Все / ЦО / Объекты» (25.11) — тоже пустые.
                    "placement_counts": {"all": 0, "office": 0, "site": 0}}


@pytest.mark.django_db
def test_list_admin_sees_all_departments_paginated(admin_auth, hr_dep, other_dep):
    for i in range(3):
        _emp(hr_dep, _pos(f"P{i}", hr_dep, weight=100 + i), f"p{i}@htq.test")
    _emp(other_dep, _pos("Q0", other_dep, weight=200), "q0@htq.test")

    resp = Client().get(f"{BASE}/?page=1&limit=2", **admin_auth)
    body = resp.json()
    assert body["total"] == 4
    assert body["pages"] == 2
    assert len(body["items"]) == 2


@pytest.mark.django_db
def test_list_filters_by_status_and_search(admin_auth, hr_dep):
    _emp(hr_dep, _pos("A", hr_dep, weight=100), "ivanov@htq.test",
         first_name="Иван", last_name="Иванов", status="active")
    _emp(hr_dep, _pos("B", hr_dep, weight=101), "petrov@htq.test",
         first_name="Пётр", last_name="Петров", status="inactive")

    resp = Client().get(f"{BASE}/?status=inactive", **admin_auth)
    assert [i["email"] for i in resp.json()["items"]] == ["petrov@htq.test"]

    resp2 = Client().get(f"{BASE}/?search=Иванов", **admin_auth)
    assert [i["email"] for i in resp2.json()["items"]] == ["ivanov@htq.test"]


@pytest.mark.django_db
def test_list_search_covers_the_fields_the_registry_searched(admin_auth, hr_dep, other_dep):
    """Поиск реестра «Сотрудники» переехал на сервер (24.11): до этого экран
    искал в браузере по первым 200 строкам — по ФИО, почте, телефону,
    должности и отделу. Сервер обязан находить по тем же полям, иначе после
    переезда поиск по должности тихо перестал бы находить людей."""
    _emp(hr_dep, _pos("Главный бухгалтер", hr_dep, weight=100), "kim@htq.test",
         first_name="Светлана", last_name="Ким", middle_name="Юрьевна", phone="+7 (700) 100-20-02")
    _emp(other_dep, _pos("Инженер", other_dep, weight=101), "nur@htq.test",
         first_name="Даурен", last_name="Нурсеитов")

    def found(q):
        resp = Client().get(f"{BASE}/", {"search": q}, **admin_auth)
        return [i["email"] for i in resp.json()["items"]]

    assert found("бухгалтер") == ["kim@htq.test"]           # должность
    assert found("Финансы") == ["nur@htq.test"]             # отдел
    assert found("100-20-02") == ["kim@htq.test"]           # телефон
    assert found("Ким Светлана") == ["kim@htq.test"]        # «Фамилия Имя»
    assert found("Ким Светлана Юрьевна") == ["kim@htq.test"]
    assert found("Даурен Нурсеитов") == ["nur@htq.test"]    # «Имя Фамилия»
    assert found("   ") == ["kim@htq.test", "nur@htq.test"]  # пробелы — без отбора


@pytest.mark.django_db
def test_list_pages_do_not_lose_namesakes(admin_auth, hr_dep):
    """Однофамильцы на границе страниц: полный порядок (фамилия, имя,
    отчество, id) — каждый попадает ровно на одну страницу."""
    pos = _pos("A", hr_dep, weight=100)
    for i in range(5):
        _emp(hr_dep, pos, f"same{i}@htq.test", first_name="А", last_name="Ким")
    seen = []
    for page in (1, 2, 3):
        resp = Client().get(f"{BASE}/", {"page": page, "limit": 2}, **admin_auth)
        seen += [i["email"] for i in resp.json()["items"]]
    assert sorted(seen) == [f"same{i}@htq.test" for i in range(5)]


@pytest.mark.django_db
def test_list_invalid_query_params_422(admin_auth):
    assert Client().get(f"{BASE}/?page=0", **admin_auth).status_code == 422
    assert Client().get(f"{BASE}/?limit=500", **admin_auth).status_code == 422


# ── POST / (create) ───────────────────────────────────────────────────────

def _create_payload(dep, pos, email="new@htq.test"):
    return {
        "first_name": "Новый", "last_name": "Сотрудник", "email": email,
        "department_id": dep.id, "position_id": pos.id, "hire_date": "2026-01-15",
    }


@pytest.mark.django_db
def test_create_requires_jwt():
    resp = Client().post(f"{BASE}/", data={}, content_type="application/json")
    assert resp.status_code == 401


@pytest.mark.django_db
def test_create_forbidden_without_any_hr_access(auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=100)
    resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos), content_type="application/json", **auth,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_create_forbidden_for_middle_level(middle, hr_dep):
    _owner, headers = middle
    pos = _pos("Инженер", hr_dep, weight=101)
    resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos), content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Senior HR access required"


@pytest.mark.django_db
def test_create_succeeds_for_senior(senior, hr_dep):
    _owner, headers = senior
    pos = _pos("Инженер", hr_dep, weight=102)
    resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos), content_type="application/json", **headers,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["email"] == "new@htq.test"
    assert body["status"] == "active"
    assert body["department"]["id"] == hr_dep.id


@pytest.mark.django_db
def test_create_writes_audit_log_entry(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=103)
    resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos), content_type="application/json", **admin_auth,
    )
    emp_id = resp.json()["id"]
    log = AuditLog.objects.get(entity_type="employee", entity_id=emp_id, action="create")
    assert log.new_values["email"] == "new@htq.test"
    assert log.old_values is None


@pytest.mark.django_db
def test_create_department_not_found_422(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=104)
    payload = _create_payload(hr_dep, pos)
    payload["department_id"] = 999_999
    resp = Client().post(f"{BASE}/", data=payload, content_type="application/json", **admin_auth)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Department not found"


@pytest.mark.django_db
def test_create_position_not_found_422(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=105)
    payload = _create_payload(hr_dep, pos)
    payload["position_id"] = 999_999
    resp = Client().post(f"{BASE}/", data=payload, content_type="application/json", **admin_auth)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Position not found"


@pytest.mark.django_db
def test_create_duplicate_email_409(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=106)
    _emp(hr_dep, pos, "dup@htq.test")
    resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos, email="dup@htq.test"),
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 409
    assert resp.json()["detail"] == "Email already in use"


# ── GET /{id}/ ──────────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_get_forbidden_without_any_hr_access(auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=110)
    target = _emp(hr_dep, pos, "target@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_get_visible_within_own_department(middle, hr_dep):
    emp, headers = middle
    resp = Client().get(f"{BASE}/{emp.id}/", **headers)
    assert resp.status_code == 200
    assert resp.json()["id"] == emp.id


@pytest.mark.django_db
def test_get_other_department_returns_404_not_403(middle, other_dep):
    _owner, headers = middle
    outsider = _emp(other_dep, _pos("Инженер", other_dep, weight=520), "outsider2@htq.test")
    resp = Client().get(f"{BASE}/{outsider.id}/", **headers)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee not found"


@pytest.mark.django_db
def test_get_missing_employee_404(admin_auth):
    resp = Client().get(f"{BASE}/999999/", **admin_auth)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee not found"


@pytest.mark.django_db
def test_get_admin_sees_any_department(admin_auth, other_dep):
    outsider = _emp(other_dep, _pos("Инженер", other_dep, weight=530), "outsider3@htq.test")
    resp = Client().get(f"{BASE}/{outsider.id}/", **admin_auth)
    assert resp.status_code == 200


# ── PUT + PATCH /{id}/ ────────────────────────────────────────────────────

@pytest.mark.django_db
@pytest.mark.parametrize("method", ["put", "patch"])
def test_update_accepts_both_put_and_patch(admin_auth, hr_dep, method):
    target = _emp(hr_dep, _pos("Инженер", hr_dep, weight=140), "up@htq.test")
    resp = getattr(Client(), method)(
        f"{BASE}/{target.id}/", data={"first_name": "Изменённое"},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 200
    assert resp.json()["first_name"] == "Изменённое"
    target.refresh_from_db()
    assert target.first_name == "Изменённое"


@pytest.mark.django_db
def test_update_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("Инженер", hr_dep, weight=141), "up2@htq.test")
    resp = Client().patch(
        f"{BASE}/{target.id}/", data={"first_name": "X"}, content_type="application/json", **auth,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_update_forbidden_for_junior_write_access(junior):
    """hr-junior несёт только чтение на модуль ``hr`` (VIEW-узлы —
    ``access/migrations/0005``), а PATCH стоит под ``level="write"`` — гейт
    модуля отказывает РАНЬШЕ, чем запрос доходит до тела вьюхи и её проверки
    узла (``access.has(EMPLOYEES_EDIT)``), поэтому detail теперь "Forbidden",
    а не "HR write access required" (см. ``test_org_api.py::test_add_
    relation_forbidden_for_non_admin_jwt_user`` про тот же эффект)."""
    emp, headers = junior
    resp = Client().patch(
        f"{BASE}/{emp.id}/", data={"first_name": "X"}, content_type="application/json", **headers,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_update_other_department_returns_404(middle, other_dep):
    _owner, headers = middle
    outsider = _emp(other_dep, _pos("Инженер", other_dep, weight=542), "outsider4@htq.test")
    resp = Client().patch(
        f"{BASE}/{outsider.id}/", data={"first_name": "X"}, content_type="application/json", **headers,
    )
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee not found"


@pytest.mark.django_db
def test_update_ignores_none_fields(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("Инженер", hr_dep, weight=143), "up3@htq.test", bio="исходное")
    Client().patch(
        f"{BASE}/{target.id}/", data={"first_name": "Обновлён", "bio": None},
        content_type="application/json", **admin_auth,
    )
    target.refresh_from_db()
    assert target.first_name == "Обновлён"
    assert target.bio == "исходное"  # exclude_none в исходнике


@pytest.mark.django_db
def test_update_restricted_field_requires_transfer_permission(middle, other_dep):
    emp, headers = middle
    resp = Client().patch(
        f"{BASE}/{emp.id}/", data={"department_id": other_dep.id},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == (
        "Transferring, changing position, or terminating requires the transfer permission"
    )


@pytest.mark.django_db
def test_update_status_to_terminated_requires_transfer_permission(middle):
    emp, headers = middle
    resp = Client().patch(
        f"{BASE}/{emp.id}/", data={"status": "terminated"},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_update_restricted_field_succeeds_for_senior(senior, hr_dep):
    emp, headers = senior
    other_pos = _pos("Другая должность", hr_dep, weight=560)
    resp = Client().patch(
        f"{BASE}/{emp.id}/", data={"position_id": other_pos.id},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 200
    assert resp.json()["position"]["id"] == other_pos.id


@pytest.mark.django_db
def test_update_duplicate_email_409(admin_auth, hr_dep):
    _emp(hr_dep, _pos("A", hr_dep, weight=144), "taken@htq.test")
    target = _emp(hr_dep, _pos("B", hr_dep, weight=145), "free@htq.test")
    resp = Client().patch(
        f"{BASE}/{target.id}/", data={"email": "taken@htq.test"},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 409


@pytest.mark.django_db
def test_update_department_not_found_422(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=146), "e1@htq.test")
    resp = Client().patch(
        f"{BASE}/{target.id}/", data={"department_id": 999_999},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 422


@pytest.mark.django_db
def test_update_writes_audit_log_entry(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=147), "e2@htq.test")
    Client().patch(
        f"{BASE}/{target.id}/", data={"first_name": "Аудит"},
        content_type="application/json", **admin_auth,
    )
    log = AuditLog.objects.get(entity_type="employee", entity_id=target.id, action="update")
    assert log.new_values["first_name"] == "Аудит"


# ── DELETE /{id}/ ───────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_delete_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=150), "d1@htq.test")
    resp = Client().delete(f"{BASE}/{target.id}/", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_delete_forbidden_for_senior_lacks_co_access(senior):
    emp, headers = senior
    resp = Client().delete(f"{BASE}/{emp.id}/", **headers)
    assert resp.status_code == 403
    assert resp.json()["detail"] == "CO HR access required"


@pytest.mark.django_db
def test_delete_soft_deletes_and_terminates(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=151), "d2@htq.test")
    resp = Client().delete(f"{BASE}/{target.id}/", **admin_auth)
    assert resp.status_code == 204
    target.refresh_from_db()
    assert target.is_deleted is True
    assert target.status == "terminated"
    # GET после удаления -> 404, т.к. get_employee фильтрует is_deleted
    assert Client().get(f"{BASE}/{target.id}/", **admin_auth).status_code == 404


@pytest.mark.django_db
def test_delete_refused_when_employee_has_personnel_records(admin_auth, hr_dep):
    """Удаляют только карточку, заведённую по ошибке (24.11). У сотрудника
    с приказом карточка остаётся — его увольняют приказом, а не «удаляют»
    со статусом «Уволен» без даты увольнения и отметки в ЕСУТД."""
    pos = _pos("A", hr_dep, weight=153)
    target = _emp(hr_dep, pos, "d4@htq.test")
    PersonnelOrder.objects.create(
        kind="dismiss", employee=target, position=pos, department=hr_dep,
        effective_date=datetime.date(2026, 11, 24),
    )
    resp = Client().delete(f"{BASE}/{target.id}/", **admin_auth)
    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == "employee_has_records"
    assert body["records"] == ["кадровые приказы"]
    assert "приказом об увольнении" in body["detail"]
    target.refresh_from_db()
    assert target.is_deleted is False
    assert target.status == "active"
    assert not AuditLog.objects.filter(
        entity_type="employee", entity_id=target.id, action="delete",
    ).exists()


@pytest.mark.django_db
def test_delete_writes_audit_log_entry(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=152), "d3@htq.test")
    Client().delete(f"{BASE}/{target.id}/", **admin_auth)
    assert AuditLog.objects.filter(
        entity_type="employee", entity_id=target.id, action="delete",
    ).exists()


@pytest.mark.django_db
def test_delete_missing_employee_404(admin_auth):
    resp = Client().delete(f"{BASE}/999999/", **admin_auth)
    assert resp.status_code == 404


# ── POST /{id}/transfer ─────────────────────────────────────────────────────

@pytest.mark.django_db
def test_transfer_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=160), "t1@htq.test")
    resp = Client().post(
        f"{BASE}/{target.id}/transfer", data={"department_id": hr_dep.id},
        content_type="application/json", **auth,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_transfer_forbidden_for_middle_level(middle, other_dep):
    emp, headers = middle
    resp = Client().post(
        f"{BASE}/{emp.id}/transfer", data={"department_id": other_dep.id},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Senior HR access required"


@pytest.mark.django_db
def test_transfer_succeeds_for_senior_and_ignores_effective_date(senior, other_dep):
    emp, headers = senior
    resp = Client().post(
        f"{BASE}/{emp.id}/transfer",
        data={"department_id": other_dep.id, "effective_date": "2030-01-01"},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["department_id"] == other_dep.id
    # effective_date не хранится нигде в EmployeeOut/модели — просто убеждаемся,
    # что запрос не упал и запись обновилась ровно по department_id.
    emp.refresh_from_db()
    assert emp.department_id == other_dep.id


@pytest.mark.django_db
def test_transfer_writes_audit_log_with_old_and_new_department(admin_auth, hr_dep, other_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=161), "t2@htq.test")
    Client().post(
        f"{BASE}/{target.id}/transfer", data={"department_id": other_dep.id},
        content_type="application/json", **admin_auth,
    )
    log = AuditLog.objects.get(entity_type="employee", entity_id=target.id, action="update")
    assert log.old_values == {"department_id": str(hr_dep.id)}
    assert log.new_values == {"department_id": str(other_dep.id)}


@pytest.mark.django_db
def test_transfer_department_not_found_422(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=162), "t3@htq.test")
    resp = Client().post(
        f"{BASE}/{target.id}/transfer", data={"department_id": 999_999},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 422


@pytest.mark.django_db
def test_transfer_missing_employee_404(admin_auth, hr_dep):
    resp = Client().post(
        f"{BASE}/999999/transfer", data={"department_id": hr_dep.id},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 404


# ── GET /{id}/history ─────────────────────────────────────────────────────

@pytest.mark.django_db
def test_history_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=170), "h1@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/history", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_history_missing_employee_404(admin_auth):
    resp = Client().get(f"{BASE}/999999/history", **admin_auth)
    assert resp.status_code == 404


@pytest.mark.django_db
def test_history_returns_entries_desc_ordered_with_expected_shape(admin_auth, hr_dep):
    pos = _pos("A", hr_dep, weight=171)
    create_resp = Client().post(
        f"{BASE}/", data=_create_payload(hr_dep, pos, email="hist@htq.test"),
        content_type="application/json", **admin_auth,
    )
    emp_id = create_resp.json()["id"]
    Client().patch(
        f"{BASE}/{emp_id}/", data={"first_name": "Изменён"},
        content_type="application/json", **admin_auth,
    )

    resp = Client().get(f"{BASE}/{emp_id}/history", **admin_auth)
    assert resp.status_code == 200
    body = resp.json()
    assert [entry["action"] for entry in body] == ["update", "create"]
    assert set(body[0]) == {"id", "action", "old_values", "new_values", "changed_by", "created_at"}


@pytest.mark.django_db
def test_history_404_after_soft_delete(company_row):
    """_require_visible_employee идёт через get_employee (is_deleted=False) —
    после мягкого удаления история тоже 404, ровно как GET /{id}/ (тот же
    гейт видимости, буквальное поведение исходника)."""
    dep = _dep("HR2", "hr2")
    pos = _pos("A", dep, weight=172)
    target = _emp(dep, pos, "hist2@htq.test")
    user, headers = _user_auth("hist-admin@htq.test", is_staff=True, company_slug=company_row)
    _grant_seeded_role(company_row, user.id, "hr-lead")
    del_resp = Client().delete(f"{BASE}/{target.id}/", **headers)
    assert del_resp.status_code == 204
    resp = Client().get(f"{BASE}/{target.id}/history", **headers)
    assert resp.status_code == 404


# ── GET /me/pmos ─────────────────────────────────────────────────────────────
#
# Порт employees.py::my_pmos исходника (зовёт PMOService.get_employee_pmos) —
# резолвит СВОЙ Employee ровно как /me/, БЕЗ единой проверки кадрового доступа
# (любой залогиненный с профилем видит собственные PMO-членства).

@pytest.mark.django_db
def test_me_pmos_404_when_no_employee_profile(auth):
    resp = Client().get(f"{BASE}/me/pmos", **auth)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee profile not found"


@pytest.mark.django_db
def test_me_pmos_empty_when_no_memberships(junior):
    _owner, headers = junior
    resp = Client().get(f"{BASE}/me/pmos", **headers)
    assert resp.status_code == 200
    assert resp.json() == []


@pytest.mark.django_db
def test_me_pmos_returns_active_membership_shape(junior):
    emp, headers = junior
    pmo = PMO.objects.create(name="PMO Alpha", code="ALPHA")
    PMOMember.objects.create(
        pmo=pmo, employee=emp, position_in_pmo="Lead", allocation_percent=40,
        is_primary=True, from_date=datetime.date(2024, 1, 1),
    )

    resp = Client().get(f"{BASE}/me/pmos", **headers)
    assert resp.status_code == 200
    [item] = resp.json()
    assert item == {
        "pmo_id": pmo.id, "pmo_name": "PMO Alpha", "pmo_code": "ALPHA",
        "pmo_status": "active", "membership_type": "permanent",
        "position_in_pmo": "Lead", "allocation_percent": 40, "is_primary": True,
        "from_date": "2024-01-01", "to_date": None,
    }


# ── GET /{id}/pmos ────────────────────────────────────────────────────────────
#
# Порт employees.py::employee_pmos исходника — та же пара «модульный гейт +
# _require_visible_employee», что и history/documents выше.

@pytest.mark.django_db
def test_id_pmos_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=173), "p1@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/pmos", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_id_pmos_missing_employee_404(admin_auth):
    resp = Client().get(f"{BASE}/999999/pmos", **admin_auth)
    assert resp.status_code == 404


@pytest.mark.django_db
def test_id_pmos_other_department_returns_404_not_403(middle, other_dep):
    _owner, headers = middle
    target = _emp(other_dep, _pos("Other", other_dep, weight=174), "p2@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/pmos", **headers)
    assert resp.status_code == 404


@pytest.mark.django_db
def test_id_pmos_admin_sees_active_membership(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("A", hr_dep, weight=175), "p3@htq.test")
    pmo = PMO.objects.create(name="PMO Beta", code="BETA")
    PMOMember.objects.create(pmo=pmo, employee=target, from_date=datetime.date(2024, 1, 1))

    resp = Client().get(f"{BASE}/{target.id}/pmos", **admin_auth)
    assert resp.status_code == 200
    [item] = resp.json()
    assert item["pmo_id"] == pmo.id
    assert item["membership_type"] == "permanent"


# ── GET/POST /employees/users/ — порт list_user_options/create_user_option ──
#
# Р3 (без S2S): исходник проксировал user-service; здесь оба зовут
# apps.users.interface.{list_users_brief,create_user} напрямую. Гейтинг —
# access.can_list_user_options (senior+)/can_manage_user_options (lead) —
# ровно как HR-исходник, НЕ грубый api_view(admin=True).

# Форма пункта пикера. Поля после last_name добавлены задачей «подтянуть
# данные из Пользователей»: пикер теперь не только называет учётку, но и
# несёт то, что из неё переносится в карточку, плюс employee_id — «карточка
# у этого пользователя уже есть». Набор проверяется целиком (==, не <=):
# лишнее поле на границе аппок так же нежелательно, как недостающее.
#
# bio/avatar_url здесь НЕТ намеренно — они нужны для одного выбранного
# пользователя и приходят точечной ручкой employees/users/<id>/prefill/
# (test_identity_prefill_api сторожит это с другой стороны).
USER_OPTION_FIELDS = {"id", "full_name", "email", "first_name", "last_name",
                      "patronymic", "phone", "employee_id"}

# Ответ на СОЗДАНИЕ шире ровно на временный пароль. Он есть только здесь:
# без него заведённая через HR-форму учётка никому не по зубам — пароль
# генерируется случайным, а ``must_change_password`` срабатывает уже ПОСЛЕ
# входа, которого не будет.
USER_CREATED_FIELDS = USER_OPTION_FIELDS | {"generated_password"}


@pytest.mark.django_db
def test_users_get_requires_jwt():
    resp = Client().get(f"{BASE}/users/")
    assert resp.status_code == 401


@pytest.mark.django_db
def test_users_get_403_without_hr_access(auth):
    resp = Client().get(f"{BASE}/users/", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_users_get_403_below_senior(middle):
    _emp, headers = middle
    resp = Client().get(f"{BASE}/users/", **headers)
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Senior HR access required"


@pytest.mark.django_db
def test_users_get_200_for_senior(senior):
    _emp, headers = senior
    resp = Client().get(f"{BASE}/users/", **headers)
    assert resp.status_code == 200
    assert isinstance(resp.json(), list)


@pytest.mark.django_db
def test_users_get_200_for_lead(lead):
    _emp, headers = lead
    resp = Client().get(f"{BASE}/users/", **headers)
    assert resp.status_code == 200


@pytest.mark.django_db
def test_users_get_200_for_admin(admin_auth):
    resp = Client().get(f"{BASE}/users/", **admin_auth)
    assert resp.status_code == 200


@pytest.mark.django_db
def test_users_get_shape_and_includes_seeded_users(senior):
    _emp, headers = senior
    resp = Client().get(f"{BASE}/users/", **headers)
    body = resp.json()
    assert len(body) >= 1
    row = body[0]
    assert set(row) == USER_OPTION_FIELDS


@pytest.mark.django_db
def test_users_get_no_slash_variant(senior):
    _emp, headers = senior
    resp = Client().get(f"{BASE}/users", **headers)
    assert resp.status_code == 200


@pytest.mark.django_db
def test_users_post_requires_jwt():
    resp = Client().post(
        f"{BASE}/users/", data='{"email": "x@htq.test"}', content_type="application/json",
    )
    assert resp.status_code == 401


@pytest.mark.django_db
def test_users_post_403_without_hr_access(auth):
    resp = Client().post(
        f"{BASE}/users/", data='{"email": "x@htq.test"}', content_type="application/json", **auth,
    )
    assert resp.status_code == 403


@pytest.mark.django_db
def test_users_post_403_below_lead(senior):
    """can_list_user_options (senior) is NOT enough to create — needs
    can_manage_user_options (lead)."""
    _emp, headers = senior
    resp = Client().post(
        f"{BASE}/users/", data='{"email": "x@htq.test"}', content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "CO HR access required"


@pytest.mark.django_db
def test_users_post_201_for_lead_creates_user(lead):
    _emp, headers = lead
    resp = Client().post(
        f"{BASE}/users/",
        data='{"first_name": "New", "last_name": "Hire", "patronymic": "P", "email": "new-hire@htq.test", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert set(body) == USER_CREATED_FIELDS
    assert body["email"] == "new-hire@htq.test"
    assert body["first_name"] == "New"
    assert body["last_name"] == "Hire"
    assert body["full_name"] == "New Hire"

    from apps.users.models import User as _User
    created = _User.objects.get(email="new-hire@htq.test")
    assert created.must_change_password is True
    assert created.username == "new-hire"


@pytest.mark.django_db
def test_users_post_201_for_admin(admin_auth):
    resp = Client().post(
        f"{BASE}/users/",
        data='{"first_name": "Admin", "last_name": "Made", "email": "admin-made@htq.test", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **admin_auth,
    )
    assert resp.status_code == 201


@pytest.mark.django_db
def test_users_post_409_on_duplicate_email(lead):
    _emp, headers = lead
    Client().post(
        f"{BASE}/users/",
        data='{"first_name": "First", "last_name": "One", "email": "dupe@htq.test", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **headers,
    )
    resp = Client().post(
        f"{BASE}/users/",
        data='{"first_name": "Second", "last_name": "One", "email": "dupe@htq.test", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 409


@pytest.mark.django_db
def test_users_post_422_invalid_email(lead):
    _emp, headers = lead
    resp = Client().post(
        f"{BASE}/users/",
        data='{"first_name": "Bad", "last_name": "Email", "email": "not-an-email", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 422


@pytest.mark.django_db
def test_users_post_no_slash_variant(lead):
    _emp, headers = lead
    resp = Client().post(
        f"{BASE}/users",
        data='{"first_name": "No", "last_name": "Slash", "email": "no-slash@htq.test", "password": "Str0ng!Passw0rd"}',
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 201


# ── GET /me/card ──────────────────────────────────────────────────────────────
#
# Порт employees.py::my_employee_card исходника (зовёт EmployeeCardService.
# build_card(employee.id, mode="full", access=...)) — резолвит СВОЙ Employee
# ровно как /me/ и /me/pmos, БЕЗ модульного гейта и без единой проверки
# кадрового доступа: полная карточка (email/phone/manager/subordinates/pmos)
# видна всегда, а секция t2 внутри неё гейтится ПОЛЕВЫМ RBAC (см.
# test_employee_card_api.py) — без единого hr.card.*.view узла t2 приходит
# пустым словарём, не 403.

@pytest.mark.django_db
def test_me_card_404_when_no_employee_profile(auth):
    resp = Client().get(f"{BASE}/me/card", **auth)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee profile not found"


@pytest.mark.django_db
def test_me_card_returns_full_shape_including_contacts(junior):
    emp, headers = junior
    resp = Client().get(f"{BASE}/me/card", **headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == emp.id
    assert body["full_name"] == f"{emp.last_name} {emp.first_name}".strip()
    assert body["email"] == emp.email
    assert body["phone"] == emp.phone
    assert body["department"] == {"id": emp.department_id, "name": emp.department.name,
                                   "path": emp.department.path}
    assert body["position"] == {"id": emp.position_id, "title": emp.position.title,
                                 "grade": emp.position.grade, "level": emp.position.level}
    assert body["subordinates"] == []
    assert body["pmos"] == []


@pytest.mark.django_db
def test_me_card_t2_empty_without_any_card_permission(junior):
    """junior не несёт ни одного hr.card.* узла — t2 приходит пустым, но сам
    эндпойнт НЕ 403: /me/card не завёрнут ни в модульный гейт, ни в единую
    проверку кадрового доступа."""
    _emp_, headers = junior
    resp = Client().get(f"{BASE}/me/card", **headers)
    assert resp.status_code == 200
    assert resp.json()["t2"] == {}


@pytest.mark.django_db
def test_me_card_t2_empty_for_middle(middle):
    """После удаления секции certs у middle не остаётся ни одного hr.card.*
    view-ключа НА Т-2 (groups — отдельный ресурс, не секция t2): тело пустое,
    как и у junior, но эндпойнт по-прежнему 200."""
    _emp_, headers = middle
    resp = Client().get(f"{BASE}/me/card", **headers)
    assert resp.status_code == 200
    assert resp.json()["t2"] == {}


@pytest.mark.django_db
def test_me_card_manager_is_department_head(hr_dep):
    head_pos = _pos("Head", hr_dep, weight=280)
    head = _emp(hr_dep, head_pos, "card-head@htq.test")
    hr_dep.manager = head
    hr_dep.save()

    sub_pos = _pos("Sub", hr_dep, weight=281)
    user, headers = _user_auth("card-sub@htq.test")
    _sub = _emp(hr_dep, sub_pos, "card-sub@htq.test", user_id=user.id)

    resp = Client().get(f"{BASE}/me/card", **headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["manager"]["id"] == head.id
    assert body["manager"]["email"] == head.email  # mode=full -> contacts included


@pytest.mark.django_db
def test_me_card_subordinates_are_direct_department_reports(hr_dep):
    head_pos = _pos("Head2", hr_dep, weight=282)
    user, headers = _user_auth("card-head2@htq.test")
    head = _emp(hr_dep, head_pos, "card-head2@htq.test", user_id=user.id)
    hr_dep.manager = head
    hr_dep.save()

    report_pos = _pos("Report", hr_dep, weight=283)
    report = _emp(hr_dep, report_pos, "card-report@htq.test")

    resp = Client().get(f"{BASE}/me/card", **headers)
    assert resp.status_code == 200
    subs = resp.json()["subordinates"]
    assert [s["id"] for s in subs] == [report.id]


# ── GET /{id}/card ───────────────────────────────────────────────────────────
#
# Порт employees.py::employee_card исходника — ТА ЖЕ пара «модульный гейт +
# _require_visible_employee», что history/documents/pmos выше.

@pytest.mark.django_db
def test_id_card_forbidden_without_any_hr_access(auth, hr_dep):
    target = _emp(hr_dep, _pos("C1", hr_dep, weight=290), "card-target1@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/card", **auth)
    assert resp.status_code == 403


@pytest.mark.django_db
def test_id_card_missing_employee_404(admin_auth):
    resp = Client().get(f"{BASE}/999999/card", **admin_auth)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee not found"


@pytest.mark.django_db
def test_id_card_other_department_returns_404_not_403(middle, other_dep):
    _owner, headers = middle
    target = _emp(other_dep, _pos("C2", other_dep, weight=291), "card-target2@htq.test")
    resp = Client().get(f"{BASE}/{target.id}/card", **headers)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Employee not found"


@pytest.mark.django_db
def test_id_card_admin_sees_all_t2_sections_and_pmos(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("C3", hr_dep, weight=292), "card-target3@htq.test")
    pmo = PMO.objects.create(name="PMO Card", code="CARD1")
    PMOMember.objects.create(pmo=pmo, employee=target, from_date=datetime.date(2024, 1, 1))

    resp = Client().get(f"{BASE}/{target.id}/card", **admin_auth)
    assert resp.status_code == 200
    body = resp.json()
    assert set(body["t2"].keys()) == {"financial", "personal"}
    assert [p["pmo_id"] for p in body["pmos"]] == [pmo.id]


@pytest.mark.django_db
def test_id_card_trailing_slash_variant(admin_auth, hr_dep):
    target = _emp(hr_dep, _pos("C4", hr_dep, weight=293), "card-target4@htq.test")
    assert Client().get(f"{BASE}/{target.id}/card/", **admin_auth).status_code == 200


# ── card_t2 в теле создания/обновления (единый атомарный запрос) ────────────

@pytest.fixture
def creator_no_financial(db, hr_dep, company_row):
    """МОЖЕТ создавать/править сотрудников, НО НЕ имеет права на финансы
    карточки. Нужна, чтобы доказать, что отказ на секции Т-2 откатывает и
    само создание сотрудника.

    До задачи 9 блока I это была явная матрица ``Position.permissions``
    (``hr.employees.view/view.all/create/edit`` без ``hr.card.financial.edit``
    и без ``hr.employees.delete``) под ролью ``hr-middle`` для гейта. Теперь
    — ОДНА синтетическая роль: ``hr.employees: edit`` (пресет ``edit`` =
    ``{view, create, edit}`` — ровно старый набор, без delete; агрегат модуля
    ``hr`` — ``write``, гейт проходит) плюс ЯВНЫЙ запрет ``hr.employees.
    salary: none``. Запрет нужен, потому что узел без своей строки наследует
    глубину предка (``resolve._nearest``) — без него ``hr.employees: edit``
    дал бы и финансы; и он обязан лежать в ТОЙ ЖЕ роли (см.
    ``_grant_custom_role``).
    """
    pos = _pos("Custom Recruiter", hr_dep, weight=250)
    user, headers = _user_auth("create-no-fin@htq.test", company_slug=company_row)
    emp = _emp(hr_dep, pos, "create-no-fin@htq.test", user_id=user.id)
    _grant_custom_role(company_row, user.id, "t-creator-no-financial",
                       {"hr.employees": "edit", "hr.employees.salary": "none"})
    return emp, headers


def _create_body(dep, pos, email, **extra):
    body = {
        "first_name": "Пётр", "last_name": "Петров", "email": email,
        "department_id": dep.id, "position_id": pos.id,
        "hire_date": "2026-08-03", "status": "active",
    }
    body.update(extra)
    return body


@pytest.mark.django_db
def test_create_employee_with_card_t2_writes_card(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=310)
    resp = Client().post(
        f"{BASE}/",
        data=_create_body(hr_dep, pos, "with-t2@htq.test", card_t2={
            "financial": {"salary": "450000", "bonus": "50000", "bank_account": "KZ42"},
            "personal": {"citizenship": "KZ", "birth_date": "1990-05-05"},
        }),
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 201, resp.content
    employee_id = resp.json()["id"]

    card = EmployeeCard.objects.get(employee_id=employee_id)
    assert str(card.salary) == "450000.00"
    assert card.citizenship == "KZ"
    assert card.birth_date == datetime.date(1990, 5, 5)


@pytest.mark.django_db
def test_create_employee_without_card_t2_unchanged(admin_auth, hr_dep):
    """Тела без card_t2 обрабатываются ровно как раньше — карточка не заводится."""
    pos = _pos("Инженер-2", hr_dep, weight=311)
    resp = Client().post(
        f"{BASE}/", data=_create_body(hr_dep, pos, "no-t2@htq.test"),
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 201, resp.content
    assert not EmployeeCard.objects.filter(employee_id=resp.json()["id"]).exists()


@pytest.mark.django_db
def test_create_employee_rolls_back_when_card_section_forbidden(creator_no_financial, hr_dep):
    """Главный инвариант атомарности: 403 на секции Т-2 означает, что
    сотрудник НЕ создан — а не «создан наполовину»."""
    _actor, headers = creator_no_financial
    pos = _pos("Инженер-3", hr_dep, weight=312)
    before = Employee.objects.count()

    resp = Client().post(
        f"{BASE}/",
        data=_create_body(hr_dep, pos, "rollback@htq.test", card_t2={
            "financial": {"salary": "1000"},
        }),
        content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Missing permission: hr.card.financial.edit"
    assert Employee.objects.count() == before
    assert not Employee.objects.filter(email="rollback@htq.test").exists()


@pytest.mark.django_db
def test_create_employee_rolls_back_on_invalid_decimal(admin_auth, hr_dep):
    pos = _pos("Инженер-4", hr_dep, weight=313)
    before = Employee.objects.count()

    resp = Client().post(
        f"{BASE}/",
        data=_create_body(hr_dep, pos, "bad-money@htq.test", card_t2={
            "financial": {"salary": "много"},
        }),
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 422
    assert "Invalid decimal for salary" in resp.json()["detail"]
    assert Employee.objects.count() == before


@pytest.mark.django_db
def test_update_employee_with_card_t2_applies_both(admin_auth, hr_dep):
    """Правка сотрудника с секцией Т-2 меняет и сотрудника, и карточку —
    карточка заводится, если её ещё не было."""
    pos = _pos("Инженер-5", hr_dep, weight=314)
    target = _emp(hr_dep, pos, "upd-t2@htq.test", phone="+7700")

    resp = Client().put(
        f"{BASE}/{target.id}/",
        data={"phone": "+77012345678", "card_t2": {"personal": {"citizenship": "KZ"}}},
        content_type="application/json", **admin_auth,
    )
    assert resp.status_code == 200, resp.content

    target.refresh_from_db()
    assert target.phone == "+77012345678"
    assert EmployeeCard.objects.get(employee_id=target.id).citizenship == "KZ"


@pytest.mark.django_db
def test_update_employee_rolls_back_basic_fields_when_card_forbidden(creator_no_financial, hr_dep):
    """Отказ на секции Т-2 откатывает и уже применённые базовые поля."""
    _actor, headers = creator_no_financial
    pos = _pos("Инженер-6", hr_dep, weight=315)
    target = _emp(hr_dep, pos, "upd-rollback@htq.test", phone="+7700")

    resp = Client().put(
        f"{BASE}/{target.id}/",
        data={"phone": "+77019999999", "card_t2": {"financial": {"salary": "1"}}},
        content_type="application/json", **headers,
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Missing permission: hr.card.financial.edit"

    target.refresh_from_db()
    assert target.phone == "+7700"
    assert not EmployeeCard.objects.filter(employee_id=target.id).exists()


# ── Пароль при создании пользователя из HR-формы ────────────────────────────
#
# Форма пароль не спрашивает: apps.users.interface.create_user генерирует его
# и возвращает ОДИН раз в ответе на создание. Раньше он генерировался «для
# себя» и не показывался никому — аккаунт заводился, но войти в него было
# нельзя до админского сброса. Тесты ниже держат обе половины обещания:
# отданный пароль реально пускает внутрь, и больше он нигде не появляется.

@pytest.mark.django_db
def test_users_post_returns_a_password_that_actually_works(lead):
    """Смысл ответа — не поле в JSON, а возможность войти.

    До этого HR заводил сотрудника, а войти было нечем: пароль генерировался
    случайным и не показывался никому, оставался только сброс через
    /admin/users.
    """
    _emp, headers = lead
    resp = Client().post(
        f"{BASE}/users/",
        data='{"first_name": "Login", "last_name": "Works", "email": "login-works@htq.test"}',
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 201
    password = resp.json()["generated_password"]
    assert password

    token = Client().post(
        "/api/users/v1/token/",
        data='{"email": "login-works@htq.test", "password": "%s"}' % password,
        content_type="application/json",
    )
    assert token.status_code == 200, token.content
    assert token.json()["access"]


@pytest.mark.django_db
def test_users_get_never_leaks_the_password(senior):
    """Пароль отдаётся ТОЛЬКО в ответе на создание.

    Список строит тот же ``_serialize_user_option``, и если однажды пароль
    заведётся внутри него, утечёт он именно здесь — в справочнике учёток,
    доступном каждому senior HR.
    """
    _emp, headers = senior
    body = Client().get(f"{BASE}/users/", **headers).json()
    assert body
    for row in body:
        assert "generated_password" not in row


@pytest.mark.django_db
def test_created_user_must_change_password(lead):
    """Временный пароль остаётся временным: флаг смены выставлен."""
    _emp, headers = lead
    Client().post(
        f"{BASE}/users/",
        data='{"first_name": "Temp", "last_name": "Pass", "email": "temp-pass@htq.test"}',
        content_type="application/json",
        **headers,
    )
    user = User.objects.get(email="temp-pass@htq.test")
    assert user.must_change_password is True


@pytest.mark.django_db
def test_users_post_forces_password_change_even_if_client_says_otherwise(lead):
    """Смена пароля при первом входе на этом маршруте НЕ отключаема.

    Пароль сгенерирован сервером и показан заводящему открытым текстом,
    поэтому сотрудник обязан сменить его при первом входе. Поля в схеме нет,
    ``interface.create_user`` проставляет True сам — присланный клиентом
    ``false`` должен игнорироваться, а не приниматься. Тест бьёт именно в
    обход UI: через форму такой запрос не отправить, а напрямую — сколько
    угодно.
    """
    _emp, headers = lead
    resp = Client().post(
        f"{BASE}/users/",
        data=('{"first_name": "Keep", "last_name": "Password", "email": "keep-pwd@htq.test",'
              ' "must_change_password": false}'),
        content_type="application/json",
        **headers,
    )
    assert resp.status_code == 201
    assert User.objects.get(email="keep-pwd@htq.test").must_change_password is True


# ── объект, где работает сотрудник (24.11) ──────────────────────────────────
#
# Человек может работать не в центральном офисе, а на объекте проекта, в том
# числе за границей (Кыргызстан, Аккудук). Объект — ``tasks.Site``, у
# сотрудника — голый ``site_id``; справочник для формы и создание объекта —
# ``work-sites``.

def _site(name, **kw):
    from apps.tasks.models import Site

    return Site.objects.create(name=name, **kw)


@pytest.mark.django_db
def test_create_employee_with_site(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=160)
    site = _site("Аккудук", region="Кыргызстан")
    payload = {**_create_payload(hr_dep, pos, "site1@htq.test"), "site_id": site.id}
    resp = Client().post(f"{BASE}/", payload, content_type="application/json", **admin_auth)
    assert resp.status_code == 201, resp.content
    assert resp.json()["site_id"] == site.id
    emp = Employee.objects.get(email="site1@htq.test")
    assert emp.site_id == site.id
    assert Client().get(f"{BASE}/{emp.id}/", **admin_auth).json()["site_id"] == site.id


@pytest.mark.django_db
def test_create_employee_unknown_site_422(admin_auth, hr_dep):
    pos = _pos("Инженер", hr_dep, weight=161)
    payload = {**_create_payload(hr_dep, pos, "site2@htq.test"), "site_id": 999999}
    resp = Client().post(f"{BASE}/", payload, content_type="application/json", **admin_auth)
    assert resp.status_code == 422
    assert resp.json()["detail"] == "Site not found"
    assert not Employee.objects.filter(email="site2@htq.test").exists()


@pytest.mark.django_db
def test_update_keeps_site_unless_sent_and_clears_on_explicit_null(admin_auth, hr_dep):
    """Сохранение карточки без ``site_id`` объект не трогает; явный null —
    снимает. Вьюха собирает схему с exclude_unset — иначе любое сохранение
    отмечало бы site_id присланным и снимало объект."""
    site = _site("Аккудук")
    target = _emp(hr_dep, _pos("A", hr_dep, weight=162), "site3@htq.test", site_id=site.id)

    resp = Client().put(f"{BASE}/{target.id}/", {"phone": "+77001234567"},
                        content_type="application/json", **admin_auth)
    assert resp.status_code == 200, resp.content
    target.refresh_from_db()
    assert target.site_id == site.id

    resp = Client().put(f"{BASE}/{target.id}/", {"site_id": None},
                        content_type="application/json", **admin_auth)
    assert resp.status_code == 200, resp.content
    target.refresh_from_db()
    assert target.site_id is None
    log = AuditLog.objects.filter(entity_type="employee", entity_id=target.id,
                                  action="update").order_by("-id").first()
    assert log.new_values == {"site_id": "None"}


@pytest.mark.django_db
def test_changing_site_requires_transfer_permission(middle, hr_dep):
    """Объект — место работы, как отдел и должность: меняет его держатель
    права перевода. Тот же объект в теле — не смена и не 403."""
    _emp_self, headers = middle
    site = _site("Аккудук")
    other = _site("Сазаган")
    target = _emp(hr_dep, _pos("A", hr_dep, weight=163), "site4@htq.test", site_id=site.id)

    resp = Client().put(f"{BASE}/{target.id}/", {"site_id": other.id},
                        content_type="application/json", **headers)
    assert resp.status_code == 403
    target.refresh_from_db()
    assert target.site_id == site.id

    resp = Client().put(f"{BASE}/{target.id}/", {"site_id": site.id, "phone": "+77007654321"},
                        content_type="application/json", **headers)
    assert resp.status_code == 200, resp.content


@pytest.mark.django_db
def test_work_sites_create_list_and_duplicate(admin_auth):
    resp = Client().post(WORK_SITES,
                         {"name": "  Аккудук ", "region": "Кыргызстан"},
                         content_type="application/json", **admin_auth)
    assert resp.status_code == 201, resp.content
    created = resp.json()
    assert created == {"id": created["id"], "name": "Аккудук", "region": "Кыргызстан",
                       "status": "active"}

    listed = Client().get(WORK_SITES, **admin_auth).json()
    assert listed["available"] is True
    assert created in listed["items"]

    # Тот же объект другим регистром — 409 с существующим, второго не заводим.
    dup = Client().post(WORK_SITES, {"name": "аккудук"},
                        content_type="application/json", **admin_auth)
    assert dup.status_code == 409
    assert dup.json()["code"] == "site_exists"
    assert dup.json()["site"]["id"] == created["id"]

    empty = Client().post(WORK_SITES, {"name": "   "},
                          content_type="application/json", **admin_auth)
    assert empty.status_code == 422


@pytest.mark.django_db
def test_work_sites_create_needs_create_or_transfer(middle):
    """Создаёт объект тот, кто вправе поставить его сотруднику: middle не
    заводит карточек и не переводит — 403; список при этом читает."""
    _emp_self, headers = middle
    url = WORK_SITES
    resp = Client().post(url, {"name": "Аккудук"}, content_type="application/json", **headers)
    assert resp.status_code == 403
    assert Client().get(url, **headers).status_code == 200


@pytest.mark.django_db
def test_work_sites_empty_when_tasks_disabled(admin_auth):
    """Модуль «Задачи» выключен — объектов нет, а не сломанная форма."""
    from django.core.cache import cache

    from apps.core.models import ServiceStatus

    _site("Аккудук")
    ServiceStatus.objects.update_or_create(app_label="tasks", defaults={"enabled": False})
    cache.clear()  # service_status кэширует флаг на 5 секунд
    try:
        resp = Client().get(WORK_SITES, **admin_auth)
        assert resp.status_code == 200
        assert resp.json() == {"available": False, "items": []}
    finally:
        ServiceStatus.objects.filter(app_label="tasks").update(enabled=True)
        cache.clear()


@pytest.mark.django_db
def test_card_shows_site(admin_auth, hr_dep):
    site = _site("Аккудук", region="Кыргызстан")
    target = _emp(hr_dep, _pos("A", hr_dep, weight=164), "site5@htq.test", site_id=site.id)
    card = Client().get(f"{BASE}/{target.id}/card", **admin_auth).json()
    assert card["site"] == {"id": site.id, "name": "Аккудук", "region": "Кыргызстан",
                            "status": "active"}


@pytest.mark.django_db
def test_closed_site_is_not_assigned_anew_but_kept(admin_auth, hr_dep):
    """26.11: на закрытый объект заново не ставят (422 с текстом), а сотрудник,
    уже числящийся на нём, правится как раньше."""
    pos = _pos("Инженер", hr_dep, weight=164)
    closed = _site("Закрытая ТЭЦ", status="closed")
    payload = {**_create_payload(hr_dep, pos, "site5@htq.test"), "site_id": closed.id}
    refused = Client().post(f"{BASE}/", payload, content_type="application/json", **admin_auth)
    assert refused.status_code == 422
    assert refused.json()["detail"].startswith("Объект «Закрытая ТЭЦ» закрыт")
    assert not Employee.objects.filter(email="site5@htq.test").exists()

    active = _site("Аккудук")
    target = _emp(hr_dep, _pos("B", hr_dep, weight=165), "site6@htq.test", site_id=active.id)
    moved = Client().put(f"{BASE}/{target.id}/", {"site_id": closed.id},
                         content_type="application/json", **admin_auth)
    assert moved.status_code == 422

    keeper = _emp(hr_dep, _pos("C", hr_dep, weight=166), "site7@htq.test", site_id=closed.id)
    kept = Client().put(f"{BASE}/{keeper.id}/", {"site_id": closed.id, "phone": "+77001234568"},
                        content_type="application/json", **admin_auth)
    assert kept.status_code == 200, kept.content
