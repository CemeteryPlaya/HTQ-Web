"""HTTP-вьюхи домена hr — ``/api/hr/v1/{departments,positions}/*``.

Порт services/hr/app/api/v1/{departments,positions}.py. Вьюхи тонкие:
аутентификация, парсинг, коды ответа. Логика — в apps/hr/services/
{department,position}_service.py.

Один URL с разными методами обслуживается маленьким диспетчером по
``request.method`` (``api_view`` связывает один набор методов и одно тело
запроса с одной функцией) — тот же приём, что в apps/cms/views.py.

Авторизация positions (решение контроллера, docs/plans/2026-07-20-hr-domain.md):
``get_current_user`` исходника (обычный вошедший пользователь) → ``auth="jwt"``
на чтениях; ``require_hr_write`` исходника (``current_user.is_elevated`` —
admin/staff/superuser, «coarse/transitional» по комментарию самого исходника)
→ ``api_view(..., auth="jwt", admin=True)`` на записях: это РОВНО тот же
предикат (``htqweb.authn.rbac.require_admin`` читает ``token.is_elevated``).
"""
from __future__ import annotations

import datetime
import json

from django.conf import settings as django_settings
from django.db import transaction
from django.http import HttpResponse, JsonResponse
from django.utils import timezone
from pydantic import ValidationError

from htqweb import date_rules
from htqweb.authn.rbac import require_admin
from htqweb.http import api_view, json_error, validation_detail
from htqweb.tenancy.context import current_company_or_none

from apps.companies import interface as companies
from apps.mail import interface as mail_interface
from apps.signoff import interface as signoff
from apps.users import interface as users_interface

from . import rbac
from . import schemas
from .file_owners import NODE as PERSONNEL_FILE_NODE
from .file_owners import PASSPORT_NODE
from .models import Employee, IdentityChangeRequest
from .personnel_file import archive as pf_archive
from .personnel_file import contracts as contracts_svc
from .personnel_file import esutd as esutd_svc
from .personnel_file import exports as pf_exports
from .personnel_file import military as military_svc
from .personnel_file import service as pf_svc
from .personnel_file import t2_export
from .services import identity_request_service as identity_request_svc
from .services import absences as absences_svc
from .services import acknowledgements as ack_svc
from .services import hr_doc_print as hr_doc_print_svc
from .services import my_hr_documents as my_docs_svc
from .services import order_apply as order_apply_svc
from .services import sites_registry as sites_svc
from .services import work_sites as work_sites_svc
from .permissions import (
    CALENDAR_MANAGE,
    CALENDAR_VIEW,
    CARD_GROUPS_EDIT,
    CARD_GROUPS_VIEW,
    EMPLOYEES_CREATE,
    EMPLOYEES_DELETE,
    EMPLOYEES_EDIT,
    EMPLOYEES_TRANSFER,
    IDENTITY_FORCE,
    IDENTITY_MANAGE,
    IDENTITY_VIEW,
    LEVEL_PRESETS,
    ORG_EDIT,
    STAFFING_MANAGE,
    STAFFING_VIEW,
    USERS_LIST,
    USERS_MANAGE,
)
from .services import approval_service as approval_svc
from .services import audit_service
from .services import calendar_service as cal_svc
from .services import department_file_service as dept_file_svc
from .services import department_service as svc
from .services import document_service as doc_svc
from .services import employee_card_service as card_svc
from .services import employee_card_t2_service as card_t2_svc
from .services import employee_groups_service as groups_svc
from .services import employee_prefill_service as prefill_svc
from .services import employee_service as emp_svc
from .services import holding_service as holding_svc
from .services import hr_docs_export as hr_docs_xlsx
from .services import hr_documents_service as hr_docs_svc
from .services import registration_service as reg_svc
from .services import org_service
from .services import personnel_history_service as ph_svc
from .services import pmo_service as pmo_svc
from .services import position_service as pos_svc
from .services import share_link_service as share_link_svc
from .services import staffing_service as staffing_svc
from .services import acting_service as acting_svc
from .services import substitution_service as sub_svc
from .services import time_service as time_svc
from .services import training_service as training_svc
from .recruitment import access as rec_access
from .recruitment import candidates as rec_candidates
from .recruitment import pipeline as rec_pipeline
from .recruitment import settings as rec_settings
from .recruitment import vacancies as rec_vacancies


def _wants_cascade(request) -> bool:
    return request.GET.get("cascade", "").lower() in ("1", "true", "yes")


# ── /departments/ — коллекция ───────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_departments(request):
    return svc.list_departments()


# ⚠️ ЗАПИСЬ отделов под гейтом — осознанное ИСКЛЮЧЕНИЕ из правила задачи 5
# «ручка без проверки → не сужать, а записать в реестр как open» (раунд
# правок 1 задачи 5 блока I). До блока create/update/delete отделов стояли
# голым auth="jwt": в department_service нет ни одной проверки прав, и любой
# вошедший — хоть employee-basic — мог завести, переименовать или удалить
# отдел, причём DELETE ?cascade=true ФИЗИЧЕСКИ стирает сотрудников поддерева,
# должности, связи подчинения и PMO-членства. Это не «справочник, открытый
# всем намеренно» (как чтение — оно open и остаётся), а пробел, унаследованный
# при переносе из FastAPI. Гейт здесь не отбирает ничего, чем кто-то
# пользовался: единственный путь к записи отделов из интерфейса — диалог
# создания сотрудника на кадровом экране /hr/employees
# (frontend/src/components/hr/EmployeeFormDialog.tsx), который и так под
# hr:read, а создание сотрудника требует старшего кадрового уровня;
# update/delete отделов интерфейс не зовёт вовсе. Уровни — по общему правилу:
# create/update → write, delete → admin (каскад необратим).
@api_view(methods=("POST",), auth="jwt", body=schemas.DepartmentCreate, status=201, module="hr", level="write")
def _create_department(request, data: schemas.DepartmentCreate):
    try:
        dep = svc.create_department(data)
    except svc.DepartmentNotFound:
        # parent_id указывает на несуществующий отдел
        return json_error("Department not found", 404)
    except svc.DepartmentNameTaken as exc:
        return json_error(exc.detail, 409)
    return svc.serialize(dep)


def departments_collection(request):
    if request.method == "GET":
        return _list_departments(request)
    if request.method == "POST":
        return _create_department(request)
    return json_error("Method Not Allowed", 405)


# ── /departments/tree ───────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def department_tree(request):
    return svc.get_tree()


# ── /departments/{id}/ — детальный ресурс ───────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _get_department(request, department_id: int):
    try:
        return svc.serialize(svc.get_department(department_id))
    except svc.DepartmentNotFound:
        return json_error("Department not found", 404)


# Гейт — см. комментарий над _create_department (осознанное исключение).
@api_view(methods=("PUT", "PATCH"), auth="jwt", body=schemas.DepartmentUpdate, module="hr", level="write")
def _update_department(request, department_id: int, data: schemas.DepartmentUpdate):
    try:
        return svc.serialize(svc.update_department(department_id, data))
    except svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except svc.DepartmentNameTaken as exc:
        return json_error(exc.detail, 409)


# Гейт — см. комментарий над _create_department; здесь admin, потому что
# ?cascade=true необратимо стирает сотрудников/должности/связи поддерева.
@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_department(request, department_id: int):
    try:
        svc.delete_department(department_id, cascade=_wants_cascade(request))
    except svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except svc.DepartmentHasSystemPositions as exc:
        # Системные должности защищены от удаления — они могут быть в маршрутах
        # согласования и их удаление привело бы к невалидным ссылкам.
        return json_error(exc.detail, 409)
    except svc.DepartmentHasDependents as exc:
        # СТРУКТУРНЫЙ detail (объект, не строка) — по нему фронт рисует
        # точное подтверждение и повторяет запрос с cascade=true.
        return json_error(exc.detail, 409)
    return HttpResponse(status=204)


def department_detail(request, department_id: int):
    if request.method == "GET":
        return _get_department(request, department_id=department_id)
    if request.method in ("PUT", "PATCH"):
        # PUT — задокументированный контракт исходника; PATCH — то, что реально
        # шлёт фронт (frontend/src/api/hr.ts::updateDepartment) и на чём сейчас
        # получает 405. Регистрируем оба: строго аддитивно, PUT не меняется.
        return _update_department(request, department_id=department_id)
    if request.method == "DELETE":
        return _delete_department(request, department_id=department_id)
    return json_error("Method Not Allowed", 405)


# ── /departments/{id}/children и /{id}/employees ────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def department_children(request, department_id: int):
    try:
        return svc.get_children(department_id)
    except svc.DepartmentNotFound:
        return json_error("Department not found", 404)


@api_view(methods=("GET",), auth="jwt")
def department_employees(request, department_id: int):
    try:
        return svc.get_employees(department_id)
    except svc.DepartmentNotFound:
        return json_error("Department not found", 404)


# ═══════════════════════════════════════════════════════════════════════════
#  /positions/* — порт services/hr/app/api/v1/positions.py
# ═══════════════════════════════════════════════════════════════════════════
#
# Статический каталог — отдаётся UI, чтобы админы могли собрать матрицу прав
# должности (``PositionIn.permissions``), не хардкодя строки во фронте.
# Дословный порт _PERMISSION_CATALOG из роутера исходника. С задачи 9 блока I
# ключи ``hr.*`` отсюда НЕ проверяются как матрица должности: права считает
# ``apps.hr.rbac`` по узлам ``apps.access`` (каждый ключ раскрывается в
# узел+признаки через ``legacy_roles.KEY_TO_NODE``); ``hr_level``/
# ``level_presets`` — UI-пресет и явный оверрайд для эвристики переноса
# (``apps.hr.access.classify_hr_level``). Живой смысл у колонки остался
# ровно один — ключи ``contracts.*`` (Ruling B задачи 9).
_PERMISSION_CATALOG = {
    "hr_levels": [
        {"value": "junior", "label": "Junior", "description": "Просмотр своих данных и базовых справочников"},
        {"value": "middle", "label": "Middle", "description": "Редактирование данных в рамках своего отдела"},
        {"value": "senior", "label": "Senior", "description": "Полный просмотр + создание сотрудников"},
        {"value": "lead",   "label": "Lead",   "description": "Полный доступ ко всем HR-функциям"},
    ],
    "permissions": [
        {"key": "hr.employees.view",    "label": "Просмотр сотрудников",   "description": None, "group": "Сотрудники"},
        {"key": "hr.employees.create",  "label": "Создание сотрудников",   "description": None, "group": "Сотрудники"},
        {"key": "hr.employees.edit",    "label": "Редактирование данных",  "description": None, "group": "Сотрудники"},
        {"key": "hr.employees.delete",  "label": "Удаление сотрудников",   "description": None, "group": "Сотрудники"},
        {"key": "hr.employees.transfer",  "label": "Переводы",               "description": None, "group": "Сотрудники"},
        {"key": "hr.employees.view.all", "label": "Просмотр всех отделов", "description": None, "group": "Сотрудники"},
        {"key": "hr.users.list",         "label": "Список платформенных аккаунтов", "description": None, "group": "Аккаунты"},
        {"key": "hr.users.manage",       "label": "Управление аккаунтами",          "description": None, "group": "Аккаунты"},
        {"key": "hr.identity.view",      "label": "Заявки на изменение — просмотр",  "description": "Очередь правок имени, телефона и био, ожидающих подтверждения владельцем.", "group": "Аккаунты"},
        {"key": "hr.identity.manage",    "label": "Заявки на изменение — управление", "description": "Назначение подтверждающего.", "group": "Аккаунты"},
        {"key": "hr.identity.force",     "label": "Менять данные без подтверждения", "description": "Имя, телефон, био и аватар записываются в карточку сразу, минуя подтверждение владельцем учётной записи. Ожидающая заявка по этим полям при этом снимается.", "group": "Аккаунты"},

        {"key": "hr.departments.view",  "label": "Просмотр отделов",       "description": None, "group": "Отделы"},
        {"key": "hr.departments.edit",  "label": "Редактирование отделов", "description": None, "group": "Отделы"},

        {"key": "hr.positions.view",    "label": "Просмотр должностей",    "description": None, "group": "Должности"},
        {"key": "hr.positions.edit",    "label": "Редактирование должностей", "description": None, "group": "Должности"},

        {"key": "hr.documents.view",    "label": "Просмотр документов",    "description": None, "group": "Документы"},
        {"key": "hr.documents.manage",  "label": "Управление документами", "description": None, "group": "Документы"},

        {"key": "hr.reports.view",      "label": "Просмотр отчётности",    "description": None, "group": "Отчёты"},

        {"key": "hr.card.financial.view", "label": "Финансы — просмотр", "description": None, "group": "Карточка"},
        {"key": "hr.card.financial.edit", "label": "Финансы — изменение", "description": None, "group": "Карточка"},
        {"key": "hr.card.personal.view",  "label": "Личные данные — просмотр", "description": None, "group": "Карточка"},
        {"key": "hr.card.personal.edit",  "label": "Личные данные — изменение", "description": None, "group": "Карточка"},
        {"key": "hr.card.groups.view",    "label": "Образование/стаж/семья — просмотр", "description": None, "group": "Карточка"},
        {"key": "hr.card.groups.edit",    "label": "Образование/стаж/семья — изменение", "description": None, "group": "Карточка"},

        {"key": "hr.calendar.view",   "label": "Календарь — просмотр",  "description": None, "group": "Календарь"},
        {"key": "hr.calendar.manage", "label": "Календарь — управление", "description": None, "group": "Календарь"},

        {"key": "hr.staffing.view",   "label": "Штатное расписание — просмотр",  "description": None, "group": "Штатное расписание"},
        {"key": "hr.staffing.manage", "label": "Штатное расписание — управление", "description": None, "group": "Штатное расписание"},

        {"key": "contracts.advance_payment.record_payment", "label": "Оформление предоплат", "description": "Загрузка платёжного поручения и номера проводки после согласования", "group": "Договоры"},
    ],
    "level_presets": {lvl: sorted(keys) for lvl, keys in LEVEL_PRESETS.items()},
}


def _query_error(exc: ValidationError) -> JsonResponse:
    return JsonResponse({"detail": json.loads(exc.json())}, status=422)


# ── /positions/ — коллекция (литеральные роуты — ДО /{id}/) ─────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_positions(request):
    try:
        query = schemas.PositionListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    items, total = pos_svc.list_positions(page=query.page, limit=query.limit)
    return pos_svc.paginate(
        [pos_svc.serialize(p) for p in items], total=total, page=query.page, limit=query.limit,
    )


@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.PositionCreate, status=201, module="hr", level="admin")
def _create_position(request, data: schemas.PositionCreate):
    try:
        pos = pos_svc.create_position(data)
    except (pos_svc.TitleTaken, pos_svc.WeightTaken, pos_svc.LevelFull) as exc:
        return json_error(exc.detail, 409)
    except pos_svc.LevelWeightMismatch as exc:
        return json_error(exc.detail, 422)
    return pos_svc.serialize(pos)


def positions_collection(request):
    if request.method == "GET":
        return _list_positions(request)
    if request.method == "POST":
        return _create_position(request)
    return json_error("Method Not Allowed", 405)


# ── /positions/levels/ — пороги уровней (ДО /{id}/) ──────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_level_thresholds(request):
    return [pos_svc.serialize_threshold(t) for t in pos_svc.list_thresholds()]


@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.LevelThresholdCreate, status=201, module="hr", level="admin")
def _create_level_threshold(request, data: schemas.LevelThresholdCreate):
    try:
        threshold = pos_svc.create_threshold(data, actor_user_id=request.token.user_id)
    except (
        pos_svc.ThresholdExists,
        pos_svc.ThresholdRangeOverlap,
        pos_svc.LevelRangeUnavailable,
    ) as exc:
        return json_error(exc.detail, 409)
    except pos_svc.ThresholdRangeInvalid as exc:
        return json_error(exc.detail, 422)
    return pos_svc.serialize_threshold(threshold)


def level_thresholds_collection(request):
    if request.method == "GET":
        return _list_level_thresholds(request)
    if request.method == "POST":
        return _create_level_threshold(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", admin=True, body=schemas.LevelThresholdUpdate, module="hr", level="admin")
def _update_level_threshold(request, level_number: int, data: schemas.LevelThresholdUpdate):
    try:
        threshold = pos_svc.update_threshold(level_number, data, actor_user_id=request.token.user_id)
    except pos_svc.ThresholdRangeOverlap as exc:
        return json_error(exc.detail, 409)
    except pos_svc.ThresholdRangeInvalid as exc:
        return json_error(exc.detail, 422)
    return pos_svc.serialize_threshold(threshold)


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _delete_level_threshold(request, level_number: int):
    pos_svc.delete_threshold(level_number, actor_user_id=request.token.user_id)
    return HttpResponse(status=204)


@api_view(methods=("GET",), auth="jwt")
def next_weight_for_level(request, level_number: int):
    """Свободный вес в конце уровня — подсказка для селекта «Уровень» в UI.

    Считается на сервере, а не на фронте: вес глобально уникален, а список
    должностей фронт грузит страницами (limit<=200), так что «занятые» веса
    он видит не все. Http404 (нет такого порога) отдаёт api_view.
    """
    try:
        return pos_svc.next_weight_for_level(level_number)
    except pos_svc.LevelFull as exc:
        return json_error(exc.detail, 409)


def level_threshold_detail(request, level_number: int):
    if request.method == "PUT":
        return _update_level_threshold(request, level_number=level_number)
    if request.method == "DELETE":
        return _delete_level_threshold(request, level_number=level_number)
    return json_error("Method Not Allowed", 405)


# ── /positions/permissions-catalog/ ───────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def get_permissions_catalog(request):
    return _PERMISSION_CATALOG


# ── /positions/rebalance ──────────────────────────────────────────────────────

@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.PositionRebalanceRequest, module="hr", level="admin")
def rebalance_positions(request, data: schemas.PositionRebalanceRequest):
    # Http404 из rebalance_level (порог не найден) не ловим здесь нарочно —
    # api_view сам превращает его в {"detail": ...} 404 (см. htqweb/http.py).
    # WeightTaken ловим явно: внутренний ребаланс может упереться в коллизию
    # веса (реально при рассинхроне weight/level у строк, вставленных мимо API
    # — сценарий ETL-миграции). Исходник в этом случае отдаёт 409 (HTTPException
    # всплывает глобально); api_view так не умеет, иначе — молчаливый 500.
    try:
        if data.level is not None:
            count = pos_svc.rebalance_level(data.level, actor_user_id=request.token.user_id)
            return {"levels": {data.level: count}, "total": count}
        levels = pos_svc.rebalance_all(actor_user_id=request.token.user_id)
        return {"levels": levels, "total": sum(levels.values())}
    except pos_svc.WeightTaken as exc:
        return json_error(exc.detail, 409)


# ── /positions/{id}/ — детальный ресурс (catch-all — В КОНЦЕ) ────────────────

@api_view(methods=("GET",), auth="jwt")
def _get_position(request, id: int):
    return pos_svc.serialize(pos_svc.get_position(id))


@api_view(methods=("PUT", "PATCH"), auth="jwt", admin=True, body=schemas.PositionUpdate, module="hr", level="admin")
def _update_position(request, id: int, data: schemas.PositionUpdate):
    # PUT — задокументированный контракт исходника; PATCH — то, что реально
    # шлёт фронт (frontend/src/api/hr.ts::updatePosition) — тот же живой
    # 405-баг, что закрыт в departments. Регистрируем оба, строго аддитивно.
    try:
        pos = pos_svc.update_position(id, data, actor_user_id=request.token.user_id)
    except pos_svc.SystemPositionFieldsLocked as exc:
        return json_error(exc.detail, 409)
    except (pos_svc.TitleTaken, pos_svc.WeightTaken, pos_svc.LevelFull) as exc:
        return json_error(exc.detail, 409)
    except (pos_svc.WeightInvalid, pos_svc.LevelWeightMismatch) as exc:
        return json_error(exc.detail, 422)
    return pos_svc.serialize(pos)


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _delete_position(request, id: int):
    try:
        pos_svc.delete_position(id)
    except pos_svc.SystemPositionProtected as exc:
        return json_error(exc.detail, 409)
    return HttpResponse(status=204)


def position_detail(request, id: int):
    if request.method == "GET":
        return _get_position(request, id=id)
    if request.method in ("PUT", "PATCH"):
        return _update_position(request, id=id)
    if request.method == "DELETE":
        return _delete_position(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /positions/{id}/substitutions — матрица замещения (блок E) ────────────────

def _substitution_error(exc: sub_svc.SubstitutionError):
    """Одна точка перевода доменной ошибки в HTTP: каждая ошибка сервиса
    несёт свой status и detail, и дублировать таблицу соответствий в каждой
    вьюхе не нужно."""
    return json_error(exc.detail, exc.status)


@api_view(methods=("GET",), auth="jwt")
def _list_substitutions(request, id: int):
    return [sub_svc.serialize(row) for row in sub_svc.list_for_position(id)]


@api_view(methods=("POST",), auth="jwt", admin=True,
          body=schemas.SubstitutionCreate, status=201, module="hr", level="admin")
def _create_substitution(request, id: int, data: schemas.SubstitutionCreate):
    try:
        row = sub_svc.create(
            position_id=id, substitute_position_id=data.substitute_position_id,
            kind=data.kind, basis=data.basis, note=data.note,
            valid_from=data.valid_from, valid_to=data.valid_to,
        )
    except date_rules.DatesOutOfOrder as exc:
        # 422, а не 500: до правила дат иначе добиралась бы только БД.
        return json_error(str(exc), 422)
    except sub_svc.SubstitutionError as exc:
        return _substitution_error(exc)
    return sub_svc.serialize(row)


def position_substitutions(request, id: int):
    if request.method == "GET":
        return _list_substitutions(request, id=id)
    if request.method == "POST":
        return _create_substitution(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PATCH",), auth="jwt", admin=True, body=schemas.SubstitutionUpdate, module="hr", level="admin")
def _update_substitution(request, sub_id: int, data: schemas.SubstitutionUpdate):
    fields = data.model_dump(exclude_unset=True)
    try:
        row = sub_svc.update(sub_id, **fields)
    except date_rules.DatesOutOfOrder as exc:
        # 422, а не 500: PATCH с одной датой, переворачивающей период,
        # раньше доходил до ck_substitution_dates и падал IntegrityError'ом.
        return json_error(str(exc), 422)
    except sub_svc.SubstitutionError as exc:
        return _substitution_error(exc)
    return sub_svc.serialize(row)


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _delete_substitution(request, sub_id: int):
    try:
        sub_svc.delete(sub_id)
    except sub_svc.SubstitutionError as exc:
        return _substitution_error(exc)
    return HttpResponse(status=204)


def substitution_detail(request, sub_id: int):
    if request.method == "PATCH":
        return _update_substitution(request, sub_id=sub_id)
    if request.method == "DELETE":
        return _delete_substitution(request, sub_id=sub_id)
    return json_error("Method Not Allowed", 405)


# ── /acting-assignments — временные исполнители должностей (БЗО, B1.1) ─────
#
# Назначают АДМ и HR (мастер-план БЗО, D-22): правка — hr:admin, как у
# матрицы замещений; чтение — hr:read.

def _acting_error(exc: acting_svc.ActingError):
    return json_error(exc.detail, exc.status)


def _query_int(request, name: str) -> int | None:
    raw = request.GET.get(name)
    if raw in (None, ""):
        return None
    return int(raw)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_acting(request):
    try:
        position_id = _query_int(request, "position_id")
        employee_id = _query_int(request, "employee_id")
        raw_date = request.GET.get("active_on")
        active_on = datetime.date.fromisoformat(raw_date) if raw_date else None
    except ValueError:
        return json_error(
            "Неверный фильтр: position_id и employee_id — целые числа, active_on — "
            "дата ГГГГ-ММ-ДД.", 422)
    rows = acting_svc.list_assignments(position_id=position_id, employee_id=employee_id,
                                       active_on=active_on)
    return [acting_svc.serialize(row) for row in rows]


@api_view(methods=("POST",), auth="jwt", body=schemas.ActingAssignmentCreate, status=201,
          module="hr", level="admin")
def _create_acting(request, data: schemas.ActingAssignmentCreate):
    try:
        row = acting_svc.create(**data.model_dump(), assigned_by_id=request.token.user_id)
    except acting_svc.ActingError as exc:
        return _acting_error(exc)
    return acting_svc.serialize(row)


def acting_collection(request):
    if request.method == "GET":
        return _list_acting(request)
    if request.method == "POST":
        return _create_acting(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.ActingAssignmentUpdate,
          module="hr", level="admin")
def _update_acting(request, assignment_id: int, data: schemas.ActingAssignmentUpdate):
    try:
        row = acting_svc.update(assignment_id, **data.model_dump(exclude_unset=True))
    except acting_svc.ActingError as exc:
        return _acting_error(exc)
    return acting_svc.serialize(row)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_acting(request, assignment_id: int):
    try:
        acting_svc.delete(assignment_id)
    except acting_svc.ActingError as exc:
        return _acting_error(exc)
    return HttpResponse(status=204)


def acting_detail(request, assignment_id: int):
    if request.method == "PATCH":
        return _update_acting(request, assignment_id=assignment_id)
    if request.method == "DELETE":
        return _delete_acting(request, assignment_id=assignment_id)
    return json_error("Method Not Allowed", 405)


# ── /positions/{id}/weight ─────────────────────────────────────────────────

@api_view(methods=("PATCH",), auth="jwt", admin=True, body=schemas.PositionWeightUpdate, module="hr", level="admin")
def update_position_weight(request, id: int, data: schemas.PositionWeightUpdate):
    try:
        pos = pos_svc.update_weight(id, data.weight, actor_user_id=request.token.user_id)
    except pos_svc.WeightTaken as exc:
        return json_error(exc.detail, 409)
    except pos_svc.WeightInvalid as exc:
        return json_error(exc.detail, 422)
    return pos_svc.serialize(pos)


# ── /positions/{id}/move ────────────────────────────────────────────────────

@api_view(methods=("PATCH",), auth="jwt", admin=True, body=schemas.PositionMoveRequest, module="hr", level="admin")
def move_position(request, id: int, data: schemas.PositionMoveRequest):
    try:
        pos = pos_svc.move_position(
            id,
            before_position_id=data.before_position_id,
            after_position_id=data.after_position_id,
            target_level=data.target_level,
            actor_user_id=request.token.user_id,
        )
    except pos_svc.MoveValidationError as exc:
        return json_error(exc.detail, 422)
    except pos_svc.WeightTaken as exc:
        # move с fallback на ребаланс уровня (_rebalance_insert) может упереться
        # в коллизию веса с должностью вне уровня — исходник отдаёт 409, а не 500.
        return json_error(exc.detail, 409)
    return pos_svc.serialize(pos)


# ═══════════════════════════════════════════════════════════════════════════
#  /employees/* — порт services/hr/app/api/v1/employees.py (14 из 16
#  эндпойнтов; 2 отложены — users/ GET+POST, ждут apps.users.interface (Р3
#  без S2S), см. растяжку в tests/test_employees_api.py). me/card и
#  {id}/card — раскрыты под-модулем employee_card (EmployeeCard/build_card).
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация здесь — ДВА слоя одной модели (``apps.access``, блок I):
# вход в ручку решает гейт ``api_view(module="hr", level=…)`` (уровень
# модуля), конкретное ДЕЙСТВИЕ — проверка узла реестра через
# ``rbac.resolve(request).has(<ключ>)`` (``apps/hr/rbac.py``: ключ →
# узел + признаки по ``legacy_roles.KEY_TO_NODE``, той же таблице, которой
# засеяны роли). Тексты 403 — те же, что у роутера исходника ("Senior HR
# access required", "CO HR access required", "HR write access required",
# "Transferring, changing position..."): контракт с фронтом не менялся.
# Область «свой отдел / вся компания» — ``access.can_see_department`` /
# ``access.scope`` из области выданной роли, не из карточки вызывающего.


def _require_visible_employee(id: int, access: rbac.NodeAccess):
    """Порт ``_require_visible_employee`` роутера исходника.

    404 "Employee not found" (НЕ 403) для чужого отдела — намеренно: не
    раскрываем существование сотрудника вне своего скоупа. Оба случая
    (не существует / не виден) дают идентичный detail, поэтому объединены в
    одно исключение.
    """
    employee = emp_svc.get_employee(id)
    if not access.can_see_department(employee.department_id):
        raise emp_svc.EmployeeNotFound
    return employee


# ``GET /employees/hr-level/`` удалена задачей 9 блока I: свой кадровый
# уровень и область вызывающий узнаёт из ``/api/access/v1/me`` (единственный
# потребитель — ``useHRLevel`` — переведён туда задачей 8), а вторая ручка
# про то же самое была бы вторым источником правды о правах.


# ── /employees/me/ (литеральный роут — ДО /{id}/) ─────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def my_employee(request):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return json_error("Employee profile not found", 404)
    return svc.serialize_employee(employee)


# ── /employees/users/ (литеральный роут — ДО /{id}/) ─────────────────────────
#
# Порт services/hr/app/api/v1/employees.py::list_user_options/
# create_user_option — исходник проксировал user-service (никакого S2S в
# этом монолите); здесь оба зовут apps.users.interface напрямую (Р3, без
# S2S). Форма ответа — HRUserOption исходника: {id, full_name, email,
# first_name, last_name} — username/patronymic, которые interface тоже
# отдаёт, здесь намеренно отброшены (исходник тоже их не выставляет в
# HRUserOption, хотя create_user_option пытается их туда положить —
# pydantic молча игнорирует лишние поля конструктора).

def _serialize_user_option(user: dict) -> dict:
    """Пункт пикера учёток.

    Поля после ``last_name`` — данные для переноса в карточку
    (``users.interface.list_user_prefills``). Через ``.get`` потому, что тем
    же сериализатором отвечает POST этой же ручки, а ``create_user``
    возвращает более узкую option-форму: у только что заведённой учётки
    телефона и не может быть.

    ``employee_id`` отвечает на вопрос, который раньше приходилось решать
    глазами по списку сотрудников, — «у этого пользователя карточка уже
    есть?». ``None`` значит «нет», а не «не проверяли».

    ``bio`` и ``avatar_url`` сюда НЕ входят, хотя источник их отдаёт: они
    нужны для ОДНОГО выбранного пользователя, а список бывает на сотни
    строк. За ними ходят точечно — ``employees/users/<id>/prefill/``
    (``user_prefill`` ниже), и фронт так и делает: из списка он читает
    только ``employee_id``, ``phone`` и ``patronymic``.
    """
    return {
        "id": user["id"],
        "full_name": user["full_name"],
        "email": user["email"],
        "first_name": user.get("first_name", ""),
        "last_name": user.get("last_name", ""),
        "patronymic": user.get("patronymic", ""),
        "phone": user.get("phone", ""),
        "employee_id": user.get("employee_id"),
    }


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_user_options(request):
    """Учётки для пикера «создать сотрудника из пользователя».

    ``?search=`` фильтрует НА СЕРВЕРЕ. Раньше форма тянула справочник
    целиком и искала по нему в браузере — это работало ровно до тех пор,
    пока учёток было меньше сотни.
    """
    access = rbac.resolve(request)
    if not access.has(USERS_LIST):
        return json_error("Senior HR access required", 403)

    search = (request.GET.get("search") or "").strip() or None
    try:
        limit = int(request.GET.get("limit") or 200)
    except (TypeError, ValueError):
        return json_error("limit must be an integer", 422)
    limit = max(1, min(limit, 500))

    users = prefill_svc.annotate_employee_links(
        users_interface.list_user_prefills(search=search, limit=limit)
    )
    return [_serialize_user_option(u) for u in users]


@api_view(methods=("POST",), auth="jwt", body=schemas.HRUserCreateRequest, status=201, module="hr", level="write")
def _create_user_option(request, data: schemas.HRUserCreateRequest):
    access = rbac.resolve(request)
    if not access.has(USERS_MANAGE):
        return json_error("CO HR access required", 403)

    if not data.email or "@" not in data.email:
        return json_error("Email обязателен и должен быть валидным", 422)
    try:
        user = users_interface.create_user(
            email=data.email,
            first_name=data.first_name,
            last_name=data.last_name,
            patronymic=data.patronymic,
            # Жёстко True, не из тела запроса: пароль сгенерирован сервером и
            # показан заводящему открытым текстом, поэтому первый вход обязан
            # заканчиваться сменой. См. докстринг HRUserCreateRequest — поля в
            # схеме нет, чтобы гарантия не зависела от клиента.
            must_change_password=True,
        )
    except (users_interface.DuplicateEmail, users_interface.DuplicateUsername):
        return json_error("Пользователь с такими данными уже существует", 409)

    # Временный пароль — единственный раз, когда он покидает сервер. До этого
    # HR заводил учётку, а войти ею было нечем: пароль генерировался случайным
    # и не показывался никому (см. users.interface.create_user).
    #
    # Добавляется ЗДЕСЬ, а не в ``_serialize_user_option``: тем же
    # сериализатором отвечает GET-список учёток, и пароль в него попасть не
    # должен ни при какой будущей правке.
    return {
        **_serialize_user_option(user),
        "generated_password": user.get("generated_password"),
    }


def employees_users_collection(request):
    if request.method == "GET":
        return _list_user_options(request)
    if request.method == "POST":
        return _create_user_option(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def user_prefill(request, user_id: int):
    """Данные аккаунта для посева формы создания сотрудника.

    Точечная ручка вместо расширения списка: bio и avatar_url нужны ровно в
    момент выбора ОДНОГО пользователя (спека §10).
    """
    access = rbac.resolve(request)
    if not access.has(USERS_LIST):
        return json_error("Senior HR access required", 403)

    profile = users_interface.get_user_profile_for_hr(user_id)
    if profile is None:
        return json_error("User not found", 404)
    return {
        **_serialize_user_option(profile),
        "bio": profile.get("bio", ""),
        "avatar_url": profile.get("avatar_url", ""),
    }


# ── /employees/sources/mailboxes — корпоративные ящики как источник ──────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_mailbox_sources(request):
    """Ящики, из которых можно взять рабочий адрес (и имя, если оно там есть).

    ``?unassigned=1`` — только ничейные: обычный случай «ящик почтовый
    администратор завёл, человека в платформе ещё нет». Выключенная аппка
    mail отдаёт пустой список, а не 503 (см. ``mail.interface``): вкладка
    источника просто пуста, форма сотрудника работает.
    """
    access = rbac.resolve(request)
    if not access.has(USERS_LIST):
        return json_error("Senior HR access required", 403)

    search = (request.GET.get("search") or "").strip()
    unassigned = request.GET.get("unassigned", "").lower() in ("1", "true", "yes")
    return mail_interface.list_mailboxes_brief(
        search=search, limit=200, unassigned_only=unassigned,
    )


# ── /employees/prefill — предпросмотр переноса ───────────────────────────────
#
# Предпросмотр и применение — ДВА вызова, а не один с флагом ``dry_run``:
# человек должен увидеть «было → станет» и снять галочки прежде, чем что-то
# запишется. Причина, по которой это вообще отдельная ручка, а не расширение
# PATCH: PATCH принимает готовые значения, а здесь сервер сам решает, что
# может дать источник, и какие из этих полей конфликтуют с уже заполненными.

def _source_access_error(source_type: str, access):
    """Учётки и ящики — данные людей из соседних аппок, их закрывает то же
    право, что и пикер учёток (``hr.users.list``). Источник «сотрудник» —
    свои же карточки, он закрыт обычной видимостью отдела (ниже)."""
    if source_type in (prefill_svc.SOURCE_USER, prefill_svc.SOURCE_MAILBOX) \
            and not access.has(USERS_LIST):
        return json_error("Senior HR access required", 403)
    return None


def _check_source_visible(source, access):
    """Из чужого отдела шаблон не копируется — 404, как и везде в этом домене."""
    if source.type == prefill_svc.SOURCE_EMPLOYEE:
        _require_visible_employee(source.id, access)


def _prefill_error(exc):
    """Единая раскладка исключений сервиса префилла в коды ответа."""
    if isinstance(exc, prefill_svc.SourceNotFound):
        return json_error("Source not found", 404)
    if isinstance(exc, prefill_svc.UnknownSourceType):
        return json_error("Unknown source type", 422)
    if isinstance(exc, prefill_svc.UserNotFound):
        return json_error("User not found", 422)
    if isinstance(exc, prefill_svc.UserAlreadyLinked):
        return json_error("User account is already linked to another employee", 409)
    if isinstance(exc, emp_svc.EmailAlreadyInUse):
        return json_error("Email already in use", 409)
    if isinstance(exc, emp_svc.DepartmentNotFound):
        return json_error("Department not found", 422)
    if isinstance(exc, emp_svc.PositionNotFound):
        return json_error("Position not found", 422)
    raise exc


_PREFILL_ERRORS = (
    prefill_svc.SourceNotFound, prefill_svc.UnknownSourceType,
    prefill_svc.UserNotFound, prefill_svc.UserAlreadyLinked,
    emp_svc.EmailAlreadyInUse, emp_svc.DepartmentNotFound, emp_svc.PositionNotFound,
)


@api_view(methods=("POST",), auth="jwt", body=schemas.PrefillPreviewRequest, module="hr", level="write")
def employee_prefill_preview(request, data: schemas.PrefillPreviewRequest):
    access = rbac.resolve(request)

    employee = None
    if data.employee_id is None:
        # Карточку ещё создают — право то же, что и на само создание.
        if not access.has(EMPLOYEES_CREATE):
            return json_error("Senior HR access required", 403)
    else:
        if not access.has(EMPLOYEES_EDIT):
            return json_error("HR write access required", 403)
        try:
            employee = _require_visible_employee(data.employee_id, access)
        except emp_svc.EmployeeNotFound:
            return json_error("Employee not found", 404)

    denied = _source_access_error(data.source.type, access)
    if denied is not None:
        return denied

    try:
        _check_source_visible(data.source, access)
        return prefill_svc.preview(employee, data.source.type, data.source.id)
    except emp_svc.EmployeeNotFound:
        return json_error("Source not found", 404)
    except _PREFILL_ERRORS as exc:
        return _prefill_error(exc)


# ── /employees/{id}/prefill/apply — применение отмеченного ───────────────────

@api_view(methods=("POST",), auth="jwt", body=schemas.PrefillApplyRequest, module="hr", level="write")
def employee_prefill_apply(request, id: int, data: schemas.PrefillApplyRequest):
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_EDIT):
        return json_error("HR write access required", 403)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)

    # Отдел и должность через префилл меняются по тому же праву, что и через
    # PATCH (_update_employee выше): иначе «подтянуть данные» стало бы
    # обходным путём для перевода сотрудника.
    if not access.has(EMPLOYEES_TRANSFER) and (set(data.fields) & prefill_svc.TRANSFER_FIELDS):
        return json_error(
            "Transferring, changing position, or terminating requires the transfer permission",
            403,
        )

    denied = _source_access_error(data.source.type, access)
    if denied is not None:
        return denied

    try:
        _check_source_visible(data.source, access)
        employee = prefill_svc.apply_prefill(
            id, data.source.type, data.source.id, data.fields,
            changed_by_id=request.token.user_id,
        )
    except emp_svc.EmployeeNotFound:
        return json_error("Source not found", 404)
    except _PREFILL_ERRORS as exc:
        return _prefill_error(exc)
    return svc.serialize_employee(employee)


# ── /employees/match-suggestions — «кажется, этот человек уже есть» ──────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_match_suggestions(request):
    """Подсказка по мере заполнения формы: похожие учётки и похожие карточки.

    GET, а не POST, хотя параметров много: запрос ничего не меняет и
    вызывается на каждый ввод (с дебаунсом на фронте) — кэшируемость и
    отменяемость здесь важнее компактного тела.
    """
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_CREATE):
        return json_error("Senior HR access required", 403)

    try:
        query = schemas.MatchSuggestQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)

    return prefill_svc.suggest_matches(
        email=query.email, phone=query.phone, first_name=query.first_name,
        last_name=query.last_name, patronymic=query.patronymic,
        exclude_employee_id=query.exclude_employee_id, limit=query.limit,
    )


# ── /employees/import-candidates — учётки без карточки ──────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_import_candidates(request):
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_CREATE):
        return json_error("Senior HR access required", 403)

    try:
        query = schemas.ImportCandidatesQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)

    return prefill_svc.import_candidates(search=query.search, limit=query.limit)


# ── /employees/bulk-import — карточки пачкой ────────────────────────────────

@api_view(methods=("POST",), auth="jwt", body=schemas.BulkImportRequest, module="hr", level="write")
def employee_bulk_import(request, data: schemas.BulkImportRequest):
    """Ответ — 200 с отчётом, а не 201: пачка почти всегда частично успешна,
    и «создано 38, пропущено 2 с причинами» — это результат, а не ошибка."""
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_CREATE):
        return json_error("Senior HR access required", 403)
    if not access.can_see_department(data.department_id):
        return json_error("Department not found", 404)

    try:
        result = prefill_svc.bulk_import(
            user_ids=data.user_ids,
            department_id=data.department_id,
            position_id=data.position_id,
            hire_date=data.hire_date,
            status=data.status,
            changed_by_id=request.token.user_id,
        )
    except _PREFILL_ERRORS as exc:
        return _prefill_error(exc)

    return {
        "created": [svc.serialize_employee(emp) for emp in result["created"]],
        "skipped": result["skipped"],
        "created_count": len(result["created"]),
        "skipped_count": len(result["skipped"]),
    }


# ── /employees/ — коллекция ───────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_employees(request):
    try:
        query = schemas.EmployeeListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)

    access = rbac.resolve(request)

    effective_department_id = query.department_id
    if not access.can_read_all:
        if access.department_id is None or (
            query.department_id is not None and query.department_id != access.department_id
        ):
            return {"items": [], "total": 0, "page": query.page, "pages": 0, "limit": query.limit,
                    "placement_counts": {"all": 0, "office": 0, "site": 0}}
        effective_department_id = access.department_id

    counts: dict = {}
    items, total = emp_svc.list_employees(
        department_id=effective_department_id,
        status=query.status,
        search=query.search,
        page=query.page,
        limit=query.limit,
        placement=query.placement,
        site_id=query.site_id,
        counts=counts,
    )
    pages = (total + query.limit - 1) // query.limit
    # Кто сейчас в отпуске или командировке (24.11) — пачкой на страницу и
    # только тем, кто видит документы отсутствий.
    absent = (absences_svc.current([e.id for e in items], timezone.localdate())
              if absences_svc.visible(access) else {})
    return {
        "items": [{**svc.serialize_employee(e), "absence": absent.get(e.id)} for e in items],
        "total": total,
        "page": query.page,
        "pages": pages,
        "limit": query.limit,
        # Вкладки «Все / ЦО / Объекты» (25.11) — тем же отбором без места работы.
        "placement_counts": counts,
    }


def _apply_card_t2(employee_id: int, patch_model, access) -> None:
    """Пишет секции Т-2, если они пришли в теле. Единственная точка, где
    создание/обновление сотрудника встречается с Т-2.

    Посекционный RBAC не проверяется здесь намеренно — это делает
    ``card_t2_svc.upsert``, единственный владелец карты «секция -> ключи».
    ``PermissionError``/``ValueError`` пробрасываются наружу, где внешняя
    ``transaction.atomic()`` откатывает и сотрудника тоже.
    """
    if patch_model is None:
        return
    patch = patch_model.model_dump(exclude_unset=True)
    if patch:
        card_t2_svc.upsert(employee_id, patch, access)


@api_view(methods=("POST",), auth="jwt", body=schemas.EmployeeCreateRequest, status=201, module="hr", level="write")
def _create_employee(request, data: schemas.EmployeeCreateRequest):
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_CREATE):
        return json_error("Senior HR access required", 403)

    core = schemas.EmployeeCreate.model_validate(data.model_dump(exclude={"card_t2"}))
    try:
        with transaction.atomic():
            employee = emp_svc.create_employee(core, changed_by_id=request.token.user_id)
            _apply_card_t2(employee.id, data.card_t2, access)
    except emp_svc.DepartmentNotFound:
        return json_error("Department not found", 422)
    except emp_svc.PositionNotFound:
        return json_error("Position not found", 422)
    except emp_svc.SiteNotFound:
        return json_error("Site not found", 422)
    except emp_svc.SiteClosed as exc:
        return json_error(exc.detail, 422)
    except emp_svc.EmailAlreadyInUse:
        return json_error("Email already in use", 409)
    except emp_svc.PersonnelNumberTaken as exc:
        return json_error(exc.detail, 409)
    # ``user_id`` в теле запроса раньше писался в модель как есть: несуществующая
    # учётка проходила молча, занятая другим сотрудником всплывала как
    # IntegrityError (500). Теперь сервис проверяет её заранее — здесь только
    # раскладка в коды. Стоят ПЕРЕД ValueError ниже: обе — самостоятельные
    # ветки Exception, и порядок здесь читается как «частное раньше общего».
    except prefill_svc.UserNotFound:
        return json_error("User not found", 422)
    except prefill_svc.UserAlreadyLinked:
        return json_error("User account is already linked to another employee", 409)
    except PermissionError as exc:
        return json_error(str(exc), 403)
    except ValueError as exc:
        return json_error(str(exc), 422)
    return svc.serialize_employee(employee)


def employees_collection(request):
    if request.method == "GET":
        return _list_employees(request)
    if request.method == "POST":
        return _create_employee(request)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/ — детальный ресурс ────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_employee(request, id: int):
    access = rbac.resolve(request)
    try:
        employee = _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    return svc.serialize_employee(employee)


@api_view(methods=("PUT", "PATCH"), auth="jwt", body=schemas.EmployeeUpdateRequest, module="hr", level="write")
def _update_employee(request, id: int, data: schemas.EmployeeUpdateRequest):
    # PUT — задокументированный контракт исходника; PATCH регистрируем тоже
    # (аддитивно), как и в departments/positions.
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_EDIT):
        return json_error("HR write access required", 403)
    try:
        current = _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)

    # Объект — место работы, то есть то же условие, что отдел и должность:
    # меняет его держатель права перевода. Прислан тот же объект — не смена.
    site_changed = "site_id" in data.model_fields_set and data.site_id != current.site_id
    if not access.has(EMPLOYEES_TRANSFER) and (
        data.department_id is not None
        or data.position_id is not None
        or data.termination_date is not None
        or data.status in {"terminated", "suspended", "rejected"}
        or site_changed
    ):
        return json_error(
            "Transferring, changing position, or terminating requires the transfer permission",
            403,
        )

    # exclude_unset: сервис отличает «объект не прислан» от «объект снят»
    # (явный null) по model_fields_set; полный дамп отметил бы все поля
    # присланными, и любое сохранение карточки снимало бы объект.
    core = schemas.EmployeeUpdate.model_validate(
        data.model_dump(exclude={"card_t2"}, exclude_unset=True))
    try:
        with transaction.atomic():
            employee, identity_request = emp_svc.update_employee(
                id, core, changed_by_id=request.token.user_id,
                # Суперпользователь проходит сюда без ролей — identity() в
                # резолвере прав отдаёт ему все признаки узла (wildcard «*»
                # снят вместе со старым HRAccess, is_staff без роли сюда не
                # доходит — 403 на гейте модуля). Это не расширение его
                # власти: решение по заявке он и так принимает сам
                # (identity_request_service.may_decide), обход лишь избавляет
                # от лишнего шага.
                force_identity=access.has(IDENTITY_FORCE))
            _apply_card_t2(id, data.card_t2, access)
    except emp_svc.DepartmentNotFound:
        return json_error("Department not found", 422)
    except emp_svc.PositionNotFound:
        return json_error("Position not found", 422)
    except emp_svc.SiteNotFound:
        return json_error("Site not found", 422)
    except emp_svc.SiteClosed as exc:
        return json_error(exc.detail, 422)
    except emp_svc.EmailAlreadyInUse:
        return json_error("Email already in use", 409)
    except emp_svc.PersonnelNumberTaken as exc:
        return json_error(exc.detail, 409)
    except PermissionError as exc:
        return json_error(str(exc), 403)
    except ValueError as exc:
        return json_error(str(exc), 422)
    payload = svc.serialize_employee(employee)
    if identity_request is not None:
        # Поля идентичности (имя, телефон, био, аватар) не пишутся в карточку
        # сразу — они уходят заявкой владельцу аккаунта. Без этого ключа ответ
        # неотличим от обычного сохранения, и правка выглядит пропавшей:
        # форма закрылась, значение прежнее, ошибки нет.
        from apps.hr.services import identity_request_service

        payload["identity_request"] = identity_request_service.serialize(identity_request)
    return payload


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_employee(request, id: int):
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_DELETE):
        return json_error("CO HR access required", 403)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    try:
        emp_svc.delete_employee(id, changed_by_id=request.token.user_id)
    except emp_svc.EmployeeHasRecords as exc:
        return JsonResponse(
            {"detail": exc.detail, "code": "employee_has_records", "records": exc.records},
            status=409,
        )
    return HttpResponse(status=204)


def employee_detail(request, id: int):
    if request.method == "GET":
        return _get_employee(request, id=id)
    if request.method in ("PUT", "PATCH"):
        return _update_employee(request, id=id)
    if request.method == "DELETE":
        return _delete_employee(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/transfer ────────────────────────────────────────────────

@api_view(methods=("POST",), auth="jwt", body=schemas.EmployeeTransfer, module="hr", level="write")
def transfer_employee(request, id: int, data: schemas.EmployeeTransfer):
    access = rbac.resolve(request)
    if not access.has(EMPLOYEES_TRANSFER):
        return json_error("Senior HR access required", 403)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)

    try:
        employee = emp_svc.transfer_employee(id, data, changed_by_id=request.token.user_id)
    except emp_svc.DepartmentNotFound:
        return json_error("Department not found", 422)
    except emp_svc.PositionNotFound:
        return json_error("Position not found", 422)
    return svc.serialize_employee(employee)


# ── /employees/{id}/history ─────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_history(request, id: int):
    access = rbac.resolve(request)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    return emp_svc.get_history(id)


# ── /employees/{id}/documents ────────────────────────────────────────────────
#
# Порт employees.py::employee_documents (исходник, hr-docs под-модуль): та же
# пара — модульный гейт (``module="hr", level="read"``) + _require_visible_employee
# — что и history выше. Раскрыт после переноса модели Document
# (apps/hr/services/document_service.py) — растяжка
# test_documents_endpoint_todo_is_tracked в test_employees_api.py снята.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_documents(request, id: int):
    access = rbac.resolve(request)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    return doc_svc.list_for_employee(id)


# ── /employees/me/pmos, /employees/{id}/pmos ────────────────────────────────
#
# Порт employees.py::my_pmos/employee_pmos исходника (растяжки
# test_pmo_endpoints_todo_is_tracked в test_employees_api.py сняты теперь,
# когда модель PMO появилась под-модулем pmo). Обе зовут
# ``PMOService.get_employee_pmos`` исходника — здесь pmo_svc.get_employee_pmos
# (см. apps/hr/services/pmo_service.py). Auth — идентична соседям: /me/pmos
# резолвит СВОЙ Employee (как my_employee выше, 404 "Employee profile not
# found" при отсутствии профиля); /{id}/pmos — модульный гейт +
# _require_visible_employee (как history/documents выше).

@api_view(methods=("GET",), auth="jwt")
def my_pmos(request):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return json_error("Employee profile not found", 404)
    return pmo_svc.get_employee_pmos(employee.id)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_pmos(request, id: int):
    access = rbac.resolve(request)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    return pmo_svc.get_employee_pmos(id)


# ── /employees/me/card, /employees/{id}/card ────────────────────────────────
#
# Порт employees.py::my_employee_card/employee_card исходника — РАСКРЫТЫ этим
# под-модулем (модель EmployeeCard появилась, employee_card_service.build_card
# перенесён). ``/me/card`` — БЕЗ модульного гейта, в реестре самообслуживания
# как ``self`` (своя карточка): у вызывающего может не быть ни единой роли
# ``hr.*`` (employee-basic тоже сюда стучится), и ``rbac.NodeAccess.scope``
# тогда честно отвечает ``("none", None)`` вместо исключения — любой со своим
# Employee-профилем видит СВОЮ карточку целиком (email/phone/manager/
# subordinates/pmos — всегда), а Т-2 секции внутри неё (``card["t2"]``)
# гейтятся ПОЛЕВЫМ RBAC card_t2_svc — без единого ``hr.card.*.view`` узла
# получится пустой ``t2: {}``, но не 403 на сам эндпойнт. ``/{id}/card`` —
# под модульным гейтом (``module="hr", level="read"``) + той же
# ``_require_visible_employee``, что history/documents/pmos выше (404
# "Employee not found" за несуществующего/невидимого — приватность, не
# различаем случаи).

@api_view(methods=("GET",), auth="jwt")
def my_employee_card(request):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return json_error("Employee profile not found", 404)
    access = rbac.resolve(request)
    return card_svc.build_card(employee.id, mode="full", access=access)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_card(request, id: int):
    access = rbac.resolve(request)
    try:
        _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    return card_svc.build_card(id, mode="full", access=access)


# ═══════════════════════════════════════════════════════════════════════════
#  /org/* — порт services/hr/app/api/v1/org.py (6 эндпойнтов) + ручная правка
#  руководителей/подчинённых (не порт: employee-relations, department manager)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация writes (``POST/DELETE relations``, ``POST/DELETE
# employee-relations``, ``PUT departments/{id}/manager``) — ИЗМЕНЕНА
# относительно исходного порта: было ``api_view(admin=True)`` (=
# require_hr_write исходника = is_elevated, тот же грубый предикат, что у
# positions/*). Стало — узел реестра ``hr.org``, все четыре признака
# (``legacy_roles.KEY_TO_NODE[ORG_EDIT]`` — полный CRUD над рёбрами дерева)
# через ``_require_permission`` (идиома staffing/*), доступный HR
# senior/lead — решение пользователя: оргструктуру правит HR, а не только
# платформенный админ. Из elevated-токенов (``is_staff``/``is_admin``/
# ``is_superuser``) свободный проход сохраняет только ``is_superuser``
# (``apps.access`` коротит на нём одном — см. ``resolve.flags_for``); голый
# ``is_staff`` без единой роли ``hr.*`` не проходит уже модульный гейт
# (``module="hr", level="write"`` выше) — эта проверка узла лишь повторяет
# отказ, до неё дело не доходит.
#
# ``PUT /org/settings/deletion-strategy`` НАМЕРЕННО остаётся ``admin=True`` —
# это глобальная политика удаления отделов, а не редактирование связей
# подчинения, и её зона ответственности не менялась этой задачей.
#
# reads (``GET tree``, ``GET subordination-matrix``, ``GET employee-relations``,
# ``GET settings/deletion-strategy``) — как и раньше, обычный ``auth="jwt"``.


@api_view(methods=("GET",), auth="jwt")
def org_tree(request):
    try:
        query = schemas.OrgTreeQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return org_service.get_org_tree(
        root_id=query.root_id, depth=query.depth, mode=query.mode, lang=query.lang,
    )


# ── /org/subordination-matrix ────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def org_subordination_matrix(request):
    try:
        query = schemas.OrgMatrixQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return org_service.get_subordination_matrix(unit_id=query.unit_id)


# ── /org/relations — CRUD (позиции) ───────────────────────────────────────────

@api_view(methods=("POST",), auth="jwt", body=schemas.RelationCreate, status=201, module="hr", level="write")
def add_reporting_relation(request, data: schemas.RelationCreate):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.add_relation(
            superior_id=data.superior_position_id,
            subordinate_id=data.subordinate_position_id,
            relation_type=data.relation_type,
            effective_from=data.effective_from,
            effective_to=data.effective_to,
        )
    except org_service.RelationSelfReferential as exc:
        return json_error(exc.detail, 422)
    except org_service.PositionNotFound as exc:
        return json_error(exc.detail, 404)
    except org_service.RelationDuplicate as exc:
        return json_error(exc.detail, 409)
    except org_service.RelationCycle as exc:
        return json_error(exc.detail, 409)
    return org_service.serialize_relation(rel)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def remove_reporting_relation(request, relation_id: int):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        org_service.remove_relation(relation_id)
    except org_service.RelationNotFound as exc:
        return json_error(exc.detail, 404)
    return HttpResponse(status=204)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.RelationTypeUpdate, module="hr", level="write")
def _change_relation_type(request, relation_id: int, data: schemas.RelationTypeUpdate):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.change_relation_type(relation_id, data.relation_type)
    except org_service.RelationNotFound as exc:
        return json_error(exc.detail, 404)
    except org_service.RelationDuplicate as exc:
        return json_error(exc.detail, 409)
    return org_service.serialize_relation(rel)


def org_relation_detail(request, relation_id: int):
    if request.method == "DELETE":
        return remove_reporting_relation(request, relation_id=relation_id)
    if request.method == "PATCH":
        return _change_relation_type(request, relation_id=relation_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", body=schemas.SuperiorSet, module="hr", level="write")
def org_relation_superior(request, data: schemas.SuperiorSet):
    """Атомарно: у должности ровно один руководитель данного типа.

    Заменяет пару DELETE+POST с фронта — см. докстринг
    ``org_service.set_position_superior``.
    """
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.set_position_superior(
            subordinate_id=data.subordinate_id,
            superior_id=data.superior_id,
            relation_type=data.relation_type,
        )
    except org_service.RelationSelfReferential as exc:
        return json_error(exc.detail, 422)
    except org_service.PositionNotFound as exc:
        return json_error(exc.detail, 404)
    except org_service.RelationCycle as exc:
        return json_error(exc.detail, 409)
    # Сняли руководителя — тела нет, но это успех, а не "не найдено".
    return org_service.serialize_relation(rel) if rel is not None else {"detail": None}


# ── /org/employee-relations — CRUD (сотрудники, не порт) ──────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_employee_relations(request):
    try:
        query = schemas.EmployeeRelationQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return org_service.list_employee_relations(
        employee_id=query.employee_id, department_id=query.department_id,
    )


@api_view(methods=("POST",), auth="jwt", body=schemas.EmployeeRelationCreate, status=201, module="hr", level="write")
def _create_employee_relation(request, data: schemas.EmployeeRelationCreate):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.add_employee_relation(
            superior_id=data.superior_employee_id,
            subordinate_id=data.subordinate_employee_id,
            relation_type=data.relation_type,
            note=data.note,
            created_by=request.token.user_id,
        )
    except org_service.EmployeeRelationSelfReferential as exc:
        return json_error(exc.detail, 422)
    except org_service.EmployeeNotFoundForRelation as exc:
        return json_error(exc.detail, 404)
    except org_service.EmployeeNotActiveForRelation as exc:
        return json_error(exc.detail, 422)
    except org_service.EmployeeRelationDuplicate as exc:
        return json_error(exc.detail, 409)
    except org_service.EmployeeAlreadyHasSuperior as exc:
        return json_error(exc.detail, 409)
    except org_service.RelationCycle as exc:
        return json_error(exc.detail, 409)
    return org_service.serialize_employee_relation(rel)


def org_employee_relations_collection(request):
    if request.method == "GET":
        return _list_employee_relations(request)
    if request.method == "POST":
        return _create_employee_relation(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def remove_employee_relation(request, relation_id: int):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        org_service.remove_employee_relation(relation_id, changed_by_id=request.token.user_id)
    except org_service.EmployeeRelationNotFound as exc:
        return json_error(exc.detail, 404)
    return HttpResponse(status=204)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.RelationTypeUpdate, module="hr", level="write")
def _change_employee_relation_type(request, relation_id: int, data: schemas.RelationTypeUpdate):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.change_employee_relation_type(
            relation_id, data.relation_type, changed_by_id=request.token.user_id,
        )
    except org_service.EmployeeRelationNotFound as exc:
        return json_error(exc.detail, 404)
    except org_service.EmployeeRelationDuplicate as exc:
        return json_error(exc.detail, 409)
    except org_service.EmployeeAlreadyHasSuperior as exc:
        return json_error(exc.detail, 409)
    except org_service.RelationCycle as exc:
        return json_error(exc.detail, 409)
    return org_service.serialize_employee_relation(rel)


def org_employee_relation_detail(request, relation_id: int):
    if request.method == "DELETE":
        return remove_employee_relation(request, relation_id=relation_id)
    if request.method == "PATCH":
        return _change_employee_relation_type(request, relation_id=relation_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", body=schemas.SuperiorSet, module="hr", level="write")
def org_employee_relation_superior(request, data: schemas.SuperiorSet):
    """Персональный аналог ``org_relation_superior``.

    Для ``direct`` иначе нельзя в принципе: частичный unique допускает ровно
    одного прямого руководителя, поэтому "создать новую, потом удалить
    старую" невозможно — только снять и поставить в одной транзакции.
    """
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        rel = org_service.set_employee_superior(
            subordinate_id=data.subordinate_id,
            superior_id=data.superior_id,
            relation_type=data.relation_type,
            created_by=request.token.user_id,
        )
    except org_service.EmployeeRelationSelfReferential as exc:
        return json_error(exc.detail, 422)
    except org_service.EmployeeNotFoundForRelation as exc:
        return json_error(exc.detail, 404)
    except org_service.EmployeeNotActiveForRelation as exc:
        return json_error(exc.detail, 422)
    except org_service.RelationCycle as exc:
        return json_error(exc.detail, 409)
    return org_service.serialize_employee_relation(rel) if rel is not None else {"detail": None}


# ── /org/departments/{id}/manager — не порт, закрывает дыру: ─────────────────
# DepartmentUpdate.manager_id нельзя сбросить в null из-за exclude_none-
# семантики PATCH (см. schemas.DepartmentManagerSet).

@api_view(methods=("PUT",), auth="jwt", body=schemas.DepartmentManagerSet, module="hr", level="write")
def org_department_manager(request, department_id: int, data: schemas.DepartmentManagerSet):
    _, err = _require_permission(request, ORG_EDIT)
    if err:
        return err
    try:
        return org_service.set_department_manager(
            department_id, data.employee_id, changed_by_id=request.token.user_id,
        )
    except org_service.OrgDepartmentNotFound as exc:
        return json_error(exc.detail, 404)
    except org_service.EmployeeNotFoundForRelation as exc:
        return json_error(exc.detail, 404)
    except org_service.EmployeeNotActiveForRelation as exc:
        return json_error(exc.detail, 422)


# ── /org/settings/deletion-strategy ────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _get_deletion_strategy(request):
    return {"deletion_strategy": org_service.get_deletion_strategy()}


@api_view(methods=("PUT",), auth="jwt", admin=True, body=schemas.OrgSettingUpdate, module="hr", level="admin")
def _set_deletion_strategy(request, data: schemas.OrgSettingUpdate):
    org_service.set_deletion_strategy(data.deletion_strategy)
    return {"deletion_strategy": data.deletion_strategy}


def org_deletion_strategy(request):
    if request.method == "GET":
        return _get_deletion_strategy(request)
    if request.method == "PUT":
        return _set_deletion_strategy(request)
    return json_error("Method Not Allowed", 405)


# ═══════════════════════════════════════════════════════════════════════════
#  Рекрутинг от задачи (22.11) — /recruitment/settings, /vacancies/*,
#  /applications/*. Логика — apps/hr/recruitment, здесь тонкие диспетчеры.
# ═══════════════════════════════════════════════════════════════════════════
#
# Заявка на подбор — задача «Подбор сотрудника» (apps.tasks): вакансия
# рождается из неё, поэтому POST /vacancies/ — 405 с подсказкой. Все ручки —
# под гейтом модуля ``hr`` с явным уровнем, внутри — узел ``hr.recruitment``
# (access/0034) и область отдела. До 22.11 эти ручки были открыты любому
# вошедшему (реестр самообслуживания, ``open``): анкеты кандидатов с
# телефонами видел любой сотрудник.


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_recruitment_settings(request):
    rec_access.from_request(request).require("view")
    return rec_settings.out()


@api_view(methods=("PUT",), auth="jwt", module="hr", level="write",
          body=schemas.RecruitmentSettingsIn)
def _put_recruitment_settings(request, data: schemas.RecruitmentSettingsIn):
    rec_access.from_request(request).require("delete")
    return rec_settings.update(**{key: getattr(data, key) for key in data.model_fields_set})


def recruitment_settings(request):
    if request.method == "GET":
        return _get_recruitment_settings(request)
    if request.method == "PUT":
        return _put_recruitment_settings(request)
    return json_error("Method Not Allowed", 405)


# ── /vacancies/ ─────────────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_vacancies(request):
    try:
        query = schemas.VacancyListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return rec_vacancies.list_out(rec_access.from_request(request), status=query.status,
                                  department_id=query.department_id, q=query.q)


def vacancies_collection(request):
    if request.method == "GET":
        return _list_vacancies(request)
    if request.method == "POST":
        return json_error("Вакансия открывается задачей «Подбор сотрудника»: руководитель "
                          "ставит её в окне «Создать задачу»", 405)
    return json_error("Method Not Allowed", 405)


def _vacancy_detail_out(ctx, vacancy) -> dict:
    out = rec_vacancies.detail_out(ctx, vacancy)
    out["applications"] = rec_candidates.for_vacancy(ctx, vacancy)
    return out


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_vacancy(request, id: int):
    ctx = rec_access.from_request(request)
    ctx.require("view")
    return _vacancy_detail_out(ctx, rec_vacancies.get_visible(ctx, id))


@api_view(methods=("PUT", "PATCH"), auth="jwt", module="hr", level="write",
          body=schemas.VacancyPatch)
def _update_vacancy(request, id: int, data: schemas.VacancyPatch):
    ctx = rec_access.from_request(request)
    vacancy = rec_vacancies.update(ctx, id, data.model_dump(exclude_unset=True),
                                   request.token.user_id)
    return _vacancy_detail_out(ctx, rec_vacancies.get_visible(ctx, vacancy.id))


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _cancel_vacancy(request, id: int):
    # DELETE и до 22.11 не удалял строку, а закрывал вакансию; теперь это
    # «Отменить» — заявка-задача уходит в «Отменена». Уровень ``admin`` —
    # сознательное исключение №3 блока I (рулинг O), как было.
    rec_vacancies.set_state(rec_access.from_request(request), id, "cancel",
                            request.token.user_id)
    return HttpResponse(status=204)


def vacancy_detail(request, id: int):
    if request.method == "GET":
        return _get_vacancy(request, id=id)
    if request.method in ("PUT", "PATCH"):
        return _update_vacancy(request, id=id)
    if request.method == "DELETE":
        return _cancel_vacancy(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write")
def vacancy_action(request, id: int, action: str):
    """``hold|resume|cancel|close|reopen`` — состояние вакансии и колонка
    задачи заявки; ``claim`` — «Взять в работу»: рекрутер — исполнитель."""
    ctx = rec_access.from_request(request)
    if action == "claim":
        rec_vacancies.claim(ctx, id, request.token.user_id)
    else:
        rec_vacancies.set_state(ctx, id, action, request.token.user_id)
    return _vacancy_detail_out(ctx, rec_vacancies.get_visible(ctx, id))


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def vacancy_applications(request, id: int):
    ctx = rec_access.from_request(request)
    ctx.require("view")
    return rec_candidates.for_vacancy(ctx, rec_vacancies.get_visible(ctx, id))


# ── /applications/ ──────────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_applications(request):
    try:
        query = schemas.ApplicationListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return rec_candidates.list_out(rec_access.from_request(request), vacancy_id=query.vacancy_id,
                                   status=query.status, q=query.q)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write",
          body=schemas.ApplicationIn, status=201)
def _create_application(request, data: schemas.ApplicationIn):
    ctx = rec_access.from_request(request)
    application = rec_candidates.create(ctx, data, request.token.user_id)
    return rec_candidates.detail_out(ctx, rec_candidates.get_visible(ctx, application.id))


def applications_collection(request):
    if request.method == "GET":
        return _list_applications(request)
    if request.method == "POST":
        return _create_application(request)
    return json_error("Method Not Allowed", 405)


# ── /applications/archive/ (литеральный роут — ДО /{id}/) ──────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def applications_archive(request):
    return rec_candidates.archive(rec_access.from_request(request))


# ── /applications/{id}/ ─────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_application(request, id: int):
    ctx = rec_access.from_request(request)
    ctx.require("view")
    return rec_candidates.detail_out(ctx, rec_candidates.get_visible(ctx, id))


@api_view(methods=("PUT", "PATCH"), auth="jwt", module="hr", level="write",
          body=schemas.ApplicationPatch)
def _update_application(request, id: int, data: schemas.ApplicationPatch):
    ctx = rec_access.from_request(request)
    rec_candidates.update(ctx, id, data.model_dump(exclude_unset=True), request.token.user_id)
    return rec_candidates.detail_out(ctx, rec_candidates.get_visible(ctx, id))


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_application(request, id: int):
    # Удаление анкеты — физическое, вместе с резюме и журналом (данные
    # кандидата не копим); ``admin`` — как и до 22.11 (рулинг O блока I).
    rec_candidates.delete(rec_access.from_request(request), id, request.token.user_id)
    return HttpResponse(status=204)


def application_detail(request, id: int):
    if request.method == "GET":
        return _get_application(request, id=id)
    if request.method in ("PUT", "PATCH"):
        return _update_application(request, id=id)
    if request.method == "DELETE":
        return _delete_application(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write",
          body=schemas.ApplicationStageIn)
def application_stage(request, id: int, data: schemas.ApplicationStageIn):
    ctx = rec_access.from_request(request)
    rec_pipeline.change_stage(ctx, id, data, request.token.user_id)
    return rec_candidates.detail_out(ctx, rec_candidates.get_visible(ctx, id))


@api_view(methods=("POST",), auth="jwt", module="hr", level="write",
          body=schemas.ApplicationEmployeeIn)
def application_employee(request, id: int, data: schemas.ApplicationEmployeeIn):
    ctx = rec_access.from_request(request)
    rec_candidates.link_employee(ctx, id, data.employee_id, request.token.user_id)
    return rec_candidates.detail_out(ctx, rec_candidates.get_visible(ctx, id))


# ═══════════════════════════════════════════════════════════════════════════
#  /time-tracking/* — порт services/hr/app/api/v1/time.py (8 эндпойнтов)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация — БУКВАЛЬНО как в исходнике: ВСЕ 8 эндпойнтов, включая
# POST/PUT/DELETE, используют ТОЛЬКО get_current_user (обычный jwt) — ни один
# не зовёт require_hr_write. Странность исходника (тот же паттерн, что и
# recruiting — см. комментарий там), не баг порта: любой залогиненный
# пользователь может создавать/менять/удалять чужие тайм-энтри.
# api_view(auth="jwt") без admin=True на всех 8.
#
# Фронт (frontend/src/api/hr.ts) шлёт POST на голый ``time-tracking/`` (не
# ``time-tracking/entries/``) и PATCH/DELETE на ``time-tracking/{id}/`` (без
# ``entries/``), плюс ``time-tracking/{id}/approve|reject`` — ни один из этих
# путей не определён исходником (нет в app/api/v1/time.py, нет в API.md).
# Вне контракта исходника — НЕ регистрируем (см. отчёт, открытый вопрос).
# Регистрируем ровно 8 эндпойнтов исходника + PATCH аддитивно на
# entries/{id}/ рядом с PUT (тот же приём "защитно, по конвенции", что и в
# остальных под-модулях этой аппки).

@api_view(methods=("GET",), auth="jwt")
def _list_time_entries(request):
    try:
        query = schemas.TimeEntryListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    items, total = time_svc.list_entries(page=query.page, limit=query.limit)
    pages = (total + query.limit - 1) // query.limit
    return {
        "items": [time_svc.serialize(e) for e in items],
        "total": total, "page": query.page, "pages": pages, "limit": query.limit,
    }


def time_tracking_root(request):
    """``GET /time-tracking/`` — алиас /entries/ (порт list_root исходника:
    "The HR Time Tracking page hits the prefix root directly"). Только GET —
    исходник не регистрирует POST на корне."""
    if request.method == "GET":
        return _list_time_entries(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("POST",), auth="jwt", body=schemas.TimeEntryCreate, status=201)
def _create_time_entry(request, data: schemas.TimeEntryCreate):
    # Странность исходника (контракт, не баг): ни create_entry, ни
    # update_entry не проверяют коллизию UniqueConstraint(employee, date,
    # start_time) заранее — дубликат роняет IntegrityError необработанным
    # (ни сервисом, ни роутером исходника), поэтому FastAPI отдаёт 500;
    # здесь — то же самое через общий except Exception в htqweb.http.api_view.
    return time_svc.serialize(time_svc.create_entry(data))


def time_entries_collection(request):
    if request.method == "GET":
        return _list_time_entries(request)
    if request.method == "POST":
        return _create_time_entry(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT", "PATCH"), auth="jwt", body=schemas.TimeEntryUpdate)
def _update_time_entry(request, id: int, data: schemas.TimeEntryUpdate):
    # PUT — задокументированный контракт исходника; PATCH регистрируем тоже
    # (аддитивно), как и во всех остальных под-модулях этой аппки.
    try:
        return time_svc.serialize(time_svc.update_entry(id, data))
    except time_svc.TimeEntryNotFound:
        return json_error("Time entry not found", 404)


# Сознательное исключение №3 блока I (рулинг O финальной волны): до блока
# ручка была голым auth="jwt" — разрушающая операция, открытая любому
# вошедшему. Основание то же, что у удаления отделов (задача 5, рулинг I-2):
# единственный путь из UI — кнопка на экране под hr:read, видимая только
# кадровику с правом писать по всей компании (seeded — hr-senior/hr-lead,
# агрегат модуля admin), поэтому гейт сужает лишь тех, кого UI сюда не
# пускал. Создание/правка того же ресурса остаются open.
@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_time_entry(request, id: int):
    try:
        time_svc.delete_entry(id)
    except time_svc.TimeEntryNotFound:
        return json_error("Time entry not found", 404)
    return HttpResponse(status=204)


def time_entry_detail(request, id: int):
    if request.method in ("PUT", "PATCH"):
        return _update_time_entry(request, id=id)
    if request.method == "DELETE":
        return _delete_time_entry(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt")
def time_daily_report(request):
    try:
        query = schemas.TimeDailyReportQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    day = query.report_date or timezone.localdate()
    return time_svc.daily_report(query.employee_id, day)


@api_view(methods=("GET",), auth="jwt")
def time_weekly_report(request):
    try:
        query = schemas.TimeWeeklyReportQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return time_svc.weekly_report(query.employee_id, query.week_start)


@api_view(methods=("GET",), auth="jwt")
def time_monthly_report(request):
    try:
        query = schemas.TimeMonthlyReportQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return time_svc.monthly_report(query.employee_id, query.year, query.month)


# ═══════════════════════════════════════════════════════════════════════════
#  /staffing/* — порт services/hr/app/api/v1/staffing.py (6 эндпойнтов)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация — fine-grained ПРОВЕРКА УЗЛА (``hr.staffing.view``/
# ``hr.staffing.manage``), а не грубые ворота employees и не
# api_view(admin=True) (positions/org): _require_permission(request, key)
# ниже зовёт ``rbac.resolve(request).has(key)`` — ключ раскрывается в узел
# реестра и набор признаков через ``legacy_roles.KEY_TO_NODE`` (задача 9
# блока I). 403 detail — ТОЧНАЯ строка f"Missing permission: {key}" —
# контракт с фронтом, не меняется.

def _require_permission(request, key: str):
    """None, err — err — готовый json_error(403) если ключа нет у вызывающего."""
    access = rbac.resolve(request)
    if not access.has(key):
        return None, json_error(f"Missing permission: {key}", 403)
    return access, None


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def staffing_occupancy(request):
    _, err = _require_permission(request, STAFFING_VIEW)
    if err:
        return err
    return staffing_svc.occupancy()


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def staffing_summary(request):
    _, err = _require_permission(request, STAFFING_VIEW)
    if err:
        return err
    return staffing_svc.payroll_summary()


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_staffing_lines(request):
    _, err = _require_permission(request, STAFFING_VIEW)
    if err:
        return err
    try:
        query = schemas.StaffingListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return [staffing_svc.line_out(line) for line in staffing_svc.list_lines(query.department_id)]


@api_view(methods=("POST",), auth="jwt", body=schemas.StaffingLineIn, status=201, module="hr", level="write")
def _create_staffing_line(request, data: schemas.StaffingLineIn):
    _, err = _require_permission(request, STAFFING_MANAGE)
    if err:
        return err
    try:
        line = staffing_svc.create_line(data.model_dump())
    except staffing_svc.StaffingRefNotFound as exc:
        return json_error(exc.detail, 422)
    return staffing_svc.line_out(line)


def staffing_lines_collection(request):
    if request.method == "GET":
        return _list_staffing_lines(request)
    if request.method == "POST":
        return _create_staffing_line(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", body=schemas.StaffingLineIn, module="hr", level="write")
def _update_staffing_line(request, line_id: int, data: schemas.StaffingLineIn):
    # Исходник регистрирует ТОЛЬКО PUT здесь (нет отдельной Update-схемы —
    # StaffingLineIn используется и для create, и для update, тело всегда
    # ПОЛНОЕ). Фронт (frontend/src/api/hr.ts) не шлёт PATCH на /staffing/{id}
    # — в отличие от departments/positions/employees/vacancies/applications/
    # time-tracking, здесь НЕТ живого мисматча, поэтому PATCH не регистрируем.
    _, err = _require_permission(request, STAFFING_MANAGE)
    if err:
        return err
    try:
        line = staffing_svc.update_line(line_id, data.model_dump())
    except staffing_svc.StaffingLineNotFound:
        return json_error("Staffing line not found", 404)
    except staffing_svc.StaffingRefNotFound as exc:
        return json_error(exc.detail, 422)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return staffing_svc.line_out(line)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_staffing_line(request, line_id: int):
    _, err = _require_permission(request, STAFFING_MANAGE)
    if err:
        return err
    try:
        staffing_svc.delete_line(line_id)
    except staffing_svc.StaffingLineNotFound:
        return json_error("Staffing line not found", 404)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return HttpResponse(status=204)


def staffing_line_detail(request, line_id: int):
    if request.method == "PUT":
        return _update_staffing_line(request, line_id=line_id)
    if request.method == "DELETE":
        return _delete_staffing_line(request, line_id=line_id)
    return json_error("Method Not Allowed", 405)


# ═══════════════════════════════════════════════════════════════════════════
#  /personnel-history/* — порт services/hr/app/api/v1/personnel_history.py
#  (4 эндпойнта)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация (решение контроллера): reads = get_current_user исходника ->
# auth="jwt"; writes = require_hr_write исходника (is_elevated) ->
# api_view(admin=True) — ровно та же пара, что у departments/positions/org.
# Фронт (frontend/src/pages/hr/HRHistory.tsx) шлёт PUT на update — совпадает
# с исходником буквально, PATCH не регистрируем (нет живого мисматча).

@api_view(methods=("GET",), auth="jwt")
def _list_personnel_history(request):
    return [ph_svc.serialize(ph) for ph in ph_svc.list_history()]


@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.PersonnelHistoryIn, status=201,
          module="hr", level="admin")
def _create_personnel_history(request, data: schemas.PersonnelHistoryIn):
    try:
        ph = ph_svc.create_history(data, created_by=request.token.user_id)
    except ph_svc.InvalidEventType as exc:
        # 400, НЕ 422 — буквальный порт (роутер исходника поднимает
        # HTTPException(status_code=400, ...) для event_type вне EVENT_TYPES).
        return json_error(exc.detail, 400)
    return ph_svc.serialize(ph)


def personnel_history_collection(request):
    if request.method == "GET":
        return _list_personnel_history(request)
    if request.method == "POST":
        return _create_personnel_history(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", admin=True, body=schemas.PersonnelHistoryIn,
          module="hr", level="admin")
def _update_personnel_history(request, id: int, data: schemas.PersonnelHistoryIn):
    try:
        ph = ph_svc.update_history(id, data)
    except ph_svc.PersonnelHistoryNotFound:
        return json_error("PersonnelHistory not found", 404)
    except ph_svc.InvalidEventType as exc:
        return json_error(exc.detail, 400)
    return ph_svc.serialize(ph)


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _delete_personnel_history(request, id: int):
    try:
        ph_svc.delete_history(id)
    except ph_svc.PersonnelHistoryNotFound:
        return json_error("PersonnelHistory not found", 404)
    return HttpResponse(status=204)


def personnel_history_detail(request, id: int):
    if request.method == "PUT":
        return _update_personnel_history(request, id=id)
    if request.method == "DELETE":
        return _delete_personnel_history(request, id=id)
    return json_error("Method Not Allowed", 405)


# ═══════════════════════════════════════════════════════════════════════════
#  /calendar/* + /employees/{id}/calendar* — порт services/hr/app/api/v1/
#  calendar.py (14 + 6 = 20 эндпойнтов: 14 в router "/calendar", 6 в
#  employee_calendar_router "/employees", оба смонтированы под /api/hr/v1/).
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация /calendar/*, brief-решение (docs/plans/2026-07-20-hr-domain.md):
# ТА ЖЕ схема, что у staffing выше — module-level _VIEW/_MANAGE исходника
# (require_permission("hr.calendar.view")/require_permission(
# "hr.calendar.manage")) -> переиспользуем _require_permission(request, key)
# уже определённую для staffing (буквально та же fine-grained проверка,
# app/auth/hr_access.py::require_permission).
#
# Авторизация /employees/{id}/calendar* — ОТДЕЛЬНАЯ схема исходника
# (_visible() роутера calendar.py): исходник шёл require_hr_access (403 "HR
# access required" при полном отсутствии HR-доступа) -> EmployeeService.
# get_employee + can_see_department (404 "Employee not found" и за
# несуществующего, и за невидимого сотрудника) -> access.has("hr.calendar.
# view"/"manage") (403 "Missing permission: ..."). ``_visible_access`` ниже
# сохраняет второй и третий шаг (``_require_visible_employee`` из employees
# section выше + финальная проверка узла в вызывающей вьюхе); первый шаг с
# задачи 9 блока I делает не он сам, а модульный гейт вызывающей вьюхи
# (``module="hr", level=…``) — без единой роли ``hr.*`` он отверг бы запрос
# раньше, чем тот дошёл бы до ``_visible_access``.
#
# Путь-параметр ``day`` — у исходника это pydantic ``date`` (FastAPI сам
# отдаёт 422 на невалидный формат); Django не имеет встроенного date-
# конвертера пути. Решение брифа: строковый конвертер (``<str:day>``) +
# ручной парсинг в вьюхе (``_parse_day``) — И порядок объявления в urls.py
# (литеральные сегменты ``templates``/``working-days``/``import``/
# ``shift-patterns`` — ДО generic ``<str:day>``, иначе строковый конвертер
# перехватил бы их первым).


def _parse_day(value: str):
    """(date, None) | (None, err) — err готов к возврату (422) на невалидный формат."""
    try:
        return datetime.date.fromisoformat(value), None
    except ValueError:
        return None, json_error(f"Invalid date: {value!r}, expected YYYY-MM-DD", 422)


def _visible_access(request, employee_id: int):
    """(access, None) | (None, err) — порт _visible(employee_id, db,
    current_user) роутера исходника (БЕЗ финальной проверки конкретного
    permission-ключа — её делает вызывающая вьюха, ровно как в исходнике).

    Старая проверка «есть ли кадровый доступ хоть какой-нибудь»
    (``require_hr_access``) снята задачей 9 блока I: у КАЖДОЙ вызывающей
    вьюхи уже стоит модульный гейт (``module="hr", level=…``) — без единой
    роли ``hr.*`` он отверг бы запрос раньше, чем тот сюда дошёл бы, — так
    что отдельно проверять «доступ вообще есть» здесь избыточно."""
    access = rbac.resolve(request)
    try:
        _require_visible_employee(employee_id, access)
    except emp_svc.EmployeeNotFound:
        return None, json_error("Employee not found", 404)
    return access, None


# ── /calendar/templates/ (литеральный сегмент — ДО /calendar/<str:day>) ────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_calendar_templates(request):
    _, err = _require_permission(request, CALENDAR_VIEW)
    if err:
        return err
    return [cal_svc.template_out(t) for t in cal_svc.list_templates()]


@api_view(methods=("POST",), auth="jwt", body=schemas.WeekTemplateIn, status=201, module="hr", level="write")
def _create_calendar_template(request, data: schemas.WeekTemplateIn):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    tmpl = cal_svc.create_template(data.name, data.model_dump()["days"])
    return cal_svc.template_out(tmpl)


def calendar_templates_collection(request):
    if request.method == "GET":
        return _list_calendar_templates(request)
    if request.method == "POST":
        return _create_calendar_template(request)
    return json_error("Method Not Allowed", 405)


# ── /calendar/templates/{id} ────────────────────────────────────────────────

@api_view(methods=("PUT",), auth="jwt", body=schemas.WeekTemplateIn, module="hr", level="write")
def _update_calendar_template(request, template_id: int, data: schemas.WeekTemplateIn):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    try:
        tmpl = cal_svc.update_template(template_id, data.name, data.model_dump()["days"])
    except cal_svc.TemplateNotFound:
        return json_error("Template not found", 404)
    return cal_svc.template_out(tmpl)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_calendar_template(request, template_id: int):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    try:
        cal_svc.delete_template(template_id)
    except cal_svc.TemplateNotFound:
        return json_error("Template not found", 404)
    except cal_svc.CannotDeleteDefaultTemplate:
        return json_error("Cannot delete the default template", 409)
    return HttpResponse(status=204)


def calendar_template_detail(request, template_id: int):
    if request.method == "PUT":
        return _update_calendar_template(request, template_id=template_id)
    if request.method == "DELETE":
        return _delete_calendar_template(request, template_id=template_id)
    return json_error("Method Not Allowed", 405)


# ── /calendar/templates/{id}/default ────────────────────────────────────────

@api_view(methods=("POST",), auth="jwt", module="hr", level="write")
def calendar_template_set_default(request, template_id: int):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    try:
        tmpl = cal_svc.set_default(template_id)
    except cal_svc.TemplateNotFound:
        return json_error("Template not found", 404)
    return cal_svc.template_out(tmpl)


# ── /calendar/working-days ───────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def calendar_working_days(request):
    _, err = _require_permission(request, CALENDAR_VIEW)
    if err:
        return err
    try:
        query = schemas.CalendarWorkingDaysQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return cal_svc.working_days_between(query.start, query.end)


# ── /calendar/import ─────────────────────────────────────────────────────────

@api_view(methods=("POST",), auth="jwt", body=schemas.CalendarImportBody, module="hr", level="write")
def calendar_import_year(request, data: schemas.CalendarImportBody):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    items = [
        {"day": it.day, "day_type": it.day_type, "norm_hours": it.norm_hours, "note": it.note}
        for it in data.root
    ]
    return {"imported": cal_svc.import_year(items)}


# ── GET /calendar/ (год целиком) ─────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def calendar_year(request):
    _, err = _require_permission(request, CALENDAR_VIEW)
    if err:
        return err
    try:
        query = schemas.CalendarYearQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return cal_svc.list_year(query.year)


# ── /calendar/shift-patterns/ ────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_shift_patterns(request):
    _, err = _require_permission(request, CALENDAR_VIEW)
    if err:
        return err
    return [cal_svc.shift_pattern_out(p) for p in cal_svc.list_shift_patterns()]


@api_view(methods=("POST",), auth="jwt", body=schemas.ShiftPatternIn, status=201, module="hr", level="write")
def _create_shift_pattern(request, data: schemas.ShiftPatternIn):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    slots = [s.model_dump() for s in data.slots]
    pat = cal_svc.create_shift_pattern(data.name, slots, holidays_off=data.holidays_off)
    return cal_svc.shift_pattern_out(pat)


def shift_patterns_collection(request):
    if request.method == "GET":
        return _list_shift_patterns(request)
    if request.method == "POST":
        return _create_shift_pattern(request)
    return json_error("Method Not Allowed", 405)


# ── /calendar/shift-patterns/{id} ────────────────────────────────────────────

@api_view(methods=("PUT",), auth="jwt", body=schemas.ShiftPatternIn, module="hr", level="write")
def _update_shift_pattern(request, pattern_id: int, data: schemas.ShiftPatternIn):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    slots = [s.model_dump() for s in data.slots]
    try:
        pat = cal_svc.update_shift_pattern(pattern_id, data.name, slots, data.holidays_off)
    except cal_svc.ShiftPatternNotFound:
        return json_error("Shift pattern not found", 404)
    return cal_svc.shift_pattern_out(pat)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_shift_pattern(request, pattern_id: int):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    try:
        cal_svc.delete_shift_pattern(pattern_id)
    except cal_svc.ShiftPatternNotFound:
        return json_error("Shift pattern not found", 404)
    return HttpResponse(status=204)


def shift_pattern_detail(request, pattern_id: int):
    if request.method == "PUT":
        return _update_shift_pattern(request, pattern_id=pattern_id)
    if request.method == "DELETE":
        return _delete_shift_pattern(request, pattern_id=pattern_id)
    return json_error("Method Not Allowed", 405)


# ── /calendar/{day} — национальный оверрайд (все литералы выше уже
#    объявлены — см. urls.py — поэтому generic <str:day> их не перехватит) ──

@api_view(methods=("PUT",), auth="jwt", body=schemas.CalendarDayIn, module="hr", level="write")
def _put_calendar_override(request, day: str, data: schemas.CalendarDayIn):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    d, err = _parse_day(day)
    if err:
        return err
    o = cal_svc.upsert_day(d, data.day_type, data.norm_hours, data.note)
    return cal_svc.day_override_out(o)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_calendar_override(request, day: str):
    _, err = _require_permission(request, CALENDAR_MANAGE)
    if err:
        return err
    d, err = _parse_day(day)
    if err:
        return err
    cal_svc.delete_override(d)
    return HttpResponse(status=204)


def calendar_day_override_detail(request, day: str):
    if request.method == "PUT":
        return _put_calendar_override(request, day=day)
    if request.method == "DELETE":
        return _delete_calendar_override(request, day=day)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/calendar — employee_calendar_router исходника (6) ──────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_calendar(request, employee_id: int):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_VIEW):
        return json_error(f"Missing permission: {CALENDAR_VIEW}", 403)
    try:
        query = schemas.EmployeeCalendarQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return cal_svc.employee_calendar(employee_id, query.start, query.end)


@api_view(methods=("PUT",), auth="jwt", body=schemas.AssignTemplateIn, module="hr", level="write")
def employee_calendar_template(request, employee_id: int, data: schemas.AssignTemplateIn):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_MANAGE):
        return json_error(f"Missing permission: {CALENDAR_MANAGE}", 403)
    try:
        cal_svc.assign_template(employee_id, data.week_template_id)
    except cal_svc.TemplateNotFound:
        return json_error("Template not found", 404)
    return {"employee_id": employee_id, "week_template_id": data.week_template_id}


@api_view(methods=("PUT",), auth="jwt", body=schemas.AssignShiftIn, module="hr", level="write")
def _assign_employee_shift(request, employee_id: int, data: schemas.AssignShiftIn):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_MANAGE):
        return json_error(f"Missing permission: {CALENDAR_MANAGE}", 403)
    try:
        cal_svc.assign_shift(employee_id, data.shift_pattern_id, data.anchor_date)
    except cal_svc.ShiftPatternNotFound:
        return json_error("Shift pattern not found", 404)
    return {
        "employee_id": employee_id,
        "shift_pattern_id": data.shift_pattern_id,
        "anchor_date": data.anchor_date.isoformat(),
    }


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _unassign_employee_shift(request, employee_id: int):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_MANAGE):
        return json_error(f"Missing permission: {CALENDAR_MANAGE}", 403)
    cal_svc.unassign_shift(employee_id)
    return HttpResponse(status=204)


def employee_shift_detail(request, employee_id: int):
    if request.method == "PUT":
        return _assign_employee_shift(request, employee_id=employee_id)
    if request.method == "DELETE":
        return _unassign_employee_shift(request, employee_id=employee_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PUT",), auth="jwt", body=schemas.EmployeeDayOverrideIn, module="hr", level="write")
def _put_employee_day_override(request, employee_id: int, day: str, data: schemas.EmployeeDayOverrideIn):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_MANAGE):
        return json_error(f"Missing permission: {CALENDAR_MANAGE}", 403)
    d, err = _parse_day(day)
    if err:
        return err
    o = cal_svc.set_employee_day_override(employee_id, d, data.day_type, data.norm_hours, data.note)
    return cal_svc.day_override_out(o)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_employee_day_override(request, employee_id: int, day: str):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CALENDAR_MANAGE):
        return json_error(f"Missing permission: {CALENDAR_MANAGE}", 403)
    d, err = _parse_day(day)
    if err:
        return err
    cal_svc.delete_employee_day_override(employee_id, d)
    return HttpResponse(status=204)


def employee_day_override_detail(request, employee_id: int, day: str):
    if request.method == "PUT":
        return _put_employee_day_override(request, employee_id=employee_id, day=day)
    if request.method == "DELETE":
        return _delete_employee_day_override(request, employee_id=employee_id, day=day)
    return json_error("Method Not Allowed", 405)


# ═══════════════════════════════════════════════════════════════════════════
#  /documents/* — порт services/hr/app/api/v1/documents.py (4 эндпойнта,
#  модель Document / hr_document)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация — БУКВАЛЬНО как в исходнике: ВСЕ 4 эндпойнта (включая POST и
# DELETE) используют только ``get_current_user`` — исходник НЕ зовёт
# ``require_hr_write`` нигде в documents.py (странность, как у recruiting/
# time-core — см. document_service.py докстринг), поэтому ВСЕ 4 —
# ``api_view(auth="jwt")`` без ``admin=True``.

@api_view(methods=("GET",), auth="jwt")
def _list_documents(request):
    try:
        query = schemas.DocumentListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    items, total = doc_svc.list_documents(page=query.page, limit=query.limit)
    return doc_svc.paginate(
        [doc_svc.serialize(d) for d in items], total=total, page=query.page, limit=query.limit,
    )


@api_view(methods=("POST",), auth="jwt", body=schemas.DocumentCreate, status=201,
          module="hr", level="write")
def _upload_document(request, data: schemas.DocumentCreate):
    """JSON-ветка ``POST /documents/`` — раунд правок 1 задачи 6: гейт стоит
    ЗДЕСЬ тоже, а не только на multipart-ветке ниже.

    Обе ветки — ОДНА ручка ``POST /documents/``, диспетчеризуемая по
    ``Content-Type`` (``documents_collection`` ниже) — защита ручки не
    может зависеть от заголовка запроса: не гейтируя эту ветку, задача 6
    отдавала бы обход гейта простой сменой Content-Type на JSON, а гейт,
    который так обходится, хуже отсутствующего (он лжёт следующему
    читателю, что ручка защищена). Сознательное отступление от исходного
    ``auth="jwt"`` без проверки прав, в духе записи отделов задачи 5: из
    интерфейса эта ветка не зовётся вовсе (фронт «Документов» шлёт
    multipart, ради чего и заведена ветка ниже) — она существует для
    прямых клиентов-скриптов, которым можно выдать HR-роль отдельно.
    """
    if doc_svc.legacy_readonly():
        return json_error(doc_svc.READONLY_DETAIL, 409)
    return doc_svc.serialize(doc_svc.create_document(data))


@api_view(methods=("POST",), auth="jwt", status=201, module="hr", level="write")
def _upload_document_multipart(request):
    """multipart-ветка ``POST /documents/`` — файл приходит самим запросом.

    JSON-контракт исходника (``_upload_document``) ждёт уже загруженный
    куда-то файл: ``file_path``/``file_size``/``mime_type``/``uploaded_by``
    приходят от клиента. Фронт HR-«Документов» такого шага не делает и шлёт
    обычную форму с файлом — раньше она разбивалась о JSON-парсер
    (422 ``Invalid JSON``). Разбор формы — как у
    ``_upload_department_file``: POST Django парсит сам в
    ``request.POST``/``request.FILES``.
    """
    # Скоуп ``hr_doc`` в media — restricted (решение Д1): вызывающий домен
    # обязан сам проверить свои права, прежде чем ручаться за запись
    # (``store_file(internal_authorized=True)``). У JSON-ветки исходника
    # проверки нет и мы её туда не добавляем, но здесь без неё ручаться
    # не за что.
    if not rbac.resolve(request).has(EMPLOYEES_EDIT):
        return json_error("HR write access required", 403)
    if doc_svc.legacy_readonly():
        return json_error(doc_svc.READONLY_DETAIL, 409)

    employee_raw = request.POST.get("employee") or request.POST.get("employee_id")
    try:
        employee_id = int(employee_raw)
    except (TypeError, ValueError):
        return json_error({"employee": "field required"}, 422)

    title = (request.POST.get("title") or "").strip()
    if not title:
        return json_error({"title": "field required"}, 422)

    upload = request.FILES.get("file")
    if upload is None:
        return json_error({"file": "field required"}, 422)

    try:
        return doc_svc.create_document_from_upload(
            request.token,
            employee_id=employee_id,
            title=title,
            doc_type=request.POST.get("doc_type") or "other",
            file=upload,
            description=request.POST.get("description", ""),
        )
    except doc_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    except doc_svc.DocumentUploadRejected as exc:
        return json_error(exc.detail, exc.status_code)


def documents_collection(request):
    if request.method == "GET":
        return _list_documents(request)
    if request.method == "POST":
        # Форма с файлом и JSON-контракт живут на одном URL — различаем по
        # Content-Type, как это делает FastAPI разными сигнатурами роутера.
        content_type = (request.content_type or "").lower()
        if content_type.startswith(("multipart/form-data", "application/x-www-form-urlencoded")):
            return _upload_document_multipart(request)
        return _upload_document(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt")
def _get_document(request, id: int):
    try:
        return doc_svc.serialize(doc_svc.get_document(id))
    except doc_svc.DocumentNotFound:
        return json_error("Document not found", 404)


@api_view(methods=("PUT", "PATCH"), auth="jwt", body=schemas.DocumentPatch, module="hr", level="write")
def _patch_document(request, id: int, data: schemas.DocumentPatch):
    """Правка карточки документа — сверх контракта порта (см. схему).

    PUT регистрируем рядом с PATCH: фронт исторически слал именно PUT и
    получал 405, а семантика тут одна — частичное обновление переданных
    полей (та же пара методов, что у employees/positions/time-entries).
    """
    if not rbac.resolve(request).has(EMPLOYEES_EDIT):
        return json_error("HR write access required", 403)
    if doc_svc.legacy_readonly():
        return json_error(doc_svc.READONLY_DETAIL, 409)
    try:
        return doc_svc.patch_document(id, data)
    except doc_svc.DocumentNotFound:
        return json_error("Document not found", 404)


# Сознательное исключение №3 блока I (рулинг O финальной волны): до блока
# ручка была голым auth="jwt" — разрушающая операция, открытая любому
# вошедшему. Основание то же, что у удаления отделов (задача 5, рулинг I-2):
# единственный путь из UI — кнопка на экране под hr:read, видимая только
# кадровику с правом писать по всей компании (seeded — hr-senior/hr-lead,
# агрегат модуля admin), поэтому гейт сужает лишь тех, кого UI сюда не
# пускал. Создание/правка того же ресурса остаются open.
@api_view(methods=("DELETE",), auth="jwt", module="hr", level="admin")
def _delete_document(request, id: int):
    if doc_svc.legacy_readonly():
        return json_error(doc_svc.READONLY_DETAIL, 409)
    try:
        doc_svc.delete_document(id)
    except doc_svc.DocumentNotFound:
        return json_error("Document not found", 404)
    return HttpResponse(status=204)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def documents_state(request):
    """Режим реестра и сколько документов перенесено в личные дела — экрану
    «Документы» и «Архив» (прятать загрузку и правку)."""
    return doc_svc.legacy_state()


def document_detail(request, id: int):
    if request.method == "GET":
        return _get_document(request, id=id)
    if request.method in ("PUT", "PATCH"):
        return _patch_document(request, id=id)
    if request.method == "DELETE":
        return _delete_document(request, id=id)
    return json_error("Method Not Allowed", 405)


# ═══════════════════════════════════════════════════════════════════════════
#  /mongo-documents/* — УДАЛЕНО
# ═══════════════════════════════════════════════════════════════════════════
#  Пять эндпойнтов над ex-Mongo коллекцией hr_documents (решение D6) сняты:
#  Mongo из платформы ушла вместе с FastAPI-поколением, писать в
#  EmployeeDocumentBlob больше нечем (единственный писатель — разовый
#  `manage.py etl_hr`, которому неоткуда читать), а фронт этих путей не
#  звал никогда. Сама модель и таблица оставлены: там могут лежать
#  перенесённые при cutover'е блоба — они видны в django-admin.


# ═══════════════════════════════════════════════════════════════════════════
#  /employees/{id}/card/t2, /employees/{id}/card/groups — порт
#  services/hr/app/api/v1/employee_card.py (4 эндпойнта, отдельный роутер
#  исходника с prefix "/employees" — модель hr_employee_card/EmployeeCard).
#  ``/employees/me/card`` и ``/employees/{id}/card`` (employees.py исходника)
#  живут в секции /employees/* выше, у my_pmos/employee_pmos — это ТА ЖЕ
#  пара эндпойнтов, что в исходнике (build_card целиком, а не только t2).
# ═══════════════════════════════════════════════════════════════════════════
#
# Auth — ``_visible_access`` (определена выше, секция /calendar/*): порт
# ``_visible_employee`` роутера исходника (``EmployeeService.get_employee`` +
# ``can_see_department`` -> 404 "Employee not found"; «есть ли HR-доступ
# вообще» с задачи 9 блока I решает модульный гейт вызывающей вьюхи, не сам
# хелпер — см. докстринг ``_visible_access``) — тот же хелпер, что уже
# используют employee_calendar*, переиспользуется буквально, не дублируется.
#
# Полевой RBAC-гейтинг Т-2 секций (financial/personal) — ВНУТРИ
# ``card_t2_svc.read_sections``/``upsert``
# (``apps/hr/services/employee_card_t2_service.py::_SECTIONS`` — секция
# видна/редактируема ТОЛЬКО при ``access.has(<view|edit_key>)``); вьюха здесь
# не знает об отдельных Т-2-ключах и не решает, что показать — ровно как
# роутер исходника (``EmployeeCardT2Service(db).read_sections(...)``/
# ``.upsert(...)`` без единой permission-проверки в самом роутере). ``groups``
# — единственный permission-ключ на весь ресурс (``hr.card.groups.view``/
# ``hr.card.groups.edit``), проверяется прямо во вьюхе — буквальный порт
# ``if not access.has("hr.card.groups.view"/"edit"): raise 403`` роутера.


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_card_t2(request, employee_id: int):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    return card_t2_svc.read_sections(employee_id, access)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.EmployeeCardT2Patch, module="hr", level="write")
def _patch_card_t2(request, employee_id: int, data: schemas.EmployeeCardT2Patch):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    patch = data.model_dump(exclude_unset=True)
    try:
        return card_t2_svc.upsert(employee_id, patch, access)
    except PermissionError as exc:
        return json_error(str(exc), 403)
    except ValueError as exc:
        return json_error(str(exc), 422)


def card_t2_detail(request, employee_id: int):
    if request.method == "GET":
        return _get_card_t2(request, employee_id=employee_id)
    if request.method == "PATCH":
        return _patch_card_t2(request, employee_id=employee_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_card_groups(request, employee_id: int):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CARD_GROUPS_VIEW):
        return json_error(f"Missing permission: {CARD_GROUPS_VIEW}", 403)
    return groups_svc.read(employee_id)


@api_view(methods=("PUT",), auth="jwt", body=schemas.EmployeeGroupsIn, module="hr", level="write")
def _put_card_groups(request, employee_id: int, data: schemas.EmployeeGroupsIn):
    access, err = _visible_access(request, employee_id)
    if err:
        return err
    if not access.has(CARD_GROUPS_EDIT):
        return json_error(f"Missing permission: {CARD_GROUPS_EDIT}", 403)
    return groups_svc.replace(employee_id, data.model_dump(mode="json"))


def card_groups_detail(request, employee_id: int):
    if request.method == "GET":
        return _get_card_groups(request, employee_id=employee_id)
    if request.method == "PUT":
        return _put_card_groups(request, employee_id=employee_id)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/trainings — обучение с деньгами (учёт ФД, этап C) ────────
#
# Сведения и договор обучения — тот же ключ, что у анкеты Т-2
# (``hr.employees.family``: ``CARD_GROUPS_VIEW``/``CARD_GROUPS_EDIT``); деньги
# и передача в «Начисления» — узел «Зарплата и премия» (``SALARY_NODE``):
# ``view`` видит, ``edit`` пишет (``training_service.Ctx``).

def _training_access(request, employee_id: int, key: str):
    """(employee, ctx) или ошибка: сотрудник вне области — 404, нет ключа — 403."""
    access, err = _visible_access(request, employee_id)
    if err:
        raise training_svc.TrainingError("Employee not found", 404)
    if not access.has(key):
        raise training_svc.TrainingError(f"Missing permission: {key}", 403)
    salary = access.flags_for(SALARY_NODE)
    employee = Employee.objects.select_related("department").get(pk=employee_id)
    return employee, training_svc.Ctx(sees_money="view" in salary, edits_money="edit" in salary)


def _training_body(schema, request) -> dict:
    try:
        parsed = schema.model_validate_json(request.body or b"{}")
    except ValidationError as exc:
        raise training_svc.TrainingError(validation_detail(exc), 422) from None
    return parsed.model_dump(exclude_unset=True)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_trainings(request, employee_id: int):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_VIEW)
    return training_svc.list_out(employee, ctx)


@api_view(methods=("POST",), auth="jwt", status=201, module="hr", level="write")
def _create_training(request, employee_id: int):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_EDIT)
    training = training_svc.create(employee, _training_body(schemas.TrainingIn, request), ctx,
                                   user_id=request.token.user_id)
    return training_svc.one_out(training, ctx)


def employee_trainings(request, employee_id: int):
    if request.method == "GET":
        return _list_trainings(request, employee_id=employee_id)
    if request.method == "POST":
        return _create_training(request, employee_id=employee_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PATCH",), auth="jwt", module="hr", level="write")
def _patch_training(request, employee_id: int, training_id: int):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_EDIT)
    training = training_svc.update(employee, training_id,
                                   _training_body(schemas.TrainingPatch, request), ctx)
    return training_svc.one_out(training, ctx)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _delete_training(request, employee_id: int, training_id: int):
    employee, _ctx = _training_access(request, employee_id, CARD_GROUPS_EDIT)
    training_svc.delete(employee, training_id)
    return HttpResponse(status=204)


def employee_training_detail(request, employee_id: int, training_id: int):
    if request.method == "PATCH":
        return _patch_training(request, employee_id=employee_id, training_id=training_id)
    if request.method == "DELETE":
        return _delete_training(request, employee_id=employee_id, training_id=training_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write")
def employee_training_refresh_invoice(request, employee_id: int, training_id: int):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_VIEW)
    if not ctx.sees_money:
        raise training_svc.TrainingError(f"Missing permission: {SALARY_NODE} (view)", 403)
    return training_svc.one_out(training_svc.refresh_invoice(employee, training_id), ctx)


@api_view(methods=("POST",), auth="jwt", body=schemas.TrainingPayrollIn,
          module="hr", level="write")
def _hand_over_training(request, employee_id: int, training_id: int,
                        data: schemas.TrainingPayrollIn):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_EDIT)
    month = datetime.date(int(data.month[:4]), int(data.month[5:7]), 1)
    training = training_svc.hand_over(employee, training_id, ctx,
                                      purpose=training_svc.PURPOSES[data.purpose], month=month,
                                      user_id=request.token.user_id)
    return training_svc.one_out(training, ctx)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _withdraw_training(request, employee_id: int, training_id: int):
    employee, ctx = _training_access(request, employee_id, CARD_GROUPS_EDIT)
    purpose = training_svc.PURPOSES.get(request.GET.get("purpose", ""))
    if purpose is None:
        raise training_svc.TrainingError("Укажите purpose=reimbursement или purpose=refund")
    training = training_svc.withdraw(employee, training_id, ctx, purpose=purpose,
                                     user_id=request.token.user_id)
    return training_svc.one_out(training, ctx)


def employee_training_payroll(request, employee_id: int, training_id: int):
    if request.method == "POST":
        return _hand_over_training(request, employee_id=employee_id, training_id=training_id)
    if request.method == "DELETE":
        return _withdraw_training(request, employee_id=employee_id, training_id=training_id)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/personnel-file — личное дело ─────────────────────────────
#
# Вход — гейт модуля (read на чтение, write на правку), затем область
# сотрудника (``_require_visible_employee``: чужой отдел — 404, как у
# карточки) и узел ``hr.personnel_file`` (``access/0030``). Файлы дела — на
# панели ``/api/files/v1/hr.employee/<id>/files/`` (``apps/hr/file_owners.py``)
# с теми же правами; здесь — чек-лист, реквизиты дела и строки описи.

def _personnel_file_access(request, employee_id: int, flag: str):
    """(access, employee, None) | (None, None, err)."""
    access = rbac.resolve(request)
    try:
        employee = _require_visible_employee(employee_id, access)
    except emp_svc.EmployeeNotFound:
        return None, None, json_error("Employee not found", 404)
    if flag not in access.flags_for(PERSONNEL_FILE_NODE):
        return None, None, json_error(
            f"Missing permission: {PERSONNEL_FILE_NODE} ({flag})", 403)
    return access, employee, None


def _sensitive_visible(access: rbac.NodeAccess) -> bool:
    return "view" in access.flags_for(PASSPORT_NODE)


def _personnel_file_payload(access: rbac.NodeAccess, employee) -> dict:
    return pf_svc.build(
        employee, can_edit="edit" in access.flags_for(PERSONNEL_FILE_NODE),
        sensitive_visible=_sensitive_visible(access))


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_personnel_file(request, id: int):
    access, employee, err = _personnel_file_access(request, id, "view")
    if err:
        return err
    return _personnel_file_payload(access, employee)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.PersonnelFilePatch,
          module="hr", level="write")
def _patch_personnel_file(request, id: int, data: schemas.PersonnelFilePatch):
    access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        pf_svc.update(employee, data.model_dump(exclude_unset=True))
    except pf_svc.PersonnelFileError as exc:
        return json_error(exc.detail, exc.status)
    return _personnel_file_payload(access, employee)


def personnel_file_detail(request, id: int):
    if request.method == "GET":
        return _get_personnel_file(request, id=id)
    if request.method == "PATCH":
        return _patch_personnel_file(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.PersonnelFileEntryPatch,
          module="hr", level="write")
def personnel_file_entry_detail(request, id: int, entry_id: int,
                                data: schemas.PersonnelFileEntryPatch):
    access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        entry = pf_svc.update_entry(employee, entry_id, data.model_dump(exclude_unset=True),
                                    sensitive_visible=_sensitive_visible(access))
    except pf_svc.PersonnelFileError as exc:
        return json_error(exc.detail, exc.status)
    return pf_svc.entry_out(entry)


# ── /employees/{id}/personnel-file/<действие> — закрытие и архив (этап 5) ────
#
# Ручные действия кадровика с правом ``edit`` на деле: закрыть (после
# увольнения), открыть заново, изъять документы временного хранения,
# передать в архив и отменить передачу. Правила — ``personnel_file/archive.py``;
# ответ — всё дело, как у PATCH.

@api_view(methods=("POST",), auth="jwt", body=schemas.PersonnelFileActionIn,
          module="hr", level="write")
def personnel_file_action(request, id: int, action: str, data: schemas.PersonnelFileActionIn):
    access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        if action == "close":
            pf_archive.close(employee, data.on)
        elif action == "reopen":
            pf_archive.reopen(employee)
        elif action == "extract":
            pf_archive.extract(employee, data.on)
        elif action == "archive":
            pf_archive.hand_over(employee, data.on)
        elif action == "unarchive":
            pf_archive.take_back(employee)
        else:
            return json_error("Not Found", 404)
    except pf_svc.PersonnelFileError as exc:
        return json_error(exc.detail, exc.status)
    return _personnel_file_payload(access, employee)


# ── /employees/{id}/personnel-file/<бланк>.xlsx — обложка, опись, заверитель ─
#
# Обложку печатает любой, кто видит дело (её заводят при открытии дела), но
# число листов на ней — только при праве на паспортные данные. Опись и
# лист-заверитель перечисляют и считают ВСЕ документы дела, включая
# чувствительные, поэтому без этого права — 403, а не опись с пропусками.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def personnel_file_export(request, id: int, doc: str):
    access, employee, err = _personnel_file_access(request, id, "view")
    if err:
        return err
    sensitive = _sensitive_visible(access)
    if doc == "cover":
        return pf_exports.cover(employee, sensitive_visible=sensitive)
    if doc not in ("inventory", "certification"):
        return json_error("Not Found", 404)
    if not sensitive:
        return json_error(
            "Опись и лист-заверитель для архива выгружает кадровик с правом на паспортные "
            "данные: в них входят все документы дела, в том числе скрытые от вас.", 403)
    if doc == "inventory":
        return pf_exports.inventory(employee)
    return pf_exports.certification(employee)


# ── /personnel-files — реестр личных дел (пункт меню «Личные дела») ──────────
#
# Та же область, что у списка сотрудников (``_list_employees``): без области
# «вся компания» — только свой отдел, без отдела — пусто. Уволенные в реестре
# остаются: их дела хранятся (75 лет), фильтрует экран.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def personnel_files_registry(request):
    from .models import Employee

    access = rbac.resolve(request)
    if "view" not in access.flags_for(PERSONNEL_FILE_NODE):
        return json_error(f"Missing permission: {PERSONNEL_FILE_NODE} (view)", 403)
    employees = pf_svc.registry_queryset(
        Employee.objects.filter(is_deleted=False).order_by("last_name", "first_name", "id"))
    if not access.can_read_all:
        if access.department_id is None:
            return []
        employees = employees.filter(department_id=access.department_id)
    return pf_svc.registry(employees, sensitive_visible=_sensitive_visible(access))


# ── /personnel-files/journal.xlsx — журнал учёта личных дел ──────────────────
#
# Та же область, что у реестра: без области «вся компания» — свой отдел.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def personnel_files_journal(request):
    from .models import Employee

    access = rbac.resolve(request)
    if "view" not in access.flags_for(PERSONNEL_FILE_NODE):
        return json_error(f"Missing permission: {PERSONNEL_FILE_NODE} (view)", 403)
    employees = Employee.objects.filter(is_deleted=False)
    if not access.can_read_all:
        employees = (employees.filter(department_id=access.department_id)
                     if access.department_id is not None else employees.none())
    return pf_exports.journal(employees)


# ── /personnel-file/settings — состав дела «по решению ТОО» ──────────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_personnel_file_settings(request):
    if "view" not in rbac.resolve(request).flags_for(PERSONNEL_FILE_NODE):
        return json_error(f"Missing permission: {PERSONNEL_FILE_NODE} (view)", 403)
    return pf_svc.settings_out()


@api_view(methods=("PUT",), auth="jwt", body=schemas.PersonnelFileSettingsIn,
          module="hr", level="write")
def _put_personnel_file_settings(request, data: schemas.PersonnelFileSettingsIn):
    if "edit" not in rbac.resolve(request).flags_for(PERSONNEL_FILE_NODE):
        return json_error(f"Missing permission: {PERSONNEL_FILE_NODE} (edit)", 403)
    try:
        return pf_svc.update_settings(data.model_dump())
    except pf_svc.PersonnelFileError as exc:
        return json_error(exc.detail, exc.status)


def personnel_file_settings(request):
    if request.method == "GET":
        return _get_personnel_file_settings(request)
    if request.method == "PUT":
        return _put_personnel_file_settings(request)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/military — воинский учёт (раздел Т-2) ────────────────────
#
# Свой узел ``hr.employees.military`` (``access/0031``): воинский учёт ведёт
# senior/lead, а не каждый, кто видит сотрудника. Область сотрудника — как у
# карточки (чужой отдел — 404).

MILITARY_NODE = "hr.employees.military"
FAMILY_NODE = "hr.employees.family"


def _military_access(request, employee_id: int, flag: str):
    access = rbac.resolve(request)
    try:
        employee = _require_visible_employee(employee_id, access)
    except emp_svc.EmployeeNotFound:
        return None, json_error("Employee not found", 404)
    if flag not in access.flags_for(MILITARY_NODE):
        return None, json_error(f"Missing permission: {MILITARY_NODE} ({flag})", 403)
    return employee, None


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_military(request, id: int):
    employee, err = _military_access(request, id, "view")
    if err:
        return err
    return military_svc.read(employee)


@api_view(methods=("PUT",), auth="jwt", body=schemas.MilitaryRecordIn,
          module="hr", level="write")
def _put_military(request, id: int, data: schemas.MilitaryRecordIn):
    employee, err = _military_access(request, id, "edit")
    if err:
        return err
    return military_svc.upsert(employee, data.model_dump())


def military_detail(request, id: int):
    if request.method == "GET":
        return _get_military(request, id=id)
    if request.method == "PUT":
        return _put_military(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /employees/{id}/contracts — трудовой договор и ЕСУТД (этап 3) ────────────
#
# Права — те же, что у личного дела: область сотрудника и узел
# ``hr.personnel_file`` (``view`` — читать, ``edit`` — заводить, править,
# отмечать внесение в ЕСУТД). Каждая правка отвечает всем списком договоров
# сотрудника: экран перерисовывает раздел целиком, а сроки ЕСУТД считает
# сервер.

def _contracts_error(exc: pf_svc.PersonnelFileError):
    return json_error(exc.detail, exc.status)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_contracts(request, id: int):
    _access, employee, err = _personnel_file_access(request, id, "view")
    if err:
        return err
    return contracts_svc.list_out(employee)


@api_view(methods=("POST",), auth="jwt", body=schemas.EmploymentContractIn, status=201,
          module="hr", level="write")
def _create_contract(request, id: int, data: schemas.EmploymentContractIn):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.create(employee, data.model_dump())
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


def employment_contracts_collection(request, id: int):
    if request.method == "GET":
        return _get_contracts(request, id=id)
    if request.method == "POST":
        return _create_contract(request, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.EmploymentContractPatch,
          module="hr", level="write")
def _patch_contract(request, id: int, contract_id: int, data: schemas.EmploymentContractPatch):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.update(employee, contract_id, data.model_dump(exclude_unset=True))
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _delete_contract(request, id: int, contract_id: int):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.delete(employee, contract_id)
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


def employment_contract_detail(request, id: int, contract_id: int):
    if request.method == "PATCH":
        return _patch_contract(request, id=id, contract_id=contract_id)
    if request.method == "DELETE":
        return _delete_contract(request, id=id, contract_id=contract_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("POST",), auth="jwt", body=schemas.ContractAmendmentIn, status=201,
          module="hr", level="write")
def contract_amendments_collection(request, id: int, contract_id: int,
                                   data: schemas.ContractAmendmentIn):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.add_amendment(employee, contract_id, data.model_dump())
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.ContractAmendmentPatch,
          module="hr", level="write")
def _patch_amendment(request, id: int, contract_id: int, amendment_id: int,
                     data: schemas.ContractAmendmentPatch):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.update_amendment(employee, contract_id, amendment_id,
                                       data.model_dump(exclude_unset=True))
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _delete_amendment(request, id: int, contract_id: int, amendment_id: int):
    _access, employee, err = _personnel_file_access(request, id, "edit")
    if err:
        return err
    try:
        contracts_svc.delete_amendment(employee, contract_id, amendment_id)
    except pf_svc.PersonnelFileError as exc:
        return _contracts_error(exc)
    return contracts_svc.list_out(employee)


def contract_amendment_detail(request, id: int, contract_id: int, amendment_id: int):
    if request.method == "PATCH":
        return _patch_amendment(request, id=id, contract_id=contract_id,
                                amendment_id=amendment_id)
    if request.method == "DELETE":
        return _delete_amendment(request, id=id, contract_id=contract_id,
                                 amendment_id=amendment_id)
    return json_error("Method Not Allowed", 405)


# ── кадровые документы (личное дело, этап 4) ─────────────────────────────────
#
# Одни ручки на семь типов: ``/orders``, ``/bonuses``, ``/awards``,
# ``/reprimands``, ``/leave-requests``, ``/business-trips``,
# ``/vacation-schedules`` — тип приходит из urls.py (``{"doc": …}``).
# Гейт модуля (read на чтение, write на запись) → узел типа (``view``,
# ``create``, ``edit``, ``delete``; ``access/0032``) → область сотрудника в
# сервисе. Отправка на согласование — общая ``approvals/<тип>/<id>/submit``.

_HR_DOC_SCHEMAS = {
    "orders": (schemas.PersonnelOrderIn, schemas.PersonnelOrderPatch),
    "bonuses": (schemas.BonusIn, schemas.BonusPatch),
    "awards": (schemas.AwardIn, schemas.AwardPatch),
    "reprimands": (schemas.ReprimandIn, schemas.ReprimandPatch),
    "leave-requests": (schemas.LeaveRequestIn, schemas.LeaveRequestPatch),
    "business-trips": (schemas.BusinessTripIn, schemas.BusinessTripPatch),
    "vacation-schedules": (schemas.VacationScheduleIn, schemas.VacationSchedulePatch),
}
SALARY_NODE = "hr.employees.salary"


def _hr_docs_ctx(access: rbac.NodeAccess) -> hr_docs_svc.Ctx:
    # Одна сборка на вьюхи и владельцев файлов документа (``file_owners``).
    return hr_docs_svc.ctx_for(access)


def _hr_doc_access(request, doc: str, flag: str):
    """(spec, ctx, access); нет права на узел типа — 403 ``DocError``."""
    spec = hr_docs_svc.spec_of(doc)
    access = rbac.resolve(request)
    if flag not in access.flags_for(spec.node):
        raise hr_docs_svc.DocError(f"Missing permission: {spec.node} ({flag})", 403)
    return spec, _hr_docs_ctx(access), access


def _hr_doc_body(schema, request) -> dict:
    """Тело запроса схемой типа; ключи — только присланные (PATCH частичный)."""
    try:
        parsed = schema.model_validate_json(request.body or b"{}")
    except ValidationError as exc:
        raise hr_docs_svc.DocError(validation_detail(exc), 422) from None
    return parsed.model_dump(exclude_unset=True)


def _hr_doc_filters(request) -> hr_docs_svc.Filters:
    """Отбор реестра из строки запроса (``schemas.HrDocListQuery``); 422 — с
    разбором, как у тела запроса."""
    try:
        query = schemas.HrDocListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        raise hr_docs_svc.DocError(validation_detail(exc), 422) from None
    return hr_docs_svc.Filters(
        employee_id=query.employee_id, department_id=query.department_id,
        date_from=query.date_from, date_to=query.date_to, kind=query.kind or None,
        state=query.state, registered={"yes": True, "no": False}.get(query.registered or ""),
        q=(query.q or "").strip(), payroll=query.payroll)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_hr_docs(request, doc: str):
    """Реестр типа: строки до ``PAGE_LIMIT``, ``total``/``truncated``, счётчики
    вкладок состояния и итоги по всему отбору (учёт по запросу ФД)."""
    spec, ctx, access = _hr_doc_access(request, doc, "view")
    flags = access.flags_for(spec.node)
    return {
        **hr_docs_svc.list_page(spec, ctx, _hr_doc_filters(request)),
        "can_create": "create" in flags,
        "can_edit": "edit" in flags,
        "can_delete": "delete" in flags,
        # Регистрирует ведущий документы; номер вручную и задним числом —
        # руководитель кадровой службы (``delete`` на узле типа).
        "can_register": "edit" in flags,
        "can_register_manual": "delete" in flags,
        "sees_salary": ctx.sees_salary,
        "edits_salary": ctx.edits_salary,
    }


@api_view(methods=("POST",), auth="jwt", status=201, module="hr", level="write")
def _create_hr_doc(request, doc: str):
    spec, ctx, _access = _hr_doc_access(request, doc, "create")
    data = _hr_doc_body(_HR_DOC_SCHEMAS[spec.key][0], request)
    return hr_docs_svc.out(spec, hr_docs_svc.create(spec, data, ctx), ctx)


def hr_docs_collection(request, doc: str):
    if request.method == "GET":
        return _list_hr_docs(request, doc=doc)
    if request.method == "POST":
        return _create_hr_doc(request, doc=doc)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_hr_doc(request, doc: str, id: int):
    spec, ctx, _access = _hr_doc_access(request, doc, "view")
    return hr_docs_svc.out(spec, hr_docs_svc.get(spec, id, ctx), ctx)


@api_view(methods=("PATCH",), auth="jwt", module="hr", level="write")
def _patch_hr_doc(request, doc: str, id: int):
    spec, ctx, _access = _hr_doc_access(request, doc, "edit")
    data = _hr_doc_body(_HR_DOC_SCHEMAS[spec.key][1], request)
    try:
        obj = hr_docs_svc.update(spec, id, data, ctx)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return hr_docs_svc.out(spec, obj, ctx)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _delete_hr_doc(request, doc: str, id: int):
    spec, ctx, _access = _hr_doc_access(request, doc, "delete")
    try:
        hr_docs_svc.delete(spec, id, ctx)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return HttpResponse(status=204)


def hr_doc_detail(request, doc: str, id: int):
    if request.method == "GET":
        return _get_hr_doc(request, doc=doc, id=id)
    if request.method == "PATCH":
        return _patch_hr_doc(request, doc=doc, id=id)
    if request.method == "DELETE":
        return _delete_hr_doc(request, doc=doc, id=id)
    return json_error("Method Not Allowed", 405)


# ── учёт: выгрузка реестра, регистрация, журналы (запрос ФД, 20.11) ──────────
#
# Номер документа «12-к» ставит кадровик кнопкой у утверждённого документа
# (``services/registration_service.py``): ``edit`` на узле типа; номер вручную,
# прошлая дата и аннулирование — ``delete`` (руководитель кадровой службы).
# Журнал регистрации — на всю компанию: держатель ``view`` на узле журнала с
# областью «вся компания».

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def hr_docs_export(request, doc: str):
    spec, ctx, _access = _hr_doc_access(request, doc, "view")
    return hr_docs_xlsx.registry(spec, ctx, _hr_doc_filters(request))


@api_view(methods=("POST",), auth="jwt", body=schemas.HrDocRegisterIn,
          module="hr", level="write")
def hr_doc_register(request, doc: str, id: int, data: schemas.HrDocRegisterIn):
    spec, ctx, access = _hr_doc_access(request, doc, "edit")
    obj = hr_docs_svc.register_doc(
        spec, id, ctx, user_id=request.token.user_id, reg_date=data.reg_date, seq=data.seq,
        may_override="delete" in access.flags_for(spec.node))
    return hr_docs_svc.out(spec, obj, ctx)


@api_view(methods=("POST",), auth="jwt", body=schemas.HrDocAnnulIn,
          module="hr", level="write")
def hr_doc_annul(request, doc: str, id: int, data: schemas.HrDocAnnulIn):
    spec, ctx, _access = _hr_doc_access(request, doc, "delete")
    obj = hr_docs_svc.annul_doc(spec, id, ctx, reason=data.reason,
                                user_id=request.token.user_id)
    return hr_docs_svc.out(spec, obj, ctx)


# Передача в бухгалтерию («Начисления», ``apps.payroll``, этап B): ``edit`` на
# узле типа — тот, кто ведёт документ. Начисляет уже бухгалтер у себя.

@api_view(methods=("POST",), auth="jwt", body=schemas.HrDocPayrollIn,
          module="hr", level="write")
def _hand_over_hr_doc(request, doc: str, id: int, data: schemas.HrDocPayrollIn):
    spec, ctx, _access = _hr_doc_access(request, doc, "edit")
    month = datetime.date(int(data.month[:4]), int(data.month[5:7]), 1)
    obj = hr_docs_svc.hand_over_payroll(spec, id, ctx, month=month,
                                        user_id=request.token.user_id)
    return hr_docs_svc.out(spec, obj, ctx)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _withdraw_hr_doc(request, doc: str, id: int):
    spec, ctx, _access = _hr_doc_access(request, doc, "edit")
    obj = hr_docs_svc.withdraw_payroll(spec, id, ctx, user_id=request.token.user_id)
    return hr_docs_svc.out(spec, obj, ctx)


def hr_doc_payroll(request, doc: str, id: int):
    if request.method == "POST":
        return _hand_over_hr_doc(request, doc=doc, id=id)
    if request.method == "DELETE":
        return _withdraw_hr_doc(request, doc=doc, id=id)
    return json_error("Method Not Allowed", 405)


# «Применить к карточке» (24.11, ``services/order_apply.py``): GET — что
# изменит перенос, POST — перенести утверждённый приказ о переводе или
# увольнении в карточку сотрудника. Применяет тот, кто ведёт приказы (``edit``
# на ``hr.orders``) и вправе переводить и увольнять
# (``hr.employees.transfer``) — те же права, что у ручной правки карточки.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _hr_order_apply_preview(request, id: int):
    spec, ctx, access = _hr_doc_access(request, "orders", "view")
    may_apply = "edit" in access.flags_for(spec.node) and access.has(EMPLOYEES_TRANSFER)
    return order_apply_svc.preview(id, ctx, may_apply=may_apply)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write")
def _hr_order_apply(request, id: int):
    spec, ctx, access = _hr_doc_access(request, "orders", "edit")
    if not access.has(EMPLOYEES_TRANSFER):
        return json_error(
            "Применить приказ к карточке может тот, кто вправе переводить и увольнять "
            "сотрудников", 403)
    order = order_apply_svc.apply(id, ctx, access, user_id=request.token.user_id)
    return hr_docs_svc.out(spec, order, ctx)


def hr_order_apply(request, id: int):
    if request.method == "GET":
        return _hr_order_apply_preview(request, id=id)
    if request.method == "POST":
        return _hr_order_apply(request, id=id)
    return json_error("Method Not Allowed", 405)


# Приказ о приёме кандидата → карточка, заведённая после него (25.11): тот,
# кто ведёт приказы (``edit`` на ``hr.orders``).

@api_view(methods=("POST",), auth="jwt", body=schemas.HrOrderLinkIn, module="hr", level="write")
def hr_order_link_employee(request, id: int, data: schemas.HrOrderLinkIn):
    spec, ctx, _access = _hr_doc_access(request, "orders", "edit")
    order = order_apply_svc.link_hire(id, ctx, employee_id=data.employee_id)
    return hr_docs_svc.out(spec, hr_docs_svc.get(spec, order.pk, ctx), ctx)


# Печатная форма и ознакомление (24.11, пункт 2 плана доработок «Кадровых
# документов»): PDF — тому, кто видит документ (``view`` на узле типа; оклад —
# по праву «Зарплата и премия»); ознакомление видит он же, отметки кадровика
# и «Напомнить» — тот, кто ведёт документы типа (``edit``). Отметку «в
# системе» ставит только сам работник — ручки ``me/hr-documents`` ниже.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def hr_doc_print(request, doc: str, id: int):
    spec, ctx, _access = _hr_doc_access(request, doc, "view")
    obj = hr_docs_svc.get(spec, id, ctx)
    return hr_doc_print_svc.pdf_response(spec, obj, ctx, marks=ack_svc.sheet_marks(spec, obj))


def _acks_out(spec, summary: dict, access) -> dict:
    return {**summary, "can_mark": "edit" in access.flags_for(spec.node)}


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_hr_doc_acks(request, doc: str, id: int):
    spec, ctx, access = _hr_doc_access(request, doc, "view")
    return _acks_out(spec, ack_svc.summary(spec, hr_docs_svc.get(spec, id, ctx)), access)


@api_view(methods=("POST",), auth="jwt", body=schemas.HrDocAckIn, module="hr", level="write")
def _mark_hr_doc_ack(request, doc: str, id: int, data: schemas.HrDocAckIn):
    spec, ctx, access = _hr_doc_access(request, doc, "edit")
    summary = ack_svc.set_mark(spec, id, ctx, employee_id=data.employee_id, method=data.method,
                               on=data.on, note=data.note, user_id=request.token.user_id)
    return _acks_out(spec, summary, access)


def hr_doc_acks(request, doc: str, id: int):
    if request.method == "GET":
        return _get_hr_doc_acks(request, doc=doc, id=id)
    if request.method == "POST":
        return _mark_hr_doc_ack(request, doc=doc, id=id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def hr_doc_ack_remove(request, doc: str, id: int, employee_id: int):
    spec, ctx, access = _hr_doc_access(request, doc, "edit")
    return _acks_out(spec, ack_svc.remove_mark(spec, id, ctx, employee_id=employee_id), access)


@api_view(methods=("POST",), auth="jwt", module="hr", level="write")
def hr_doc_ack_remind(request, doc: str, id: int):
    spec, ctx, access = _hr_doc_access(request, doc, "edit")
    return _acks_out(spec, ack_svc.remind(spec, id, ctx, actor_id=request.token.user_id),
                     access)


# Временный исполнитель на время отпуска или командировки (аудит связей
# 26.11, ``services/absence_acting.py``): чтение — кто видит документ;
# назначают существующей ручкой ``acting-assignments`` (``hr:admin``).

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def hr_doc_acting(request, doc: str, id: int):
    from apps.access import interface as access_interface
    from apps.hr.services import absence_acting as absence_acting_svc

    spec, ctx, _access = _hr_doc_access(request, doc, "view")
    obj = hr_docs_svc.get(spec, id, ctx)
    level = access_interface.permission_level(request.token, "hr", current_company_or_none())
    return absence_acting_svc.summary(spec.key, obj, can_assign=level == "admin")


# Самообслуживание (реестр ``access/self_service.py``, причина ``self``):
# сотрудник — из токена, как у ``employees/me``; чужой документ — 404.

@api_view(methods=("GET",), auth="jwt")
def my_hr_documents(request):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return {"linked": False, "pending": 0, "items": []}
    return my_docs_svc.list_for(employee)


@api_view(methods=("POST",), auth="jwt")
def my_hr_document_acknowledge(request, doc: str, id: int):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return json_error("Employee profile not found", 404)
    return my_docs_svc.acknowledge(employee, doc, id, user_id=request.token.user_id)


@api_view(methods=("GET",), auth="jwt")
def my_hr_document_print(request, doc: str, id: int):
    employee = emp_svc.get_my_employee(request.token)
    if employee is None:
        return json_error("Employee profile not found", 404)
    return my_docs_svc.pdf(employee, doc, id)


def _journal_query(request) -> tuple[str, int]:
    try:
        query = schemas.RegistrationJournalQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        raise hr_docs_svc.DocError(validation_detail(exc), 422) from None
    access = rbac.resolve(request)
    node = reg_svc.JOURNAL_NODES[query.journal]
    if "view" not in access.flags_for(node):
        raise hr_docs_svc.DocError(f"Missing permission: {node} (view)", 403)
    if not access.can_read_all:
        raise hr_docs_svc.DocError(
            "Журнал регистрации ведут на всю компанию — нужна область «вся компания»", 403)
    return query.journal, query.year or timezone.localdate().year


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def registration_journal(request):
    journal, year = _journal_query(request)
    return reg_svc.journal_out(journal, year,
                               urls={key: spec.url for key, spec in hr_docs_svc.SPECS.items()})


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def registration_journal_xlsx(request):
    journal, year = _journal_query(request)
    return hr_docs_xlsx.journal(journal, year)


_DOC_NODES = ("hr.orders", "hr.incentives", "hr.absences")


def _settings_out(access: rbac.NodeAccess) -> dict:
    journals = reg_svc.journal_settings()
    return {
        "journals": [{**row, "visible": "view" in access.flags_for(row["node"])}
                     for row in journals.values()],
        # Индексы журналов меняет руководитель кадровой службы на всю компанию.
        "can_edit": "delete" in access.flags_for("hr.orders") and access.can_read_all,
        "can_view_journals": access.can_read_all,
        # Передача в «Начисления» — только зарегистрированных (этап B).
        "payroll_requires_registration": reg_svc.payroll_requires_registration(),
    }


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_hr_docs_settings(request):
    access = rbac.resolve(request)
    if not any("view" in access.flags_for(node) for node in _DOC_NODES):
        return json_error("Missing permission: hr.orders | hr.incentives | hr.absences (view)", 403)
    return _settings_out(access)


@api_view(methods=("PUT",), auth="jwt", body=schemas.HrDocsSettingsIn,
          module="hr", level="write")
def _put_hr_docs_settings(request, data: schemas.HrDocsSettingsIn):
    access = rbac.resolve(request)
    if "delete" not in access.flags_for("hr.orders") or not access.can_read_all:
        return json_error("Индексы журналов меняет руководитель кадровой службы "
                          "с областью «вся компания»", 403)
    reg_svc.set_journal_settings({code: row.model_dump(exclude_unset=True)
                                  for code, row in data.journals.items()})
    if data.payroll_requires_registration is not None:
        reg_svc.set_payroll_requires_registration(data.payroll_requires_registration)
    return _settings_out(access)


def hr_docs_settings(request):
    if request.method == "GET":
        return _get_hr_docs_settings(request)
    if request.method == "PUT":
        return _put_hr_docs_settings(request)
    return json_error("Method Not Allowed", 405)


# Строки графика отпусков: правка — та же, что у графика (узел ``hr.absences``
# ``edit``), и только пока график правится (черновик, на доработке).

@api_view(methods=("POST",), auth="jwt", body=schemas.VacationScheduleLineIn, status=201,
          module="hr", level="write")
def vacation_schedule_lines(request, id: int, data: schemas.VacationScheduleLineIn):
    spec, ctx, _access = _hr_doc_access(request, "vacation-schedules", "edit")
    try:
        schedule = hr_docs_svc.add_line(id, data.model_dump(), ctx)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return hr_docs_svc.out(spec, schedule, ctx)


@api_view(methods=("PATCH",), auth="jwt", body=schemas.VacationScheduleLinePatch,
          module="hr", level="write")
def _patch_schedule_line(request, id: int, line_id: int,
                         data: schemas.VacationScheduleLinePatch):
    spec, ctx, _access = _hr_doc_access(request, "vacation-schedules", "edit")
    try:
        schedule = hr_docs_svc.update_line(id, line_id, data.model_dump(exclude_unset=True), ctx)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return hr_docs_svc.out(spec, schedule, ctx)


@api_view(methods=("DELETE",), auth="jwt", module="hr", level="write")
def _delete_schedule_line(request, id: int, line_id: int):
    spec, ctx, _access = _hr_doc_access(request, "vacation-schedules", "edit")
    try:
        schedule = hr_docs_svc.delete_line(id, line_id, ctx)
    except signoff.SubjectLocked as exc:
        return json_error(str(exc), 409)
    return hr_docs_svc.out(spec, schedule, ctx)


def vacation_schedule_line_detail(request, id: int, line_id: int):
    if request.method == "PATCH":
        return _patch_schedule_line(request, id=id, line_id=line_id)
    if request.method == "DELETE":
        return _delete_schedule_line(request, id=id, line_id=line_id)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def employee_hr_documents(request, id: int):
    """Кадровые документы одного сотрудника — раздел личного дела. Только
    типы, на узел которых у вызывающего есть ``view``."""
    access = rbac.resolve(request)
    try:
        employee = _require_visible_employee(id, access)
    except emp_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    keys = [key for key in hr_docs_svc.EMPLOYEE_DOCS
            if "view" in access.flags_for(hr_docs_svc.SPECS[key].node)]
    return {"documents": hr_docs_svc.for_employee(employee, _hr_docs_ctx(access), keys)}


# ── /work-sites — объекты, где работают сотрудники (24.11) ───────────────────
#
# Справочник объектов ведёт аппка tasks; форме сотрудника нужны список и
# создание нового «на месте», как у отдела и должности. Создаёт тот, кто
# вправе поставить объект сотруднику: заводит карточки или переводит людей.
# Остальное у объекта (код, цвет, координаты, блоки) правят на странице
# объектов в «Задачах».

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_work_sites(request):
    return work_sites_svc.catalog()


@api_view(methods=("POST",), auth="jwt", body=schemas.WorkSiteCreate, status=201,
          module="hr", level="write")
def _create_work_site(request, data: schemas.WorkSiteCreate):
    access = rbac.resolve(request)
    if not (access.has(EMPLOYEES_CREATE) or access.has(EMPLOYEES_TRANSFER)):
        return json_error(
            "Создать объект может тот, кто заводит сотрудников или переводит их", 403)
    try:
        return work_sites_svc.create(name=data.name, region=data.region, address=data.address)
    except work_sites_svc.SiteNameTaken as exc:
        return JsonResponse({
            "detail": f"Объект «{exc.site['name']}» уже есть — выберите его в списке",
            "code": "site_exists",
            "site": exc.site,
        }, status=409)


def work_sites(request):
    if request.method == "GET":
        return _list_work_sites(request)
    if request.method == "POST":
        return _create_work_site(request)
    return json_error("Method Not Allowed", 405)


# ── /sites — модуль «Объекты» (25.11) ─────────────────────────────────────────
#
# Пункт верхнего меню: объекты, где работают люди вне ЦО, их численность и
# состав, заведение и правка объекта. Узел ``hr.sites`` (``access/0035``):
# ``view`` — смотреть, ``create`` — заводить, ``edit`` — править; область
# отдела режет людей и численность, не справочник. Удаления нет: объект
# закрывают статусом — на нём числятся люди и висят задачи.

def _sites_access(request, flag: str):
    access = rbac.resolve(request)
    if flag not in access.flags_for(sites_svc.NODE):
        raise sites_svc.SitesError(f"Missing permission: {sites_svc.NODE} ({flag})", 403)
    return access


def _sites_flags(access) -> dict:
    flags = access.flags_for(sites_svc.NODE)
    return {
        "can_create": "create" in flags, "can_edit": "edit" in flags,
        # «Отправить в командировку» на объект — кто заводит командировки (25.11).
        "can_send_trip": "create" in access.flags_for(hr_docs_svc.SPECS["business-trips"].node),
    }


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _list_sites(request):
    access = _sites_access(request, "view")
    return {**sites_svc.overview(access, sees_absences=absences_svc.visible(access)),
            **_sites_flags(access)}


@api_view(methods=("POST",), auth="jwt", body=schemas.SiteCardIn, status=201,
          module="hr", level="write")
def _create_site(request, data: schemas.SiteCardIn):
    access = _sites_access(request, "create")
    return {**sites_svc.create(data.model_dump()), **_sites_flags(access)}


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def site_project_options(request):
    """«Проекты» для выбора в форме объекта (26.11) — тому, кто заводит или
    правит объекты."""
    access = _sites_access(request, "view")
    flags = access.flags_for(sites_svc.NODE)
    if "create" not in flags and "edit" not in flags:
        raise sites_svc.SitesError(f"Missing permission: {sites_svc.NODE} (edit)", 403)
    return sites_svc.project_options(request.token.user_id)


def sites_collection(request):
    if request.method == "GET":
        return _list_sites(request)
    if request.method == "POST":
        return _create_site(request)
    return json_error("Method Not Allowed", 405)


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def _get_site(request, id: int):
    access = _sites_access(request, "view")
    return {**sites_svc.detail(id, access, sees_absences=absences_svc.visible(access)),
            **_sites_flags(access)}


@api_view(methods=("PATCH",), auth="jwt", body=schemas.SiteCardPatch,
          module="hr", level="write")
def _patch_site(request, id: int, data: schemas.SiteCardPatch):
    access = _sites_access(request, "edit")
    return {**sites_svc.update(id, data.model_dump(exclude_unset=True), access),
            **_sites_flags(access)}


def site_card(request, id: int):
    if request.method == "GET":
        return _get_site(request, id=id)
    if request.method == "PATCH":
        return _patch_site(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /esutd — что внести в ЕСУТД (пункт меню «ЕСУТД») ─────────────────────────
#
# Невнесённые заключения, допсоглашения и прекращения по сотрудникам в
# области вызывающего — та же область, что у реестра личных дел.

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def esutd_registry(request):
    from .models import Employee

    access = rbac.resolve(request)
    flags = access.flags_for(PERSONNEL_FILE_NODE)
    if "view" not in flags:
        return json_error(f"Missing permission: {PERSONNEL_FILE_NODE} (view)", 403)
    employees = Employee.objects.filter(is_deleted=False)
    if not access.can_read_all:
        if access.department_id is None:
            return {"items": [], "can_edit": "edit" in flags}
        employees = employees.filter(department_id=access.department_id)
    return {"items": esutd_svc.pending(employees), "can_edit": "edit" in flags}


# ── /employees/{id}/personnel-file/t2.xlsx — личная карточка Т-2 ─────────────

@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def personnel_file_t2_export(request, id: int):
    access, employee, err = _personnel_file_access(request, id, "view")
    if err:
        return err
    return t2_export.build(
        employee,
        sees_personal=_sensitive_visible(access),
        sees_family="view" in access.flags_for(FAMILY_NODE),
        sees_military="view" in access.flags_for(MILITARY_NODE),
        sees_incentives="view" in access.flags_for("hr.incentives"),
        sees_absences="view" in access.flags_for("hr.absences"),
    )


# ═══════════════════════════════════════════════════════════════════════════
#  /pmo/* — порт services/hr/app/api/v1/pmo.py (10 эндпойнтов, модели
#  PMO/PMODepartment/PMOPosition/PMOMember — hr_pmo/hr_pmodepartment/
#  hr_pmoposition/hr_pmomember)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация (решение брифа): reads (get_current_user исходника) ->
# auth="jwt"; writes (require_hr_write исходника, is_elevated) ->
# api_view(admin=True) — та же пара, что у departments/positions/org.
#
# update_pmo — ТОЛЬКО PATCH в исходнике (@router.patch("/{id}")), в отличие
# от departments/positions/employees/vacancies/applications/time-tracking, у
# которых порт аддитивно регистрирует и PUT рядом (там был живой мисматч с
# фронтом). frontend/src/api/hr.ts НЕ шлёт ни один запрос на /pmo/* (только
# TS-интерфейсы EmployeePmoEntry/EmployeeCard.pmos для employees-эндпойнтов
# выше) — живого мисматча нет, поэтому здесь регистрируется буквально ТОЛЬКО
# PATCH, без добавления PUT.
#
# add_pmo_member/update_pmo_member — заголовок X-Allocation-Warning
# (суммарная загрузка сотрудника по всем активным PMO > 100%) добавляется
# ТОЛЬКО поверх готового JsonResponse (api_view не даёт добавить заголовок к
# dict-результату — см. htqweb/http.py: "готовый HttpResponse ... status
# игнорируется", тот же приём здесь для заголовков).

# ── /pmo/ — коллекция ────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_pmos(request):
    return pmo_svc.list_pmos(status_filter=request.GET.get("status") or None)


@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.PMOCreate, status=201,
          module="hr", level="admin")
def _create_pmo(request, data: schemas.PMOCreate):
    try:
        pmo = pmo_svc.create_pmo(data.model_dump())
    except pmo_svc.PMOCodeExists as exc:
        return json_error(exc.detail, 409)
    return pmo_svc.serialize(pmo)


def pmo_collection(request):
    if request.method == "GET":
        return _list_pmos(request)
    if request.method == "POST":
        return _create_pmo(request)
    return json_error("Method Not Allowed", 405)


# ── /pmo/{id}/ — детальный ресурс ────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _get_pmo(request, id: int):
    try:
        return pmo_svc.serialize(pmo_svc.get_pmo(id))
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)


@api_view(methods=("PATCH",), auth="jwt", admin=True, body=schemas.PMOUpdate, module="hr", level="admin")
def _update_pmo(request, id: int, data: schemas.PMOUpdate):
    try:
        pmo = pmo_svc.update_pmo(id, data.model_dump(exclude_none=True))
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)
    return pmo_svc.serialize(pmo)


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _delete_pmo(request, id: int):
    try:
        pmo_svc.delete_pmo(id)
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)
    return HttpResponse(status=204)


def pmo_detail(request, id: int):
    if request.method == "GET":
        return _get_pmo(request, id=id)
    if request.method == "PATCH":
        return _update_pmo(request, id=id)
    if request.method == "DELETE":
        return _delete_pmo(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /pmo/{id}/members ─────────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_pmo_members(request, id: int):
    try:
        return pmo_svc.list_members(id)
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)


@api_view(methods=("POST",), auth="jwt", admin=True, body=schemas.PMOMemberAdd, module="hr", level="admin")
def _add_pmo_member(request, id: int, data: schemas.PMOMemberAdd):
    try:
        member, warning_total = pmo_svc.add_member(
            id, data.model_dump(), actor_user_id=request.token.user_id,
        )
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)
    except pmo_svc.PMOClosed as exc:
        return json_error(exc.detail, 409)
    except pmo_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    except pmo_svc.PMOMemberDatesInvalid as exc:
        return json_error(exc.detail, 422)
    except pmo_svc.PMOMemberDuplicateActive as exc:
        return json_error(exc.detail, 409)
    except pmo_svc.PMOMemberPrimaryExists as exc:
        return json_error(exc.detail, 409)
    resp = JsonResponse(pmo_svc.serialize_member_created(member), status=201)
    if warning_total > 100:
        resp["X-Allocation-Warning"] = str(warning_total)
    return resp


def pmo_members_collection(request, id: int):
    if request.method == "GET":
        return _list_pmo_members(request, id=id)
    if request.method == "POST":
        return _add_pmo_member(request, id=id)
    return json_error("Method Not Allowed", 405)


# ── /pmo/{id}/members/{member_id} ────────────────────────────────────────

@api_view(methods=("PATCH",), auth="jwt", admin=True, body=schemas.PMOMemberUpdate,
          module="hr", level="admin")
def _update_pmo_member(request, id: int, member_id: int, data: schemas.PMOMemberUpdate):
    try:
        member, warning_total = pmo_svc.update_member(
            id, member_id, data.model_dump(exclude_unset=True), actor_user_id=request.token.user_id,
        )
    except pmo_svc.PMOMemberNotFound:
        return json_error("Member not found in this PMO", 404)
    except pmo_svc.EmployeeNotFound:
        return json_error("Employee not found", 404)
    except pmo_svc.PMOMemberDatesInvalid as exc:
        return json_error(exc.detail, 422)
    except pmo_svc.PMOMemberDuplicateActive as exc:
        return json_error(exc.detail, 409)
    except pmo_svc.PMOMemberPrimaryExists as exc:
        return json_error(exc.detail, 409)
    resp = JsonResponse(pmo_svc.serialize_member_created(member), status=200)
    if warning_total > 100:
        resp["X-Allocation-Warning"] = str(warning_total)
    return resp


@api_view(methods=("DELETE",), auth="jwt", admin=True, module="hr", level="admin")
def _remove_pmo_member(request, id: int, member_id: int):
    try:
        pmo_svc.remove_member(id, member_id)
    except pmo_svc.PMOMemberNotFound:
        return json_error("Member not found in this PMO", 404)
    return HttpResponse(status=204)


def pmo_member_detail(request, id: int, member_id: int):
    if request.method == "PATCH":
        return _update_pmo_member(request, id=id, member_id=member_id)
    if request.method == "DELETE":
        return _remove_pmo_member(request, id=id, member_id=member_id)
    return json_error("Method Not Allowed", 405)


# ── /pmo/{id}/org-chart ───────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def pmo_org_chart(request, id: int):
    try:
        return pmo_svc.get_pmo_org_chart(id)
    except pmo_svc.PMONotFound:
        return json_error("PMO not found", 404)


# ═══════════════════════════════════════════════════════════════════════════
#  final: /share-links/*, /public/{org,employee}/{token}, /department-*/*,
#  /logs/ — порт services/hr/app/api/v1/{share_links,department_files,audit}.py
#  + app/api/public/{org,employee}.py. Последний под-модуль домена hr.
#  (``internal/supervisor`` — порт ``.../internal.py`` — снесён P1.3, см.
#  комментарий на месте бывшей секции ниже.)
# ═══════════════════════════════════════════════════════════════════════════
#
# Авторизация (решение контроллера, брифа под-модуля final) — разнобой,
# сверено с каждым эндпойнтом исходника отдельно:
#   * share-links (управление) — ``get_current_user`` исходника -> обычный
#     ``auth="jwt"`` на ВСЕХ 4 (включая POST/DELETE — исходник НЕ зовёт
#     require_hr_write здесь: любой залогиненный может создать/отозвать
#     СВОЮ ссылку, get_link/list_audit сами гейтят по created_by_user_id);
#   * /public/org/{token}, /public/employee/{token} — БЕЗ JWT вовсе
#     (``auth=None``): доступ по знанию токена ссылки, проверка внутри
#     share_link_service;
#   * department-files/department-file-folders — ``get_current_user`` +
#     собственный department-based access-check (НЕ ``apps.hr.rbac``,
#     НЕ require_permission — самостоятельная авторизационная модель
#     исходника, отдел сотрудника == department_id ИЛИ is_elevated);
#   * /logs/ (audit) — обычный ``get_current_user`` -> auth="jwt", БЕЗ
#     admin=True — любой залогиненный видит весь журнал (буквальный порт,
#     странность исходника, не баг).


# ── /share-links/ — коллекция ────────────────────────────────────────────────

def _share_link_public_path(target_type: str) -> str:
    return "/public/employee/" if target_type == "employee" else "/public/org/"


def _share_link_public_url(request, raw_token: str, target_type: str = "org") -> str:
    """Публичный адрес share-ссылки.

    Ссылка ведёт на страницу, которая читает таблицы КОМПАНИИ
    (``public_org_view``/``public_employee_view``), поэтому она обязана
    указывать на поддомен компании: на голом домене контекста нет и
    страница не найдёт ничего (блок I.2, S3). ``PUBLIC_BASE_URL`` остаётся
    вторым источником — для стендов без реестра компаний, заголовки
    запроса — третьим.
    """
    path = _share_link_public_path(target_type)
    company = getattr(request, "company", None)
    if company:
        base = companies.public_url(company["slug"])
        if base:
            return f"{base}{path}{raw_token}"

    base = getattr(django_settings, "PUBLIC_BASE_URL", None)
    if base:
        return f"{base.rstrip('/')}{path}{raw_token}"

    fwd_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    if fwd_host:
        proto = (request.headers.get("x-forwarded-proto") or request.scheme).split(",")[0].strip()
        return f"{proto}://{fwd_host}{path}{raw_token}"

    return f"{request.scheme}://{request.get_host()}{path}{raw_token}"


@api_view(methods=("POST",), auth="jwt", body=schemas.ShareLinkCreate, status=201)
def _create_share_link(request, data: schemas.ShareLinkCreate):
    try:
        created = share_link_svc.create_link(request.token.user_id, data.model_dump())
    except share_link_svc.TargetEmployeeRequired:
        return json_error("target_employee_id is required when target_type='employee'", 422)
    out = share_link_svc.serialize_link(created.link)
    out["token"] = created.raw_token
    out["url"] = _share_link_public_url(request, created.raw_token, created.link.target_type or "org")
    return out


@api_view(methods=("GET",), auth="jwt")
def _list_share_links(request):
    return [share_link_svc.serialize_link(link) for link in share_link_svc.list_links(request.token.user_id)]


def share_links_collection(request):
    if request.method == "GET":
        return _list_share_links(request)
    if request.method == "POST":
        return _create_share_link(request)
    return json_error("Method Not Allowed", 405)


# ── /share-links/{id} ─────────────────────────────────────────────────────

@api_view(methods=("DELETE",), auth="jwt")
def share_link_detail(request, link_id):
    try:
        share_link_svc.revoke_link(link_id, request.token.user_id)
    except share_link_svc.LinkNotFound:
        return json_error("Link not found", 404)
    return HttpResponse(status=204)


# ── /share-links/{id}/audit ───────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def share_link_audit(request, link_id):
    """Forensic-трейл одной ссылки. Только владельцу."""
    try:
        entries = share_link_svc.list_audit(link_id, request.token.user_id)
    except share_link_svc.LinkNotFound:
        return json_error("Link not found", 404)
    return [share_link_svc.serialize_audit_entry(e) for e in entries]


# ── /public/org/{token}, /public/employee/{token} — БЕЗ JWT ───────────────

def _public_consume_error(exc: Exception):
    if isinstance(exc, share_link_svc.LinkNotFound):
        return json_error("Link not found", 404)
    if isinstance(exc, share_link_svc.LinkRevoked):
        return json_error("This link has been revoked", 410)
    if isinstance(exc, share_link_svc.LinkAlreadyUsed):
        return json_error("This one-time link has already been used", 410)
    if isinstance(exc, share_link_svc.LinkExpired):
        return json_error("This link has expired", 410)
    if isinstance(exc, share_link_svc.LinkInactive):
        return json_error("This link is no longer active", 410)
    if isinstance(exc, share_link_svc.EmployeeLinkGone):
        return json_error("The employee referenced by this link no longer exists", 410)
    raise exc


def _public_link_without_company(request):
    """Ответ на публичную ссылку, открытую без контекста компании, или None.

    Таблицы ссылок живут в схеме компании (``co_<slug>``), а на голом домене
    контекста нет: запрос ушёл бы в ``public``, где после ``tenancy_bootstrap``
    таблицы ``hr_sharelink`` нет, — и падал бы 500. Так открываются ссылки,
    выданные до перевода на поддомены (фронт строил их из адреса голого
    домена). Для человека по ту сторону это та же недействительная ссылка,
    поэтому и ответ тот же, что на неизвестный токен (блок I.2, B1).
    """
    if getattr(request, "company", None) is None:
        return json_error("Link not found", 404)
    return None


def _public_json_response(result: dict) -> JsonResponse:
    # X-Robots-Tag/Cache-Control — порт заголовков роутера исходника
    # (защита от индексации + запрет кеширования). Возвращаем готовый
    # HttpResponse напрямую (не dict) — api_view передаёт такие объекты как
    # есть, не оборачивая повторно (см. htqweb/http.py).
    response = JsonResponse(result)
    response["X-Robots-Tag"] = "noindex, nofollow"
    response["Cache-Control"] = "no-store"
    return response


@api_view(methods=("GET",), auth=None)
def public_org_view(request, token: str):
    if (denied := _public_link_without_company(request)) is not None:
        return denied
    try:
        result = share_link_svc.consume_link(request, token)
    except (
        share_link_svc.LinkNotFound,
        share_link_svc.LinkRevoked,
        share_link_svc.LinkAlreadyUsed,
        share_link_svc.LinkExpired,
        share_link_svc.LinkInactive,
    ) as exc:
        return _public_consume_error(exc)
    return _public_json_response(result)


@api_view(methods=("GET",), auth=None)
def public_employee_view(request, token: str):
    if (denied := _public_link_without_company(request)) is not None:
        return denied
    try:
        result = share_link_svc.consume_employee_link(request, token)
    except (
        share_link_svc.LinkNotFound,
        share_link_svc.LinkRevoked,
        share_link_svc.LinkAlreadyUsed,
        share_link_svc.LinkExpired,
        share_link_svc.LinkInactive,
        share_link_svc.EmployeeLinkGone,
    ) as exc:
        return _public_consume_error(exc)
    return _public_json_response(result)


# ── /department-folders/ ─────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def department_folders_list(request):
    return dept_file_svc.list_department_folders(request.token)


# ── /department-files/search/ (литеральный роут — ДО коллекции) ────────────

@api_view(methods=("GET",), auth="jwt")
def department_files_search(request):
    try:
        query = schemas.DepartmentFileSearchQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return dept_file_svc.search_department_files(request.token, query.q, limit=query.limit)


# ── /department-file-folders/ — коллекция ───────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_department_file_folders(request):
    try:
        query = schemas.DepartmentQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    try:
        return dept_file_svc.list_department_file_folders(request.token, query.department)
    except dept_file_svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except dept_file_svc.DepartmentAccessDenied:
        return json_error("Department access denied", 403)


@api_view(methods=("POST",), auth="jwt", body=schemas.DepartmentFileFolderCreate, status=201)
def _create_department_file_folder(request, data: schemas.DepartmentFileFolderCreate):
    try:
        return dept_file_svc.create_department_file_folder(request.token, data.department, data.name)
    except dept_file_svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except dept_file_svc.DepartmentAccessDenied:
        return json_error("Department access denied", 403)
    except dept_file_svc.FolderNameRequired:
        return json_error("Folder name is required", 400)
    except dept_file_svc.FolderAlreadyExists:
        return json_error("Folder already exists", 409)


def department_file_folders_collection(request):
    if request.method == "GET":
        return _list_department_file_folders(request)
    if request.method == "POST":
        return _create_department_file_folder(request)
    return json_error("Method Not Allowed", 405)


# ── /department-files/ — коллекция ───────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def _list_department_files(request):
    try:
        query = schemas.DepartmentFileListQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    try:
        return dept_file_svc.list_department_files(
            request.token, folder=query.folder, file_folder=query.file_folder, root_only=query.root_only,
        )
    except dept_file_svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except dept_file_svc.DepartmentAccessDenied:
        return json_error("Department access denied", 403)
    except dept_file_svc.FileFolderNotFound:
        return json_error("File folder not found", 404)


@api_view(methods=("POST",), auth="jwt", status=201)
def _upload_department_file(request):
    # multipart/form-data — POST Django сам парсит в request.POST/request.FILES
    # (в отличие от PATCH, см. apps/users/views.py::_parse_multipart_patch).
    try:
        folder = int(request.POST.get("folder", ""))
    except (TypeError, ValueError):
        return json_error({"folder": "field required"}, 422)

    file_folder_raw = request.POST.get("file_folder")
    file_folder: int | None = None
    if file_folder_raw not in (None, ""):
        try:
            file_folder = int(file_folder_raw)
        except (TypeError, ValueError):
            return json_error({"file_folder": "must be an integer"}, 422)

    upload = request.FILES.get("file")
    if upload is None:
        return json_error({"file": "field required"}, 422)

    description = request.POST.get("description", "")

    try:
        return dept_file_svc.upload_department_file(
            request.token, folder=folder, file_folder=file_folder, file=upload, description=description,
        )
    except dept_file_svc.DepartmentNotFound:
        return json_error("Department not found", 404)
    except dept_file_svc.DepartmentAccessDenied:
        return json_error("Department access denied", 403)
    except dept_file_svc.FileFolderNotFound:
        return json_error("File folder not found", 404)
    except dept_file_svc.UploadRejected as exc:
        return json_error(exc.detail, exc.status_code)


def department_files_collection(request):
    if request.method == "GET":
        return _list_department_files(request)
    if request.method == "POST":
        return _upload_department_file(request)
    return json_error("Method Not Allowed", 405)


# ── /department-files/{id}/ ──────────────────────────────────────────────

@api_view(methods=("DELETE",), auth="jwt")
def department_file_detail(request, file_id: int):
    try:
        dept_file_svc.delete_department_file(request.token, file_id)
    except dept_file_svc.DepartmentFileNotFound:
        return json_error("Department file not found", 404)
    except dept_file_svc.DepartmentAccessDenied:
        return json_error("Department access denied", 403)
    return HttpResponse(status=204)


# ── /logs/ — порт audit.py ────────────────────────────────────────────────

@api_view(methods=("GET",), auth="jwt")
def audit_logs(request):
    try:
        query = schemas.AuditLogQuery.model_validate(dict(request.GET.items()))
    except ValidationError as exc:
        return _query_error(exc)
    return audit_service.list_logs(
        entity_type=query.entity_type, entity_id=query.entity_id, page=query.page, limit=query.limit,
    )


# ── /internal/supervisor — снесён P1.3 ─────────────────────────────────────
# S2S-эндпойнт (общий секрет в X-Internal-Token, auth=None) вызывался другим
# FastAPI-сервисом (requests); после cutover'а единственный потребитель
# (apps.approvals.services.assignee_resolver._supervisor_of) резолвит
# руководителя через apps.hr.interface.get_employee_brief/
# get_department_brief in-process — HTTP-роут и X-Internal-Token-проверка
# больше не нужны (живых потребителей не найдено ни в backend, ни во
# frontend). См. docs/superpowers/plans/2026-07-22-django-native-audit-spec.md §P1.3.


# ── /identity-requests/ — сверка идентичности Сотрудник ↔ Аккаунт ──────────
#
# Спека: docs/superpowers/specs/2026-08-25-hr-identity-sync-design.md §10.
#
# Право ЧИТАТЬ очередь — кадровое (hr.identity.view — узел
# ``hr.identity_requests``, ``rbac.NodeAccess.has``). Право РЕШАТЬ кадровым не
# является вовсе: оно принадлежит подтверждающему (назначенный человек либо
# руководитель отдела) и админу платформы сверх них — поэтому проверяется не
# по узлам ``apps.hr.rbac``, а через identity_request_service.may_decide.

def _identity_access(request):
    """Общий вход: разрешённый HR-скоуп (возможно пустой) + признак админа.

    Единого гейта «есть ли кадровый доступ вообще» здесь НЕТ намеренно:
    подтверждающий — руководитель отдела, а он в общем случае не кадровик и
    ни одной роли ``hr.*`` не имеет вовсе. Такой гейт отсекал бы его от
    собственной задачи, поэтому каждая вьюха ниже решает про доступ сама:
    админ, либо ``hr.identity.view``/``hr.identity.manage`` (узел реестра
    через ``rbac.NodeAccess.has``), либо «ты подтверждающий по этой заявке».
    ``rbac.resolve`` отвечает честной пустой областью (``scope == ("none",
    None)``), а не исключением, ровно когда ролей ``hr.*`` нет вовсе — это и
    нужно вызывающему без единого кадрового права.
    """
    return rbac.resolve(request), require_admin(request.token)


@api_view(methods=("GET",), auth="jwt")
def identity_requests_collection(request):
    """Очередь заявок.

    Админ платформы видит все; HR с hr.identity.view — тоже все (он ведёт
    очередь, но не решает); остальные — только те, где они подтверждающие.
    """
    access, is_admin = _identity_access(request)

    status_filter = request.GET.get("status", IdentityChangeRequest.Status.PENDING)
    queryset = (IdentityChangeRequest.objects
                .select_related("employee", "employee__department")
                .order_by("-created_at"))
    if status_filter != "all":
        queryset = queryset.filter(status=status_filter)

    rows = list(queryset[:500])
    if not (is_admin or access.has(IDENTITY_VIEW)):
        actor = request.token.user_id
        rows = [r for r in rows
                if identity_request_svc.resolve_approver(r.employee) == actor]

    return [identity_request_svc.serialize(row, with_fields=False) for row in rows]


@api_view(methods=("GET",), auth="jwt")
def identity_request_detail(request, id: int):
    access, is_admin = _identity_access(request)

    row = (IdentityChangeRequest.objects
           .select_related("employee", "employee__department")
           .filter(pk=id)
           .first())
    if row is None:
        return json_error("Identity request not found", 404)

    may_read = (is_admin or access.has(IDENTITY_VIEW)
                or identity_request_svc.may_decide(
                    row.employee, actor_id=request.token.user_id, is_admin=is_admin))
    if not may_read:
        return json_error("Forbidden", 403)
    return identity_request_svc.serialize(row)


@api_view(methods=("POST",), auth="jwt", body=schemas.IdentityDecideRequest)
def identity_request_decide(request, id: int, data: schemas.IdentityDecideRequest):
    _access, is_admin = _identity_access(request)

    try:
        row = identity_request_svc.decide(
            id, data.decisions, actor_id=request.token.user_id,
            is_admin=is_admin, note=data.note,
        )
    except identity_request_svc.RequestNotFound:
        return json_error("Identity request not found", 404)
    except identity_request_svc.RequestClosed:
        return json_error("Решение по заявке уже принято", 409)
    except identity_request_svc.NotApprover:
        return json_error("Решение принимает подтверждающий или админ платформы", 403)
    except identity_request_svc.IncompleteDecision as exc:
        return json_error(f"Не решены поля: {', '.join(exc.args[0])}", 422)
    return identity_request_svc.serialize(row)


@api_view(methods=("GET",), auth="jwt")
def _get_identity_approver(request):
    """Кто подтверждает заявки сегодня — БЕЗ гейта модуля (см. реестр
    ``apps.access.self_service``): не hr-секрет, а справочная информация
    (тот же класс данных, что и org_tree/departments), сегодня доступная
    любому вошедшему без единой проверки."""
    row = identity_request_svc.get_approver()
    user_id = row.user_id if row is not None else None
    brief = users_interface.get_user_brief(user_id) if user_id else None
    return {"user_id": user_id, "user": brief}


# level="write", а не "admin": узел ``hr.identity_requests`` несёт признак edit, а
# уровень модуля считается по всему поддереву hr.* — на admin поднимается
# только роль с delete где-нибудь в кадрах. До блока I (1f69716) ручку
# открывал любой кадровый доступ; admin здесь сузил бы её держателю именной
# роли (блок I.2, находка n10 финального ревью).
@api_view(methods=("PUT",), auth="jwt", body=None, module="hr", level="write")
def _set_identity_approver(request):
    """Назначить подтверждающего.

    ``module="hr", level="write"`` ПОВЕРХ уже существующей проверки
    (``is_admin or access.has(IDENTITY_MANAGE)``, т.е.
    ``hr.identity.manage`` — только у ``lead``): в отличие от READ/DECIDE-
    ручек этого под-модуля, у НАЗНАЧЕНИЯ подтверждающего нет escape-хода
    «ты и так подтверждающий» — это чистая кадрово-административная
    операция («раздача права писать в чужие аккаунты», см. комментарий
    ниже), гейт её не сужает."""
    access, is_admin = _identity_access(request)
    if not (is_admin or access.has(IDENTITY_MANAGE)):
        return json_error("Назначение подтверждающего требует hr.identity.manage", 403)
    try:
        data = schemas.IdentityApproverRequest.model_validate_json(request.body or b"{}")
    except ValidationError as exc:
        return _query_error(exc)

    if data.user_id is not None and users_interface.get_user_brief(data.user_id) is None:
        return json_error("User not found", 422)

    row = identity_request_svc.set_approver(data.user_id, actor_id=request.token.user_id)
    # Назначение подтверждающего = раздача права писать в чужие аккаунты,
    # поэтому след в кадровом журнале обязателен (спека §6.2).
    audit_service.log(
        entity_type="identity_approver", entity_id=1, action="update",
        new_values={"user_id": str(row.user_id)}, changed_by=request.token.user_id,
    )
    brief = users_interface.get_user_brief(row.user_id) if row.user_id else None
    return {"user_id": row.user_id, "user": brief}


def identity_approver(request):
    """``GET`` — читать (открыто, без гейта), ``PUT`` — назначать (под
    гейтом ``module="hr", level="write"``). Один URL, два метода с РАЗНЫМ
    гейтингом — не может быть одним ``api_view(...)`` вызовом (гейт
    применяется ко ВСЕМ объявленным методам разом), поэтому расщеплено на
    пару, как и остальные ``_x_detail``/``x_collection`` диспетчеры этого
    файла (см. ``card_t2_detail``, ``department_detail`` и т.д.)."""
    if request.method == "GET":
        return _get_identity_approver(request)
    if request.method == "PUT":
        return _set_identity_approver(request)
    return json_error("Method Not Allowed", 405)


# ── /approvals/{subject_type}/{id}/submit — отправка на согласование (блок G) ──

@api_view(methods=("POST",), auth="jwt", status=201)
def submit_subject(request, subject_type: str, subject_id: int):
    """Отправить кадровый предмет на согласование.

    Без ``admin=True``: заявку подаёт сотрудник или кадровик, а не
    платформенный администратор — тот же выбор и та же причина, что у
    ``SubmitView`` в apps/contracts. Кто её УТВЕРДИТ, решает маршрут.
    """
    try:
        return approval_svc.submit_for_approval(
            subject_type, subject_id, actor_id=request.token.user_id)
    except approval_svc.SubjectNotFound as exc:
        return json_error(exc.detail, exc.status)
    except signoff.RouteNotConfigured as exc:
        # Маршрута нет — незаконченная настройка, а не поломка.
        return json_error(str(exc), 409)
    except (signoff.AlreadyInApproval, signoff.RouteUnusable,
            signoff.SubjectLocked) as exc:
        # Ни у одного из трёх нет .detail (см. apps/signoff/services/engine.py) —
        # str(exc) несёт текст, который движок сформировал для человека.
        return json_error(str(exc), 409)


# ── /holding/headcount — сводка по группе (блок H) ───────────────────────────

def _deny_unless_holding(request):
    """Сводка по всей группе доступна только с поддомена холдинга.

    Обычный модульный гейт (``module="hr", level="read"``) знает только
    уровень доступа ВЫЗЫВАЮЩЕГО в его собственной компании и ничего не знает
    про ВИД этой компании: без этой сверки директор дочернего общества с
    обычным HR-доступом читал бы численность и ФОТ соседних компаний группы.

    Платформенный администратор проходит всегда — у него и так есть доступ к
    любой схеме через django-admin, и запрет здесь создал бы лишь
    впечатление защиты.
    """
    if request.token.is_superuser:
        return None
    slug = current_company_or_none()
    if slug and companies.is_holding(slug):
        return None
    return json_error("Сводка по группе доступна только на поддомене холдинга", 403)


def _company_display_name(slug: str) -> str:
    """Имя компании из реестра, а сам слаг — если строки реестра уже нет.

    ``get_company`` документированно возвращает ``None`` на неизвестном
    слаге (осиротевшая строка после неудачного отката ``company_create``,
    см. CLAUDE.md, плюс обычный 5-секундный TTL его кэша) — сумма по
    компании в сводке при этом настоящая (представления зафиксированы до
    следующей пересборки), и терять всю строку сводки ради одной вывески
    было бы хуже, чем показать слаг вместо имени.
    """
    company = companies.get_company(slug)
    return company["name"] if company else slug


@api_view(methods=("GET",), auth="jwt", module="hr", level="read")
def holding_headcount(request):
    """Люди, структура и штат по каждой действующей компании группы.

    Авторизация — модульный гейт ``module="hr", level="read"`` (задача 6
    блока I добавила ``hr`` в ``apps.access.self_service.TRANSLATED_APPS`` —
    сторож ``apps.access.tests.test_gate`` с этого коммита требует гейт и
    здесь; отдельная кадровая проверка узла поверх него была снята задачей 9
    — ручка не спрашивает ничего тоньше уровня модуля). Поверх него — свой
    гейт по виду компании (``_deny_unless_holding``): гейт модуля → гейт вида
    компании → сервис → форма ответа.

    ``HoldingViewsUnavailable`` (``migrate_companies`` временно сносит
    представления) — 503, а не 500 и не 200 с нулями: директор обязан понять,
    что это «сводки пересобираются», а не «в группе никого нет».

    Имена компаний добавляются к строкам сервиса из реестра
    (``apps.companies.interface.get_company``) — сам сервис отдаёт только
    слаг, у него нет и не должно быть доступа к таблице ``Company``.
    ``get_company`` документированно отдаёт ``None``, если строки реестра уже
    нет (окно между сносом строки и следующей пересборкой представлений,
    плюс 5-секундный TTL его кэша — см. CLAUDE.md про осиротевшую строку
    после неудачного отката ``company_create``): в этом случае вывеска
    падает на сам слаг, а не роняет всю сводку 500-й — цифры по компании
    настоящие, отсутствует только имя.
    """
    denied = _deny_unless_holding(request)
    if denied is not None:
        return denied

    try:
        rows = holding_svc.headcount_by_company()
    except holding_svc.HoldingViewsUnavailable as exc:
        return json_error(str(exc), 503)

    company_rows = [
        schemas.HoldingCompanyRow(
            company_slug=row["company_slug"],
            company_name=_company_display_name(row["company_slug"]),
            employees_active=row["employees_active"],
            employees_total=row["employees_total"],
            departments_active=row["departments_active"],
            positions_active=row["positions_active"],
            staffing_headcount=row["staffing_headcount"],
            staffing_payroll_fund=row["staffing_payroll_fund"],
        )
        for row in rows
    ]
    totals = schemas.HoldingTotals(
        employees_active=sum(r.employees_active for r in company_rows),
        employees_total=sum(r.employees_total for r in company_rows),
        staffing_headcount=sum(r.staffing_headcount for r in company_rows),
        staffing_payroll_fund=sum(r.staffing_payroll_fund for r in company_rows),
    )
    return schemas.HoldingHeadcountOut(companies=company_rows, totals=totals)
