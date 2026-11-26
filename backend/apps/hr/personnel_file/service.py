"""Личное дело сотрудника: чек-лист по перечню, реквизиты дела, строки описи.

Чек-лист — пересечение четырёх вещей:

* перечень документов (``catalog.ITEMS``);
* категории сотрудника (МОЛ, совместитель, …) — включают свои пункты блока 2.
  Часть категорий подбирается сама по данным карточки, воинского учёта и
  должности (``profile.py``); ручные отметки (``PersonnelFile.categories``)
  решают там, где данных нет;
* пункты «по решению ТОО», включённые настройкой компании
  (``hr.OrgSettings`` ``personnel_file.optional_items``);
* увольнение — включает пункты блока 4.

Статус пункта:

* ``present`` — есть хотя бы один действующий документ;
* ``missing`` — пункт требуется, документа (или отметки) нет;
* ``none`` — «при наличии», документа нет — это не ошибка;
* ``not_required`` — пункт к сотруднику не относится;
* ``done`` — отметка без файла поставлена (медосмотр проверен);
* ``generated`` — документ собирает система (опись, лист-заверитель);
* ``restricted`` — чувствительный пункт, а у вызывающего нет права видеть
  паспортные данные (``hr.employees.passport``): ни документы, ни их наличие
  не раскрываются.

Права здесь не проверяются — их проверяет вьюха (узел ``hr.personnel_file``
и область сотрудника); сервис получает готовый признак «видит
чувствительное».
"""

from __future__ import annotations

from datetime import date

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.companies import interface as companies
from apps.files import interface as files
from htqweb.tenancy.context import current_company_or_none
from apps.hr.models import (
    Employee, OrgSettings, PersonnelFile, PersonnelFileEntry,
)
from apps.hr.personnel_file import archive, catalog, hr_docs_link
from apps.hr.personnel_file import profile as profile_mod
# Реэкспорт: вьюхи, ``contracts.py``, ``esutd.py`` и тесты берут оба имени
# отсюда (``pf_svc.PersonnelFileError``).
from apps.hr.personnel_file.base import PersonnelFileError, is_dismissed  # noqa: F401
from apps.hr.services import personnel_history_service as ph_svc

PRESENT = "present"
MISSING = "missing"
NONE = "none"
NOT_REQUIRED = "not_required"
DONE = "done"
GENERATED = "generated"
RESTRICTED = "restricted"


# ── состав дела по решению ТОО ──────────────────────────────────────────────

def optional_enabled() -> frozenset[str]:
    row = OrgSettings.objects.filter(key=catalog.OPTIONAL_SETTING_KEY).first()
    if row is None or not row.value:
        return frozenset()
    known = catalog.optional_codes()
    return frozenset(code for code in (part.strip() for part in row.value.split(","))
                     if code in known)


def settings_out() -> dict:
    enabled = optional_enabled()
    return {
        "optional_items": [
            {"code": item.code, "title": item.title, "basis": item.basis,
             "hint": item.hint, "enabled": item.code in enabled}
            for item in catalog.ITEMS if item.rule == catalog.OPTIONAL
        ],
        # Реквизиты обложки и описи: индекс по номенклатуре дел и
        # подразделение, которое ведёт личные дела (этап 5).
        **archive.requisites(),
    }


def update_settings(data: dict) -> dict:
    """``PUT personnel-file/settings``: ``None`` у поля — не трогать его."""
    if data.get("optional_items") is not None:
        set_optional_enabled(data["optional_items"])
    archive.set_requisites(nomenclature_index=data.get("nomenclature_index"),
                           keeper_unit=data.get("keeper_unit"))
    return settings_out()


def set_optional_enabled(codes: list[str]) -> dict:
    known = catalog.optional_codes()
    unknown = sorted(set(codes) - known)
    if unknown:
        raise PersonnelFileError(
            "Эти пункты не настраиваются составом дела: " + ", ".join(unknown))
    ordered = [item.code for item in catalog.ITEMS if item.code in set(codes)]
    OrgSettings.objects.update_or_create(
        key=catalog.OPTIONAL_SETTING_KEY,
        defaults={"value": ",".join(ordered),
                  "description": "Личное дело: пункты, включённые в состав дела "
                                 "по решению ТОО (коды через запятую)"})
    return settings_out()


# ── чтение дела ─────────────────────────────────────────────────────────────

def _iso(value) -> str | None:
    return value.isoformat() if value else None


def file_out(pf: PersonnelFile | None) -> dict:
    if pf is None:
        return {"exists": False, "number": None, "opened_at": None, "closed_at": None,
                "handed_to_archive_at": None, "categories": [], "marks": {}, "note": ""}
    return {
        "exists": True,
        "number": pf.number,
        "opened_at": _iso(pf.opened_at),
        "closed_at": _iso(pf.closed_at),
        "handed_to_archive_at": _iso(pf.handed_to_archive_at),
        "categories": [c for c in (pf.categories or []) if c in catalog.CATEGORY_CODES],
        "marks": {k: v for k, v in (pf.marks or {}).items() if k in catalog.mark_codes()},
        "note": pf.note or "",
    }


def entry_out(entry: PersonnelFileEntry | None) -> dict | None:
    if entry is None:
        return None
    return {"id": entry.id, "title": entry.title or "", "doc_date": _iso(entry.doc_date),
            "doc_number": entry.doc_number or "", "sheets": entry.sheets,
            "extracted_at": _iso(entry.extracted_at)}


def _required(item: catalog.Item, *, categories: set[str], enabled: frozenset[str],
              dismissed: bool, profile: profile_mod.Profile) -> bool:
    if item.rule == catalog.ALWAYS:
        return True
    if item.rule == catalog.OPTIONAL:
        return item.code in enabled
    if item.rule == catalog.CATEGORY:
        if item.category not in categories:
            return False
        # Особое условие сверх категории (согласие родителя — только если
        # принят до 16); данных для проверки нет — решает категория.
        met = profile_mod.condition_met(item, profile)
        return True if met is None else met
    if item.rule == catalog.ON_DISMISSAL:
        return dismissed
    return False  # IF_ANY


def _status(item: catalog.Item, *, required: bool, documents: list, marks: dict,
            sensitive_visible: bool, profile: profile_mod.Profile) -> str:
    if item.generated:
        return GENERATED if required else NOT_REQUIRED
    if not item.has_file:
        if not required:
            return NOT_REQUIRED
        if item.auto:
            return DONE if profile_mod.auto_done(item, profile) else MISSING
        return DONE if marks.get(item.code) else MISSING
    if item.sensitive and not sensitive_visible:
        return RESTRICTED if (required or documents) else NOT_REQUIRED
    if documents:
        return PRESENT
    if required:
        return MISSING
    return NONE if item.rule == catalog.IF_ANY else NOT_REQUIRED


def build(employee: Employee, *, can_edit: bool, sensitive_visible: bool) -> dict:
    """Всё дело одним ответом: реквизиты, чек-лист по блокам, отдельно
    хранимое, кадровая история сотрудника."""
    pf = PersonnelFile.objects.filter(employee=employee).first()
    head = file_out(pf)
    marks = head["marks"]
    enabled = optional_enabled()
    dismissed = is_dismissed(employee)
    profile = profile_mod.profile_for(employee)
    resolved = {r.code: r for r in profile_mod.resolve_categories(profile, set(head["categories"]))}
    categories = {code for code, r in resolved.items() if r.selected}
    titles = {c.code: c.title for c in catalog.CATEGORIES}

    entries = {e.file_document_id: e
               for e in PersonnelFileEntry.objects.filter(employee=employee)}
    versions = files.current_files(catalog.OWNER_TYPE, employee.pk)
    by_type: dict[str, list[dict]] = {}
    for version in versions:
        by_type.setdefault(version["file_type"], []).append({
            "document_id": version["document_id"],
            "file_id": version["id"],
            "name": version["name"],
            "version_no": version["version_no"],
            "uploaded_at": version["uploaded_at"],
            "uploaded_by_name": version.get("uploaded_by_name"),
            "entry": entry_out(entries.get(version["document_id"])),
        })

    # Подписанные экземпляры кадровых документов (25.11) закрывают свои пункты:
    # в списке пункта они идут ссылкой на документ (``source``), а не файлом дела.
    linked = hr_docs_link.documents_for(employee)
    for doc in linked:
        version = doc["version"]
        by_type.setdefault(doc["item_code"], []).append({
            "document_id": str(version["document_id"]),
            "file_id": version["id"],
            "name": version["name"],
            "version_no": version["version_no"],
            "uploaded_at": version["uploaded_at"],
            "uploaded_by_name": version.get("uploaded_by_name"),
            "entry": entry_out(doc["entry"]),
            "source": {"doc": doc["doc"], "id": doc["doc_id"], "url": doc["url"],
                       "caption": doc["caption"]},
        })

    counts = {MISSING: 0, PRESENT: 0, DONE: 0}
    blocks = []
    for number, title in catalog.BLOCKS.items():
        items = []
        for item in catalog.ITEMS:
            if item.block != number:
                continue
            required = _required(item, categories=categories, enabled=enabled,
                                 dismissed=dismissed, profile=profile)
            documents = by_type.get(item.code, [])
            status = _status(item, required=required, documents=documents, marks=marks,
                             sensitive_visible=sensitive_visible, profile=profile)
            if status in counts:
                counts[status] += 1
            # Почему пункт нужен: «Работник младше 18 лет — по дате рождения».
            reason = None
            if required and item.category:
                why = resolved[item.category].reason
                reason = f"{titles[item.category]} — {why}" if why else titles[item.category]
            items.append({
                "code": item.code, "title": item.title, "basis": item.basis,
                "hint": item.hint, "rule": item.rule, "category": item.category,
                "storage": item.storage, "archive_extract": item.archive_extract,
                "generated": item.generated, "has_file": item.has_file,
                "in_file": item.in_file, "auto": item.auto, "reason": reason,
                "sensitive": item.sensitive, "required": required, "status": status,
                "mark": marks.get(item.code),
                "documents": [] if status == RESTRICTED else documents,
            })
        blocks.append({"block": number, "title": title, "items": items})

    slug = current_company_or_none()
    company = companies.get_company(slug) if slug else None
    documents_in_file = archive.file_documents(employee, versions,
                                               sensitive_visible=sensitive_visible,
                                               linked_docs=linked)
    return {
        "employee_id": employee.pk,
        "employee_name": " ".join(p for p in (employee.last_name, employee.first_name,
                                              employee.middle_name) if p),
        # Для «обложки дела» на экране (п. 186–187 Правил № 236: наименование
        # организации — первый реквизит обложки).
        "company_name": company["name"] if company else None,
        # Индекс по номенклатуре и подразделение-хранитель — настройка компании.
        "requisites": archive.requisites(),
        # Срок хранения дела: 75 лет или «постоянно» (п. 462 Перечня № 279-НҚ).
        "storage": archive.storage(bool(archive.permanent_ids([employee.pk]))),
        # Закрытие и архив (этап 5): состояние, срок передачи, что изъять и
        # заполнены ли листы для описи и листа-заверителя.
        "archive": archive.summary(employee, pf, documents_in_file),
        "personnel_number": employee.personnel_number,
        "position_title": employee.position.title if employee.position_id else None,
        "department_name": employee.department.name if employee.department_id else None,
        "hire_date": _iso(employee.hire_date),
        "termination_date": _iso(employee.termination_date),
        "employee_status": employee.status,
        "dismissed": dismissed,
        "file": head,
        # Итог подбора по каждой категории: ``selected`` — действует ли она,
        # ``locked`` — выведена из данных (ручная отметка не влияет),
        # ``file.categories`` — по-прежнему только ручные отметки.
        "categories": [{
            "code": c.code, "title": c.title, "hint": c.hint,
            "selected": resolved[c.code].selected,
            "source": resolved[c.code].source,
            "reason": resolved[c.code].reason,
            "locked": resolved[c.code].locked,
            "personal": c.code in catalog.PERSONAL_CATEGORIES,
            "position_allowed": c.code in catalog.POSITION_CATEGORIES,
        } for c in catalog.CATEGORIES],
        "profile": profile_mod.profile_out(profile, visible=sensitive_visible),
        "blocks": blocks,
        "separate": [{"title": title, "note": note} for title, note in catalog.SEPARATE],
        "summary": {"missing": counts[MISSING], "present": counts[PRESENT],
                    "done": counts[DONE]},
        "history": [ph_svc.serialize(ph) for ph in ph_svc.list_for_employee(employee.pk)],
        "owner_type": catalog.OWNER_TYPE,
        "can_edit": can_edit,
        "sensitive_visible": sensitive_visible,
    }


# ── реестр дел (пункт «Личные дела» меню кадров) ────────────────────────────

def registry_queryset(employees):
    """Выборка для ``registry``: подбор категорий (``profile.py``) читает
    карточку, воинский учёт, должность и договоры — без этого реестр стоил бы
    по три запроса на человека."""
    return (employees.select_related("position", "department", "card", "military_record")
            .prefetch_related("employment_contracts"))


def registry(employees, *, sensitive_visible: bool) -> list[dict]:
    """Строка на сотрудника: реквизиты дела и сколько документов есть и не
    хватает — по тем же правилам, что чек-лист дела (``build``).

    Наличие файлов считается ПАЧКОЙ: по запросу на тип файла для всех
    сотрудников сразу (``files.owners_with_documents``), а не по запросу на
    сотрудника — реестр компании не должен стоить сотен запросов. По той же
    причине вызывающий передаёт выборку через ``registry_queryset``.
    Чувствительные пункты без права на паспортные данные в счёт не идут: иначе
    счётчик выдал бы, есть ли у человека справка о судимости.
    """
    employees = list(employees)
    ids = [e.pk for e in employees]
    if not ids:
        return []
    files_by_type = {item.code: files.owners_with_documents(catalog.OWNER_TYPE, ids, item.code)
                     for item in catalog.file_items()}
    # Пункты, закрытые подписанными кадровыми документами (25.11).
    for code, owners in hr_docs_link.presence(ids).items():
        files_by_type[code] = set(files_by_type.get(code, set())) | owners
    # Объект (25.11): реестр делится на «ЦО / Объекты» — названия одним
    # запросом к справочнику, а не по строке.
    from apps.hr.services import work_sites

    site_names = {site["id"]: site["name"] for site in work_sites.catalog()["items"]}
    pfs = {pf.employee_id: pf for pf in PersonnelFile.objects.filter(employee_id__in=ids)}
    enabled = optional_enabled()
    permanent = archive.permanent_ids(ids)
    today = timezone.localdate()

    rows = []
    for employee in employees:
        pf = pfs.get(employee.pk)
        head = file_out(pf)
        due = archive.due_at(pf)
        marks = head["marks"]
        profile = profile_mod.profile_for(employee)
        categories = {r.code for r in profile_mod.resolve_categories(
            profile, set(head["categories"])) if r.selected}
        dismissed = is_dismissed(employee)
        missing = present = 0
        for item in catalog.ITEMS:
            if item.generated or (item.sensitive and not sensitive_visible):
                continue
            if item.has_file:
                has = employee.pk in files_by_type.get(item.code, set())
            elif item.auto:
                has = profile_mod.auto_done(item, profile)
            else:
                has = bool(marks.get(item.code))
            required = _required(item, categories=categories, enabled=enabled,
                                 dismissed=dismissed, profile=profile)
            present += has
            missing += required and not has
        rows.append({
            "employee_id": employee.pk,
            "full_name": " ".join(p for p in (employee.last_name, employee.first_name,
                                              employee.middle_name) if p),
            "personnel_number": employee.personnel_number,
            "position_title": employee.position.title if employee.position_id else None,
            "department_name": employee.department.name if employee.department_id else None,
            # Где работает: пусто — ЦО, иначе объект (модуль «Объекты»).
            "site_id": employee.site_id,
            "site_name": site_names.get(employee.site_id) if employee.site_id else None,
            "status": employee.status,
            "dismissed": dismissed,
            "termination_date": _iso(employee.termination_date),
            "number": head["number"],
            "opened_at": head["opened_at"] or _iso(employee.hire_date),
            "closed_at": head["closed_at"],
            # Этап 5: где дело сейчас и пора ли передавать его в архив.
            "handed_to_archive_at": head["handed_to_archive_at"],
            "archive_state": archive.state(employee, pf),
            "archive_due_at": _iso(due),
            "archive_due": bool(due and due <= today),
            "storage_permanent": employee.pk in permanent,
            "categories": [c.code for c in catalog.CATEGORIES if c.code in categories],
            "missing": missing,
            "present": present,
        })
    return rows


# ── правка ──────────────────────────────────────────────────────────────────

def update(employee: Employee, data: dict) -> PersonnelFile:
    """Частичная правка реквизитов дела; строку дела заводит при первой
    правке (дата открытия по умолчанию — дата приёма)."""
    if "categories" in data and data["categories"] is not None:
        unknown = sorted(set(data["categories"]) - catalog.CATEGORY_CODES)
        if unknown:
            raise PersonnelFileError("Неизвестные категории сотрудника: " + ", ".join(unknown))
    if "marks" in data and data["marks"] is not None:
        unknown = sorted(set(data["marks"]) - catalog.mark_codes())
        if unknown:
            raise PersonnelFileError("Эти пункты не отмечаются без файла: " + ", ".join(unknown))

    try:
        with transaction.atomic():
            pf, _created = PersonnelFile.objects.select_for_update().get_or_create(
                employee=employee, defaults={"opened_at": employee.hire_date})
            # Дело в архиве не правится — сначала отменить отметку о передаче.
            archive.assert_not_archived(pf)
            if "number" in data:
                number = (data["number"] or "").strip()
                pf.number = number or None
            if "opened_at" in data:
                pf.opened_at = data["opened_at"]
            if data.get("categories") is not None:
                wanted = set(data["categories"])
                pf.categories = [c.code for c in catalog.CATEGORIES if c.code in wanted]
            if data.get("marks") is not None:
                marks = dict(pf.marks or {})
                for code, value in data["marks"].items():
                    if value is None:
                        marks.pop(code, None)
                    else:
                        marks[code] = value.isoformat() if isinstance(value, date) else str(value)
                pf.marks = marks
            if "note" in data:
                pf.note = data["note"] or ""
            if pf.closed_at and pf.opened_at and pf.opened_at > pf.closed_at:
                raise PersonnelFileError("Дата открытия дела позже даты его закрытия")
            pf.save()
    except IntegrityError:
        raise PersonnelFileError(
            f"Номер дела «{data.get('number')}» уже занят другим личным делом.", 409) from None
    return pf


def update_entry(employee: Employee, entry_id: int, data: dict, *,
                 sensitive_visible: bool) -> PersonnelFileEntry:
    entry = PersonnelFileEntry.objects.filter(pk=entry_id, employee=employee).first()
    item = catalog.get(entry.item_code) if entry else None
    if entry is None or (item is not None and item.sensitive and not sensitive_visible):
        raise PersonnelFileError("Документ личного дела не найден", 404)
    pf = PersonnelFile.objects.filter(employee=employee).first()
    archive.assert_not_archived(pf)
    if "title" in data:
        entry.title = (data["title"] or "").strip()
    if "doc_date" in data:
        entry.doc_date = data["doc_date"]
    if "doc_number" in data:
        entry.doc_number = (data["doc_number"] or "").strip()
    if "sheets" in data:
        entry.sheets = data["sheets"]
    if "extracted_at" in data:
        _set_extracted(entry, item, pf, data["extracted_at"])
    entry.save()
    return entry


def _set_extracted(entry: PersonnelFileEntry, item: catalog.Item | None,
                   pf: PersonnelFile | None, on: date | None) -> None:
    """Изъять один документ временного хранения или вернуть его в дело.
    Изымают из закрытого дела (как и всё разом — ``archive.extract``)."""
    if on is None:
        entry.extracted_at = None
        return
    if item is None or not item.archive_extract:
        raise PersonnelFileError(
            "Изымаются только документы временного хранения: этот документ хранится "
            "в деле весь срок.")
    if pf is None or not pf.closed_at:
        raise PersonnelFileError(
            "Временные документы изымают из закрытого дела перед передачей в архив: "
            "сначала закройте дело.", 409)
    if on > timezone.localdate():
        raise PersonnelFileError("Дата изъятия не может быть в будущем")
    if on < pf.closed_at:
        raise PersonnelFileError(
            f"Дата изъятия раньше даты закрытия дела ({pf.closed_at:%d.%m.%Y})")
    entry.extracted_at = on
