"""Трудовые договоры сотрудника и допсоглашения (личное дело, этап 3).

Скан договора — файл личного дела (пункт ``pf_contract``), здесь — реквизиты
и условия: срок договора (ст. 30 ТК РК), испытательный срок (не больше 6
месяцев — у руководителей; ст. 36), основное место или совместительство,
формат работы (ст. 138), прекращение и отметки о внесении в ЕСУТД.

Условия договора питают подбор документов дела (``profile.py``): внешнее
совместительство — справка с основного места работы, дистанционный или
комбинированный формат — условия дистанционной работы.

Права проверяет вьюха (узел ``hr.personnel_file``: ``view`` — читать,
``edit`` — править) и область сотрудника. Отказы — ``PersonnelFileError`` с
готовым текстом.
"""

from __future__ import annotations

from datetime import date

from django.db import transaction
from django.utils import timezone

from apps.hr.models import (
    AmendmentKind, ContractAmendment, ContractKind, Employee, EmploymentContract,
    EmploymentType, WorkMode,
)
from apps.hr.personnel_file import esutd
from apps.hr.personnel_file.service import PersonnelFileError
from htqweb import date_rules

ACTIVE = "active"
UPCOMING = "upcoming"
EXPIRED = "expired"
TERMINATED = "terminated"


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _label(choices, value) -> str:
    try:
        return choices(value).label
    except ValueError:
        return str(value)


# ── чтение ──────────────────────────────────────────────────────────────────

def effective_end_date(contract: EmploymentContract) -> date | None:
    """Срок договора с учётом продлений: дата последнего по подписанию."""
    extensions = [a for a in contract.amendments.all()
                  if a.kind == AmendmentKind.EXTENSION and a.new_end_date]
    if extensions:
        return max(extensions, key=lambda a: (a.signed_at, a.pk)).new_end_date
    return contract.end_date


def contract_state(contract: EmploymentContract, today: date) -> str:
    if contract.terminated_at and contract.terminated_at <= today:
        return TERMINATED
    end = effective_end_date(contract)
    if end and end < today:
        return EXPIRED
    if contract.start_date > today:
        return UPCOMING
    return ACTIVE


def amendment_out(amendment: ContractAmendment, today: date) -> dict:
    rule = esutd.AMENDMENT_RULES.get(amendment.kind, esutd.CHANGE)
    return {
        "id": amendment.pk,
        "number": amendment.number,
        "signed_at": _iso(amendment.signed_at),
        "effective_date": _iso(amendment.effective_date),
        "kind": amendment.kind,
        "kind_label": _label(AmendmentKind, amendment.kind),
        "subject": amendment.subject,
        "new_end_date": _iso(amendment.new_end_date),
        "esutd": esutd.state(amendment.signed_at, amendment.esutd_registered_at, rule, today),
        "can_delete": amendment.esutd_registered_at is None,
    }


def contract_out(contract: EmploymentContract, employee: Employee, today: date) -> dict:
    ended = esutd.termination_date(contract, employee)
    amendments = sorted(contract.amendments.all(), key=lambda a: (a.signed_at, a.pk))
    registered = (contract.esutd_registered_at or contract.esutd_termination_registered_at
                  or any(a.esutd_registered_at for a in amendments))
    return {
        "id": contract.pk,
        "number": contract.number,
        "signed_at": _iso(contract.signed_at),
        "start_date": _iso(contract.start_date),
        "kind": contract.kind,
        "kind_label": _label(ContractKind, contract.kind),
        "end_date": _iso(contract.end_date),
        "effective_end_date": _iso(effective_end_date(contract)),
        "probation_months": contract.probation_months,
        "employment_type": contract.employment_type,
        "employment_type_label": _label(EmploymentType, contract.employment_type),
        "work_mode": contract.work_mode,
        "work_mode_label": _label(WorkMode, contract.work_mode),
        "terminated_at": _iso(contract.terminated_at),
        "termination_basis": contract.termination_basis,
        "state": contract_state(contract, today),
        # Договор не прекращён, но сотрудник уволен: срок внесения прекращения
        # уже идёт от даты увольнения (``esutd.termination_date``).
        "termination_from_dismissal": bool(ended and not contract.terminated_at),
        "esutd": {
            "conclusion": esutd.state(contract.signed_at, contract.esutd_registered_at,
                                      esutd.CONCLUSION, today),
            "termination": (esutd.state(ended, contract.esutd_termination_registered_at,
                                        esutd.TERMINATION, today) if ended else None),
        },
        "amendments": [amendment_out(a, today) for a in amendments],
        # Внесённое в ЕСУТД не удаляется: прекращают отметкой прекращения.
        "can_delete": not registered,
    }


def list_out(employee: Employee) -> dict:
    today = timezone.localdate()
    contracts = (EmploymentContract.objects.filter(employee=employee)
                 .prefetch_related("amendments").order_by("-signed_at", "-id"))
    out = [contract_out(c, employee, today) for c in contracts]

    def waiting(state: dict | None) -> bool:
        return bool(state) and state["status"] != esutd.REGISTERED

    pending = sum(
        waiting(c["esutd"]["conclusion"]) + waiting(c["esutd"]["termination"])
        + sum(waiting(a["esutd"]) for a in c["amendments"])
        for c in out)
    return {"personnel_number": employee.personnel_number, "contracts": out,
            "esutd_pending": pending}


# ── проверки ────────────────────────────────────────────────────────────────

def _check_registration(registered_at: date | None, event_date: date | None, what: str) -> None:
    if registered_at is None:
        return
    if registered_at > timezone.localdate():
        raise PersonnelFileError(f"Дата внесения {what} в ЕСУТД — в будущем")
    if event_date and registered_at < event_date:
        raise PersonnelFileError(f"Дата внесения {what} в ЕСУТД раньше самого события")


def _validate_contract(contract: EmploymentContract) -> None:
    try:
        date_rules.assert_instance_ordered(contract)
    except date_rules.DatesOutOfOrder as exc:
        raise PersonnelFileError(str(exc)) from None
    if contract.kind == ContractKind.FIXED_TERM and not contract.end_date:
        raise PersonnelFileError("У договора на определённый срок укажите дату окончания")
    if contract.kind == ContractKind.INDEFINITE and contract.end_date:
        raise PersonnelFileError("У договора на неопределённый срок даты окончания нет")
    if contract.terminated_at and contract.terminated_at < contract.signed_at:
        raise PersonnelFileError("Дата прекращения раньше подписания договора")
    _check_registration(contract.esutd_registered_at, contract.signed_at, "договора")
    # Прекращение внести заранее можно (приказ издан до последнего дня), поэтому
    # «не раньше события» здесь не проверяется — только «не в будущем».
    _check_registration(contract.esutd_termination_registered_at, None, "прекращения")


def _validate_amendment(amendment: ContractAmendment, contract: EmploymentContract) -> None:
    if amendment.signed_at < contract.signed_at:
        raise PersonnelFileError("Допсоглашение подписано раньше самого договора")
    if amendment.kind == AmendmentKind.EXTENSION:
        if contract.kind == ContractKind.INDEFINITE:
            raise PersonnelFileError("Договор на неопределённый срок не продлевают")
        if not amendment.new_end_date:
            raise PersonnelFileError("Укажите новую дату окончания договора")
        if amendment.new_end_date < contract.start_date:
            raise PersonnelFileError("Новая дата окончания раньше начала работы по договору")
    else:
        amendment.new_end_date = None
    _check_registration(amendment.esutd_registered_at, amendment.signed_at, "допсоглашения")


# ── запись ──────────────────────────────────────────────────────────────────

_TEXT_FIELDS = frozenset({"number", "termination_basis", "subject"})


def _apply(row, data: dict) -> None:
    for field, value in data.items():
        if field in _TEXT_FIELDS:
            value = (value or "").strip()
        setattr(row, field, value)


def _contract(employee: Employee, contract_id: int, *, lock: bool = False) -> EmploymentContract:
    qs = EmploymentContract.objects.filter(pk=contract_id, employee=employee)
    if lock:
        qs = qs.select_for_update()
    contract = qs.first()
    if contract is None:
        raise PersonnelFileError("Трудовой договор не найден", 404)
    return contract


def create(employee: Employee, data: dict) -> EmploymentContract:
    contract = EmploymentContract(employee=employee)
    _apply(contract, data)
    _validate_contract(contract)
    contract.save()
    return contract


@transaction.atomic
def update(employee: Employee, contract_id: int, data: dict) -> EmploymentContract:
    contract = _contract(employee, contract_id, lock=True)
    _apply(contract, data)
    # Отметили внесение прекращения, а даты прекращения в договоре нет —
    # берём дату увольнения: это то же прекращение, о котором и вносили.
    if contract.esutd_termination_registered_at and not contract.terminated_at:
        ended = esutd.termination_date(contract, employee)
        if ended is None:
            raise PersonnelFileError("Сначала укажите дату прекращения договора")
        contract.terminated_at = ended
    _validate_contract(contract)
    contract.save()
    return contract


@transaction.atomic
def delete(employee: Employee, contract_id: int) -> None:
    contract = _contract(employee, contract_id, lock=True)
    registered = (contract.esutd_registered_at or contract.esutd_termination_registered_at
                  or contract.amendments.filter(esutd_registered_at__isnull=False).exists())
    if registered:
        raise PersonnelFileError(
            "Сведения о договоре уже внесены в ЕСУТД — удалить его нельзя. "
            "Если договор прекращён, отметьте прекращение.", 409)
    contract.delete()


def _amendment(contract: EmploymentContract, amendment_id: int) -> ContractAmendment:
    amendment = (ContractAmendment.objects.select_for_update()
                 .filter(pk=amendment_id, contract=contract).first())
    if amendment is None:
        raise PersonnelFileError("Допсоглашение не найдено", 404)
    return amendment


@transaction.atomic
def add_amendment(employee: Employee, contract_id: int, data: dict) -> ContractAmendment:
    contract = _contract(employee, contract_id, lock=True)
    amendment = ContractAmendment(contract=contract)
    _apply(amendment, data)
    _validate_amendment(amendment, contract)
    amendment.save()
    return amendment


@transaction.atomic
def update_amendment(employee: Employee, contract_id: int, amendment_id: int,
                     data: dict) -> ContractAmendment:
    contract = _contract(employee, contract_id, lock=True)
    amendment = _amendment(contract, amendment_id)
    _apply(amendment, data)
    _validate_amendment(amendment, contract)
    amendment.save()
    return amendment


@transaction.atomic
def delete_amendment(employee: Employee, contract_id: int, amendment_id: int) -> None:
    contract = _contract(employee, contract_id, lock=True)
    amendment = _amendment(contract, amendment_id)
    if amendment.esutd_registered_at:
        raise PersonnelFileError(
            "Сведения о допсоглашении уже внесены в ЕСУТД — удалить его нельзя.", 409)
    amendment.delete()
