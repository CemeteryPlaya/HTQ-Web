"""Сроки внесения сведений в ЕСУТД — Единую систему учёта трудовых договоров.

Правила — приказ МТСЗН РК № 353 от 03.09.2020; сроки сверены 19.11.2026 по
gov.kz («Порядок представления и получения сведений в/из ЕСУТД», страница
обновлена 08.10.2026):

* заключение договора — не позднее 5 рабочих дней со дня подписания;
* изменения и дополнения — не позднее 15 календарных дней со дня подписания.
  Отдельного срока продления в правилах нет: продление — тоже изменение;
* прекращение — не позднее 3 рабочих дней со дня расторжения;
* восстановление по решению суда или согласительной комиссии — 10 рабочих дней;
* исправление ошибок — 30 рабочих дней со дня первоначального внесения (gov.kz;
  обзоры 2020 года пишут «календарных»). Пока не используется: ошибочные
  внесения система не отслеживает.

Как считается срок. Срок, исчисляемый днями, начинается на следующий день
после события; рабочие дни — по производственному календарю РК
(``refdata.interface``: праздники, переносы, ручные правки). Календарный срок,
последний день которого выпал на нерабочий, переносится на ближайший рабочий.
Выключенный ``refdata`` — ``ServiceDisabled`` (503), как у сроков задач.

Отметка о внесении — ручная (интеграции с ЕСУТД нет): кадровик ставит дату в
договоре, допсоглашении или прекращении.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from django.utils import timezone

from apps.hr.models import AmendmentKind, ContractAmendment, Employee, EmploymentContract
from apps.hr.personnel_file.service import is_dismissed
from apps.refdata import interface as refdata


@dataclass(frozen=True)
class Rule:
    code: str
    days: int
    working: bool
    label: str


CONCLUSION = Rule("conclusion", 5, True, "Заключение договора")
CHANGE = Rule("change", 15, False, "Изменение договора")
EXTENSION = Rule("extension", 15, False, "Продление договора")
TERMINATION = Rule("termination", 3, True, "Прекращение договора")
REINSTATEMENT = Rule("reinstatement", 10, True, "Восстановление на работе")
#: Исправление ошибочно внесённых сведений — константа на будущее.
CORRECTION = Rule("correction", 30, True, "Исправление сведений")

AMENDMENT_RULES = {
    AmendmentKind.CHANGE.value: CHANGE,
    AmendmentKind.EXTENSION.value: EXTENSION,
    AmendmentKind.REINSTATEMENT.value: REINSTATEMENT,
}

REGISTERED = "registered"
PENDING = "pending"
OVERDUE = "overdue"


def deadline(event_date: date, rule: Rule) -> date | None:
    """Последний день срока внесения сведений о событии ``event_date``."""
    first = event_date + timedelta(days=1)
    if rule.working:
        return refdata.add_working_days(first, rule.days)
    # «1 рабочий день от даты» — сама дата, если она рабочая, иначе ближайший
    # рабочий после неё: ровно перенос последнего дня срока.
    return refdata.add_working_days(event_date + timedelta(days=rule.days), 1)


def state(event_date: date, registered_at: date | None, rule: Rule,
          today: date | None = None) -> dict:
    """Срок и состояние внесения одного события."""
    today = today or timezone.localdate()
    due = deadline(event_date, rule)
    out = {
        "rule": rule.code,
        "label": rule.label,
        "event_date": event_date.isoformat(),
        "deadline": due.isoformat() if due else None,
        "registered_at": registered_at.isoformat() if registered_at else None,
    }
    if registered_at:
        return {**out, "status": REGISTERED,
                "late": bool(due and registered_at > due), "days": 0}
    if due and due < today:
        return {**out, "status": OVERDUE, "late": True, "days": (today - due).days}
    return {**out, "status": PENDING, "late": False,
            "days": (due - today).days if due else 0}


# ── события договора ────────────────────────────────────────────────────────

def termination_date(contract: EmploymentContract, employee: Employee) -> date | None:
    """Дата прекращения договора для ЕСУТД.

    Прекращение записано в договоре — оно. Нет — но сотрудник уволен, а
    договор действует: дата увольнения. Иначе срок прекращения внести
    просто не начался бы, и уволенный висел бы в ЕСУТД работающим.
    """
    if contract.terminated_at:
        return contract.terminated_at
    if (is_dismissed(employee) and employee.termination_date
            and employee.termination_date >= contract.start_date):
        return employee.termination_date
    return None


@dataclass(frozen=True)
class Event:
    kind: str  # conclusion | amendment | termination
    rule: Rule
    employee: Employee
    contract: EmploymentContract
    amendment: ContractAmendment | None
    event_date: date
    registered_at: date | None


def contract_events(contract: EmploymentContract, employee: Employee) -> list[Event]:
    events = [Event("conclusion", CONCLUSION, employee, contract, None,
                    contract.signed_at, contract.esutd_registered_at)]
    for amendment in contract.amendments.all():
        events.append(Event("amendment", AMENDMENT_RULES.get(amendment.kind, CHANGE),
                            employee, contract, amendment, amendment.signed_at,
                            amendment.esutd_registered_at))
    ended = termination_date(contract, employee)
    if ended:
        events.append(Event("termination", TERMINATION, employee, contract, None,
                            ended, contract.esutd_termination_registered_at))
    return events


def _full_name(employee: Employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name,
                                employee.middle_name) if p)


def _document(event: Event) -> str:
    def no(number: str) -> str:
        return f" № {number}" if number else ""

    if event.amendment is not None:
        return (f"Допсоглашение{no(event.amendment.number)} от "
                f"{event.amendment.signed_at:%d.%m.%Y}")
    return f"Трудовой договор{no(event.contract.number)} от {event.contract.signed_at:%d.%m.%Y}"


def event_out(event: Event, today: date) -> dict:
    employee = event.employee
    return {
        "key": (f"amendment:{event.amendment.pk}" if event.amendment is not None
                else f"{event.kind}:{event.contract.pk}"),
        "kind": event.kind,
        "employee_id": employee.pk,
        "employee_name": _full_name(employee),
        "position_title": employee.position.title if employee.position_id else None,
        "department_name": employee.department.name if employee.department_id else None,
        "contract_id": event.contract.pk,
        "amendment_id": event.amendment.pk if event.amendment is not None else None,
        "document": _document(event),
        **state(event.event_date, event.registered_at, event.rule, today),
    }


def pending(employees, *, today: date | None = None) -> list[dict]:
    """Невнесённые события по договорам сотрудников — по сроку, ближайший первым.

    ``employees`` — выборка в области вызывающего (свой отдел или вся
    компания); удалённые карточки сюда не попадают.
    """
    today = today or timezone.localdate()
    contracts = (EmploymentContract.objects
                 .filter(employee__in=employees, employee__is_deleted=False)
                 .select_related("employee__position", "employee__department")
                 .prefetch_related("amendments")
                 .order_by("signed_at", "id"))
    rows = []
    for contract in contracts:
        for event in contract_events(contract, contract.employee):
            if event.registered_at is None:
                rows.append(event_out(event, today))
    rows.sort(key=lambda r: (r["deadline"] or "9999-12-31", r["employee_name"], r["key"]))
    return rows
