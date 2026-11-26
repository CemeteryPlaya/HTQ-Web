"""Кадровые документы: приказы, премии, поощрения, взыскания, заявления на
отпуск, командировки, график отпусков (личное дело, этап 4).

Модели и согласование появились раньше (блок G: ``SUBJECT_MODELS`` в
``approval_hooks.py``), ручек и экранов у них не было — уведомления о
согласовании вели на ``/hr/orders/<id>`` и соседей в пустоту. Здесь — одно
описание на тип (``DocSpec``) и общие правила для всех:

* **права** — узел типа (``hr.orders``, ``hr.incentives``, ``hr.absences``,
  ``access/0032``) проверяет вьюха; **область** — здесь: в области отдела
  кадровик видит и заводит документы только своих сотрудников;
* **замок согласования** — правка и удаление согласуемого документа первой
  строкой зовут ``assert_editable()`` (черновик и «на доработке» правятся,
  остальное заперто — ``signoff.SubjectLocked``, вьюха отвечает 409);
* **оклад в приказе** видит и правит только держатель права «Зарплата и
  премия» (``hr.employees.salary``) — как оклад в карточке Т-2;
* **учёт** (запрос финансового директора, 20.11): регистрационный номер
  «12-к» в журнале типа (``DocSpec.journal``, ``registration_service``) —
  кнопкой у утверждённого документа; зарегистрированный документ не правится
  и не удаляется, пока регистрацию не аннулируют; реестр отбирается на
  сервере (``Filters``) и отдаёт итоги по всему отбору SQL-агрегатом
  (``list_page``), выгрузка — ``hr_docs_export``;
* **бухгалтерия** (этап B): утверждённую премию и командировку
  (``DocSpec.payroll_purpose``) кадровик передаёт в «Начисления» с месяцем
  начисления — ``apps.payroll`` через его ``interface``; пока позиция
  действует, документ не правится, не удаляется и регистрацию с него не
  снять. Выключенные «Начисления» реестр не ломают: строки идут без статуса
  бухгалтерии (``payroll_available: false``).

Отказы — ``DocError`` (наследник ``ApiError``: ``api_view`` отдаёт его с
нужным статусом и текстом для человека).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Callable

from django.db import IntegrityError, models, transaction
from django.db.models import Count, DurationField, Exists, ExpressionWrapper, F, OuterRef, Q, Sum
from django.utils import timezone

from apps.core.services import ServiceDisabled
from apps.hr.models import (
    Award, AwardKind, Bonus, BonusKind, BusinessTrip, Department, DocRegistration, Employee,
    LeaveKind, LeaveRequest, PersonnelHistory, PersonnelOrder, PersonnelOrderKind, Position,
    RegistrationJournal, Reprimand, ReprimandSeverity, VacationSchedule, VacationScheduleLine,
)
from apps.hr.services import registration_service as reg_svc
from apps.payroll import interface as payroll
from htqweb import date_rules
from htqweb.fallback import fallback
from htqweb.http import ApiError


class DocError(ApiError):
    def __init__(self, detail: str, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


@dataclass(frozen=True)
class Ctx:
    """Что вызывающему можно, кроме права на узел типа (его проверила вьюха)."""

    #: ``None`` — вся компания; иначе отдел области.
    department_id: int | None
    sees_salary: bool
    edits_salary: bool

    def sees_department(self, department_id: int | None) -> bool:
        return self.department_id is None or department_id == self.department_id


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _label(choices, value) -> str:
    try:
        return choices(value).label
    except ValueError:
        return str(value)


def _lc(text: str) -> str:
    """Первая буква строчная, остальное как есть: «По KPI» → «по KPI»
    (``lower()`` испортил бы аббревиатуру)."""
    return text[:1].lower() + text[1:]


def _full_name(employee: Employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name, employee.middle_name) if p)


def _days(date_from: date, date_to: date) -> int:
    """Границы включительные: отпуск с 1-го по 1-е — один день."""
    return (date_to - date_from).days + 1


def _employee_out(employee: Employee | None) -> dict:
    if employee is None:
        return {"employee_id": None, "employee_name": None, "personnel_number": None,
                "position_title": None, "department_name": None}
    return {
        "employee_id": employee.pk,
        "employee_name": _full_name(employee),
        "personnel_number": employee.personnel_number,
        "position_title": employee.position.title if employee.position_id else None,
        "department_name": employee.department.name if employee.department_id else None,
    }


def _text(data: dict, key: str) -> str:
    return (data.get(key) or "").strip()


def _employee(employee_id: int | None, ctx: Ctx) -> Employee:
    employee = (Employee.objects.select_related("position", "department")
                .filter(pk=employee_id, is_deleted=False).first() if employee_id else None)
    if employee is None:
        raise DocError("Сотрудник не найден")
    if not ctx.sees_department(employee.department_id):
        raise DocError("Сотрудник вне вашей области (другой отдел)", 403)
    return employee


def _check_dates(obj) -> None:
    try:
        date_rules.assert_instance_ordered(obj)
    except date_rules.DatesOutOfOrder as exc:
        raise DocError(str(exc)) from None


# ── описание типа ───────────────────────────────────────────────────────────

_NAMES = ("employee__last_name", "employee__first_name", "employee__middle_name")


@dataclass(frozen=True)
class DocSpec:
    key: str                    # сегмент адреса: /api/hr/v1/<key>
    label: str
    model: type
    node: str                   # узел прав
    subject_type: str | None    # предмет signoff; None — не согласуется
    url: str                    # экран: <url>/<id>
    date_field: str             # главная дата — сортировка, показ и отбор «с/по»
    out: Callable[[object, Ctx], dict]
    write: Callable[[object, dict, Ctx], None]
    title: Callable[[object], str]
    related: tuple[str, ...] = ("employee__position", "employee__department")
    #: Журнал регистрации (``registration_service``): номер вида «12-к».
    journal: str = ""
    #: Поле вида для отбора «вид» (у взыскания — тяжесть); ``None`` — нет.
    kind_field: str | None = "kind"
    #: Денежные поля — итоги реестра и выгрузки.
    sums: tuple[str, ...] = ()
    #: У документа срок «с/по» — в итогах число дней (границы включительно).
    has_days: bool = False
    #: Поля поиска (вдобавок к регистрационному номеру).
    search: tuple[str, ...] = (*_NAMES, "basis")
    #: Повод позиции «Начислений» (``apps.payroll``): тип передаётся в
    #: бухгалтерию; ``None`` — не передаётся.
    payroll_purpose: str | None = None
    #: Сумма для бухгалтерии на день передачи (``None`` — считает бухгалтерия).
    payroll_amount: Callable[[object], Decimal | None] | None = None


# ── приказы ─────────────────────────────────────────────────────────────────

def _order_out(order: PersonnelOrder, ctx: Ctx) -> dict:
    return {
        "kind": order.kind, "kind_label": _label(PersonnelOrderKind, order.kind),
        **_employee_out(order.employee),
        "candidate_name": order.candidate_name,
        "position_id": order.position_id, "position_name": order.position.title,
        "department_id": order.department_id, "department_title": order.department.name,
        "target_company_slug": order.target_company_slug,
        "effective_date": _iso(order.effective_date),
        # Оклад — как в карточке Т-2: только держателю права «Зарплата».
        "salary": str(order.salary) if ctx.sees_salary else None,
        "salary_hidden": not ctx.sees_salary,
        "basis": order.basis, "comment": order.comment,
        # Увольнение: сколько работник возмещает по договорам обучения
        # (этап C) — подсказка кадровику, удержание он передаёт сам.
        "trainings_refund": _trainings_refund(order, ctx),
        # Объект перевода или приёма; название — справочник `work-sites`.
        "site_id": order.site_id,
        # «Применить к карточке» (services/order_apply.py): когда перенесён.
        "applied_at": _iso(order.applied_at),
    }


def _trainings_refund(order: PersonnelOrder, ctx: Ctx) -> str | None:
    if (not ctx.sees_salary or order.kind != PersonnelOrderKind.DISMISS
            or order.employee_id is None or order.effective_date is None):
        return None
    from apps.hr.services import training_service

    total = training_service.refund_total(order.employee, order.effective_date)
    return str(total) if total else None


def _order_write(order: PersonnelOrder, data: dict, ctx: Ctx) -> None:
    if "kind" in data:
        order.kind = data["kind"]
    if "employee_id" in data:
        order.employee = _employee(data["employee_id"], ctx) if data["employee_id"] else None
    if "candidate_name" in data:
        order.candidate_name = _text(data, "candidate_name")
    if "position_id" in data:
        position = Position.objects.filter(pk=data["position_id"]).first()
        if position is None:
            raise DocError("Должность не найдена")
        order.position = position
    if "department_id" in data:
        department = Department.objects.filter(pk=data["department_id"]).first()
        if department is None:
            raise DocError("Отдел не найден")
        if not ctx.sees_department(department.pk):
            raise DocError("Отдел вне вашей области", 403)
        order.department = department
    if "target_company_slug" in data:
        order.target_company_slug = _text(data, "target_company_slug") or None
    if "effective_date" in data:
        order.effective_date = data["effective_date"]
    if "salary" in data:
        if not ctx.edits_salary:
            raise DocError("Оклад в приказе задаёт держатель права «Зарплата и премия»", 403)
        order.salary = data["salary"] or 0
    for key in ("basis", "comment"):
        if key in data:
            setattr(order, key, _text(data, key))
    if "site_id" in data:
        site_id = data["site_id"]
        if site_id is not None:
            from apps.hr.services import work_sites

            site = work_sites.brief(site_id)
            if site is None:
                raise DocError("Объект не найден")
            # Закрытый объект заново не выбирают (26.11); уже стоящий — остаётся.
            if site["status"] == work_sites.CLOSED and site_id != order.site_id:
                raise DocError(work_sites.closed_detail(site))
        order.site_id = site_id
    if order.kind != PersonnelOrderKind.HIRE and order.employee is None:
        raise DocError("Приказ о переводе или увольнении — про работающего сотрудника: выберите его")
    if order.employee is None and not order.candidate_name:
        raise DocError("Укажите сотрудника или ФИО кандидата")
    if order.employee is not None:
        order.candidate_name = ""


def _order_title(order: PersonnelOrder) -> str:
    who = _full_name(order.employee) if order.employee_id else order.candidate_name
    return f"Приказ: {_lc(_label(PersonnelOrderKind, order.kind))} — {who}"


# ── премии ──────────────────────────────────────────────────────────────────

def _bonus_out(bonus: Bonus, ctx: Ctx) -> dict:
    return {
        "kind": bonus.kind, "kind_label": _label(BonusKind, bonus.kind),
        **_employee_out(bonus.employee),
        "amount": str(bonus.amount), "period": bonus.period,
        "basis": bonus.basis, "comment": bonus.comment,
    }


def _bonus_write(bonus: Bonus, data: dict, ctx: Ctx) -> None:
    if "employee_id" in data:
        bonus.employee = _employee(data["employee_id"], ctx)
    for key in ("kind", "amount"):
        if key in data:
            setattr(bonus, key, data[key])
    for key in ("period", "basis", "comment"):
        if key in data:
            setattr(bonus, key, _text(data, key))


def _bonus_title(bonus: Bonus) -> str:
    return f"Премия ({_lc(_label(BonusKind, bonus.kind))}) — {_full_name(bonus.employee)}"


# ── взыскания ───────────────────────────────────────────────────────────────

def _reprimand_out(reprimand: Reprimand, ctx: Ctx) -> dict:
    return {
        "severity": reprimand.severity,
        "severity_label": _label(ReprimandSeverity, reprimand.severity),
        **_employee_out(reprimand.employee),
        "event_date": _iso(reprimand.event_date), "reason": reprimand.reason,
        "basis": reprimand.basis,
    }


def _reprimand_write(reprimand: Reprimand, data: dict, ctx: Ctx) -> None:
    if "employee_id" in data:
        reprimand.employee = _employee(data["employee_id"], ctx)
    for key in ("severity", "event_date"):
        if key in data:
            setattr(reprimand, key, data[key])
    for key in ("reason", "basis"):
        if key in data:
            setattr(reprimand, key, _text(data, key))
    if not reprimand.reason:
        raise DocError("Укажите проступок — за что взыскание")


def _reprimand_title(reprimand: Reprimand) -> str:
    return f"{_label(ReprimandSeverity, reprimand.severity)} — {_full_name(reprimand.employee)}"


# ── поощрения без денег ─────────────────────────────────────────────────────

def _award_out(award: Award, ctx: Ctx) -> dict:
    return {
        "kind": award.kind, "kind_label": _label(AwardKind, award.kind),
        **_employee_out(award.employee),
        "title": award.title, "awarded_at": _iso(award.awarded_at),
        "basis": award.basis, "note": award.note,
    }


def _award_write(award: Award, data: dict, ctx: Ctx) -> None:
    if "employee_id" in data:
        award.employee = _employee(data["employee_id"], ctx)
    for key in ("kind", "awarded_at"):
        if key in data:
            setattr(award, key, data[key])
    for key in ("title", "basis", "note"):
        if key in data:
            setattr(award, key, _text(data, key))


def _award_title(award: Award) -> str:
    name = award.title or _label(AwardKind, award.kind)
    return f"{name} — {_full_name(award.employee)}"


# ── отпуска и командировки ──────────────────────────────────────────────────

def _leave_out(leave: LeaveRequest, ctx: Ctx) -> dict:
    return {
        "kind": leave.kind, "kind_label": _label(LeaveKind, leave.kind),
        **_employee_out(leave.employee),
        "date_from": _iso(leave.date_from), "date_to": _iso(leave.date_to),
        "days": _days(leave.date_from, leave.date_to),
        "basis": leave.basis, "comment": leave.comment,
    }


def _leave_write(leave: LeaveRequest, data: dict, ctx: Ctx) -> None:
    if "employee_id" in data:
        leave.employee = _employee(data["employee_id"], ctx)
    for key in ("kind", "date_from", "date_to"):
        if key in data:
            setattr(leave, key, data[key])
    for key in ("basis", "comment"):
        if key in data:
            setattr(leave, key, _text(data, key))
    _check_dates(leave)


def _leave_title(leave: LeaveRequest) -> str:
    return (f"Отпуск ({_lc(_label(LeaveKind, leave.kind))}), "
            f"{_days(leave.date_from, leave.date_to)} дн. — {_full_name(leave.employee)}")


def _site_label(site: dict) -> str:
    return f"{site['name']} ({site['region']})" if site.get("region") else site["name"]


def _trip_out(trip: BusinessTrip, ctx: Ctx) -> dict:
    return {
        **_employee_out(trip.employee),
        # Объект компании, куда едут (25.11); пусто — не на объект.
        "site_id": trip.site_id,
        "destination": trip.destination, "country": trip.country, "purpose": trip.purpose,
        "date_from": _iso(trip.date_from), "date_to": _iso(trip.date_to),
        "days": _days(trip.date_from, trip.date_to),
        "estimated_cost": str(trip.estimated_cost), "basis": trip.basis,
    }


def _trip_write(trip: BusinessTrip, data: dict, ctx: Ctx) -> None:
    if "employee_id" in data:
        trip.employee = _employee(data["employee_id"], ctx)
    for key in ("date_from", "date_to"):
        if key in data:
            setattr(trip, key, data[key])
    if "estimated_cost" in data:
        trip.estimated_cost = data["estimated_cost"] or 0
    if "country" in data:
        trip.country = _text(data, "country").upper()
    for key in ("destination", "purpose", "basis"):
        if key in data:
            setattr(trip, key, _text(data, key))
    if "site_id" in data:
        # Командировка на объект компании (25.11): место назначения без
        # подписи берётся из объекта — «Аккудук (Кыргызстан)».
        site = None
        if data["site_id"] is not None:
            from apps.hr.services import work_sites

            site = work_sites.brief(data["site_id"])
            if site is None:
                raise DocError("Объект не найден")
            # На закрытый объект не командируют (26.11); уже стоящий — остаётся.
            if site["status"] == work_sites.CLOSED and site["id"] != trip.site_id:
                raise DocError(work_sites.closed_detail(site))
        # Своё место назначения в том же запросе важнее; иначе подпись объекта —
        # если места нет или объект сменился.
        explicit = _text(data, "destination") if "destination" in data else ""
        if site is not None and not explicit and (
                not trip.destination or trip.site_id != site["id"]):
            trip.destination = _site_label(site)
        trip.site_id = site["id"] if site is not None else None
    if not trip.destination:
        raise DocError("Укажите объект или место командировки")
    _check_dates(trip)


def _trip_title(trip: BusinessTrip) -> str:
    return f"Командировка в {trip.destination} — {_full_name(trip.employee)}"


# ── график отпусков ─────────────────────────────────────────────────────────

def line_out(line: VacationScheduleLine) -> dict:
    return {
        "id": line.pk, **_employee_out(line.employee),
        "date_from": _iso(line.date_from), "date_to": _iso(line.date_to),
        "days": _days(line.date_from, line.date_to),
    }


def _schedule_out(schedule: VacationSchedule, ctx: Ctx) -> dict:
    lines = [line for line in schedule.lines.all()
             if ctx.sees_department(line.employee.department_id)]
    lines.sort(key=lambda line: (_full_name(line.employee), line.date_from))
    return {
        "year": schedule.year, "basis": schedule.basis, "comment": schedule.comment,
        "lines": [line_out(line) for line in lines],
        "lines_count": len(lines),
        **_employee_out(None),
    }


def _schedule_write(schedule: VacationSchedule, data: dict, ctx: Ctx) -> None:
    if ctx.department_id is not None:
        raise DocError("График отпусков ведут на всю компанию — нужна область «вся компания»", 403)
    if "year" in data:
        schedule.year = data["year"]
    for key in ("basis", "comment"):
        if key in data:
            setattr(schedule, key, _text(data, key))


def _schedule_title(schedule: VacationSchedule) -> str:
    return f"График отпусков на {schedule.year} год"


# ── реестр типов ────────────────────────────────────────────────────────────

_J = RegistrationJournal

SPECS: dict[str, DocSpec] = {spec.key: spec for spec in (
    DocSpec("orders", "Кадровые приказы", PersonnelOrder, "hr.orders",
            PersonnelOrder.SIGNOFF_SUBJECT_TYPE, "/hr/orders", "effective_date",
            _order_out, _order_write, _order_title,
            related=("employee__position", "employee__department", "position", "department"),
            journal=_J.PERSONNEL, sums=("salary",),
            search=(*_NAMES, "candidate_name", "basis")),
    DocSpec("bonuses", "Премии", Bonus, "hr.incentives", Bonus.SIGNOFF_SUBJECT_TYPE,
            "/hr/bonuses", "created_at", _bonus_out, _bonus_write, _bonus_title,
            journal=_J.INCENTIVE, sums=("amount",), search=(*_NAMES, "period", "basis"),
            payroll_purpose="bonus", payroll_amount=lambda bonus: bonus.amount),
    DocSpec("awards", "Поощрения", Award, "hr.incentives", None,
            "/hr/awards", "awarded_at", _award_out, _award_write, _award_title,
            journal=_J.INCENTIVE, search=(*_NAMES, "title", "basis")),
    DocSpec("reprimands", "Взыскания", Reprimand, "hr.incentives",
            Reprimand.SIGNOFF_SUBJECT_TYPE, "/hr/reprimands", "event_date",
            _reprimand_out, _reprimand_write, _reprimand_title,
            journal=_J.DISCIPLINE, kind_field="severity", search=(*_NAMES, "reason", "basis")),
    DocSpec("leave-requests", "Заявления на отпуск", LeaveRequest, "hr.absences",
            LeaveRequest.SIGNOFF_SUBJECT_TYPE, "/hr/leave-requests", "date_from",
            _leave_out, _leave_write, _leave_title,
            journal=_J.LEAVE, has_days=True),
    DocSpec("business-trips", "Командировки", BusinessTrip, "hr.absences",
            BusinessTrip.SIGNOFF_SUBJECT_TYPE, "/hr/business-trips", "date_from",
            _trip_out, _trip_write, _trip_title,
            journal=_J.TRIP, kind_field=None, sums=("estimated_cost",), has_days=True,
            search=(*_NAMES, "destination", "purpose", "basis"),
            # Плановая сумма — аванс; факт бухгалтер внесёт по авансовому отчёту.
            payroll_purpose="trip_advance", payroll_amount=lambda trip: trip.estimated_cost),
    DocSpec("vacation-schedules", "Графики отпусков", VacationSchedule, "hr.absences",
            VacationSchedule.SIGNOFF_SUBJECT_TYPE, "/hr/vacation-schedules", "created_at",
            _schedule_out, _schedule_write, _schedule_title, related=(),
            journal=_J.LEAVE, kind_field=None, search=("basis", "comment")),
)}

#: Типы, привязанные к одному сотруднику (у графика отпусков — строки).
EMPLOYEE_DOCS = ("orders", "bonuses", "awards", "reprimands", "leave-requests", "business-trips")

# ── файлы документа (24.11): подписанный экземпляр и приложения ─────────────
#
# Владелец ``apps.files`` у каждого типа свой (``apps/hr/file_owners.py``),
# ключ — предмет согласования типа; у поощрения предмета нет — ``hr.award``.
# Типы файлов — ``<префикс>_signed`` («Подписанный экземпляр», один + версии)
# и ``<префикс>_file`` (приложения: заявление, служебная записка, отчёт),
# справочник — миграция ``files/0013_hr_document_file_types``.

FILE_PREFIX: dict[str, str] = {
    "orders": "hr_order", "bonuses": "hr_bonus", "awards": "hr_award",
    "reprimands": "hr_reprimand", "leave-requests": "hr_leave",
    "business-trips": "hr_trip", "vacation-schedules": "hr_vacation_schedule",
}


def files_owner(spec: DocSpec) -> str:
    return spec.subject_type or "hr.award"


SALARY_NODE = "hr.employees.salary"


def ctx_for(access) -> Ctx:
    """Контекст документа по правам вызывающего: область отдела и оклад."""
    if access.can_read_all:
        department_id = None
    else:
        # Область отдела без отдела — не видно ничего (-1 не совпадёт ни с кем).
        department_id = access.department_id if access.department_id is not None else -1
    salary = access.flags_for(SALARY_NODE)
    return Ctx(department_id=department_id, sees_salary="view" in salary,
               edits_salary="edit" in salary)


def spec_of(key: str) -> DocSpec:
    spec = SPECS.get(key)
    if spec is None:
        raise DocError("Неизвестный тип кадрового документа", 404)
    return spec


def _main_date(obj, field: str) -> str | None:
    """Главная дата документа днём: у премии и графика это время создания,
    а экрану нужна дата (``ГГГГ-ММ-ДД``) в часовом поясе платформы."""
    value = getattr(obj, field)
    if isinstance(value, datetime):
        value = timezone.localtime(value).date()
    return _iso(value)


# ── бухгалтерия: позиции «Начислений» (apps.payroll) ───────────────────────

#: Источник позиций в «Начислениях».
SOURCE_APP = "hr"
_UNSET = object()


def _payroll_statuses(spec: DocSpec, ids) -> dict[int, dict] | None:
    """Позиции «Начислений» документов пачкой: ``{id: позиция}``.

    ``None`` — «Начисления» выключены (на платформе или у компании): реестр и
    карточка показываются без статуса бухгалтерии — это штатная деградация,
    а не сбой."""
    if spec.payroll_purpose is None:
        return {}
    try:
        found = payroll.statuses(SOURCE_APP, spec.key, list(ids))
    except ServiceDisabled as exc:
        return fallback("hr.hr_documents.payroll_disabled", None,
                        reason="«Начисления» выключены — реестр без статуса бухгалтерии",
                        expected=True, exc=exc)
    return {source_id: by_purpose[spec.payroll_purpose]
            for source_id, by_purpose in found.items() if spec.payroll_purpose in by_purpose}


def _assert_not_in_payroll(spec: DocSpec, obj) -> None:
    """Документ, переданный в бухгалтерию, не меняется: позиция «Начислений»
    несёт его сумму и номер. Сначала отзыв (или снятие отметки бухгалтером).
    Выключенные «Начисления» здесь — 503: проверить нельзя, а молча пустить
    правку начисленного документа хуже, чем отказать."""
    if spec.payroll_purpose is None:
        return
    item = payroll.statuses(SOURCE_APP, spec.key, [obj.pk]).get(obj.pk, {}).get(
        spec.payroll_purpose)
    if item is None:
        return
    if item["status"] == payroll.ACCRUED:
        raise DocError(
            f"По документу уже начислено ({item['month_label']}) — менять его нельзя. "
            f"Если начисление ошибочно, бухгалтер снимет отметку, затем отзовите документ.", 409)
    raise DocError(f"Документ передан в бухгалтерию ({item['month_label']}) — "
                   f"сначала отзовите его.", 409)


def _ack_counts(spec: DocSpec, objs) -> dict[int, dict]:
    # Импорт здесь: ``acknowledgements`` сам стоит на этом модуле.
    from apps.hr.services import acknowledgements

    return acknowledgements.counts(spec, objs)


def _signed_ids(spec: DocSpec, ids) -> set:
    """У каких документов приложен подписанный экземпляр (25.11) — одним
    запросом на страницу; без подсистемы файлов — ни у каких."""
    from apps.files import interface as files

    ids = list(ids)
    if not ids:
        return set()
    try:
        return files.owners_with_documents(files_owner(spec), ids, f"{FILE_PREFIX[spec.key]}_signed")
    except ServiceDisabled as exc:
        return fallback("hr.hr_documents.files_disabled", set(), expected=True, exc=exc,
                        reason="файлы выключены — отметки «подписанный экземпляр» нет")


def out(spec: DocSpec, obj, ctx: Ctx, regs: dict | None = None,
        settings: dict | None = None, pays=_UNSET, acks=_UNSET, signed=_UNSET) -> dict:
    """Документ для экрана. ``regs`` — регистрации списка одним запросом
    (``registration_service.live_map``); без них — запрос на документ. Так же
    ``pays`` — позиции «Начислений» (``_payroll_statuses``) и ``acks`` —
    счётчики ознакомления (``acknowledgements.counts``)."""
    approvable = spec.subject_type is not None
    if regs is None:
        regs = reg_svc.live_map(spec.key, [obj.pk])
    if acks is _UNSET:
        acks = _ack_counts(spec, [obj])
    if signed is _UNSET:
        signed = _signed_ids(spec, [obj.pk])
    registration = regs.get(obj.pk)
    data = {
        "id": obj.pk,
        "doc": spec.key,
        "url": f"{spec.url}/{obj.pk}",
        "title": spec.title(obj),
        "date": _main_date(obj, spec.date_field),
        "subject_type": spec.subject_type,
        "approval_state": obj.approval_state if approvable else None,
        # Не согласуемое (поощрение) правится всегда, пока не зарегистрировано.
        "editable": (obj.is_editable if approvable else True) and registration is None,
        "created_at": _iso(obj.created_at),
        # Регистрационный номер «12-к» (registration_service): ставит
        # кадровик у утверждённого документа.
        "registration": reg_svc.reg_out(registration, settings),
        "journal": spec.journal,
        # Папка файлов документа в ``apps.files`` (подписанный экземпляр,
        # приложения) — ``/api/files/v1/<files_owner>/<id>/files/``.
        "files_owner": files_owner(spec),
        # Ознакомление работников: ``{done, total}`` у изданного документа,
        # ``None`` — не издан или знакомить некого (``acknowledgements``).
        "ack": acks.get(obj.pk),
        # Приложен ли подписанный экземпляр (скан) — он же закрывает пункт
        # личного дела (``personnel_file/hr_docs_link.py``).
        "signed": obj.pk in signed,
        **spec.out(obj, ctx),
    }
    if spec.payroll_purpose is not None:
        if pays is _UNSET:
            pays = _payroll_statuses(spec, [obj.pk])
        # Позиция «Начислений»: передано за месяц / начислено; ``None`` — не передан.
        data["payroll"] = pays.get(obj.pk) if pays is not None else None
        data["payroll_available"] = pays is not None
        if data["payroll"] is not None:
            data["editable"] = False
    return data


# ── чтение ──────────────────────────────────────────────────────────────────

#: Предел строк в ответе реестра. Итоги и счётчики считаются по всему
#: отбору в SQL, поэтому предел их не режет.
PAGE_LIMIT = 500
#: Предел строк выгрузки: больше — «сузьте отбор».
EXPORT_LIMIT = 10_000


@dataclass(frozen=True)
class Filters:
    """Отбор реестра (``schemas.HrDocListQuery``)."""

    employee_id: int | None = None
    department_id: int | None = None
    date_from: date | None = None
    date_to: date | None = None
    kind: str | None = None
    #: ``draft`` — черновик и «на доработке», как на экране.
    state: str | None = None
    registered: bool | None = None
    q: str = ""
    #: Бухгалтерия: ``none`` — не передан, ``handed`` — ждёт начисления,
    #: ``accrued`` — начислено (только у типов с ``payroll_purpose``).
    payroll: str | None = None


def _queryset(spec: DocSpec, ctx: Ctx):
    qs = spec.model.objects.all()
    if spec.related:
        qs = qs.select_related(*spec.related)
    if spec.key == "vacation-schedules":
        return qs.prefetch_related("lines__employee__position", "lines__employee__department")
    if spec.key == "orders":
        # Приказ о приёме кандидата сотрудника не имеет — область по отделу приказа.
        return qs if ctx.department_id is None else qs.filter(department_id=ctx.department_id)
    qs = qs.filter(employee__is_deleted=False)
    return qs if ctx.department_id is None else qs.filter(employee__department_id=ctx.department_id)


def _date_lookup(spec: DocSpec) -> str:
    """Отбор «с/по» по главной дате: у премии и графика это время создания —
    сравнивается его день в часовом поясе платформы."""
    field = spec.model._meta.get_field(spec.date_field)
    return f"{spec.date_field}__date" if isinstance(field, models.DateTimeField) else spec.date_field


def _registered(spec: DocSpec):
    return Exists(DocRegistration.objects.filter(doc=spec.key, object_id=OuterRef("pk"),
                                                 annulled_at__isnull=True))


def _filtered(spec: DocSpec, ctx: Ctx, f: Filters, *, with_state: bool = True):
    qs = _queryset(spec, ctx)
    per_employee = spec.key != "vacation-schedules"
    if f.employee_id is not None and per_employee:
        qs = qs.filter(employee_id=f.employee_id)
    if f.department_id is not None and per_employee:
        qs = qs.filter(**({"department_id": f.department_id} if spec.key == "orders"
                          else {"employee__department_id": f.department_id}))
    lookup = _date_lookup(spec)
    if f.date_from is not None:
        qs = qs.filter(**{f"{lookup}__gte": f.date_from})
    if f.date_to is not None:
        qs = qs.filter(**{f"{lookup}__lte": f.date_to})
    if f.kind and spec.kind_field:
        qs = qs.filter(**{spec.kind_field: f.kind})
    if f.registered is not None:
        qs = qs.filter(_registered(spec)) if f.registered else qs.exclude(_registered(spec))
    if f.payroll and spec.payroll_purpose is not None:
        # Выключенные «Начисления» — 503: экран без них отбора не предлагает.
        ids = payroll.source_ids(SOURCE_APP, spec.key,
                                 "any" if f.payroll == "none" else f.payroll,
                                 spec.payroll_purpose)
        qs = qs.exclude(pk__in=ids) if f.payroll == "none" else qs.filter(pk__in=ids)
    if f.q:
        cond = Q(Exists(DocRegistration.objects.filter(
            doc=spec.key, object_id=OuterRef("pk"), annulled_at__isnull=True,
            number__icontains=f.q)))
        for name in spec.search:
            cond |= Q(**{f"{name}__icontains": f.q})
        if spec.key == "vacation-schedules" and f.q.isdigit():
            cond |= Q(year=int(f.q))
        qs = qs.filter(cond)
    if with_state and f.state and spec.subject_type is not None:
        states = ("draft", "rework") if f.state == "draft" else (f.state,)
        qs = qs.filter(approval_state__in=states)
    return qs


def _money(value) -> str:
    return str(value if value is not None else Decimal("0.00"))


def _totals(spec: DocSpec, qs, ctx: Ctx) -> dict:
    """Итоги по всему отбору — SQL-агрегатом, а не по показанным строкам."""
    agg = {"count": Count("id")}
    for name in spec.sums:
        agg[name] = Sum(name)
    if spec.has_days:
        agg["span"] = Sum(ExpressionWrapper(F("date_to") - F("date_from"),
                                            output_field=DurationField()))
    raw = qs.order_by().aggregate(**agg)
    totals: dict = {"count": raw["count"]}
    for name in spec.sums:
        # Оклады — только держателю права «Зарплата и премия».
        totals[name] = (None if name == "salary" and not ctx.sees_salary
                        else _money(raw[name]))
    if spec.has_days:
        span = raw["span"]
        totals["days"] = (span.days if span else 0) + raw["count"]
    return totals


def _counts(spec: DocSpec, ctx: Ctx, f: Filters) -> dict | None:
    """Счётчики вкладок состояния — тем же отбором, кроме самого состояния."""
    if spec.subject_type is None:
        return None
    rows = dict(_filtered(spec, ctx, f, with_state=False).order_by()
                .values_list("approval_state").annotate(n=Count("id")))
    return {
        "all": sum(rows.values()),
        "draft": rows.get("draft", 0) + rows.get("rework", 0),
        "pending": rows.get("pending", 0),
        "approved": rows.get("approved", 0),
        "rejected": rows.get("rejected", 0),
    }


def _ordered(spec: DocSpec, qs, *, newest_first: bool = True):
    sign = "-" if newest_first else ""
    return qs.order_by(f"{sign}{spec.date_field}", f"{sign}id")


def rows_out(spec: DocSpec, objs, ctx: Ctx, pays=_UNSET) -> list[dict]:
    objs = list(objs)
    ids = [obj.pk for obj in objs]
    regs = reg_svc.live_map(spec.key, ids)
    settings = reg_svc.journal_settings()
    if pays is _UNSET:
        pays = _payroll_statuses(spec, ids)
    acks = _ack_counts(spec, objs)
    signed = _signed_ids(spec, ids)
    return [out(spec, obj, ctx, regs, settings, pays, acks, signed) for obj in objs]


def list_page(spec: DocSpec, ctx: Ctx, f: Filters) -> dict:
    """Реестр: строки (до ``PAGE_LIMIT``), их общее число, счётчики вкладок и
    итоги по всему отбору."""
    qs = _filtered(spec, ctx, f)
    total = qs.order_by().count()
    objs = list(_ordered(spec, qs)[:PAGE_LIMIT])
    pays = _payroll_statuses(spec, [obj.pk for obj in objs])
    return {
        "items": rows_out(spec, objs, ctx, pays),
        "total": total,
        "truncated": total > PAGE_LIMIT,
        "counts": _counts(spec, ctx, f),
        "totals": _totals(spec, qs, ctx),
        # Тип передаётся в бухгалтерию и «Начисления» включены — экран
        # показывает статус и отбор «Бухгалтерия».
        "payroll_available": spec.payroll_purpose is not None and pays is not None,
    }


def export_rows(spec: DocSpec, ctx: Ctx, f: Filters) -> tuple[list[dict], dict]:
    """Строки выгрузки по порядку дат и итоги; больше ``EXPORT_LIMIT`` — 422."""
    qs = _filtered(spec, ctx, f)
    if qs.order_by().count() > EXPORT_LIMIT:
        raise DocError(f"В отборе больше {EXPORT_LIMIT} документов — сузьте период или отбор")
    return rows_out(spec, _ordered(spec, qs, newest_first=False), ctx), _totals(spec, qs, ctx)


def list_out(spec: DocSpec, ctx: Ctx, *, employee_id: int | None = None,
             state: str | None = None) -> list[dict]:
    """Строки без итогов — раздел «Приказы и поощрения» личного дела."""
    return list_page(spec, ctx, Filters(employee_id=employee_id, state=state))["items"]


def get(spec: DocSpec, obj_id: int, ctx: Ctx, *, lock: bool = False):
    qs = _queryset(spec, ctx).filter(pk=obj_id)
    if lock:
        qs = qs.select_for_update(of=("self",))
    obj = qs.first()
    if obj is None:
        raise DocError(f"{spec.label}: документ не найден", 404)
    return obj


def for_employee(employee: Employee, ctx: Ctx, keys: list[str]) -> dict[str, list[dict]]:
    """Документы одного сотрудника по типам, которые вызывающему видны."""
    return {key: list_out(SPECS[key], ctx, employee_id=employee.pk) for key in keys}


# ── запись ──────────────────────────────────────────────────────────────────

def _save(spec: DocSpec, obj) -> None:
    try:
        with transaction.atomic():
            obj.save()
    except IntegrityError:
        if spec.key == "vacation-schedules":
            raise DocError(f"График отпусков на {obj.year} год уже заведён", 409) from None
        raise


@transaction.atomic
def create(spec: DocSpec, data: dict, ctx: Ctx):
    obj = spec.model()
    spec.write(obj, data, ctx)
    _save(spec, obj)
    return get(spec, obj.pk, ctx)


@transaction.atomic
def update(spec: DocSpec, obj_id: int, data: dict, ctx: Ctx):
    obj = get(spec, obj_id, ctx, lock=True)
    if spec.subject_type is not None:
        obj.assert_editable()  # на согласовании и после решения — 409
    # Зарегистрированный документ не правится: номер в журнале подтверждает
    # именно это содержание. Закрывает и поощрение (оно не согласуется), и
    # документ, который движок вернул на доработку после утверждения.
    reg_svc.assert_not_registered(spec.key, obj.pk)
    _assert_not_in_payroll(spec, obj)
    spec.write(obj, data, ctx)
    _save(spec, obj)
    return get(spec, obj.pk, ctx)


@transaction.atomic
def delete(spec: DocSpec, obj_id: int, ctx: Ctx) -> None:
    obj = get(spec, obj_id, ctx, lock=True)
    if spec.subject_type is not None:
        obj.assert_editable()
    reg_svc.assert_not_registered(spec.key, obj.pk)
    _assert_not_in_payroll(spec, obj)
    if spec.key == "vacation-schedules" and ctx.department_id is not None:
        raise DocError("График отпусков ведут на всю компанию — нужна область «вся компания»", 403)
    obj.delete()


# ── регистрация (учёт по запросу ФД) ────────────────────────────────────────

def _employee_id(obj) -> int | None:
    return getattr(obj, "employee_id", None)


@transaction.atomic
def register_doc(spec: DocSpec, obj_id: int, ctx: Ctx, *, user_id: int | None,
                 reg_date: date | None = None, seq: int | None = None,
                 may_override: bool = False):
    """Зарегистрировать документ в его журнале. Приказу номер ложится и в
    кадровую историю — это ручное действие кадровика, а не эффект
    согласования (сторож ``test_only_the_personnel_order_has_an_automatic_effect``)."""
    obj = get(spec, obj_id, ctx, lock=True)
    if spec.key == "vacation-schedules" and ctx.department_id is not None:
        raise DocError("График отпусков регистрируют на всю компанию — нужна область «вся компания»",
                       403)
    reg = reg_svc.register(
        doc=spec.key, obj=obj, journal=spec.journal, title=spec.title(obj),
        employee_id=_employee_id(obj), approvable=spec.subject_type is not None,
        user_id=user_id, reg_date=reg_date, seq=seq, may_override=may_override)
    if spec.key == "orders":
        PersonnelHistory.objects.filter(source_order_id=obj.pk).update(
            order_number=reg_svc.label(reg))
    return get(spec, obj.pk, ctx)


@transaction.atomic
def annul_doc(spec: DocSpec, obj_id: int, ctx: Ctx, *, reason: str, user_id: int | None):
    """Аннулировать регистрацию: номер остаётся в журнале с пометкой и больше
    не выдаётся; документ снова можно зарегистрировать (новым номером).
    Документ в «Начислениях» несёт этот номер — сначала отзыв."""
    obj = get(spec, obj_id, ctx, lock=True)
    _assert_not_in_payroll(spec, obj)
    reg_svc.annul(doc=spec.key, object_id=obj.pk, reason=reason, user_id=user_id)
    if spec.key == "orders":
        PersonnelHistory.objects.filter(source_order_id=obj.pk).update(order_number=obj.basis)
    return get(spec, obj.pk, ctx)


# ── передача в бухгалтерию (этап B) ─────────────────────────────────────────

def _payroll_spec(spec: DocSpec) -> None:
    if spec.payroll_purpose is None:
        raise DocError(f"{spec.label} в бухгалтерию не передаются", 404)


@transaction.atomic
def hand_over_payroll(spec: DocSpec, obj_id: int, ctx: Ctx, *, month: date,
                      user_id: int | None):
    """Передать утверждённый документ в «Начисления» за месяц ``month``.

    По умолчанию бухгалтерия принимает только зарегистрированный документ
    (настройка ``hr-documents/settings`` — подтвердить у ФД). Позиция несёт
    снимок: сотрудник, заголовок, номер «№ 12-п от …», сумма на сегодня."""
    _payroll_spec(spec)
    obj = get(spec, obj_id, ctx, lock=True)
    if obj.approval_state != reg_svc.APPROVED:
        raise DocError("Передать в бухгалтерию можно только утверждённый документ", 409)
    registration = reg_svc.live(spec.key, obj.pk)
    if registration is None and reg_svc.payroll_requires_registration():
        raise DocError("Сначала зарегистрируйте документ: бухгалтерия принимает документы "
                       "с регистрационным номером", 409)
    employee = obj.employee
    payroll.hand_over(
        source_app=SOURCE_APP, source_doc=spec.key, source_id=obj.pk,
        purpose=spec.payroll_purpose,
        employee={"id": employee.pk, "name": _full_name(employee),
                  "personnel_number": employee.personnel_number or "",
                  "department_id": employee.department_id,
                  "department_name": employee.department.name if employee.department_id else ""},
        title=spec.title(obj), reg_number=reg_svc.label(registration) if registration else "",
        source_url=f"{spec.url}/{obj.pk}",
        amount=spec.payroll_amount(obj) if spec.payroll_amount else None,
        month=month, user_id=user_id)
    return get(spec, obj.pk, ctx)


@transaction.atomic
def withdraw_payroll(spec: DocSpec, obj_id: int, ctx: Ctx, *, user_id: int | None):
    """Отозвать документ из «Начислений», пока бухгалтер не отметил «начислено»."""
    _payroll_spec(spec)
    obj = get(spec, obj_id, ctx, lock=True)
    payroll.withdraw(source_app=SOURCE_APP, source_doc=spec.key, source_id=obj.pk,
                     purpose=spec.payroll_purpose, user_id=user_id)
    return get(spec, obj.pk, ctx)


def payroll_source_state(doc: str, obj_id: int) -> str | None:
    """Состояние согласования документа — источника позиции «Начислений»
    (``hr.interface.payroll_source_state``); ``None`` — документа нет."""
    spec = SPECS.get(doc)
    if spec is None or spec.subject_type is None:
        return None
    return (spec.model.objects.filter(pk=obj_id)
            .values_list("approval_state", flat=True).first())


# ── строки графика отпусков ─────────────────────────────────────────────────

def _line_write(line: VacationScheduleLine, schedule: VacationSchedule, data: dict,
                ctx: Ctx) -> None:
    if "employee_id" in data:
        line.employee = _employee(data["employee_id"], ctx)
    for key in ("date_from", "date_to"):
        if key in data:
            setattr(line, key, data[key])
    _check_dates(line)
    if line.date_from.year != schedule.year:
        raise DocError(f"Отпуск в графике на {schedule.year} год должен начинаться в {schedule.year} году")


@transaction.atomic
def add_line(schedule_id: int, data: dict, ctx: Ctx) -> VacationSchedule:
    spec = SPECS["vacation-schedules"]
    schedule = get(spec, schedule_id, ctx, lock=True)
    schedule.assert_editable()  # строки — часть графика: заперт график — заперты и они
    reg_svc.assert_not_registered(spec.key, schedule.pk)
    line = VacationScheduleLine(schedule=schedule)
    _line_write(line, schedule, data, ctx)
    line.save()
    return get(spec, schedule.pk, ctx)


def _line(schedule: VacationSchedule, line_id: int, ctx: Ctx) -> VacationScheduleLine:
    line = (VacationScheduleLine.objects.select_for_update()
            .select_related("employee").filter(pk=line_id, schedule=schedule).first())
    if line is None or not ctx.sees_department(line.employee.department_id):
        raise DocError("Строка графика не найдена", 404)
    return line


@transaction.atomic
def update_line(schedule_id: int, line_id: int, data: dict, ctx: Ctx) -> VacationSchedule:
    spec = SPECS["vacation-schedules"]
    schedule = get(spec, schedule_id, ctx, lock=True)
    schedule.assert_editable()
    reg_svc.assert_not_registered(spec.key, schedule.pk)
    line = _line(schedule, line_id, ctx)
    _line_write(line, schedule, data, ctx)
    line.save()
    return get(spec, schedule.pk, ctx)


@transaction.atomic
def delete_line(schedule_id: int, line_id: int, ctx: Ctx) -> VacationSchedule:
    spec = SPECS["vacation-schedules"]
    schedule = get(spec, schedule_id, ctx, lock=True)
    schedule.assert_editable()
    reg_svc.assert_not_registered(spec.key, schedule.pk)
    _line(schedule, line_id, ctx).delete()
    return get(spec, schedule.pk, ctx)
