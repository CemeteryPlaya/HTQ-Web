"""Выгрузки личного дела для архива (этап 5) — xlsx для печати.

* **Обложка** — реквизиты п. 186–187 Правил документирования № 236:
  наименование организации и подразделения, индекс по номенклатуре дел,
  номер дела, заголовок, крайние даты, число листов, срок хранения, архивный
  шифр (его заполняет архив — в бланке пусто).
* **Внутренняя опись** (Прил. 28): документы дела в хронологии, номера листов
  подряд, итог цифрами и прописью.
* **Лист-заверитель** (Прил. 27): сколько листов подшито, цифрами и прописью.
* **Журнал учёта личных дел** — реестр дел компании (хранится 75 лет,
  п. 485 Перечня № 279-НҚ).

Бланк ведомства не воспроизводится — это таблица с теми же графами, которую
кадровик печатает и подписывает. Чего система не знает (литерные номера
листов, особенности физического состояния, подписи), остаётся пустой графой.
В опись и лист-заверитель идут документы, подшиваемые в дело
(``catalog.Item.in_file``), кроме изъятых перед архивом; их выгружает только
держатель права на паспортные данные — иначе опись вышла бы без справки о
судимости или документов иностранца и разошлась бы с делом (проверяет вьюха).
Текст из полей — через ``htqweb.xlsx_safe.safe_set`` (формулой не станет).
"""

from __future__ import annotations

from django.http import HttpResponse
from django.utils import timezone

from apps.companies import interface as companies
from apps.files import interface as files
from apps.hr.models import Employee, PersonnelFile
from apps.hr.personnel_file import archive, catalog, words
from htqweb.tenancy.context import current_company_or_none
# Помощник листов — общий для печатных выгрузок (``htqweb/xlsx_forms.py``).
from htqweb.xlsx_forms import XLSX, Form as _Form, stamp  # noqa: F401  (XLSX — реэкспорт)

BLANK = "________"
#: «на 1 листе», «на 3 листах», «на 12 листах».
_ON_SHEETS = ("листе", "листах", "листах")


def _d(value) -> str:
    return value.strftime("%d.%m.%Y") if value else ""


def _name(employee: Employee) -> str:
    return " ".join(p for p in (employee.last_name, employee.first_name,
                                employee.middle_name) if p)


def _company_name() -> str:
    slug = current_company_or_none()
    company = companies.get_company(slug) if slug else None
    return company["name"] if company else ""


def _file_and_documents(employee: Employee, *, sensitive_visible: bool):
    pf = PersonnelFile.objects.filter(employee=employee).first()
    versions = files.current_files(catalog.OWNER_TYPE, employee.pk)
    kept = [d for d in archive.file_documents(employee, versions,
                                              sensitive_visible=sensitive_visible)
            if not d["extracted_at"]]
    return pf, kept


def _number(pf: PersonnelFile | None) -> str:
    return pf.number if pf is not None and pf.number else BLANK


# ── обложка ─────────────────────────────────────────────────────────────────

def cover(employee: Employee, *, sensitive_visible: bool) -> HttpResponse:
    """Обложка дела. Число листов — только у видящего все документы дела:
    без права на паспортные данные итог вышел бы меньше настоящего."""
    pf, documents = _file_and_documents(employee, sensitive_visible=sensitive_visible)
    requisites = archive.requisites()
    store = archive.storage(bool(archive.permanent_ids([employee.pk])))
    _ranges, sheets = archive.sheet_ranges(documents)
    opened = (pf.opened_at if pf is not None and pf.opened_at else employee.hire_date)
    closed = pf.closed_at if pf is not None else None

    form = _Form("Обложка", [22, 22, 22, 22])
    form.line(_company_name() or BLANK, bold=True, size=14, align="center")
    form.line(requisites["keeper_unit"], align="center")
    form.line()
    form.line()
    form.line(f"Индекс дела по номенклатуре: {requisites['nomenclature_index'] or BLANK}",
              align="center")
    form.line(f"ДЕЛО № {_number(pf)}", bold=True, size=16, align="center")
    form.line()
    form.line("ЛИЧНОЕ ДЕЛО", bold=True, size=18, align="center")
    form.line(_name(employee), bold=True, size=16, align="center")
    if employee.personnel_number:
        form.line(f"Табельный номер {employee.personnel_number}", align="center")
    form.line()
    form.line()
    form.line(f"Начато: {_d(opened) or BLANK}")
    form.line(f"Окончено: {_d(closed) or BLANK}")
    if sensitive_visible and sheets is not None:
        form.line(f"На {sheets} {words.plural(sheets, _ON_SHEETS)}")
    else:
        form.line(f"На {BLANK} листах")
    form.line(f"Срок хранения: {store['label']}")
    form.line()
    form.line()
    form.line(f"Архивный шифр: фонд № {BLANK}, опись № {BLANK}, дело № {BLANK}", size=11)
    return form.response(f"Обложка дела — {_name(employee)}.xlsx")


# ── внутренняя опись (Прил. 28) ─────────────────────────────────────────────

def inventory(employee: Employee) -> HttpResponse:
    pf, documents = _file_and_documents(employee, sensitive_visible=True)
    ranges, _total = archive.sheet_ranges(documents)

    form = _Form("Внутренняя опись", [7, 17, 13, 50, 13, 16])
    form.line(_company_name(), size=11, align="center")
    form.line()
    form.line("ВНУТРЕННЯЯ ОПИСЬ", bold=True, size=14, align="center")
    form.line(f"документов дела № {_number(pf)}", align="center")
    form.line(f"Личное дело: {_name(employee)}", align="center")
    form.line()
    form.table(["№ п/п", "Регистрационный индекс документа", "Дата документа",
                "Заголовок документа", "Номера листов дела", "Примечание"], header=True)
    aligns = ("center", "left", "center", "left", "center", "left")
    for number, (doc, sheets) in enumerate(zip(documents, ranges), start=1):
        form.table([number, doc["doc_number"], _d(doc["doc_date"]), doc["title"], sheets, ""],
                   aligns=aligns)
    form.line()
    form.line(f"Итого {words.counted(len(documents), words.DOCUMENTS)}.")
    form.line(f"Количество листов внутренней описи {BLANK} ({BLANK}).")
    form.line()
    form.line("Наименование должности лица, составившего внутреннюю опись документов дела")
    form.line(f"{BLANK}{BLANK}   Подпись {BLANK}   Расшифровка подписи {BLANK}{BLANK}")
    form.line(f"Дата {BLANK}")
    return form.response(f"Внутренняя опись — {_name(employee)}.xlsx")


# ── лист-заверитель (Прил. 27) ──────────────────────────────────────────────

def certification(employee: Employee) -> HttpResponse:
    pf, documents = _file_and_documents(employee, sensitive_visible=True)
    _ranges, total = archive.sheet_ranges(documents)
    sheets = (words.counted(total, words.SHEETS) if total is not None
              else f"{BLANK} ({BLANK}) листов")

    form = _Form("Лист-заверитель", [62, 24])
    form.line(_company_name(), size=11, align="center")
    form.line()
    form.line(f"ЛИСТ-ЗАВЕРИТЕЛЬ ДЕЛА № {_number(pf)}", bold=True, size=14, align="center")
    form.line(f"Личное дело: {_name(employee)}", align="center")
    form.line()
    form.line(f"В деле подшито и пронумеровано {sheets}, в том числе:")
    form.line(f"литерные номера листов {BLANK}")
    form.line(f"пропущенные номера листов {BLANK}")
    form.line(f"+ листов внутренней описи {BLANK}")
    form.line()
    form.table(["Особенности физического состояния и формирования дела", "Номера листов"],
               header=True)
    for _ in range(5):
        form.table(["", ""])
    form.line()
    form.line("Наименование должности работника")
    form.line(f"{BLANK}{BLANK}   Подпись {BLANK}   Расшифровка подписи {BLANK}{BLANK}")
    form.line(f"Дата {BLANK}")
    return form.response(f"Лист-заверитель — {_name(employee)}.xlsx")


# ── журнал учёта личных дел ─────────────────────────────────────────────────

def journal(employees) -> HttpResponse:
    """Журнал учёта личных дел по выборке сотрудников (область вызывающего
    режет вьюха): в порядке открытия дел."""
    employees = list(employees.select_related("position", "department"))
    ids = [e.pk for e in employees]
    pfs = {pf.employee_id: pf for pf in PersonnelFile.objects.filter(employee_id__in=ids)}
    permanent = archive.permanent_ids(ids)

    def opened(employee):
        pf = pfs.get(employee.pk)
        return pf.opened_at if pf is not None and pf.opened_at else employee.hire_date

    def order(employee):
        pf = pfs.get(employee.pk)
        day = opened(employee)
        return (day is None, day or timezone.localdate(),
                (pf.number or "") if pf is not None else "", _name(employee))

    form = _Form("Журнал", [6, 12, 32, 11, 34, 12, 12, 13, 12], landscape=True)
    form.line(_company_name(), size=11, align="center")
    form.line("ЖУРНАЛ УЧЁТА ЛИЧНЫХ ДЕЛ", bold=True, size=14, align="center")
    form.line(f"Сформирован {stamp()}", size=10, align="center")
    form.line()
    form.table(["№ п/п", "Номер дела", "Фамилия, имя, отчество", "Табельный номер",
                "Должность, подразделение", "Дата открытия", "Дата закрытия",
                "Передано в архив", "Срок хранения"], header=True)
    aligns = ("center", "center", "left", "center", "left", "center", "center", "center", "center")
    for number, employee in enumerate(sorted(employees, key=order), start=1):
        pf = pfs.get(employee.pk)
        where = ", ".join(p for p in (
            employee.position.title if employee.position_id else "",
            employee.department.name if employee.department_id else "") if p)
        form.table([
            number, (pf.number or "") if pf is not None else "", _name(employee),
            employee.personnel_number or "", where, _d(opened(employee)),
            _d(pf.closed_at) if pf is not None else "",
            _d(pf.handed_to_archive_at) if pf is not None else "",
            archive.storage(employee.pk in permanent)["label"],
        ], aligns=aligns)
    return form.response("Журнал учёта личных дел.xlsx")
