"""Схемы ручек «Начислений»."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"

PurposeLiteral = Literal["bonus", "trip_advance", "training_reimbursement", "training_refund"]


class PayrollQuery(BaseModel):
    status: Literal["handed", "accrued", "all"] = "handed"
    #: ``ГГГГ-ММ``.
    month: str | None = Field(default=None, pattern=MONTH_PATTERN)
    purpose: PurposeLiteral | None = None
    q: str | None = Field(default=None, max_length=100)


class AccrueIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=500)


class UnaccrueIn(BaseModel):
    comment: str = Field(min_length=3, max_length=1000)


class SettleIn(BaseModel):
    actual_amount: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    report_date: date
