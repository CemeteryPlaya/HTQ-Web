"""Выгрузки учёта кадровых документов в xlsx (запрос финансового директора).

* **Реестр типа** (``GET <doc>/export.xlsx``) — тот же отбор, что на экране,
  все строки (до ``EXPORT_LIMIT``) по порядку дат и строка итогов: суммы
  премий и плановой стоимости командировок, дни отпусков и командировок,
  оклады — только держателю права «Зарплата и премия». Суммы пишутся числами
  с денежным форматом — бухгалтер считает по ним дальше.
* **Журнал регистрации** (``GET registration-journal.xlsx``) — записи по
  номеру, аннулированные с причиной, пропуски номеров, срок хранения журнала.

Листы — общий помощник ``htqweb/xlsx_forms.py`` (текст через ``safe_set``).
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Callable

from django.http import HttpResponse

from apps.companies import interface as companies
from apps.hr.services import hr_documents_service as svc
from apps.hr.services import registration_service as reg_svc
from htqweb.xlsx_forms import MONEY, Form, now_local, stamp
from htqweb.tenancy.context import current_company_or_none

STATE_LABELS = {
    "draft": "Черновик", "pending": "На согласовании", "approved": "Утверждено",
    "rejected": "Отклонено", "rework": "На доработке",
}


@dataclass(frozen=True)
class Column:
    header: str
    width: int
    get: Callable[[dict], object]
    align: str = "left"
    money: bool = False
    #: Ключ итога (``hr_documents_service._totals``) для строки «Итого».
    total: str | None = None


def _d(iso: str | None) -> str:
    return f"{iso[8:10]}.{iso[5:7]}.{iso[:4]}" if iso else ""


def _money(value) -> Decimal | None:
    return Decimal(value) if value not in (None, "") else None


def _company_name() -> str:
    slug = current_company_or_none()
    company = companies.get_company(slug) if slug else None
    return company["name"] if company else ""


def _employee() -> list[Column]:
    return [
        Column("Сотрудник", 30, lambda r: r.get("employee_name") or ""),
        Column("Таб. №", 10, lambda r: r.get("personnel_number") or "", "center"),
        Column("Подразделение", 24, lambda r: r.get("department_name") or ""),
    ]


def _columns(spec: svc.DocSpec, ctx: svc.Ctx) -> list[Column]:
    head = [
        Column("№ п/п", 6, lambda r: r["_n"], "center"),
        Column("Рег. №", 10, lambda r: (r["registration"] or {}).get("number", ""), "center"),
        Column("Дата рег.", 11, lambda r: _d((r["registration"] or {}).get("reg_date")), "center"),
    ]
    tail = [
        Column("Согласование", 16, lambda r: STATE_LABELS.get(r["approval_state"] or "", "—")),
        Column("Основание", 26, lambda r: r.get("basis") or ""),
    ]
    by_type: dict[str, list[Column]] = {
        "orders": [
            Column("Вид", 13, lambda r: r["kind_label"]),
            Column("Сотрудник / кандидат", 30,
                   lambda r: r.get("employee_name") or r.get("candidate_name") or ""),
            Column("Таб. №", 10, lambda r: r.get("personnel_number") or "", "center"),
            Column("Должность", 24, lambda r: r.get("position_name") or ""),
            Column("Отдел", 24, lambda r: r.get("department_title") or ""),
            Column("Дата вступления", 12, lambda r: _d(r["effective_date"]), "center"),
            *([Column("Оклад, ₸", 14, lambda r: _money(r["salary"]), "right", True, "salary")]
              if ctx.sees_salary else []),
        ],
        "bonuses": [
            *_employee(),
            Column("Вид", 13, lambda r: r["kind_label"]),
            Column("Период", 11, lambda r: r.get("period") or "", "center"),
            Column("Сумма, ₸", 14, lambda r: _money(r["amount"]), "right", True, "amount"),
            Column("Дата", 11, lambda r: _d(r["date"]), "center"),
        ],
        "awards": [
            *_employee(),
            Column("Вид", 18, lambda r: r["kind_label"]),
            Column("Наименование", 28, lambda r: r.get("title") or ""),
            Column("Дата", 11, lambda r: _d(r["awarded_at"]), "center"),
        ],
        "reprimands": [
            *_employee(),
            Column("Вид", 16, lambda r: r["severity_label"]),
            Column("Дата проступка", 12, lambda r: _d(r["event_date"]), "center"),
            Column("Проступок", 34, lambda r: r.get("reason") or ""),
        ],
        "leave-requests": [
            *_employee(),
            Column("Вид отпуска", 20, lambda r: r["kind_label"]),
            Column("С", 11, lambda r: _d(r["date_from"]), "center"),
            Column("По", 11, lambda r: _d(r["date_to"]), "center"),
            Column("Дней", 7, lambda r: r["days"], "center", total="days"),
        ],
        "business-trips": [
            *_employee(),
            Column("Место", 20, lambda r: r.get("destination") or ""),
            Column("Страна", 7, lambda r: r.get("country") or "", "center"),
            Column("Цель", 24, lambda r: r.get("purpose") or ""),
            Column("С", 11, lambda r: _d(r["date_from"]), "center"),
            Column("По", 11, lambda r: _d(r["date_to"]), "center"),
            Column("Дней", 7, lambda r: r["days"], "center", total="days"),
            Column("Плановая сумма, ₸", 15, lambda r: _money(r["estimated_cost"]), "right", True,
                   "estimated_cost"),
        ],
        "vacation-schedules": [
            Column("Год", 8, lambda r: r["year"], "center"),
            Column("Строк в графике", 10, lambda r: r["lines_count"], "center"),
            Column("Заведён", 11, lambda r: _d(r["date"]), "center"),
        ],
    }
    return head + by_type[spec.key] + tail


def _filter_text(spec: svc.DocSpec, f: svc.Filters) -> str:
    parts = []
    if f.date_from or f.date_to:
        parts.append("период: " + " — ".join(
            [f"{f.date_from:%d.%m.%Y}" if f.date_from else "…",
             f"{f.date_to:%d.%m.%Y}" if f.date_to else "…"]))
    if f.state:
        parts.append("состояние: " + STATE_LABELS.get(f.state, f.state).lower())
    if f.kind and spec.kind_field:
        choices = dict(spec.model._meta.get_field(spec.kind_field).choices or ())
        parts.append("вид: " + str(choices.get(f.kind, f.kind)).lower())
    if f.registered is not None:
        parts.append("зарегистрированные" if f.registered else "без регистрации")
    if f.q:
        parts.append(f"поиск: «{f.q}»")
    return "Отбор — " + "; ".join(parts) if parts else "Все документы"


def registry(spec: svc.DocSpec, ctx: svc.Ctx, f: svc.Filters) -> HttpResponse:
    rows, totals = svc.export_rows(spec, ctx, f)
    columns = _columns(spec, ctx)
    form = Form(spec.label, [c.width for c in columns], landscape=True)
    form.line(_company_name(), size=11, align="center")
    form.line(spec.label.upper(), bold=True, size=14, align="center")
    form.line(_filter_text(spec, f), size=10, align="center")
    form.line(f"Сформирован {stamp()}", size=10, align="center")
    form.line()
    form.table([c.header for c in columns], header=True)
    aligns = tuple(c.align for c in columns)
    formats = tuple(MONEY if c.money else None for c in columns)
    for number, row in enumerate(rows, start=1):
        row["_n"] = number
        form.table([c.get(row) for c in columns], aligns=aligns, formats=formats)
    summary = [f"Итого: {totals['count']}"] + [""] * (len(columns) - 1)
    for index, column in enumerate(columns):
        if column.total and totals.get(column.total) is not None:
            value = totals[column.total]
            summary[index] = _money(value) if column.money else value
    form.table(summary, aligns=aligns, formats=formats, bold=True)
    return form.response(f"{spec.label} — {now_local():%d.%m.%Y}.xlsx")


def journal(journal_code: str, year: int) -> HttpResponse:
    """Журнал за год. Колонки отдельного сотрудника нет: заголовок записи —
    снимок на день регистрации и уже несёт ФИО (у приказа о приёме — ФИО
    кандидата, которого нет среди сотрудников), а имя дважды в строке —
    лишнее. Табельный номер — нынешний, из карточки."""
    data = reg_svc.journal_out(journal_code, year,
                               urls={key: spec.url for key, spec in svc.SPECS.items()})
    widths = [7, 11, 13, 62, 10, 34]
    form = Form("Журнал регистрации", widths, landscape=True)
    form.line(_company_name(), size=11, align="center")
    form.line("ЖУРНАЛ РЕГИСТРАЦИИ", bold=True, size=14, align="center")
    form.line(f"{data['title']} · {year} год · индекс «{data['index']}»", align="center")
    form.line(f"Срок хранения журнала: {data['storage']}", size=10, align="center")
    form.line(f"Сформирован {stamp()}", size=10, align="center")
    form.line()
    form.table(["№", "Номер", "Дата регистрации", "Документ", "Таб. №", "Отметка"], header=True)
    aligns = ("center", "center", "center", "left", "center", "left")
    for row in data["rows"]:
        if row["annulled_at"]:
            mark = f"аннулирован {_d(row['annulled_at'][:10])}: {row['annul_reason']}"
        elif row["manual"]:
            mark = "номер задан вручную"
        else:
            mark = ""
        form.table([row["seq"], row["number"], _d(row["reg_date"]), row["title"],
                    row["personnel_number"] or "", mark], aligns=aligns)
    notes = []
    if data["base"]:
        notes.append(f"Номера до {data['base']} выданы на бумаге до запуска системы.")
    if data["gaps_count"]:
        shown = ", ".join(str(n) for n in data["gaps"])
        more = f" и ещё {data['gaps_count'] - len(data['gaps'])}" if data["gaps_count"] > len(
            data["gaps"]) else ""
        notes.append(f"Пропущены номера: {shown}{more}.")
    if notes:
        form.line()
        for note in notes:
            form.line(note, size=10)
    return form.response(f"Журнал регистрации «{data['title']}» {year}.xlsx")
