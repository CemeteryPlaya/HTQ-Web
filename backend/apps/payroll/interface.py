"""Публичный API «Начислений» для других аппок.

Потребитель — ``apps.hr``: кадровик передаёт утверждённый документ с деньгами
в бухгалтерию и читает статус позиции для реестра и карточки документа.
Каждая функция начинается с ``require_service("payroll")``: выключенный
модуль (на платформе или у компании) даёт ``ServiceDisabled``, и вызывающий
решает сам, как деградировать — реестр кадров показывается без колонки
«Бухгалтерия», а передача отвечает 503.

Отказы — ``PayrollError`` (наследник ``htqweb.http.ApiError``): проходят
сквозь чужую вьюху своим статусом и текстом (409 «уже передано», «уже
начислено — отозвать нельзя»).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from apps.core.services import require_service
from apps.payroll.services import items as _items

PayrollError = _items.PayrollError
HANDED = _items.HANDED
ACCRUED = _items.ACCRUED


def hand_over(*, source_app: str, source_doc: str, source_id: int, purpose: str,
              employee: dict, title: str, reg_number: str, source_url: str,
              amount: Decimal | None, month: date, user_id: int | None,
              direction: str = "accrual") -> dict:
    """Передать документ в бухгалтерию за месяц ``month`` (любой день месяца).

    ``employee`` — снимок ``{id, name, personnel_number, department_id,
    department_name}``; ``amount`` ``None`` или 0 — сумму считает бухгалтерия.
    Уже переданный и не отозванный по тому же поводу — 409."""
    require_service("payroll")
    return _items.brief(_items.hand_over(
        source_app=source_app, source_doc=source_doc, source_id=source_id, purpose=purpose,
        employee=employee, title=title, reg_number=reg_number, source_url=source_url,
        amount=amount, month=month, user_id=user_id, direction=direction))


def withdraw(*, source_app: str, source_doc: str, source_id: int, purpose: str,
             user_id: int | None) -> None:
    """Отозвать позицию, пока бухгалтер не отметил «начислено» (иначе 409)."""
    require_service("payroll")
    _items.withdraw(source_app=source_app, source_doc=source_doc, source_id=source_id,
                    purpose=purpose, user_id=user_id)


def statuses(source_app: str, source_doc: str, ids) -> dict[int, dict[str, dict]]:
    """Действующие позиции документов пачкой: ``{source_id: {повод: {item_id,
    status, month, month_label, amount, accrued_at, actual_amount}}}``.
    Документа без позиции в ответе нет."""
    require_service("payroll")
    return _items.statuses(source_app, source_doc, ids)


def source_ids(source_app: str, source_doc: str, status: str,
               purpose: str | None = None) -> list[int]:
    """Документы с действующей позицией: ``status`` — ``handed`` (ждут
    начисления), ``accrued`` или ``any``."""
    require_service("payroll")
    return _items.source_ids(source_app, source_doc, status, purpose)
