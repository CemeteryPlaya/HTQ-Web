"""Печать кадровых документов в PDF (24.11, пункт 2 плана доработок).

Приказ по личному составу, о премировании, поощрении, взыскании, об отпуске,
о командировке и график отпусков — одной формой (``hr/print/document.html``):
шапка с компанией, номер и дата регистрации («№ 12-к», нет регистрации —
пустое место под номер), «ПРИКАЗЫВАЮ», реквизиты таблицей, основание,
подпись руководителя и лист ознакомления. Неутверждённый документ печатается
с пометкой «Проект».

Реквизиты — таблицей «поле — значение», а не связным текстом: связный текст
требовал бы склонять ФИО и должности («уволить Сейтова Айдара»), а ошибка
склонения в приказе хуже честной формы. Оклад — только при ``ctx.sees_salary``
(как в карточке документа; работнику в профиле — его собственный).

Те же реквизиты (``build_form``) показывает профиль работника, которому
документ отдан на ознакомление (``my_hr_documents``): ``only_employee``
оставляет в графике отпусков только его строки — чужие отпуска работнику не
показываются.

Модуль — чистый рендер: отметки ознакомления для листа (``marks``) готовит
вызывающий (``acknowledgements.sheet_marks``). HTML → PDF — WeasyPrint;
импорт внутри функции, как в печати БЗО: на хосте без Pango падать должна
печать, а не процесс Django.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from django.http import HttpResponse
from django.template.loader import render_to_string
from django.utils.http import content_disposition_header

from apps.companies import interface as companies
from apps.hr.models import (
    AwardKind, BonusKind, LeaveKind, PersonnelOrderKind, ReprimandSeverity,
)
from apps.hr.services import registration_service as reg_svc
from apps.hr.services.hr_documents_service import Ctx, DocSpec
from htqweb import xlsx_forms
from htqweb.tenancy.context import current_company_or_none

TEMPLATE = "hr/print/document.html"
APPROVED = "approved"


def _d(day: date | None) -> str:
    return day.strftime("%d.%m.%Y") if day else ""


def _money(value: Decimal | None) -> str:
    if not value:
        return ""
    whole, _, frac = f"{value:,.2f}".partition(".")
    text = whole.replace(",", " ")
    return f"{text}{'' if frac == '00' else ',' + frac} ₸"


def _label(choices, value) -> str:
    try:
        return choices(value).label
    except ValueError:
        return str(value or "")


def _fio(employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name, employee.middle_name) if p)


def _days(date_from: date, date_to: date) -> str:
    return str((date_to - date_from).days + 1)


@dataclass
class PrintForm:
    title: str                      # «Приказ», «График отпусков»
    subject: str                    # «О прекращении трудового договора», «на 2027 год»
    order_text: str = ""            # строка под «ПРИКАЗЫВАЮ:»
    rows: list[tuple[str, str]] = field(default_factory=list)
    table: dict | None = None       # {columns, rows} — строки графика
    basis: str = ""
    #: Лист ознакомления: (id сотрудника или ``None`` у кандидата, ФИО).
    acknowledge: list[tuple[int | None, str]] = field(default_factory=list)
    commanding: bool = True         # «ПРИКАЗЫВАЮ:» — у приказа; у графика нет

    def as_dict(self) -> dict:
        """Для профиля работника: те же реквизиты, что в печатной форме."""
        return {"title": self.title, "subject": self.subject, "order_text": self.order_text,
                "rows": [list(row) for row in self.rows], "table": self.table,
                "basis": self.basis}


def _employee_rows(employee) -> list[tuple[str, str]]:
    rows = [("Работник", _fio(employee))]
    if employee.personnel_number:
        rows.append(("Табельный номер", employee.personnel_number))
    if employee.position_id:
        rows.append(("Должность", employee.position.title))
    if employee.department_id:
        rows.append(("Подразделение", employee.department.name))
    return rows


def _site_name(site_id: int | None) -> str:
    if site_id is None:
        return ""
    from apps.hr.services import work_sites

    site = work_sites.brief(site_id)
    if site is None:
        return ""
    return f"{site['name']} ({site['region']})" if site.get("region") else site["name"]


def _person(obj) -> list[tuple[int | None, str]]:
    return [(obj.employee_id, _fio(obj.employee))]


def _order(obj, ctx: Ctx, only: int | None) -> PrintForm:
    kind = obj.kind
    who = _fio(obj.employee) if obj.employee_id else obj.candidate_name
    salary = _money(obj.salary) if ctx.sees_salary else ""
    site = _site_name(obj.site_id) if kind != PersonnelOrderKind.DISMISS else ""
    if kind == PersonnelOrderKind.HIRE:
        rows = [("Работник", who), ("Подразделение", obj.department.name),
                ("Должность", obj.position.title)]
        if site:
            rows.append(("Объект", site))
        rows.append(("Дата приёма", _d(obj.effective_date)))
        if salary:
            rows.append(("Оклад", salary))
        form = PrintForm("Приказ", "О приёме на работу", "Принять на работу:", rows)
    elif kind == PersonnelOrderKind.TRANSFER:
        rows = _employee_rows(obj.employee)
        rows += [("Новое подразделение", obj.department.name),
                 ("Новая должность", obj.position.title)]
        if site:
            rows.append(("Объект", site))
        rows.append(("Дата перевода", _d(obj.effective_date)))
        if salary:
            rows.append(("Оклад", salary))
        form = PrintForm("Приказ", "О переводе работника", "Перевести работника:", rows)
    else:
        rows = _employee_rows(obj.employee) + [("Дата увольнения", _d(obj.effective_date))]
        form = PrintForm("Приказ", "О прекращении трудового договора",
                         "Прекратить трудовой договор с работником:", rows)
    form.basis = obj.basis
    form.acknowledge = [(obj.employee_id, who)]
    return form


def _bonus(obj, ctx: Ctx, only: int | None) -> PrintForm:
    rows = _employee_rows(obj.employee) + [("Вид премии", _label(BonusKind, obj.kind))]
    if obj.period:
        rows.append(("Период", obj.period))
    rows.append(("Сумма", _money(obj.amount)))
    return PrintForm("Приказ", "О премировании", "Премировать работника:", rows,
                     basis=obj.basis, acknowledge=_person(obj))


def _award(obj, ctx: Ctx, only: int | None) -> PrintForm:
    rows = _employee_rows(obj.employee) + [("Вид поощрения", _label(AwardKind, obj.kind))]
    if obj.title:
        rows.append(("Наименование", obj.title))
    rows.append(("Дата", _d(obj.awarded_at)))
    return PrintForm("Приказ", "О поощрении", "Поощрить работника:", rows,
                     basis=obj.basis, acknowledge=_person(obj))


def _reprimand(obj, ctx: Ctx, only: int | None) -> PrintForm:
    rows = _employee_rows(obj.employee) + [
        ("Взыскание", _label(ReprimandSeverity, obj.severity)),
        ("Дата проступка", _d(obj.event_date)), ("Проступок", obj.reason)]
    return PrintForm("Приказ", "О дисциплинарном взыскании",
                     "Применить к работнику дисциплинарное взыскание:", rows,
                     basis=obj.basis, acknowledge=_person(obj))


def _leave(obj, ctx: Ctx, only: int | None) -> PrintForm:
    rows = _employee_rows(obj.employee) + [
        ("Вид отпуска", _label(LeaveKind, obj.kind)),
        ("Период", f"с {_d(obj.date_from)} по {_d(obj.date_to)}"),
        ("Календарных дней", _days(obj.date_from, obj.date_to))]
    return PrintForm("Приказ", "О предоставлении отпуска", "Предоставить работнику отпуск:",
                     rows, basis=obj.basis, acknowledge=_person(obj))


def _trip(obj, ctx: Ctx, only: int | None) -> PrintForm:
    # На объект компании (25.11) — так и написано: место назначения — его подпись.
    place = "Объект компании" if obj.site_id else "Место назначения"
    rows = _employee_rows(obj.employee) + [(place, obj.destination)]
    if obj.purpose:
        rows.append(("Цель", obj.purpose))
    rows += [("Период", f"с {_d(obj.date_from)} по {_d(obj.date_to)}"),
             ("Календарных дней", _days(obj.date_from, obj.date_to))]
    if obj.estimated_cost:
        rows.append(("Плановые расходы", _money(obj.estimated_cost)))
    return PrintForm("Приказ", "О направлении в командировку", "Направить в командировку:",
                     rows, basis=obj.basis, acknowledge=_person(obj))


def _schedule(obj, ctx: Ctx, only: int | None) -> PrintForm:
    lines = [line for line in obj.lines.all() if only is None or line.employee_id == only]
    lines.sort(key=lambda line: (line.date_from, line.employee.last_name, line.pk))
    table = {
        "columns": ["№", "Работник", "Должность", "Подразделение", "С", "По", "Дней"],
        "rows": [[str(i), _fio(line.employee),
                  line.employee.position.title if line.employee.position_id else "",
                  line.employee.department.name if line.employee.department_id else "",
                  _d(line.date_from), _d(line.date_to), _days(line.date_from, line.date_to)]
                 for i, line in enumerate(lines, start=1)],
    }
    people: dict[int, str] = {}
    for line in sorted(lines, key=lambda line: (line.employee.last_name, line.employee.first_name)):
        people.setdefault(line.employee_id, _fio(line.employee))
    return PrintForm("График отпусков", f"на {obj.year} год", table=table, basis=obj.basis,
                     acknowledge=list(people.items()), commanding=False)


_BUILDERS = {
    "orders": _order, "bonuses": _bonus, "awards": _award, "reprimands": _reprimand,
    "leave-requests": _leave, "business-trips": _trip, "vacation-schedules": _schedule,
}


def build_form(spec: DocSpec, obj, ctx: Ctx, *, only_employee: int | None = None) -> PrintForm:
    return _BUILDERS[spec.key](obj, ctx, only_employee)


_CAPTION_CTX = Ctx(department_id=None, sees_salary=False, edits_salary=False)
_UNSET = object()


def caption(spec: DocSpec, obj, form: PrintForm | None = None, registration=_UNSET) -> str:
    """Документ одной строкой: «приказ № 12-в «О дисциплинарном взыскании»»,
    «график отпусков на 2027 год» — для уведомлений и профиля работника.
    ``registration`` — уже прочитанная регистрация (``None`` — её нет)."""
    form = form or build_form(spec, obj, _CAPTION_CTX)
    if registration is _UNSET:
        registration = reg_svc.live(spec.key, obj.pk)
    number = f" № {registration.number}" if registration else ""
    if form.commanding:
        return f"{form.title.lower()}{number} «{form.subject}»"
    return f"{form.title.lower()} {form.subject}{number}"


def is_draft(spec: DocSpec, obj) -> bool:
    """Не утверждён — печатается проектом. Поощрение не согласуется."""
    return spec.subject_type is not None and obj.approval_state != APPROVED


def context(spec: DocSpec, obj, ctx: Ctx, *, marks: dict[int, list[str]] | None = None,
            only_employee: int | None = None) -> dict:
    """``marks`` — ``{id сотрудника: [«ознакомлен(а) в системе 25.11.2026», …]}``
    для листа ознакомления."""
    form = build_form(spec, obj, ctx, only_employee=only_employee)
    if only_employee is not None:
        form.acknowledge = [row for row in form.acknowledge if row[0] == only_employee]
    registration = reg_svc.live(spec.key, obj.pk)
    company = companies.get_company(current_company_or_none() or "") or {}
    marks = marks or {}
    return {
        "company_name": company.get("name", ""),
        "form": form,
        "number": registration.number if registration else "",
        "reg_date": _d(registration.reg_date) if registration else "",
        "draft": is_draft(spec, obj),
        "ack_rows": [{"name": name, "marks": marks.get(employee_id, []) if employee_id else []}
                     for employee_id, name in form.acknowledge],
        # Время — в поясе людей платформы (Алматы), как на кадровых бланках xlsx.
        "generated_at": xlsx_forms.stamp(),
    }


def render_html(spec: DocSpec, obj, ctx: Ctx, **kwargs) -> str:
    return render_to_string(TEMPLATE, context(spec, obj, ctx, **kwargs))


def render_pdf(spec: DocSpec, obj, ctx: Ctx, **kwargs) -> bytes:
    from weasyprint import HTML

    return HTML(string=render_html(spec, obj, ctx, **kwargs)).write_pdf()


def filename(spec: DocSpec, obj, ctx: Ctx) -> str:
    form = build_form(spec, obj, ctx)
    base = form.title if form.commanding else f"{form.title} {form.subject}"
    registration = reg_svc.live(spec.key, obj.pk)
    if registration is not None:
        return f"{base} № {registration.number}.pdf"
    return f"{base} (без номера, {obj.pk}).pdf"


def pdf_response(spec: DocSpec, obj, ctx: Ctx, **kwargs) -> HttpResponse:
    """``inline``: PDF открывается в браузере — печать, а не «скачать файл».
    Имя — ``filename*`` (RFC 6266): в нём кириллица, а заголовок HTTP — latin-1."""
    response = HttpResponse(render_pdf(spec, obj, ctx, **kwargs), content_type="application/pdf")
    response["Content-Disposition"] = content_disposition_header(False, filename(spec, obj, ctx))
    return response
