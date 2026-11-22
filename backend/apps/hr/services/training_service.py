"""Обучение сотрудника с деньгами — раздел 5 Т-2 (учёт по запросу ФД, этап C).

Права:

* сведения об обучении и договор обучения — тот, кто ведёт анкету Т-2
  (узел ``hr.employees.family``: читать ``view``, править ``edit``; проверяет
  вьюха);
* деньги — стоимость, кто платит, способ оплаты, счёт в «Закупках и
  оплатах», сумма к возмещению и передача в «Начисления» — только держатель
  права «Зарплата и премия» (``hr.employees.salary``): без ``view`` они не
  отдаются, без ``edit`` не пишутся (403).

Возмещение затрат (ст. 118 п. 4 пп. 4 ТК РК) — пропорционально недоработанному
сроку отработки по договору обучения: доля компании × неотработанные дни / все
дни отработки, округление до тиына ``ROUND_HALF_UP``. Дата увольнения —
последний рабочий день: он отработан. Уволился до начала отработки — вся доля
компании; в последний день отработки и позже — ноль. Случаи, когда работник
не возмещает, определяет договор, поэтому система только считает сумму, а
удержание (ст. 115 п. 2 пп. 2; в месяц не больше 50 % зарплаты — п. 3)
кадровик передаёт в «Начисления» сам. Автоматических эффектов нет.

Счёт учебного центра — номер ``СЧ-ГГГГ-NNNNNN`` в «Закупках и оплатах»;
статус читается через ``bpp.interface.find_by_number`` в схеме компании, где
ведётся её БЗО (``companies.interface.bpp_data_company``, решение 19.10).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone

from apps.core.services import ServiceDisabled
from apps.hr.models import (
    Employee, Training, TrainingPayer, TrainingPayment, TrainingRefundRule,
)
from apps.payroll import interface as payroll
from htqweb import date_rules
from htqweb.fallback import fallback
from htqweb.http import ApiError
from htqweb.tenancy.context import current_company_or_none

SOURCE_APP = "hr"
SOURCE_DOC = "trainings"
PURPOSE_REIMBURSEMENT = "training_reimbursement"
PURPOSE_REFUND = "training_refund"
PURPOSES = {"reimbursement": PURPOSE_REIMBURSEMENT, "refund": PURPOSE_REFUND}

#: Поля денег: отдаются и пишутся только с правом «Зарплата и премия».
MONEY_FIELDS = ("cost", "payer", "company_share", "payment", "bpp_invoice_number")
TEXT_FIELDS = ("course", "organization", "document", "note", "agreement_number")
DATE_FIELDS = ("date_from", "date_to", "agreement_date", "workoff_from", "workoff_to")
#: Поля, от которых зависит сумма позиции «Начислений»: пока позиция действует,
#: они не меняются (как документ, переданный в бухгалтерию).
LOCKED_IN_PAYROLL = ("cost", "payer", "company_share", "payment",
                     "workoff_from", "workoff_to", "refund_rule")
INVOICE_RE = re.compile(r"^СЧ-\d{4}-\d{6}$")
CENT = Decimal("0.01")

#: Подписи статусов счёта «Закупок и оплат» — для показа; неизвестный — код.
INVOICE_STATUS_LABELS = {
    "draft": "Черновик", "under_review": "На рассмотрении ФД",
    "returned": "Возвращён на доработку", "not_payable": "Не к оплате",
    "to_pay": "К оплате", "partially_paid": "Оплачено частично", "paid": "Оплачено",
    "awaiting_docs": "Ждёт закрывающих документов", "docs_provided": "Документы предоставлены",
    "closed": "Закрыт", "cancelled": "Отменён", "replaced": "Заменён альтернативой",
}


class TrainingError(ApiError):
    def __init__(self, detail, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status


@dataclass(frozen=True)
class Ctx:
    sees_money: bool
    edits_money: bool


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _money(value) -> str | None:
    return str(value) if value is not None else None


def _full_name(employee: Employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name, employee.middle_name) if p)


# ── возмещение ──────────────────────────────────────────────────────────────

def company_cost(training: Training) -> Decimal | None:
    """Затраты компании: стоимость × доля компании."""
    if training.cost is None:
        return None
    return (training.cost * training.company_share / Decimal(100)).quantize(CENT, ROUND_HALF_UP)


def refund_due(training: Training, on: date) -> Decimal | None:
    """Сколько работник возмещает при увольнении датой ``on`` (последний
    рабочий день). ``None`` — возмещение не предусмотрено или не посчитать:
    нет договора с отработкой, стоимости или правило «не возмещается»."""
    cost = company_cost(training)
    if (training.refund_rule != TrainingRefundRule.PRO_RATA or cost is None or cost <= 0
            or training.workoff_from is None or training.workoff_to is None):
        return None
    total = (training.workoff_to - training.workoff_from).days + 1
    if on < training.workoff_from:
        return cost
    if on >= training.workoff_to:
        return Decimal("0.00")
    worked = (on - training.workoff_from).days + 1
    return (cost * Decimal(total - worked) / Decimal(total)).quantize(CENT, ROUND_HALF_UP)


def _refund_out(training: Training) -> dict | None:
    employee = training.employee
    on = employee.termination_date or timezone.localdate()
    amount = refund_due(training, on)
    if amount is None:
        return None
    return {"on": on.isoformat(), "amount": str(amount),
            "dismissed": employee.termination_date is not None}


def refund_total(employee: Employee, on: date) -> Decimal:
    """Всё, что работник возмещает по договорам обучения при увольнении ``on``
    (подсказка в приказе об увольнении)."""
    total = Decimal("0.00")
    for training in Training.objects.filter(employee=employee):
        amount = refund_due(training, on)
        if amount:
            total += amount
    return total


# ── вывод ───────────────────────────────────────────────────────────────────

def _payroll_map(ids) -> dict[int, dict] | None:
    """Позиции «Начислений» обучения пачкой; ``None`` — «Начисления» выключены."""
    try:
        return payroll.statuses(SOURCE_APP, SOURCE_DOC, list(ids))
    except ServiceDisabled as exc:
        return fallback("hr.training.payroll_disabled", None,
                        reason="«Начисления» выключены — обучение без статуса бухгалтерии",
                        expected=True, exc=exc)


def out(training: Training, ctx: Ctx, pays=None) -> dict:
    data = {
        "id": training.pk, "employee_id": training.employee_id,
        "course": training.course, "organization": training.organization,
        "date_from": _iso(training.date_from), "date_to": _iso(training.date_to),
        "document": training.document, "note": training.note,
        "agreement_number": training.agreement_number,
        "agreement_date": _iso(training.agreement_date),
        "workoff_from": _iso(training.workoff_from), "workoff_to": _iso(training.workoff_to),
        "refund_rule": training.refund_rule,
        "refund_rule_label": TrainingRefundRule(training.refund_rule).label,
        "money_hidden": not ctx.sees_money,
    }
    if not ctx.sees_money:
        return data
    by_purpose = (pays or {}).get(training.pk, {})
    data.update({
        "cost": _money(training.cost), "payer": training.payer,
        "payer_label": TrainingPayer(training.payer).label,
        "company_share": _money(training.company_share),
        "company_cost": _money(company_cost(training)),
        "payment": training.payment, "payment_label": TrainingPayment(training.payment).label,
        "invoice": ({
            "number": training.bpp_invoice_number, "status": training.invoice_status,
            "status_label": INVOICE_STATUS_LABELS.get(training.invoice_status,
                                                      training.invoice_status),
            "amount": _money(training.invoice_amount), "paid": _money(training.invoice_paid),
            "checked_at": _iso(training.invoice_checked_at),
        } if training.bpp_invoice_number else None),
        "refund": _refund_out(training),
        "payroll": {
            "reimbursement": by_purpose.get(PURPOSE_REIMBURSEMENT),
            "refund": by_purpose.get(PURPOSE_REFUND),
        },
        "payroll_available": pays is not None,
    })
    return data


def list_out(employee: Employee, ctx: Ctx) -> dict:
    trainings = list(Training.objects.filter(employee=employee).select_related("employee"))
    pays = _payroll_map([t.pk for t in trainings]) if ctx.sees_money else {}
    return {"items": [out(t, ctx, pays) for t in trainings],
            "sees_money": ctx.sees_money, "edits_money": ctx.edits_money,
            "payroll_available": pays is not None}


def one_out(training: Training, ctx: Ctx) -> dict:
    pays = _payroll_map([training.pk]) if ctx.sees_money else {}
    return out(training, ctx, pays)


# ── запись ──────────────────────────────────────────────────────────────────

def get(employee: Employee, training_id: int, *, lock: bool = False) -> Training:
    qs = Training.objects.select_related("employee").filter(pk=training_id, employee=employee)
    training = (qs.select_for_update(of=("self",)) if lock else qs).first()
    if training is None:
        raise TrainingError("Запись об обучении не найдена", 404)
    return training


def _live_payroll(training: Training) -> dict:
    """Действующие позиции «Начислений» записи. Выключенные «Начисления» замка
    не держат: анкету ведут и компании без модуля, а начислить при выключенном
    модуле всё равно нельзя (штатная деградация, ``fallback(expected=True)``)."""
    try:
        return payroll.statuses(SOURCE_APP, SOURCE_DOC, [training.pk]).get(training.pk, {})
    except ServiceDisabled as exc:
        return fallback("hr.training.payroll_lock_unavailable", {},
                        reason="«Начисления» выключены — замок обучения не проверяется",
                        expected=True, exc=exc)


def _write(training: Training, data: dict, ctx: Ctx) -> None:
    money = [key for key in MONEY_FIELDS if key in data]
    if money and not ctx.edits_money:
        raise TrainingError("Стоимость и оплату обучения задаёт держатель права «Зарплата и "
                            "премия»", 403)
    for key in TEXT_FIELDS:
        if key in data:
            setattr(training, key, (data[key] or "").strip())
    for key in DATE_FIELDS:
        if key in data:
            setattr(training, key, data[key])
    if "refund_rule" in data:
        training.refund_rule = data["refund_rule"] or TrainingRefundRule.PRO_RATA
    if not training.course:
        raise TrainingError("Укажите курс или программу обучения")
    if "cost" in data:
        training.cost = data["cost"]
    if "payment" in data and data["payment"] is not None:
        training.payment = data["payment"]
    if "payer" in data and data["payer"] is not None:
        training.payer = data["payer"]
    if "company_share" in data and data["company_share"] is not None:
        training.company_share = data["company_share"]
    # Доля компании следует за тем, кто платит: «Компания» — 100, «Работник» — 0.
    if training.payer == TrainingPayer.COMPANY:
        training.company_share = Decimal(100)
    elif training.payer == TrainingPayer.EMPLOYEE:
        training.company_share = Decimal(0)
    elif not (Decimal(0) < training.company_share < Decimal(100)):
        raise TrainingError("При оплате компанией и работником укажите долю компании "
                            "больше 0 и меньше 100 %")
    if "bpp_invoice_number" in data:
        number = (data["bpp_invoice_number"] or "").strip().upper()
        if number and not INVOICE_RE.match(number):
            raise TrainingError("Номер счёта — как в «Закупках и оплатах»: СЧ-ГГГГ-NNNNNN")
        if number != training.bpp_invoice_number:
            training.bpp_invoice_number = number
            _clear_invoice(training)
            if number:
                _refresh_quietly(training)
    try:
        date_rules.assert_instance_ordered(training)
    except date_rules.DatesOutOfOrder as exc:
        raise TrainingError(str(exc)) from None


@transaction.atomic
def create(employee: Employee, data: dict, ctx: Ctx, *, user_id: int | None) -> Training:
    training = Training(employee=employee, created_by=user_id)
    _write(training, data, ctx)
    training.save()
    return get(employee, training.pk)


def _changes(training: Training, key: str, value) -> bool:
    """Меняет ли присланное значение поле (форма может прислать и прежнее)."""
    current = getattr(training, key)
    if value is None and key in ("payer", "payment", "company_share"):
        return False  # ``None`` у них — «не трогать» (``_write``)
    if key == "refund_rule":
        return (value or TrainingRefundRule.PRO_RATA) != current
    if key in ("cost", "company_share"):
        if value is None or current is None:
            return value is not current
        return Decimal(str(value)) != Decimal(str(current))
    return value != current


@transaction.atomic
def update(employee: Employee, training_id: int, data: dict, ctx: Ctx) -> Training:
    training = get(employee, training_id, lock=True)
    locked = [key for key in LOCKED_IN_PAYROLL if key in data and _changes(training, key, data[key])]
    if locked and _live_payroll(training):
        raise TrainingError("Обучение передано в бухгалтерию — стоимость, оплату и отработку "
                            "не изменить. Сначала отзовите его из «Начислений».", 409)
    _write(training, data, ctx)
    training.save()
    return get(employee, training.pk)


@transaction.atomic
def delete(employee: Employee, training_id: int) -> None:
    training = get(employee, training_id, lock=True)
    if _live_payroll(training):
        raise TrainingError("Обучение передано в бухгалтерию — сначала отзовите его из "
                            "«Начислений».", 409)
    training.delete()


# ── счёт в «Закупках и оплатах» ─────────────────────────────────────────────

def _clear_invoice(training: Training) -> None:
    training.invoice_status = ""
    training.invoice_amount = None
    training.invoice_paid = None
    training.invoice_checked_at = None


def _lookup_invoice(number: str) -> dict | None:
    """Счёт по номеру — в схеме компании, где ведётся её БЗО."""
    from apps.bpp import interface as bpp
    from apps.companies import interface as companies
    from htqweb.tenancy.db import use_company

    slug = current_company_or_none()
    data_slug = (companies.bpp_data_company(slug) if slug else None) or slug
    if data_slug and data_slug != slug:
        with use_company(data_slug):
            return bpp.find_by_number(number)
    return bpp.find_by_number(number)


def _apply_invoice(training: Training, info: dict) -> None:
    training.invoice_status = info.get("status") or ""
    training.invoice_amount = info.get("amount")
    training.invoice_paid = info.get("paid_bank_amount")
    training.invoice_checked_at = timezone.now()


def _refresh_quietly(training: Training) -> None:
    """При сохранении номера статус подтягивается, если получится: выключенные
    «Закупки и оплаты» или не найденный счёт запись не блокируют — статус
    останется «не проверен», а явное «Обновить статус» скажет почему."""
    try:
        info = _lookup_invoice(training.bpp_invoice_number)
    except ServiceDisabled as exc:
        fallback("hr.training.invoice_unavailable", None,
                 reason="«Закупки и оплаты» выключены — статус счёта не проверен",
                 expected=True, exc=exc)
        return
    if info is not None:
        _apply_invoice(training, info)


@transaction.atomic
def refresh_invoice(employee: Employee, training_id: int) -> Training:
    training = get(employee, training_id, lock=True)
    if not training.bpp_invoice_number:
        raise TrainingError("У записи нет номера счёта", 409)
    try:
        info = _lookup_invoice(training.bpp_invoice_number)
    except ServiceDisabled:
        raise TrainingError("«Закупки и оплаты» выключены — статус счёта не проверить", 503) from None
    if info is None:
        raise TrainingError(f"Счёт {training.bpp_invoice_number} не найден в «Закупках и "
                            f"оплатах»", 404)
    _apply_invoice(training, info)
    training.save(update_fields=["invoice_status", "invoice_amount", "invoice_paid",
                                 "invoice_checked_at", "updated_at"])
    return get(employee, training.pk)


# ── «Начисления» ────────────────────────────────────────────────────────────

def _employee_snapshot(employee: Employee) -> dict:
    return {"id": employee.pk, "name": _full_name(employee),
            "personnel_number": employee.personnel_number or "",
            "department_id": employee.department_id,
            "department_name": employee.department.name if employee.department_id else ""}


@transaction.atomic
def hand_over(employee: Employee, training_id: int, ctx: Ctx, *, purpose: str, month: date,
              user_id: int | None) -> Training:
    """Возмещение работнику (оплатил сам — компания возвращает свою долю) или
    удержание при увольнении (доля компании за недоработанный срок)."""
    if not ctx.edits_money:
        raise TrainingError("Передать обучение в бухгалтерию может держатель права «Зарплата "
                            "и премия»", 403)
    training = get(employee, training_id, lock=True)
    if purpose == PURPOSE_REIMBURSEMENT:
        if training.payment != TrainingPayment.REIMBURSEMENT:
            raise TrainingError("Возмещение работнику — только при способе оплаты «Возмещение "
                                "работнику»", 409)
        amount, direction = company_cost(training), "accrual"
        if not amount:
            raise TrainingError("Укажите стоимость обучения и долю компании", 409)
    else:
        if employee.termination_date is None:
            raise TrainingError("Удержание — при увольнении: сначала укажите дату увольнения "
                                "сотрудника", 409)
        amount, direction = refund_due(training, employee.termination_date), "deduction"
        if amount is None:
            raise TrainingError("Возмещение по этому обучению не предусмотрено: нужен договор "
                                "обучения со сроком отработки, стоимость и правило "
                                "«пропорционально»", 409)
        if amount <= 0:
            raise TrainingError("Отработка завершена — удерживать нечего", 409)
    agreement = (f"Договор обучения № {training.agreement_number}"
                 + (f" от {training.agreement_date:%d.%m.%Y}" if training.agreement_date else "")
                 if training.agreement_number else "")
    payroll.hand_over(
        source_app=SOURCE_APP, source_doc=SOURCE_DOC, source_id=training.pk, purpose=purpose,
        employee=_employee_snapshot(employee),
        title=f"Обучение «{training.course}» — {_full_name(employee)}",
        reg_number=agreement, source_url=f"/hr/employees/{employee.pk}?tab=personnel-file",
        amount=amount, month=month, user_id=user_id, direction=direction)
    return get(employee, training.pk)


@transaction.atomic
def withdraw(employee: Employee, training_id: int, ctx: Ctx, *, purpose: str,
             user_id: int | None) -> Training:
    if not ctx.edits_money:
        raise TrainingError("Отозвать обучение из бухгалтерии может держатель права «Зарплата "
                            "и премия»", 403)
    training = get(employee, training_id, lock=True)
    payroll.withdraw(source_app=SOURCE_APP, source_doc=SOURCE_DOC, source_id=training.pk,
                     purpose=purpose, user_id=user_id)
    return get(employee, training.pk)


def source_exists(training_id: int) -> bool:
    """Источник позиции «Начислений» ещё есть (``hr.interface.payroll_source_state``)."""
    return Training.objects.filter(pk=training_id).exists()
