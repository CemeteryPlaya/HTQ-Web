"""Реестр «Начислений» в xlsx — тот же отбор, что на экране бухгалтера.

Суммы — числами с денежным форматом: бухгалтер считает по ним дальше.
Лист — общий помощник ``htqweb/xlsx_forms.py`` (текст через ``safe_set``).
"""

from __future__ import annotations

from decimal import Decimal

from django.http import HttpResponse

from apps.companies import interface as companies
from apps.payroll.services import items as svc
from apps.payroll.services.ctx import Ctx
from htqweb.tenancy.context import current_company_or_none
from htqweb.xlsx_forms import MONEY, Form, now_local, stamp

STATUS_LABELS = {svc.HANDED: "Ждёт начисления", svc.ACCRUED: "Начислено"}
_FILTER_STATUS = {svc.HANDED: "ждут начисления", svc.ACCRUED: "начислены"}


def _d(iso: str | None) -> str:
    return f"{iso[8:10]}.{iso[5:7]}.{iso[:4]}" if iso else ""


def _money(value: str | None) -> Decimal | None:
    return Decimal(value) if value not in (None, "") else None


def _document(row: dict) -> str:
    """Заголовок документа без ФИО: у кадров он «Премия (по KPI) — Иванов И.»,
    а сотрудник в реестре стоит своей колонкой."""
    suffix = f" — {row['employee_name']}"
    title = row["title"]
    return title[:-len(suffix)] if row["employee_name"] and title.endswith(suffix) else title


def _company_name() -> str:
    slug = current_company_or_none()
    company = companies.get_company(slug) if slug else None
    return company["name"] if company else ""


def _filter_text(f: svc.Filters) -> str:
    parts = []
    if f.status in _FILTER_STATUS:
        parts.append(_FILTER_STATUS[f.status])
    if f.month:
        parts.append(f"месяц: {svc.month_label(f.month)}")
    if f.purpose:
        parts.append(f"повод: {svc.Purpose(f.purpose).label.lower()}")
    if f.q:
        parts.append(f"поиск: «{f.q}»")
    return "Отбор — " + "; ".join(parts) if parts else "Все позиции"


def registry(ctx: Ctx, f: svc.Filters) -> HttpResponse:
    rows, totals = svc.export_rows(ctx, f)
    headers = ["№ п/п", "Месяц", "Сотрудник", "Таб. №", "Подразделение", "Документ", "Рег. №",
               "Вид", "Сумма, ₸", "Статус", "Передано", "Начислено", "Факт по отчёту, ₸",
               "Дата отчёта"]
    widths = [6, 13, 28, 9, 22, 36, 18, 12, 14, 15, 12, 12, 14, 11]
    form = Form("Начисления", widths, landscape=True)
    form.line(_company_name(), size=11, align="center")
    form.line("НАЧИСЛЕНИЯ ПО КАДРОВЫМ ДОКУМЕНТАМ", bold=True, size=14, align="center")
    form.line(_filter_text(f), size=10, align="center")
    form.line(f"Сформирован {stamp()}", size=10, align="center")
    form.line()
    form.table(headers, header=True)
    aligns = ("center", "center", "left", "center", "left", "left", "center", "center",
              "right", "center", "center", "center", "right", "center")
    formats = (None, None, None, None, None, None, None, None, MONEY, None, None, None, MONEY,
               None)
    for number, row in enumerate(rows, start=1):
        form.table([
            number, row["month_label"], row["employee_name"], row["personnel_number"] or "",
            row["department_name"], _document(row), row["reg_number"], row["direction_label"],
            _money(row["amount"]), STATUS_LABELS[row["status"]], _d(row["handed_over_at"]),
            _d(row["accrued_at"]), _money(row["actual_amount"]), _d(row["report_date"]),
        ], aligns=aligns, formats=formats)
    summary: list = [""] * len(headers)
    summary[0] = f"Итого: {totals['count']}"
    summary[8] = _money(totals["accruals"])
    summary[12] = _money(totals["actual"])
    form.table(summary, aligns=aligns, formats=formats, bold=True)
    notes = []
    if Decimal(totals["deductions"]) > 0:
        notes.append(f"Удержания в отборе: {totals['deductions']} ₸ — в сумму «Итого» не входят.")
    if totals["without_amount"]:
        notes.append(f"Без суммы (считает бухгалтерия): {totals['without_amount']}.")
    if notes:
        form.line()
        for note in notes:
            form.line(note, size=10)
    return form.response(f"Начисления — {now_local():%d.%m.%Y}.xlsx")
