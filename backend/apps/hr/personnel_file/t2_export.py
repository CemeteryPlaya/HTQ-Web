"""Личная карточка формы Т-2 — выгрузка в xlsx для печати.

Т-2 заводят на КАЖДОГО работника ТОО, включая совместителей, и хранят в
отдельной картотеке, а не в личном деле (п. 463 Перечня № 279-НҚ, 75 лет); по
ней же ведётся воинский учёт (Приказ МО РК № 28). Платформа собирает карточку
из того, что уже есть: «Карточка» сотрудника и секция «Личные данные» Т-2,
группы (образование, стаж до приёма, семья), обучение (модель ``Training``),
воинский учёт, кадровая история. Бланк ведомства не воспроизводится — это таблица с теми же
разделами, которую кадровик печатает и подписывает.

Раздел попадает в файл только при праве его видеть — те же узлы, что на
экране: паспортные данные — ``hr.employees.passport``, образование и семья —
``hr.employees.family``, воинский учёт — ``hr.employees.military``. Текст из
полей — через ``htqweb.xlsx_safe.safe_cell`` (формулой не станет).
"""

from __future__ import annotations

import io

from django.http import HttpResponse
from django.utils import timezone
from django.utils.http import content_disposition_header
from openpyxl import Workbook

from apps.hr.models import (
    Award, AwardKind, Bonus, BonusKind, CitizenshipKind, EmployeeCard, EmployeeStatus, Gender,
    IdDocKind, LeaveKind, LeaveRequest, MaritalStatus, MilitaryRecord, Training,
)

#: Состояние согласования «утверждено» (``signoff.ApprovalState.APPROVED``):
#: в карточку Т-2 идут только состоявшиеся отпуска и премии.
APPROVED_STATE = "approved"
from apps.hr.personnel_file import military
from apps.hr.services import employee_groups_service as groups_svc
from apps.hr.services import personnel_history_service as ph_svc
from apps.hr.services import registration_service
from htqweb.xlsx_forms import stamp
from htqweb.xlsx_safe import safe_cell

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _basis(registration, basis: str) -> str:
    """Основание в Т-2: регистрационный номер документа, иначе текст основания."""
    return registration_service.label(registration) if registration is not None else basis


def _label(choices, value) -> str:
    if not value:
        return ""
    try:
        return choices(value).label
    except ValueError:
        return str(value)


def _d(value) -> str:
    return value.strftime("%d.%m.%Y") if value else ""


def _iso(value) -> str:
    """ISO-строка из JSON групп → «дд.мм.гггг»."""
    if not value:
        return ""
    text = str(value)
    return f"{text[8:10]}.{text[5:7]}.{text[:4]}" if len(text) >= 10 else text


def build(employee, *, sees_personal: bool, sees_family: bool, sees_military: bool,
          sees_incentives: bool = False, sees_absences: bool = False) -> HttpResponse:
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Т-2")
    put = lambda values: sheet.append([safe_cell(sheet, v) for v in values])  # noqa: E731

    def section(title: str) -> None:
        put([])
        put([title])

    full_name = " ".join(p for p in (employee.last_name, employee.first_name,
                                     employee.middle_name) if p)
    put(["Личная карточка работника (форма Т-2)"])
    put(["Сформирована", stamp()])

    section("1. Общие сведения")
    put(["Фамилия, имя, отчество", full_name])
    put(["Должность", employee.position.title if employee.position_id else ""])
    put(["Подразделение", employee.department.name if employee.department_id else ""])
    put(["Дата приёма", _d(employee.hire_date)])
    put(["Статус", _label(EmployeeStatus, employee.status)])
    put(["Дата увольнения", _d(employee.termination_date)])
    put(["Телефон", employee.phone or ""])
    put(["E-mail", employee.email or ""])

    if sees_personal:
        card = EmployeeCard.objects.filter(employee=employee).first()
        section("2. Личные данные")
        put(["Дата рождения", _d(card.birth_date) if card else ""])
        put(["Место рождения", (card.birth_place or "") if card else ""])
        # «Иностранный гражданин, Россия»: вид — для подбора документов дела,
        # страна — как записана.
        citizenship = ", ".join(p for p in (
            _label(CitizenshipKind, card.citizenship_kind) if card else "",
            (card.citizenship or "") if card else "") if p)
        put(["Гражданство", citizenship])
        put(["Пол", _label(Gender, card.gender) if card else ""])
        put(["Семейное положение", _label(MaritalStatus, card.marital_status) if card else ""])
        put(["ИИН", (card.inn or "") if card else ""])
        put(["Документ, удостоверяющий личность",
             _label(IdDocKind, card.id_doc_kind) if card else ""])
        put(["Номер документа", (card.id_doc_number or "") if card else ""])
        put(["Кем выдан", (card.id_doc_issued_by or "") if card else ""])
        put(["Дата выдачи", _d(card.id_doc_issued_at) if card else ""])
        put(["Действителен до", _d(card.id_doc_valid_to) if card else ""])
        put(["Адрес регистрации", (card.registration_address or "") if card else ""])
        put(["Адрес проживания", (card.residence_address or "") if card else ""])

    if sees_family:
        groups = groups_svc.read(employee.pk)
        section("3. Образование")
        put(["Уровень", "Учебное заведение", "Специальность", "Квалификация",
             "Годы", "Документ"])
        for row in groups["education"]:
            years = "–".join(str(y) for y in (row.get("year_from"), row.get("year_to")) if y)
            put([row.get("kind") or row.get("degree", ""), row.get("institution", ""),
                 row.get("field", ""), row.get("qualification", ""), years,
                 row.get("document", "")])

        section("4. Трудовая деятельность до приёма")
        put(["Организация", "Должность", "С", "По", "Примечание"])
        for row in groups["experience"]:
            put([row.get("org", ""), row.get("position", ""), _iso(row.get("date_from")),
                 _iso(row.get("date_to")), row.get("note", "")])

        # С этапа C учёта (22.11) обучение — модель ``Training``, а не строки
        # анкеты; денег в карточке Т-2 нет — только сведения об обучении.
        section("5. Повышение квалификации и обучение")
        put(["Курс, программа", "Организация", "С", "По", "Документ"])
        for training in Training.objects.filter(employee=employee).order_by("date_from", "id"):
            put([training.course, training.organization, _d(training.date_from),
                 _d(training.date_to), training.document])

        section("6. Состав семьи")
        put(["Степень родства", "ФИО", "Дата рождения", "Примечание"])
        for row in groups["relatives"]:
            put([row.get("relation", ""), row.get("full_name", ""), _iso(row.get("birth_date")),
                 row.get("note", "")])

    if sees_military:
        record = military.out(MilitaryRecord.objects.filter(employee=employee).first())
        section("7. Сведения о воинском учёте")
        put(["Отношение к воинской обязанности", record["status_label"]])
        put(["Категория запаса", record["reserve_category"]])
        put(["Воинское звание", record["rank"]])
        put(["Состав (профиль)", record["composition"]])
        put(["Военно-учётная специальность (ВУС)", record["specialty_code"]])
        put(["Категория годности", record["fitness"]])
        put(["Местный орган военного управления", record["commissariat"]])
        put(["Специальный учёт", record["special_registration"]])
        put(["Военный билет / удостоверение", record["document"]])
        put(["Снят с учёта", _iso(record["removed_at"])])
        put(["Причина снятия", record["removal_reason"]])

    section("8. Приём, переводы, увольнение")
    put(["Дата", "Событие", "Должность", "Подразделение", "Основание (приказ)"])
    for ph in reversed(ph_svc.list_for_employee(employee.pk)):
        put([_d(ph.event_date), ph.get_event_type_display(),
             ph.to_position.title if ph.to_position_id else "",
             ph.to_department.name if ph.to_department_id else "", ph.order_number or ""])

    if sees_incentives:
        # Поощрения без денег — запись о факте; премии — только утверждённые:
        # черновик или отклонённая премия поощрением не стала. Основание —
        # регистрационный номер документа («№ 3-п от …»), если он есть.
        section("9. Поощрения и награды")
        put(["Дата", "Вид", "Наименование", "Основание (приказ)"])
        awards = list(Award.objects.filter(employee=employee))
        bonuses = list(Bonus.objects.filter(employee=employee, approval_state=APPROVED_STATE))
        award_regs = registration_service.live_map("awards", [a.pk for a in awards])
        bonus_regs = registration_service.live_map("bonuses", [b.pk for b in bonuses])
        rows = [(a.awarded_at, _label(AwardKind, a.kind), a.title,
                 _basis(award_regs.get(a.pk), a.basis)) for a in awards]
        rows += [(timezone.localtime(b.created_at).date(), "Премия", _label(BonusKind, b.kind),
                  _basis(bonus_regs.get(b.pk), b.basis)) for b in bonuses]
        for when, kind, title, basis in sorted(rows, key=lambda r: r[0]):
            put([_d(when), kind, title, basis])

    if sees_absences:
        section("10. Отпуска")
        put(["Вид отпуска", "С", "По", "Дней", "Основание"])
        leaves = list(LeaveRequest.objects.filter(
            employee=employee, approval_state=APPROVED_STATE).order_by("date_from"))
        leave_regs = registration_service.live_map("leave-requests", [x.pk for x in leaves])
        for leave in leaves:
            put([_label(LeaveKind, leave.kind), _d(leave.date_from), _d(leave.date_to),
                 str((leave.date_to - leave.date_from).days + 1),
                 _basis(leave_regs.get(leave.pk), leave.basis)])

    buffer = io.BytesIO()
    book.save(buffer)
    response = HttpResponse(buffer.getvalue(), content_type=XLSX)
    response["Content-Disposition"] = content_disposition_header(
        True, f"Т-2 {full_name}.xlsx")
    return response
