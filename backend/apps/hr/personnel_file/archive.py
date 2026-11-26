"""Личное дело, этап 5: закрытие дела, изъятие временных документов,
передача в архив организации и срок хранения.

Путь дела после увольнения — ручные действия кадровика (решение D-9: у
кадровых согласований нет автоматических эффектов, увольнение дело само не
закрывает):

1. **Закрыть дело** — дата закрытия, вторая из крайних дат на обложке. Только
   уволенному: пока человек работает, дело пополняется.
2. **Изъять временные документы** — документы временного хранения
   (``catalog.Item.archive_extract``: согласие на обработку ПД — 1 год,
   договор о материальной ответственности — 5 лет после увольнения,
   приказы о поощрениях и взысканиях — 5 лет) не уходят в 75-летний архив.
   Изъятый документ остаётся в папке сотрудника, но выпадает из описи и
   счёта листов.
3. **Передать в архив** — дата передачи. Дальше дело только читается:
   документы не добавляются и не удаляются, реквизиты не правятся
   (``assert_not_archived``, колбэк ``can_modify`` владельца файлов). Ошибку
   исправляют, отменив отметку о передаче.

Срок передачи. По п. 200 Правил документирования № 236 (приказ МКС РК от
25.08.2023 № 236) документы хранятся в подразделении год после завершения
делопроизводством, затем передаются в архив организации — так норму передаёт
разбор dogovor24.kz; дословный текст пункта сверить не удалось, поэтому это
только подсказка («к передаче в архив» через год после закрытия), а не запрет:
передать раньше система не мешает.

Срок хранения — п. 462 Перечня № 279-НҚ (приказ МКИ РК от 17.06.2025): дела
работников, имеющих высшие знаки отличия, почётные государственные и иные
звания, награды, учёные степени, — постоянно; остальных — 75 лет. «Постоянно»
выводится из поощрений сотрудника (``models.PERMANENT_STORAGE_AWARDS``).
Подпункты о политических госслужащих и руководителях организаций столицы и
областей к ТОО не относятся и не подбираются.
"""

from __future__ import annotations

import datetime as dt
from datetime import date

from django.db import transaction
from django.utils import timezone

from apps.hr.models import (
    PERMANENT_STORAGE_AWARDS, Award, Employee, OrgSettings, PersonnelFile, PersonnelFileEntry,
)
from apps.hr.personnel_file import catalog
from apps.hr.personnel_file.base import PersonnelFileError, is_dismissed

# ── состояние дела ──────────────────────────────────────────────────────────
OPEN = "open"            # сотрудник работает, дело ведётся
TO_CLOSE = "to_close"    # уволен, дело не закрыто
CLOSED = "closed"        # закрыто, хранится в отделе кадров
ARCHIVED = "archived"    # передано в архив организации

STORAGE_BASIS = "п. 462 Перечня № 279-НҚ"
ARCHIVE_RULE = "п. 200 Правил документирования № 236"

# ── реквизиты для обложки и описи (``hr.OrgSettings``) ──────────────────────
INDEX_SETTING_KEY = "personnel_file.nomenclature_index"
KEEPER_SETTING_KEY = "personnel_file.keeper_unit"
DEFAULT_KEEPER = "Отдел кадров"


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def add_year(day: date) -> date:
    """Тот же день через год; 29 февраля — 28 февраля."""
    try:
        return day.replace(year=day.year + 1)
    except ValueError:
        return day.replace(year=day.year + 1, day=28)


def state(employee: Employee, pf: PersonnelFile | None) -> str:
    if pf is not None and pf.handed_to_archive_at:
        return ARCHIVED
    if pf is not None and pf.closed_at:
        return CLOSED
    return TO_CLOSE if is_dismissed(employee) else OPEN


def due_at(pf: PersonnelFile | None) -> date | None:
    """С какого дня закрытое дело ждёт передачи в архив; ``None`` — не ждёт."""
    if pf is None or not pf.closed_at or pf.handed_to_archive_at:
        return None
    return add_year(pf.closed_at)


# ── срок хранения ───────────────────────────────────────────────────────────

def permanent_ids(employee_ids) -> set[int]:
    """Сотрудники, чьи дела хранятся постоянно, — одним запросом на пачку."""
    return set(Award.objects.filter(employee_id__in=list(employee_ids),
                                    kind__in=PERMANENT_STORAGE_AWARDS)
               .values_list("employee_id", flat=True))


def storage(permanent: bool) -> dict:
    """Без самих наград: держатель дела может не видеть поощрений."""
    if permanent:
        return {"permanent": True, "label": "Постоянно", "basis": STORAGE_BASIS,
                "reason": "есть государственная награда, почётное звание или учёная степень"}
    return {"permanent": False, "label": "75 лет", "basis": STORAGE_BASIS, "reason": ""}


# ── документы дела глазами описи ────────────────────────────────────────────

def _uploaded_day(value: str) -> date:
    return timezone.localtime(dt.datetime.fromisoformat(value)).date()


def file_documents(employee: Employee, versions: list[dict], *,
                   sensitive_visible: bool, linked_docs: list[dict] | None = None) -> list[dict]:
    """Документы, которые подшиваются в дело (``in_file``), с реквизитами
    строки описи, в хронологии документов (п. 177 Правил № 236): по дате
    документа, без неё — по дню загрузки скана.

    ``versions`` — ``files.current_files`` владельца (их уже прочитал
    вызывающий). Чувствительные документы без права на паспортные данные не
    попадают ни в список, ни в счёт листов — как и в чек-листе.
    """
    entries = {e.file_document_id: e
               for e in PersonnelFileEntry.objects.filter(employee=employee)}
    out = []
    for version in versions:
        item = catalog.get(version["file_type"])
        if item is None or not item.in_file:
            continue
        if item.sensitive and not sensitive_visible:
            continue
        entry = entries.get(version["document_id"])
        uploaded = _uploaded_day(version["uploaded_at"])
        out.append({
            "document_id": version["document_id"],
            "item_code": item.code,
            "title": (entry.title if entry and entry.title else item.title),
            "doc_date": entry.doc_date if entry and entry.doc_date else uploaded,
            "doc_number": entry.doc_number if entry else "",
            "sheets": entry.sheets if entry else None,
            "extracted_at": entry.extracted_at if entry else None,
            "archive_extract": item.archive_extract,
            "uploaded_at": version["uploaded_at"],
        })
    # Подписанные экземпляры кадровых документов (25.11) — тоже документы
    # дела: в описи, счёте листов и изъятии наравне с загруженными в дело.
    if linked_docs is None:
        from apps.hr.personnel_file import hr_docs_link

        linked_docs = hr_docs_link.documents_for(employee)
    for linked in linked_docs:
        item = catalog.get(linked["item_code"])
        if item is None or (item.sensitive and not sensitive_visible):
            continue
        entry = linked["entry"]
        out.append({
            "document_id": str(linked["version"]["document_id"]),
            "item_code": item.code,
            "title": entry.title or item.title,
            "doc_date": entry.doc_date or _uploaded_day(linked["version"]["uploaded_at"]),
            "doc_number": entry.doc_number,
            "sheets": entry.sheets,
            "extracted_at": entry.extracted_at,
            "archive_extract": item.archive_extract,
            "uploaded_at": linked["version"]["uploaded_at"],
        })
    out.sort(key=lambda d: (d["doc_date"], d["uploaded_at"], d["document_id"]))
    return out


def sheet_ranges(documents: list[dict]) -> tuple[list[str], int | None]:
    """Номера листов дела по документам («1–3», «4») и итог листов.

    Листы нумеруются подряд в порядке описи. Где у документа число листов не
    указано, дальше номера неизвестны — у него и у всех следующих пусто, а
    итог ``None``: кадровик проставит номера руками или сначала заполнит
    реквизиты.
    """
    ranges: list[str] = []
    start = 1
    known = True
    for doc in documents:
        sheets = doc["sheets"]
        if not known or not sheets:
            known = False
            ranges.append("")
            continue
        end = start + sheets - 1
        ranges.append(str(start) if end == start else f"{start}–{end}")
        start = end + 1
    return ranges, (start - 1 if known else None)


def summary(employee: Employee, pf: PersonnelFile | None, documents: list[dict], *,
            today: date | None = None) -> dict:
    """Блок ``archive`` ответа дела: состояние, срок передачи, что изъять и
    готовы ли реквизиты для описи и листа-заверителя."""
    today = today or timezone.localdate()
    kept = [d for d in documents if not d["extracted_at"]]
    _ranges, total = sheet_ranges(kept)
    due = due_at(pf)
    return {
        "state": state(employee, pf),
        "due_at": _iso(due),
        "due": bool(due and due <= today),
        "documents": len(kept),
        "sheets_total": total,
        "sheets_missing": sum(1 for d in kept if not d["sheets"]),
        "to_extract": sum(1 for d in kept if d["archive_extract"]),
        "extracted": len(documents) - len(kept),
        "rule": ARCHIVE_RULE,
    }


# ── замок архива ────────────────────────────────────────────────────────────

def archived_on(employee_id: int) -> date | None:
    return (PersonnelFile.objects.filter(employee_id=employee_id)
            .values_list("handed_to_archive_at", flat=True).first())


def locked_detail(on: date) -> str:
    return (f"Дело передано в архив {on:%d.%m.%Y}: документы и реквизиты дела не "
            f"меняются. Чтобы внести исправление, отмените отметку о передаче в архив.")


def assert_not_archived(pf: PersonnelFile | None) -> None:
    if pf is not None and pf.handed_to_archive_at:
        raise PersonnelFileError(locked_detail(pf.handed_to_archive_at), 409)


# ── действия ────────────────────────────────────────────────────────────────

def _locked_file(employee: Employee) -> PersonnelFile:
    pf, _created = PersonnelFile.objects.select_for_update().get_or_create(
        employee=employee, defaults={"opened_at": employee.hire_date})
    return pf


def _not_in_future(on: date, what: str) -> None:
    if on > timezone.localdate():
        raise PersonnelFileError(f"Дата {what} не может быть в будущем")


def close(employee: Employee, on: date | None = None) -> PersonnelFile:
    """Закрыть дело (или поправить дату закрытия, пока оно не в архиве).

    По умолчанию — дата увольнения: последний документ дела — выписка из
    приказа о прекращении договора."""
    today = timezone.localdate()
    if not is_dismissed(employee):
        raise PersonnelFileError(
            "Дело закрывают после увольнения: сначала оформите увольнение сотрудника.", 409)
    if employee.termination_date and employee.termination_date > today:
        raise PersonnelFileError(
            f"Сотрудник работает до {employee.termination_date:%d.%m.%Y}: дело закрывается "
            f"после увольнения.", 409)
    on = on or employee.termination_date or today
    _not_in_future(on, "закрытия дела")
    with transaction.atomic():
        pf = _locked_file(employee)
        assert_not_archived(pf)
        if pf.opened_at and on < pf.opened_at:
            raise PersonnelFileError(
                f"Дата закрытия раньше даты открытия дела ({pf.opened_at:%d.%m.%Y})")
        pf.closed_at = on
        pf.save(update_fields=["closed_at", "updated_at"])
    return pf


def reopen(employee: Employee) -> PersonnelFile:
    with transaction.atomic():
        pf = _locked_file(employee)
        assert_not_archived(pf)
        if not pf.closed_at:
            raise PersonnelFileError("Дело не закрыто", 409)
        pf.closed_at = None
        pf.save(update_fields=["closed_at", "updated_at"])
    return pf


def hand_over(employee: Employee, on: date | None = None) -> PersonnelFile:
    """Отметить передачу закрытого дела в архив организации."""
    on = on or timezone.localdate()
    _not_in_future(on, "передачи в архив")
    with transaction.atomic():
        pf = _locked_file(employee)
        if not pf.closed_at:
            raise PersonnelFileError("В архив передают закрытое дело: сначала закройте его.", 409)
        if on < pf.closed_at:
            raise PersonnelFileError(
                f"Дата передачи в архив раньше даты закрытия дела ({pf.closed_at:%d.%m.%Y})")
        pf.handed_to_archive_at = on
        pf.save(update_fields=["handed_to_archive_at", "updated_at"])
    return pf


def take_back(employee: Employee) -> PersonnelFile:
    """Отменить отметку о передаче в архив (ошибка, исправление в деле)."""
    with transaction.atomic():
        pf = _locked_file(employee)
        if not pf.handed_to_archive_at:
            raise PersonnelFileError("Дело не передано в архив", 409)
        pf.handed_to_archive_at = None
        pf.save(update_fields=["handed_to_archive_at", "updated_at"])
    return pf


def extract(employee: Employee, on: date | None = None) -> int:
    """Изъять из закрытого дела все документы временного хранения; сколько
    изъято сейчас."""
    on = on or timezone.localdate()
    _not_in_future(on, "изъятия")
    codes = [item.code for item in catalog.ITEMS if item.archive_extract]
    # Строки описи подписанных кадровых документов (премии, взыскания —
    # временного хранения) заводятся при обращении к делу: до изъятия — тоже.
    from apps.hr.personnel_file import hr_docs_link

    hr_docs_link.documents_for(employee)
    with transaction.atomic():
        pf = _locked_file(employee)
        assert_not_archived(pf)
        if not pf.closed_at:
            raise PersonnelFileError(
                "Временные документы изымают из закрытого дела перед передачей в архив: "
                "сначала закройте дело.", 409)
        if on < pf.closed_at:
            raise PersonnelFileError(
                f"Дата изъятия раньше даты закрытия дела ({pf.closed_at:%d.%m.%Y})")
        return (PersonnelFileEntry.objects
                .filter(employee=employee, item_code__in=codes, extracted_at__isnull=True)
                .update(extracted_at=on))


# ── реквизиты для обложки и описи ───────────────────────────────────────────

def _setting(key: str) -> str:
    row = OrgSettings.objects.filter(key=key).first()
    return (row.value or "").strip() if row else ""


def requisites() -> dict:
    return {"nomenclature_index": _setting(INDEX_SETTING_KEY),
            "keeper_unit": _setting(KEEPER_SETTING_KEY) or DEFAULT_KEEPER}


def set_requisites(*, nomenclature_index: str | None = None,
                   keeper_unit: str | None = None) -> None:
    """``None`` — не трогать; пустая строка — очистить (у подразделения
    тогда снова «Отдел кадров»)."""
    for key, value, description in (
            (INDEX_SETTING_KEY, nomenclature_index,
             "Личное дело: индекс дел «Личные дела» по номенклатуре дел (обложка, опись)"),
            (KEEPER_SETTING_KEY, keeper_unit,
             "Личное дело: подразделение, которое ведёт личные дела (обложка)")):
        if value is None:
            continue
        value = value.strip()
        if value:
            OrgSettings.objects.update_or_create(
                key=key, defaults={"value": value, "description": description})
        else:
            OrgSettings.objects.filter(key=key).delete()
