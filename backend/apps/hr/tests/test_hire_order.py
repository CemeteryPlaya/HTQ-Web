"""Приказ о приёме при создании карточки (волна 3, п.17, спека §2.3).

``POST employees/`` заводит приказ о приёме и отправляет его на согласование
или связывает новую карточку с приказом, который кадровик завёл раньше на
кандидата без карточки; ``GET orders/hire-candidates`` ищет такие приказы по
ФИО. Эффект живёт во вьюхе ``_create_employee`` и ``hire_order_service``, а не
в ``employee_service.create_employee`` (G-19): импорт из учёток и прямой вызов
сервиса приказов не заводят.

Модуль на уровне импорта берёт только модули, модели и фикстуры, а не имена
ещё не написанных функций: так файл собирается и на «старом коде» шага 7в
плана (связь есть, ``write_order_history`` без блокировки), где гонка обязана
упасть на числе записей истории.

Роли — явными строками ``RolePermission`` (под-узел без строки наследует
глубину предка). «Держатель приказов» — ``hr-senior``; «читатель приказов» —
своя роль с тест-предусловием. Тесты гонки (``transaction=True``) ролей не
используют вовсе: после такого теста ``public`` чистится, и системные роли
кадров могли бы пропасть в зависимости от порядка прогона.
"""
from __future__ import annotations

import datetime as dt
import io
import json
import logging
import threading
import time
from decimal import Decimal

import pytest
from django.core.cache import cache
from django.db import connection, transaction
from django.db.models.functions import Lower
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.access.models import Role, RoleAssignment, RolePermission, ScopeKind
from apps.core.models import ServiceStatus
from apps.hr import approval_hooks, rbac, schemas
from apps.hr.models import (
    Department, DocRegistration, Employee, EmployeeDraft, PersonnelHistory, PersonnelOrder,
    Position,
)
from apps.hr.services import approval_service
from apps.hr.services import employee_service as emp_svc
from apps.hr.services import hire_order_service
from apps.hr.services import hr_documents_service as hr_docs_svc
from apps.hr.services import registration_service as reg_svc
from apps.hr.tests.conftest import make_user
from apps.signoff import interface as signoff
from apps.signoff.models import ApprovalProcess
from htqweb import fallback as fallback_mod
from htqweb.authn.jwt import decode_token, issue_token_pair
from htqweb.http import ApiError

BASE = "/api/hr/v1"
CANDIDATES = f"{BASE}/orders/hire-candidates"
SUBJECT = "hr.personnel_order"
AUTO_BASIS = "Создан автоматически при вводе сотрудника"
UNAVAILABLE = {"detail": "Этот приказ о приёме недоступен для связи — обновите список",
               "code": "hire_order_unavailable"}
MISMATCH = {"detail": "Отдел или должность приказа не совпадают с карточкой",
            "code": "hire_order_mismatch"}
FORBIDDEN = {"detail": "Связать карточку с приказом может тот, кто ведёт кадровые приказы",
             "code": "hire_order_forbidden"}
NO_COMPANY = {"detail": "Доступно только на адресе компании", "code": "company_required"}
LOCALE_FAIL = ("LC_CTYPE базы не знает кириллицы — поиск приказов о приёме по ФИО не работает "
               "(спека волны 3, §2.3 п.1)")
WHOLE = hr_docs_svc.Ctx(department_id=None, sees_salary=False, edits_salary=False)


# ── помощники ───────────────────────────────────────────────────────────────

def _headers(user, slug: str) -> dict:
    token = issue_token_pair(user, company_slug=slug)["access"]
    return {"HTTP_X_HTQ_COMPANY": slug, "HTTP_AUTHORIZATION": f"Bearer {token}"}


def _with_role(slug: str, email: str, role: Role, *, department=None):
    user = make_user(email)
    RoleAssignment.objects.create(
        company_slug=slug, user_id=user.id, role=role,
        scope_kind=ScopeKind.DEPARTMENT if department else ScopeKind.COMPANY,
        scope_id=department.pk if department else None)
    return user, _headers(user, slug)


def _holder(slug: str, email: str = "ho-holder@htq.test", *, department=None):
    return _with_role(slug, email, Role.objects.get(code="hr-senior"), department=department)


def _custom_role(code: str, *, orders: dict | None) -> Role:
    role = Role.objects.create(code=code, title=f"{code} (тест)")
    RolePermission.objects.create(role=role, node="hr.employees",
                                  can_view=True, can_create=True, can_edit=True)
    RolePermission.objects.create(role=role, node="hr.orders", **(orders or {}))
    return role


def _reader(slug: str):
    return _with_role(slug, "ho-reader@htq.test",
                      _custom_role("t-ho-reader", orders={"can_view": True}))


def _no_orders(slug: str):
    return _with_role(slug, "ho-blind@htq.test", _custom_role("t-ho-blind", orders=None))


def _flags(user, slug: str, node: str) -> frozenset[str]:
    payload = decode_token(issue_token_pair(user, company_slug=slug)["access"])
    return rbac.NodeAccess(payload, slug).flags_for(node)


def _route(uid: int, *, flags: dict | None = None, condition=None) -> int:
    stage = {"order": 1, "name": "Кадровик", "quorum": "any", "approver_kind": "users",
             "user_ids": [uid]}
    if condition is not None:
        stage["condition"] = condition
    return signoff.configure_route(subject_type=SUBJECT, name="Приказ о приёме (тест)",
                                   stages=[stage], flags=flags)


def _order(department, position, name: str = "Иванов Иван Иванович", *, state: str = "draft",
           kind: str = "hire", employee=None, **over) -> PersonnelOrder:
    order = PersonnelOrder.objects.create(
        kind=kind, candidate_name=name, employee=employee, position=position,
        department=department, effective_date=dt.date(2026, 12, 7), basis="Заявление кандидата",
        **over)
    if state != "draft":
        PersonnelOrder.objects.filter(pk=order.pk).update(approval_state=state)
        order.refresh_from_db()
    return order


def _withdrawn(department, position, uid: int, name: str = "Иванов Иван Иванович"):
    """Отозванный приказ: отправлен и отозван — объект снова ``draft``, а
    последний процесс ``cancelled``."""
    order = _order(department, position, name)
    if not signoff.has_active_route(SUBJECT):
        _route(uid)
    process = signoff.start_process(subject_type=SUBJECT, subject_id=order.pk, initiator_id=uid)
    signoff.cancel_process(process_id=process["id"])
    order.refresh_from_db()
    assert order.approval_state == "draft"
    return order


def _task_of(order_id: int, uid: int) -> int:
    process = signoff.get_process_for(SUBJECT, order_id)
    for stage in process["stages"]:
        for task in stage["tasks"]:
            if task["user_id"] == uid and task["state"] == "pending":
                return task["id"]
    raise AssertionError(f"нет задачи пользователя {uid}")


def _approve(order_id: int, uid: int) -> None:
    result = signoff.decide_many(actor_id=uid, items=[
        {"task_id": _task_of(order_id, uid), "decision": "approve"}])
    assert result[0]["ok"], result


def _body(department, position, email: str, **over) -> dict:
    body = {"first_name": "Иван", "last_name": "Иванов", "middle_name": "Иванович",
            "email": email, "department_id": department.pk, "position_id": position.pk,
            "hire_date": "2026-12-01"}
    body.update(over)
    return body


def _post(headers: dict, body: dict):
    return Client().post(f"{BASE}/employees/", data=json.dumps(body, ensure_ascii=False),
                         content_type="application/json", **headers)


def _search(headers: dict, last_name: str, first_name: str, middle_name: str = ""):
    return Client().get(CANDIDATES, {"last_name": last_name, "first_name": first_name,
                                     "middle_name": middle_name}, **headers)


def _ids(resp) -> list[int]:
    assert resp.status_code == 200, resp.content
    return [row["id"] for row in resp.json()["items"]]


def _set_created(order, when) -> None:
    PersonnelOrder.objects.filter(pk=order.pk).update(created_at=when)


def _sql(ctx, needle: str) -> list[str]:
    return [q["sql"] for q in ctx.captured_queries if needle in q["sql"]]


def _disable_signoff() -> None:
    ServiceStatus.objects.update_or_create(app_label="signoff", defaults={"enabled": False})
    cache.clear()


def _fallback_lines(caplog, site: str) -> list[logging.LogRecord]:
    return [r for r in caplog.records if f"FALLBACK site={site}" in r.getMessage()]


# ══ создание и отправка ════════════════════════════════════════════════════

@pytest.mark.django_db
def test_create_employee_files_hire_order(company_row, department, position):
    user, headers = _holder(company_row)
    _route(user.id)
    resp = _post(headers, _body(department, position, "ho-ac1@htq.test"))
    assert resp.status_code == 201, resp.content
    employee = Employee.objects.get(email="ho-ac1@htq.test")
    orders = list(PersonnelOrder.objects.all())
    assert len(orders) == 1
    order = orders[0]
    assert order.kind == "hire" and order.employee_id == employee.pk
    assert order.department_id == department.pk and order.position_id == position.pk
    assert order.effective_date == employee.hire_date
    assert order.basis == AUTO_BASIS
    assert order.approval_state == "pending"
    assert resp.json()["hire_order"] == {"id": order.pk, "state": "pending", "linked": False,
                                         "history_written": False, "registration": None}
    process = signoff.get_process_for(SUBJECT, order.pk)
    assert process["initiator_id"] == user.id


@pytest.mark.django_db
def test_no_route_draft(company_row, department, position):
    _user, headers = _holder(company_row)
    resp = _post(headers, _body(department, position, "ho-ac2@htq.test"))
    assert resp.status_code == 201, resp.content
    assert Employee.objects.filter(email="ho-ac2@htq.test").exists()
    order = PersonnelOrder.objects.get()
    assert order.approval_state == "draft"
    hire_order = resp.json()["hire_order"]
    assert hire_order["state"] == "draft"
    assert hire_order["error"]["code"] == "route_not_configured"
    assert hire_order["error"]["detail"]


@pytest.mark.django_db
def test_signoff_disabled(company_row, department, position):
    user, headers = _holder(company_row)
    _route(user.id)
    _disable_signoff()
    resp = _post(headers, _body(department, position, "ho-ac3@htq.test"))
    assert resp.status_code == 201, resp.content
    assert PersonnelOrder.objects.get().approval_state == "draft"
    assert resp.json()["hire_order"]["error"]["code"] == "service_disabled"


def _boom(*_args, **_kwargs):
    raise RuntimeError("сбой перед движком")


@pytest.mark.django_db
def test_unexpected_submit_error_log_mode(company_row, department, position, monkeypatch,
                                          fallback_log_mode, caplog):
    user, headers = _holder(company_row)
    _route(user.id)
    monkeypatch.setattr(approval_service, "submit_for_approval", _boom)
    caplog.set_level(logging.INFO, logger="htqweb.fallback")
    resp = _post(headers, _body(department, position, "ho-ac4@htq.test"))
    assert resp.status_code == 201, resp.content
    assert PersonnelOrder.objects.get().approval_state == "draft"
    hire_order = resp.json()["hire_order"]
    assert hire_order["error"] == {"code": "submit_failed",
                                   "detail": "Не удалось отправить приказ на согласование"}
    assert _fallback_lines(caplog, "hr.hire_order.submit_failed")


@pytest.mark.django_db
def test_submit_strict_raises_with_cause(department, position, monkeypatch, settings):
    settings.FALLBACK_MODE = "strict"
    order = _order(department, position)
    failure = RuntimeError("сбой перед движком")

    def boom(*_args, **_kwargs):
        raise failure

    monkeypatch.setattr(approval_service, "submit_for_approval", boom)
    with pytest.raises(fallback_mod.FallbackNotAllowed) as exc:
        hire_order_service.submit(order.pk, actor_id=1)
    assert exc.value.__cause__ is failure


@pytest.mark.django_db
def test_error_after_process_commit_pending(company_row, department, position, monkeypatch,
                                            fallback_log_mode, caplog):
    user, headers = _holder(company_row)
    _route(user.id)
    real = approval_service.submit_for_approval

    def submit_then_fail(*args, **kwargs):
        real(*args, **kwargs)
        raise RuntimeError("сбой сериализации после коммита процесса")

    monkeypatch.setattr(approval_service, "submit_for_approval", submit_then_fail)
    caplog.set_level(logging.INFO, logger="htqweb.fallback")
    resp = _post(headers, _body(department, position, "ho-ac5@htq.test"))
    assert resp.status_code == 201, resp.content
    hire_order = resp.json()["hire_order"]
    assert hire_order["state"] == "pending"
    assert "error" not in hire_order
    assert _fallback_lines(caplog, "hr.hire_order.submit_failed")


@pytest.mark.django_db
@pytest.mark.parametrize("refusal", [signoff.AlreadyInApproval, signoff.SubjectLocked],
                         ids=["already-in-approval", "subject-locked"])
def test_known_engine_refusals_no_fallback(company_row, department, position, monkeypatch,
                                           caplog, refusal):
    assert fallback_mod.mode() == "strict"
    _user, headers = _holder(company_row)

    def refuse(*_args, **_kwargs):
        raise refusal("движок отказал")

    monkeypatch.setattr(approval_service, "submit_for_approval", refuse)
    caplog.set_level(logging.INFO, logger="htqweb.fallback")
    resp = _post(headers, _body(department, position, "ho-ac6@htq.test"))
    assert resp.status_code == 201, resp.content
    hire_order = resp.json()["hire_order"]
    assert hire_order["state"] == "draft"
    assert hire_order["error"] == {"code": "submit_failed", "detail": "движок отказал"}
    assert [r for r in caplog.records if "FALLBACK" in r.getMessage()] == []


@pytest.mark.django_db
def test_salary_from_card(company_row, department, position):
    _user, headers = _holder(company_row)
    with_salary = _post(headers, _body(department, position, "ho-ac7a@htq.test",
                                       card_t2={"financial": {"salary": "450000.50"}}))
    assert with_salary.status_code == 201, with_salary.content
    order = PersonnelOrder.objects.get(employee__email="ho-ac7a@htq.test")
    assert order.salary == Decimal("450000.50")

    without = _post(headers, _body(department, position, "ho-ac7b@htq.test"))
    assert without.status_code == 201, without.content
    assert PersonnelOrder.objects.get(employee__email="ho-ac7b@htq.test").salary == Decimal("0")


@pytest.mark.django_db
def test_terminated_no_order(company_row, department, position):
    _user, headers = _holder(company_row)
    resp = _post(headers, _body(department, position, "ho-ac8a@htq.test", status="terminated"))
    assert resp.status_code == 201, resp.content
    assert resp.json()["hire_order"] is None
    assert not PersonnelOrder.objects.exists()

    candidate = _order(department, position)
    linked = _post(headers, _body(department, position, "ho-ac8b@htq.test", status="terminated",
                                  hire_order={"link_id": candidate.pk}))
    assert linked.status_code == 201, linked.content
    assert linked.json()["hire_order"] is None
    candidate.refresh_from_db()
    assert candidate.employee_id is None
    assert PersonnelOrder.objects.count() == 1


@pytest.mark.django_db
@pytest.mark.parametrize("choice", [{}, {"link_id": 1, "create": True}, {"create": False},
                                    {"create": True, "extra": 1}],
                         ids=["empty", "both", "create-false", "extra-key"])
def test_hire_order_body_validation(company_row, department, position, choice):
    _user, headers = _holder(company_row)
    resp = _post(headers, _body(department, position, "ho-ac9@htq.test", hire_order=choice))
    assert resp.status_code == 422, resp.content
    assert not Employee.objects.filter(email="ho-ac9@htq.test").exists()
    assert not PersonnelOrder.objects.exists()


@pytest.mark.django_db
def test_failed_create_leaves_no_order(company_row, department, position):
    _user, headers = _holder(company_row)
    Employee.objects.create(first_name="Занят", last_name="Адресом", email="ho-taken@htq.test",
                            department=department, position=position, hire_date="2024-01-01")
    resp = _post(headers, _body(department, position, "ho-taken@htq.test"))
    assert resp.status_code == 409, resp.content
    assert not PersonnelOrder.objects.exists()


@pytest.mark.django_db
def test_bulk_import_and_service_create_no_order(company_row, department, position):
    _user, headers = _holder(company_row)
    imported = make_user("ho-import@htq.test", first_name="Импорт", last_name="Учёткин")
    resp = Client().post(f"{BASE}/employees/bulk-import/", data=json.dumps({
        "user_ids": [imported.id], "department_id": department.pk, "position_id": position.pk,
        "hire_date": "2026-12-01"}), content_type="application/json", **headers)
    assert resp.status_code == 200, resp.content
    assert resp.json()["created_count"] == 1

    emp_svc.create_employee(schemas.EmployeeCreate(
        first_name="Сервис", last_name="Прямой", email="ho-direct@htq.test",
        department_id=department.pk, position_id=position.pk, hire_date=dt.date(2026, 12, 1)),
        changed_by_id=1)
    assert not PersonnelOrder.objects.exists()


@pytest.mark.django_db
def test_created_and_approved_in_start(company_row, department, position):
    user, headers = _holder(company_row)
    _route(user.id, flags={"skip_unmatched_groups": True},
           condition=[{"field": "kind", "op": "in", "value": ["dismiss"]}])
    resp = _post(headers, _body(department, position, "ho-ac35a@htq.test"))
    assert resp.status_code == 201, resp.content
    order = PersonnelOrder.objects.get(employee__email="ho-ac35a@htq.test")
    assert resp.json()["hire_order"] == {"id": order.pk, "state": "approved", "linked": False,
                                         "history_written": True, "registration": None}
    history = PersonnelHistory.objects.filter(source_order=order)
    assert history.count() == 1
    assert history.get().event_type == "hired"
    assert history.get().employee_id == order.employee_id

    candidate = _order(department, position)
    linked = _post(headers, _body(department, position, "ho-ac35b@htq.test",
                                  hire_order={"link_id": candidate.pk}))
    assert linked.status_code == 201, linked.content
    body = linked.json()["hire_order"]
    assert body["state"] == "approved" and body["linked"] is True
    assert body["history_written"] is True and "error" not in body
    assert PersonnelHistory.objects.filter(source_order=candidate).count() == 1


# ══ связь с заведённым приказом ════════════════════════════════════════════

@pytest.mark.django_db
def test_linking_existing_hire_order_creates_no_second(company_row, department, position):
    _user, headers = _holder(company_row)
    order = _order(department, position, state="pending")
    stale = timezone.now() - dt.timedelta(hours=1)
    PersonnelOrder.objects.filter(pk=order.pk).update(updated_at=stale)
    processes = ApprovalProcess.objects.count()

    resp = _post(headers, _body(department, position, "ho-ac11@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 201, resp.content
    employee = Employee.objects.get(email="ho-ac11@htq.test")
    order.refresh_from_db()
    assert order.employee_id == employee.pk
    assert order.candidate_name == "Иванов Иван Иванович"
    assert order.approval_state == "pending"
    assert order.updated_at > stale
    assert PersonnelOrder.objects.count() == 1
    assert ApprovalProcess.objects.count() == processes
    assert resp.json()["hire_order"] == {"id": order.pk, "state": "pending", "linked": True,
                                         "history_written": False, "registration": None}


@pytest.mark.django_db
def test_link_draft_submits(company_row, department, position):
    user, headers = _holder(company_row)
    without_route = _order(department, position)
    resp = _post(headers, _body(department, position, "ho-ac12a@htq.test",
                                hire_order={"link_id": without_route.pk}))
    assert resp.status_code == 201, resp.content
    without_route.refresh_from_db()
    assert without_route.employee_id is not None
    assert without_route.approval_state == "draft"
    body = resp.json()["hire_order"]
    assert body["state"] == "draft" and body["linked"] is True
    assert body["error"]["code"] == "route_not_configured"

    _route(user.id)
    with_route = _order(department, position, "Иванов Иван Иванович")
    resp = _post(headers, _body(department, position, "ho-ac12b@htq.test",
                                hire_order={"link_id": with_route.pk}))
    assert resp.status_code == 201, resp.content
    with_route.refresh_from_db()
    assert with_route.approval_state == "pending"
    assert ApprovalProcess.objects.filter(subject_type=SUBJECT,
                                          subject_id=str(with_route.pk)).count() == 1
    body = resp.json()["hire_order"]
    assert body["state"] == "pending" and body["linked"] is True and "error" not in body


@pytest.mark.django_db
def test_link_rework_not_submitted(company_row, department, position):
    user, headers = _holder(company_row)
    _route(user.id)
    order = _order(department, position, state="rework")
    processes = ApprovalProcess.objects.count()
    resp = _post(headers, _body(department, position, "ho-ac13@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 201, resp.content
    order.refresh_from_db()
    assert order.employee_id is not None and order.approval_state == "rework"
    assert ApprovalProcess.objects.count() == processes
    body = resp.json()["hire_order"]
    assert body["state"] == "rework" and "error" not in body
    assert body["history_written"] is False
    assert not PersonnelHistory.objects.filter(source_order=order).exists()


@pytest.mark.django_db
def test_linking_approved_hire_order_writes_history(company_row, department, position):
    _user, headers = _holder(company_row)
    order = _order(department, position, state="approved")
    resp = _post(headers, _body(department, position, "ho-ac14@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 201, resp.content
    employee = Employee.objects.get(email="ho-ac14@htq.test")
    history = PersonnelHistory.objects.get(source_order=order)
    assert history.event_type == "hired"
    assert history.employee_id == employee.pk
    assert history.event_date == order.effective_date
    assert history.order_number == order.basis
    body = resp.json()["hire_order"]
    assert body["history_written"] is True and body["state"] == "approved"
    assert body["linked"] is True and "error" not in body


@pytest.mark.django_db
def test_relink_reapproval_one_history(company_row, department, position):
    user, headers = _holder(company_row)
    order = _order(department, position, state="approved")
    resp = _post(headers, _body(department, position, "ho-ac15@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 201, resp.content
    assert PersonnelHistory.objects.filter(source_order=order).count() == 1

    # Возвращён на доработку и утверждён снова — тем же колбэком движка.
    PersonnelOrder.objects.filter(pk=order.pk).update(approval_state="rework")
    _route(user.id)
    approval_service.submit_for_approval(SUBJECT, order.pk, actor_id=user.id)
    _approve(order.pk, user.id)
    order.refresh_from_db()
    assert order.approval_state == "approved"
    assert PersonnelHistory.objects.filter(source_order=order).count() == 1


def _unavailable_case(case: str, company_row, department, position, uid: int):
    """(вызывающий, заголовки, приказ или ``None``, отдел и должность карточки)."""
    if case == "no-view":
        user, headers = _no_orders(company_row)
        return user, headers, _order(department, position), department, position
    if case == "other-department":
        other = Department.objects.create(name="Чужой отдел (связь)", path="ho-foreign")
        other_position = Position.objects.create(title="Инженер (чужой)", department=other,
                                                 weight=4601)
        user, headers = _holder(company_row, "ho-scoped@htq.test", department=department)
        return user, headers, _order(other, other_position), other, other_position
    user, headers = _holder(company_row, f"ho-{case}@htq.test")
    if case == "rejected":
        order = _order(department, position, state="rejected")
    elif case == "withdrawn":
        order = _withdrawn(department, position, uid)
    elif case == "dismiss":
        order = _order(department, position, kind="dismiss")
    elif case == "with-employee":
        someone = Employee.objects.create(first_name="Уже", last_name="Связан",
                                          email="ho-linked@htq.test", department=department,
                                          position=position, hire_date="2024-01-01")
        order = _order(department, position, employee=someone)
    else:
        assert case == "missing"
        order = None
    return user, headers, order, department, position


@pytest.mark.django_db
@pytest.mark.parametrize("case", ["rejected", "withdrawn", "dismiss", "with-employee", "missing",
                                  "other-department", "no-view"])
def test_link_unavailable_409(company_row, department, position, case):
    approver = make_user("ho-approver-16@htq.test")
    user, headers, order, card_department, card_position = _unavailable_case(
        case, company_row, department, position, approver.id)
    if case == "no-view":
        assert "view" not in _flags(user, company_row, "hr.orders")
    before = None
    if order is not None:
        stale = timezone.now() - dt.timedelta(hours=1)
        PersonnelOrder.objects.filter(pk=order.pk).update(updated_at=stale)
        order.refresh_from_db()
        before = (order.updated_at, order.employee_id, order.approval_state)
    link_id = order.pk if order is not None else 999_999
    resp = _post(headers, _body(card_department, card_position, "ho-ac16@htq.test",
                                hire_order={"link_id": link_id}))
    assert resp.status_code == 409, resp.content
    assert resp.json() == UNAVAILABLE
    assert not Employee.objects.filter(email="ho-ac16@htq.test").exists()
    if order is not None:
        order.refresh_from_db()
        assert (order.updated_at, order.employee_id, order.approval_state) == before


@pytest.mark.django_db
def test_reader_role_precondition(company_row):
    user, _headers_ = _reader(company_row)
    flags = _flags(user, company_row, "hr.orders")
    assert "view" in flags and "edit" not in flags
    blind, _h = _no_orders(company_row)
    assert "view" not in _flags(blind, company_row, "hr.orders")


@pytest.mark.django_db
def test_link_reader_403(company_row, department, position):
    _user, headers = _reader(company_row)
    order = _order(department, position)
    before = order.updated_at
    resp = _post(headers, _body(department, position, "ho-ac17@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 403, resp.content
    assert resp.json() == FORBIDDEN
    assert not Employee.objects.filter(email="ho-ac17@htq.test").exists()
    order.refresh_from_db()
    assert order.employee_id is None and order.updated_at == before


@pytest.mark.django_db
def test_link_mismatch_409(company_row, department, position, other_position):
    _user, headers = _holder(company_row)
    order = _order(department, other_position)
    resp = _post(headers, _body(department, position, "ho-ac18@htq.test",
                                hire_order={"link_id": order.pk}))
    assert resp.status_code == 409, resp.content
    assert resp.json() == MISMATCH
    assert not Employee.objects.filter(email="ho-ac18@htq.test").exists()
    order.refresh_from_db()
    assert order.employee_id is None


def test_hire_order_errors_hierarchy():
    assert issubclass(hire_order_service.HireOrderUnavailable, hire_order_service.HireOrderError)
    assert issubclass(hire_order_service.HireOrderMismatch, hire_order_service.HireOrderError)
    assert not issubclass(hire_order_service.HireOrderError,
                          (ValueError, PermissionError, ApiError))
    assert hire_order_service.HireOrderUnavailable.code == "hire_order_unavailable"
    assert hire_order_service.HireOrderMismatch.code == "hire_order_mismatch"
    assert hire_order_service.HireOrderError.status == 409


@pytest.mark.django_db
def test_discard_draft_rolled_back_on_link_refusal(company_row, department, position,
                                                   other_position):
    holder, headers = _holder(company_row)
    EmployeeDraft.objects.create(user_id=holder.id, step=7, data={"form": {}})
    wrong = _order(department, other_position)
    resp = _post(headers, _body(department, position, "ho-ac28a@htq.test", discard_draft=True,
                                hire_order={"link_id": wrong.pk}))
    assert resp.status_code == 409 and resp.json() == MISMATCH
    assert EmployeeDraft.objects.filter(user_id=holder.id).exists()
    assert not Employee.objects.filter(email="ho-ac28a@htq.test").exists()

    reader, reader_headers = _reader(company_row)
    EmployeeDraft.objects.create(user_id=reader.id, step=7, data={"form": {}})
    fitting = _order(department, position)
    resp = _post(reader_headers, _body(department, position, "ho-ac28b@htq.test",
                                       discard_draft=True, hire_order={"link_id": fitting.pk}))
    assert resp.status_code == 403 and resp.json() == FORBIDDEN
    assert EmployeeDraft.objects.filter(user_id=reader.id).exists()
    assert not Employee.objects.filter(email="ho-ac28b@htq.test").exists()

    resp = _post(headers, _body(department, position, "ho-ac28c@htq.test", discard_draft=True,
                                hire_order={"link_id": fitting.pk}))
    assert resp.status_code == 201, resp.content
    assert not EmployeeDraft.objects.filter(user_id=holder.id).exists()


@pytest.mark.django_db
def test_write_order_history_direct(department, position):
    lonely = _order(department, position, state="approved")
    assert approval_hooks.write_order_history(lonely.pk) is False
    assert not PersonnelHistory.objects.filter(source_order=lonely).exists()

    employee = Employee.objects.create(first_name="Иван", last_name="Иванов",
                                       email="ho-ac29@htq.test", department=department,
                                       position=position, hire_date="2026-12-01")
    PersonnelOrder.objects.filter(pk=lonely.pk).update(employee=employee)
    assert approval_hooks.write_order_history(lonely.pk) is True
    assert PersonnelHistory.objects.filter(source_order=lonely, employee=employee).count() == 1


@pytest.mark.django_db
def test_link_fills_registration_snapshot(company_row, department, position):
    holder, headers = _holder(company_row)
    order = _order(department, position, state="approved")
    spec = hr_docs_svc.SPECS["orders"]
    hr_docs_svc.register_doc(spec, order.pk, WHOLE, user_id=holder.id)
    reg_svc.annul(doc="orders", object_id=order.pk, reason="ошибка номера", user_id=holder.id)
    hr_docs_svc.register_doc(spec, order.pk, WHOLE, user_id=holder.id)
    live = reg_svc.live("orders", order.pk)
    year = live.reg_date.year
    bonus_reg = DocRegistration.objects.create(
        journal="incentive", year=year, seq=900, number="900-п", reg_date=live.reg_date,
        doc="bonuses", object_id=order.pk, employee=None, title="Премия (чужой тип)")
    titles = dict(DocRegistration.objects.filter(doc="orders", object_id=order.pk)
                  .values_list("pk", "title"))
    # Предусловие: правку зарегистрированного приказа замок отбивает (409).
    with pytest.raises((signoff.SubjectLocked, reg_svc.RegistrationError)):
        hr_docs_svc.update(spec, order.pk, {"basis": "Правка"}, WHOLE)

    resp = _post(headers, _body(department, position, "ho-ac34@htq.test",
                                personnel_number="Т-0034", hire_order={"link_id": order.pk}))
    assert resp.status_code == 201, resp.content
    employee = Employee.objects.get(email="ho-ac34@htq.test")
    regs = DocRegistration.objects.filter(doc="orders", object_id=order.pk)
    assert regs.count() == 2
    assert {reg.employee_id for reg in regs} == {employee.pk}
    assert {reg.pk: reg.title for reg in regs} == titles
    bonus_reg.refresh_from_db()
    assert bonus_reg.employee_id is None
    body = resp.json()["hire_order"]
    assert body["registration"]["label"] == reg_svc.label(live)
    assert PersonnelHistory.objects.get(source_order=order).order_number == reg_svc.label(live)

    journal = Client().get(f"{BASE}/registration-journal",
                           {"journal": live.journal, "year": year}, **headers)
    assert journal.status_code == 200, journal.content
    rows = [row for row in journal.json()["rows"] if row["doc"] == "orders"
            and row["object_id"] == order.pk]
    assert len(rows) == 2
    assert {row["employee_name"] for row in rows} == {"Иванов Иван Иванович"}
    assert {row["personnel_number"] for row in rows} == {"Т-0034"}

    xlsx = Client().get(f"{BASE}/registration-journal.xlsx",
                        {"journal": live.journal, "year": year}, **headers)
    assert xlsx.status_code == 200
    from openpyxl import load_workbook

    sheet = load_workbook(io.BytesIO(xlsx.content)).active
    cells = {str(cell.value) for row in sheet.iter_rows() for cell in row if cell.value}
    assert any("Иванов Иван Иванович" in value for value in cells)
    assert any("Т-0034" in value for value in cells)

    # То же у зарегистрированного приказа, возвращённого на доработку.
    rework = _order(department, position, "Петров Пётр", state="approved")
    hr_docs_svc.register_doc(spec, rework.pk, WHOLE, user_id=holder.id)
    PersonnelOrder.objects.filter(pk=rework.pk).update(approval_state="rework")
    processes = ApprovalProcess.objects.count()
    resp = _post(headers, _body(department, position, "ho-ac34b@htq.test", first_name="Пётр",
                                last_name="Петров", middle_name=None,
                                hire_order={"link_id": rework.pk}))
    assert resp.status_code == 201, resp.content
    second = Employee.objects.get(email="ho-ac34b@htq.test")
    assert reg_svc.live("orders", rework.pk).employee_id == second.pk
    assert ApprovalProcess.objects.count() == processes
    assert "error" not in resp.json()["hire_order"]


# ══ гонка «связь ↔ утверждение» ════════════════════════════════════════════

def _race_world(suffix: str):
    """Маршрут из одного этапа, приказ на кандидата отправлен (``pending``),
    карточка с тем же отделом и должностью заведена заранее. Ролей нет."""
    department = Department.objects.create(name=f"Отдел гонки {suffix}", path=f"race-{suffix}")
    position = Position.objects.create(title=f"Инженер гонки {suffix}", department=department,
                                       weight=4700)
    approver = make_user(f"race-approver-{suffix}@htq.test")
    _route(approver.id)
    order = _order(department, position, "Гонкин Иван")
    signoff.start_process(subject_type=SUBJECT, subject_id=order.pk, initiator_id=approver.id)
    employee = Employee.objects.create(first_name="Иван", last_name="Гонкин",
                                       email=f"race-{suffix}@htq.test", department=department,
                                       position=position, hire_date="2026-12-01")
    return order, employee, approver.id, _task_of(order.pk, approver.id)


def _my_pid() -> int:
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_backend_pid()")
        return cursor.fetchone()[0]


def _wait(event: threading.Event, step: str) -> None:
    if not event.wait(timeout=5):
        pytest.fail(f"{step}: не дождались за 5 с")


def _wait_lock(pid: int, step: str) -> None:
    deadline = time.monotonic() + 5
    with connection.cursor() as cursor:
        while time.monotonic() < deadline:
            cursor.execute("SELECT wait_event_type FROM pg_stat_activity WHERE pid = %s", [pid])
            row = cursor.fetchone()
            if row is not None and row[0] == "Lock":
                return
            threading.Event().wait(0.02)
    pytest.fail(f"{step}: поток не встал на блокировку строки за 5 с")


@pytest.mark.django_db
def test_link_and_history_lock_for_update(department, position):
    order = _order(department, position, state="approved")
    employee = Employee.objects.create(first_name="Иван", last_name="Иванов",
                                       email="ho-lock@htq.test", department=department,
                                       position=position, hire_date="2026-12-01")
    needle = 'FOR UPDATE OF "hr_personnelorder"'
    with CaptureQueriesContext(connection) as link_ctx, transaction.atomic():
        hire_order_service.link(order.pk, employee, WHOLE)
    assert any(needle in sql for sql in _sql(link_ctx, '"hr_personnelorder"')), \
        "связь не запирает приказ"
    with CaptureQueriesContext(connection) as history_ctx, transaction.atomic():
        approval_hooks.write_order_history(order.pk)
    selects = [sql for sql in _sql(history_ctx, '"hr_personnelorder"')
               if sql.lstrip().upper().startswith("SELECT")]
    assert selects and needle in selects[0], "write_order_history читает приказ без блокировки"


@pytest.mark.django_db(transaction=True)
def test_race_link_first():
    order, employee, approver_id, task_id = _race_world("a")
    pids: dict[str, int] = {}
    results: dict[str, object] = {}
    errors: list[BaseException] = []
    a_linked, release_a, b_started = threading.Event(), threading.Event(), threading.Event()

    def link_thread():
        try:
            pids["a"] = _my_pid()
            with transaction.atomic():
                results["a"] = hire_order_service.link(order.pk, employee, WHOLE)
                a_linked.set()
                if not release_a.wait(timeout=5):
                    raise AssertionError("A: не дождались release_a")
        except BaseException as exc:  # noqa: BLE001 — поток отдаёт ошибку главному
            errors.append(exc)
        finally:
            connection.close()

    def approve_thread():
        try:
            pids["b"] = _my_pid()
            b_started.set()
            results["b"] = signoff.decide_many(actor_id=approver_id, items=[
                {"task_id": task_id, "decision": "approve"}])
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            connection.close()

    a = threading.Thread(target=link_thread)
    b = threading.Thread(target=approve_thread)
    try:
        a.start()
        _wait(a_linked, "A: связь записана")
        b.start()
        _wait(b_started, "B: соединение открыто")
        _wait_lock(pids["b"], "B: утверждение ждёт строку приказа")
    finally:
        release_a.set()
        a.join(timeout=10)
        b.join(timeout=10)
    assert not errors, errors
    assert results["b"][0]["ok"], results["b"]
    order.refresh_from_db()
    assert order.approval_state == "approved"
    assert results["a"].history_written is False
    assert PersonnelHistory.objects.filter(source_order=order, employee=employee,
                                           event_type="hired").count() == 1


@pytest.mark.django_db(transaction=True)
def test_race_approve_first():
    order, employee, approver_id, task_id = _race_world("b")
    pids: dict[str, int] = {}
    results: dict[str, object] = {}
    errors: list[BaseException] = []
    b_approved, release_b, a_started = threading.Event(), threading.Event(), threading.Event()

    def approve_thread():
        try:
            pids["b"] = _my_pid()
            with transaction.atomic():
                results["b"] = signoff.decide_many(actor_id=approver_id, items=[
                    {"task_id": task_id, "decision": "approve"}])
                b_approved.set()
                if not release_b.wait(timeout=5):
                    raise AssertionError("B: не дождались release_b")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            connection.close()

    def link_thread():
        try:
            pids["a"] = _my_pid()
            a_started.set()
            with transaction.atomic():
                results["a"] = hire_order_service.link(order.pk, employee, WHOLE)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            connection.close()

    b = threading.Thread(target=approve_thread)
    a = threading.Thread(target=link_thread)
    try:
        b.start()
        _wait(b_approved, "B: утверждение записано")
        a.start()
        _wait(a_started, "A: соединение открыто")
        _wait_lock(pids["a"], "A: связь ждёт строку приказа")
    finally:
        release_b.set()
        b.join(timeout=10)
        a.join(timeout=10)
    assert not errors, errors
    assert results["b"][0]["ok"], results["b"]
    order.refresh_from_db()
    assert order.approval_state == "approved"
    assert results["a"].history_written is True
    assert PersonnelHistory.objects.filter(source_order=order, employee=employee,
                                           event_type="hired").count() == 1


# ══ поиск заведённых приказов ══════════════════════════════════════════════

@pytest.mark.django_db
def test_locale_precondition(department, position):
    order = _order(department, position, "ЖЁ")
    lowered = PersonnelOrder.objects.annotate(l=Lower("candidate_name")).get(pk=order.pk).l
    assert lowered == "жё", LOCALE_FAIL
    assert PersonnelOrder.objects.filter(pk=order.pk,
                                         candidate_name__regex=r"^[[:alpha:]]+$").exists(), \
        LOCALE_FAIL


@pytest.mark.django_db
def test_candidates_states_filter(company_row, department, position):
    _holder_user, headers = _holder(company_row)
    approver = make_user("ho-approver-20@htq.test")
    first = _order(department, position, "Иванов Иван Иванович")
    second = _order(department, position, "иванов  иван", state="approved")
    _order(department, position, "ИВАНОВ ИВАН ПЕТРОВИЧ", state="pending")
    _order(department, position, "Иванов Иван Иванович", state="rejected")
    _withdrawn(department, position, approver.id)
    rework = _order(department, position, "Иванов Иван Иванович", state="rework")
    someone = Employee.objects.create(first_name="Иван", last_name="Иванов",
                                      email="ho-ac20@htq.test", department=department,
                                      position=position, hire_date="2024-01-01")
    _order(department, position, "Иванов Иван Иванович", employee=someone)
    _order(department, position, "Иванов Иван Иванович", kind="dismiss")
    found = _ids(_search(headers, "Иванов", "Иван", "Иванович"))
    assert sorted(found) == sorted([first.pk, second.pk, rework.pk])


@pytest.mark.django_db
def test_candidates_without_middle_name(company_row, department, position):
    _user, headers = _holder(company_row)
    wanted = [_order(department, position, name).pk
              for name in ("Иванов Иван Иванович", "Иванов Иван Петрович", "Иванов Иван")]
    _order(department, position, "Иванова Ивана")
    _order(department, position, "Иван Иванов")
    assert sorted(_ids(_search(headers, "Иванов", "Иван", ""))) == sorted(wanted)


@pytest.mark.django_db
def test_candidates_yo_equals_e(company_row, department, position):
    _user, headers = _holder(company_row)
    yo = _order(department, position, "Семёнов Пётр")
    upper = _order(department, position, "СЕМЁНОВ ПЁТР")
    plain = _order(department, position, "Семенов Петр")
    assert sorted(_ids(_search(headers, "Семенов", "Петр"))) == sorted([yo.pk, upper.pk,
                                                                        plain.pk])
    assert sorted(_ids(_search(headers, "Семёнов", "Пётр"))) == sorted([yo.pk, upper.pk,
                                                                        plain.pk])


@pytest.mark.django_db
def test_candidates_empty_names_no_sql(company_row, department, position):
    _user, headers = _holder(company_row)
    _order(department, position)
    _search(headers, "Иванов", "Иван")  # прогрев кэша ServiceStatus (G-11)
    for last, first in (("", "Иван"), ("Иванов", ""), ("  ", "Иван")):
        with CaptureQueriesContext(connection) as ctx:
            resp = _search(headers, last, first)
        assert resp.status_code == 200 and resp.json() == {"items": []}
        assert _sql(ctx, '"hr_personnelorder"') == []
    assert hire_order_service.find_candidates(WHOLE, last_name="", first_name="Иван",
                                              middle_name="", can_link=True) == []


@pytest.mark.django_db
def test_candidates_limit_and_order(company_row, department, position):
    _user, headers = _holder(company_row)
    now = timezone.now()
    by_i = {}
    for i in range(1, 26):
        order = _order(department, position, "Пачкин Лимит")
        _set_created(order, now - dt.timedelta(minutes=i))
        by_i[i] = order.pk
    found = _ids(_search(headers, "Пачкин", "Лимит"))
    assert found == [by_i[i] for i in range(1, 21)]


@pytest.mark.django_db
def test_candidates_equal_created_at_by_id(company_row, department, position):
    _user, headers = _holder(company_row)
    when = timezone.now() - dt.timedelta(hours=2)
    first = _order(department, position, "Равнов Миг")
    second = _order(department, position, "Равнов Миг")
    _set_created(first, when)
    _set_created(second, when)
    assert _ids(_search(headers, "Равнов", "Миг")) == [second.pk, first.pk]


@pytest.mark.django_db
def test_candidates_short_surname_regex(company_row, department, position):
    _user, headers = _holder(company_row)
    now = timezone.now()
    short = _order(department, position, "Ли Ан")
    _set_created(short, now - dt.timedelta(days=1))
    noise = [PersonnelOrder(kind="hire", candidate_name=name, position=position,
                            department=department, effective_date=dt.date(2026, 12, 7))
             for _ in range(70) for name in ("Лиханов Ан", "Ли Анатолий", "Ланин Ли")]
    created = PersonnelOrder.objects.bulk_create(noise)
    for i, order in enumerate(created, start=1):
        _set_created(order, now - dt.timedelta(seconds=i))
    spaced = _order(department, position, "  Ли\tАн")
    dashed = _order(department, position, "-Ли Ан")
    _set_created(spaced, now - dt.timedelta(days=2))
    _set_created(dashed, now - dt.timedelta(days=3))

    _search(headers, "Ли", "Ан")  # прогрев
    with CaptureQueriesContext(connection) as ctx:
        resp = _search(headers, "Ли", "Ан")
    assert _ids(resp) == [short.pk, spaced.pk]
    orders_sql = _sql(ctx, '"hr_personnelorder"')
    assert orders_sql and all("~" in sql for sql in orders_sql)
    assert not any("LIKE" in sql.upper() for sql in orders_sql)

    # SQL-отбор пропускает и «-Ли Ан», отвергает его сравнение в Python.
    pattern = hire_order_service._sql_pattern(["ли"], ["ан"])
    sql_ids = set(hire_order_service._normalized(PersonnelOrder.objects.all())
                  .filter(_cn__regex=pattern).values_list("pk", flat=True))
    assert {short.pk, spaced.pk, dashed.pk} == sql_ids


@pytest.mark.django_db
def test_candidates_scope_and_can_link(company_row, department, position):
    _blind, blind_headers = _no_orders(company_row)
    _order(department, position)
    _search(blind_headers, "Иванов", "Иван")  # прогрев
    with CaptureQueriesContext(connection) as ctx:
        resp = _search(blind_headers, "Иванов", "Иван")
    assert resp.status_code == 200 and resp.json() == {"items": []}
    assert _sql(ctx, '"hr_personnelorder"') == []

    other = Department.objects.create(name="Соседний отдел (поиск)", path="ho-neighbour")
    other_position = Position.objects.create(title="Инженер (соседний)", department=other,
                                             weight=4602)
    foreign = _order(other, other_position)
    _scoped, scoped_headers = _holder(company_row, "ho-scope@htq.test", department=department)
    scoped_ids = _ids(_search(scoped_headers, "Иванов", "Иван"))
    assert foreign.pk not in scoped_ids and len(scoped_ids) == 1

    _holder_user, holder_headers = _holder(company_row)
    rows = _search(holder_headers, "Иванов", "Иван").json()["items"]
    assert len(rows) == 2 and all(row["can_link"] is True for row in rows)

    _reader_user, reader_headers = _reader(company_row)
    rows = _search(reader_headers, "Иванов", "Иван").json()["items"]
    assert len(rows) == 2 and all(row["can_link"] is False for row in rows)


@pytest.mark.django_db
def test_candidates_without_salary(company_row, department, position):
    holder, headers = _holder(company_row)
    plain = _order(department, position, salary=Decimal("500000"))
    registered = _order(department, position, state="approved", salary=Decimal("600000"))
    hr_docs_svc.register_doc(hr_docs_svc.SPECS["orders"], registered.pk, WHOLE,
                             user_id=holder.id)
    rows = {row["id"]: row for row in _search(headers, "Иванов", "Иван").json()["items"]}
    assert set(rows) == {plain.pk, registered.pk}
    for row in rows.values():
        assert "salary" not in row
        assert set(row) == {"id", "candidate_name", "effective_date", "created_at",
                            "approval_state", "registration", "position_id", "position_name",
                            "department_id", "department_title", "can_link"}
    assert rows[plain.pk]["registration"] is None
    assert rows[registered.pk]["registration"]["label"] == reg_svc.label(
        reg_svc.live("orders", registered.pk))
    assert rows[plain.pk]["position_name"] == position.title
    assert rows[plain.pk]["department_title"] == department.name


@pytest.mark.django_db
def test_candidates_no_company_and_no_jwt(company_row):
    root = make_user("ho-root@htq.test", is_superuser=True, is_staff=True)
    root_headers = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(root)['access']}"}
    query = {"last_name": "Иванов", "first_name": "Иван"}
    Client().get(CANDIDATES, query, **root_headers)  # прогрев
    with CaptureQueriesContext(connection) as ctx:
        resp = Client().get(CANDIDATES, query, **root_headers)
    assert resp.status_code == 403 and resp.json() == NO_COMPANY
    assert _sql(ctx, '"hr_') == []

    holder, _headers_ = _holder(company_row)
    bare = {"HTTP_AUTHORIZATION": f"Bearer {issue_token_pair(holder)['access']}"}
    gated = Client().get(CANDIDATES, query, **bare)
    assert gated.status_code == 403
    assert gated.json() == {"detail": "Forbidden"}

    assert Client().get(CANDIDATES, query, HTTP_X_HTQ_COMPANY=company_row).status_code == 401


@pytest.mark.django_db
def test_candidates_signoff_disabled_fallback(company_row, department, position, caplog):
    assert fallback_mod.mode() == "strict"
    _user, headers = _holder(company_row)
    approver = make_user("ho-approver-27@htq.test")
    withdrawn = _withdrawn(department, position, approver.id)
    _disable_signoff()
    caplog.set_level(logging.INFO, logger="htqweb.fallback")
    found = _ids(_search(headers, "Иванов", "Иван", "Иванович"))
    assert withdrawn.pk in found
    lines = _fallback_lines(caplog, "hr.hire_order.process_states_unavailable")
    assert lines and all(r.levelno == logging.INFO for r in lines)


@pytest.mark.django_db
def test_candidates_registration_batched(company_row, department, position):
    holder, _headers_ = _holder(company_row)
    spec = hr_docs_svc.SPECS["orders"]
    _order(department, position, "Пачкин Альфа")
    for _ in range(10):
        approved = _order(department, position, "Пачкин Бета", state="approved")
        hr_docs_svc.register_doc(spec, approved.pk, WHOLE, user_id=holder.id)
        _order(department, position, "Пачкин Бета")
    single = _order(department, position, "Пачкин Гамма", state="approved")
    hr_docs_svc.register_doc(spec, single.pk, WHOLE, user_id=holder.id)

    def run(first_name: str):
        hire_order_service.find_candidates(WHOLE, last_name="Пачкин", first_name=first_name,
                                           middle_name="", can_link=True)  # прогрев
        with CaptureQueriesContext(connection) as ctx:
            rows = hire_order_service.find_candidates(
                WHOLE, last_name="Пачкин", first_name=first_name, middle_name="", can_link=True)
        return rows, ctx

    rows_a, ctx_a = run("Альфа")
    rows_b, ctx_b = run("Бета")
    rows_c, ctx_c = run("Гамма")
    assert len(rows_a) == 1 and len(rows_b) == 20 and len(rows_c) == 1
    assert len(ctx_a.captured_queries) == len(ctx_b.captured_queries)
    for ctx in (ctx_a, ctx_b):
        assert len(_sql(ctx, '"hr_docregistration"')) == 1
        assert len(_sql(ctx, '"signoff_approvalprocess"')) == 1
    assert len(ctx_c.captured_queries) == len(ctx_a.captured_queries) - 1
    assert _sql(ctx_c, '"signoff_approvalprocess"') == []
    labels = {row["registration"]["label"] for row in rows_b if row["registration"]}
    assert len(labels) == 10 and all(label.startswith("№ ") for label in labels)
    assert sum(1 for row in rows_b if row["registration"] is None) == 10
    assert rows_a[0]["registration"] is None
