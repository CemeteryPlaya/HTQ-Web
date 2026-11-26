"""Подписанные экземпляры кадровых документов в личном деле (25.11).

Скан, приложенный к кадровому документу как «Подписанный экземпляр»
(``<префикс>_signed``, ``apps/hr/file_owners.py``), закрывает пункт дела, а не
лежит рядом: раньше тот же скан приходилось загружать в дело второй раз.

    приём → «Выписка из приказа о приёме»          (pf_hire_order)
    перевод → «Заявления и выписки из приказов о переводе» (pf_transfer)
    увольнение → «Выписка из приказа о прекращении» (pf_dismissal_order)
    премия, поощрение → «Поощрения и награды»        (pf_award)
    взыскание → «Дисциплинарные взыскания»          (pf_discipline)

Файл не копируется: он остаётся документом кадрового документа (его права,
версии и журнал скачиваний), дело лишь ссылается на него. Строка описи
(``PersonnelFileEntry``, ключ — ``document_id`` скана) заводится при первом
обращении к делу: у неё правятся листы, номер и дата, по ней же работают опись,
лист-заверитель и изъятие временных документов. Засчитывается только изданный
документ: согласуемый — утверждённый, поощрение — всегда. Отпуска,
командировки и графики в дело не подшиваются (п. 12 Перечня № 279-НҚ: приказы
по ним хранятся отдельно), поэтому не связываются.

Так же (26.11) в дело попадают документы кандидата из «Рекрутинга», когда
его связали с карточкой сотрудника (``Application.employee``): резюме → «Резюме,
рекомендации, характеристики» (``pf_resume``), оффер → «Предложение о работе
(оффер)» (``pf_offer``). Файлы остаются у кандидата (владелец ``hr.application``,
после связи — только мягкое удаление), у документа в деле ``source.doc =
"candidate"`` и ссылка на анкету.
"""
from __future__ import annotations

from datetime import date, datetime

from django.utils import timezone

from apps.files import interface as files
from apps.hr.models import Application, Employee, PersonnelFileEntry, PersonnelOrderKind
from apps.hr.services import hr_doc_print as printing
from apps.hr.services import hr_documents_service as docs
from apps.hr.services import registration_service as reg_svc

APPROVED = "approved"

ORDER_ITEMS = {
    PersonnelOrderKind.HIRE: "pf_hire_order",
    PersonnelOrderKind.TRANSFER: "pf_transfer",
    PersonnelOrderKind.DISMISS: "pf_dismissal_order",
}
DOC_ITEMS = {"bonuses": "pf_award", "awards": "pf_award", "reprimands": "pf_discipline"}
KEYS = ("orders", "bonuses", "awards", "reprimands")
#: Файлы кандидата → пункт дела (26.11).
CANDIDATE_OWNER = "hr.application"
CANDIDATE_ITEMS = {"hr_resume": ("pf_resume", "Резюме"), "hr_offer": ("pf_offer", "Оффер")}
#: Пункты дела, которые закрываются документом из другого раздела.
LINKED_ITEMS = (frozenset(ORDER_ITEMS.values()) | frozenset(DOC_ITEMS.values())
                | frozenset(code for code, _label in CANDIDATE_ITEMS.values()))


def item_code(key: str, kind: str | None) -> str | None:
    if key == "orders":
        return ORDER_ITEMS.get(kind)
    return DOC_ITEMS.get(key)


def _issued(spec: docs.DocSpec, employee_ids):
    qs = spec.model.objects.filter(employee_id__in=list(employee_ids))
    if spec.subject_type is not None:
        qs = qs.filter(approval_state=APPROVED)
    return qs


def _signed_type(key: str) -> str:
    return f"{docs.FILE_PREFIX[key]}_signed"


def presence(employee_ids) -> dict[str, set[int]]:
    """``{код пункта: {id сотрудников}}`` — у кого пункт закрыт подписанным
    кадровым документом. Запрос на тип документа, а не на сотрудника: так
    считает реестр личных дел."""
    found: dict[str, set[int]] = {}
    ids = list(employee_ids)
    if not ids:
        return found
    for key in KEYS:
        spec = docs.SPECS[key]
        fields = ("pk", "employee_id", "kind") if key == "orders" else ("pk", "employee_id")
        rows = list(_issued(spec, ids).values_list(*fields))
        if not rows:
            continue
        signed = files.owners_with_documents(docs.files_owner(spec), [r[0] for r in rows],
                                             _signed_type(key))
        for row in rows:
            code = item_code(key, row[2] if key == "orders" else None)
            if code and row[0] in signed:
                found.setdefault(code, set()).add(row[1])
    applications = list(Application.objects.filter(employee_id__in=ids)
                        .values_list("pk", "employee_id"))
    if applications:
        for file_type, (code, _label) in CANDIDATE_ITEMS.items():
            with_files = files.owners_with_documents(
                CANDIDATE_OWNER, [pk for pk, _ in applications], file_type)
            for pk, employee_id in applications:
                if pk in with_files:
                    found.setdefault(code, set()).add(employee_id)
    return found


def documents_for(employee: Employee) -> list[dict]:
    """Подписанные экземпляры кадровых документов сотрудника — со строкой
    описи (заводится при первом обращении, реквизиты — из регистрации)."""
    out: list[dict] = []
    for key in KEYS:
        spec = docs.SPECS[key]
        objs = list(_issued(spec, [employee.pk]).order_by("pk"))
        if not objs:
            continue
        regs = reg_svc.live_map(key, [o.pk for o in objs])
        for obj in objs:
            code = item_code(key, getattr(obj, "kind", None))
            if code is None:
                continue
            versions = files.current_files(docs.files_owner(spec), obj.pk, _signed_type(key))
            if not versions:
                continue
            version = versions[0]
            registration = regs.get(obj.pk)
            caption = printing.caption(spec, obj, registration=registration)
            entry, _ = PersonnelFileEntry.objects.get_or_create(
                file_document_id=str(version["document_id"]),
                defaults={
                    "employee": employee, "item_code": code,
                    "title": caption[:1].upper() + caption[1:],
                    "doc_number": registration.number if registration else "",
                    "doc_date": registration.reg_date if registration else None,
                },
            )
            out.append({
                "item_code": code,
                "doc": key,
                "doc_id": obj.pk,
                "url": f"{spec.url}/{obj.pk}",
                "caption": caption,
                "version": version,
                "entry": entry,
            })
    out += _candidate_documents(employee)
    return out


def _candidate_documents(employee: Employee) -> list[dict]:
    """Резюме и оффер кандидата, связанного с этой карточкой (26.11)."""
    out: list[dict] = []
    for application in (Application.objects.select_related("vacancy")
                        .filter(employee=employee).order_by("pk")):
        for file_type, (code, label) in CANDIDATE_ITEMS.items():
            for version in files.current_files(CANDIDATE_OWNER, application.pk, file_type):
                caption = f"{label} кандидата — вакансия «{application.vacancy.title}»"
                entry, _ = PersonnelFileEntry.objects.get_or_create(
                    file_document_id=str(version["document_id"]),
                    defaults={
                        "employee": employee, "item_code": code, "title": caption,
                        "doc_date": _local_date(version.get("uploaded_at")),
                    },
                )
                out.append({
                    "item_code": code,
                    "doc": "candidate",
                    "doc_id": application.pk,
                    "url": f"/hr/recruitment?candidate={application.pk}",
                    "caption": caption,
                    "version": version,
                    "entry": entry,
                })
    return out


def _local_date(value) -> date | None:
    """Дата загрузки в поясе платформы — дата документа в описи по умолчанию."""
    if not value:
        return None
    try:
        moment = datetime.fromisoformat(value) if isinstance(value, str) else value
    except ValueError:
        return None
    return timezone.localtime(moment).date() if timezone.is_aware(moment) else moment.date()
