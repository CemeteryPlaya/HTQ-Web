"""Перенос старого реестра «Документы» (``hr.Document``) в личные дела.

До личного дела документы сотрудников лежали в общем реестре
``/hr/documents``: карточка ``hr.Document`` и файл в media (scope ``hr_doc``,
id — ``metadata["media_file_id"]``). Перенос кладёт каждый такой файл в папку
сотрудника владельца ``hr.employee`` (``files.adopt_media_file``: байты
копируются, оригинал в media остаётся) версией 1 нового документа:

* тип — по виду старого документа (``TYPE_MAP``): договор → «Трудовой
  договор», допсоглашение → «Дополнительные соглашения», справка или
  сертификат → «Документы об образовании и квалификации», приказ и прочее →
  «Прочие документы дела». Приказы могли быть о приёме, переводе или
  увольнении — по старой карточке этого не понять, поэтому они идут в
  «Прочие»; кадровик перенесёт их в нужный пункт новой загрузкой;
* строка описи получает заголовок старого документа и дату его загрузки —
  ближе к дате документа, чем день переноса;
* старой карточке ставится метка ``metadata["personnel_file"]`` (куда лёг
  документ) — повтор её пропускает, а сам ``adopt_media_file`` не создаёт
  второй документ из того же файла.

Пропускаются документы без файла в media (заведённые JSON-ручкой со своим
``file_path``), удалённых сотрудников и дел, уже переданных в архив.
Ошибка одного файла не останавливает перенос остальных — она в отчёте.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from django.db import transaction
from django.utils import timezone

from apps.files import interface as files
from apps.hr.models import Document, PersonnelFile, PersonnelFileEntry
from apps.hr.personnel_file import catalog
from apps.hr.services.document_service import MOVED_MARK

TYPE_MAP = {
    "contract": "pf_contract",
    "amendment": "pf_amendment",
    "certificate": "pf_education",
    "order": "pf_other",
    "other": "pf_other",
}
FALLBACK_CODE = "pf_other"


@dataclass
class Report:
    moved: list[dict] = field(default_factory=list)
    planned: list[dict] = field(default_factory=list)
    already: int = 0
    skipped: list[dict] = field(default_factory=list)
    failed: list[dict] = field(default_factory=list)


def _row(doc: Document) -> dict:
    employee = doc.employee
    return {"id": doc.pk, "title": doc.title,
            "employee_id": doc.employee_id,
            "employee": " ".join(p for p in (employee.last_name, employee.first_name) if p),
            "item_code": TYPE_MAP.get(doc.doc_type, FALLBACK_CODE)}


def run(*, dry_run: bool) -> Report:
    """Перенос в текущей компании (контекст ставит вызывающий)."""
    report = Report()
    archived = set(PersonnelFile.objects.filter(handed_to_archive_at__isnull=False)
                   .values_list("employee_id", flat=True))
    for doc in Document.objects.select_related("employee").order_by("id"):
        meta = dict(doc.metadata or {})
        if meta.get(MOVED_MARK):
            report.already += 1
            continue
        row = _row(doc)
        media_file_id = meta.get("media_file_id")
        if not media_file_id:
            report.skipped.append({**row, "reason": "файла нет в хранилище: документ заведён "
                                                    "без загрузки (JSON-ручкой)"})
            continue
        if doc.employee.is_deleted:
            report.skipped.append({**row, "reason": "сотрудник удалён"})
            continue
        if doc.employee_id in archived:
            report.skipped.append({**row, "reason": "дело сотрудника передано в архив"})
            continue
        if dry_run:
            report.planned.append(row)
            continue
        try:
            got = files.adopt_media_file(
                catalog.OWNER_TYPE, doc.employee_id, file_type=row["item_code"],
                media_file_id=str(media_file_id),
                uploaded_by_id=meta.get("uploaded_by_user_id"))
        except Exception as exc:  # noqa: BLE001 — один файл не должен ронять перенос остальных
            report.failed.append({**row, "reason": str(exc) or exc.__class__.__name__})
            continue
        with transaction.atomic():
            # Заголовок и дату — только строке, которую кадровик ещё не трогал
            # (повтор после обрыва не затирает его правку).
            (PersonnelFileEntry.objects
             .filter(file_document_id=got["document_id"], title="")
             .update(title=(doc.title or "")[:500],
                     doc_date=timezone.localtime(doc.created_at).date()))
            meta[MOVED_MARK] = {"document_id": got["document_id"], "file_id": got["file_id"],
                                "item_code": row["item_code"],
                                "moved_at": timezone.now().isoformat()}
            Document.objects.filter(pk=doc.pk).update(metadata=meta)
        report.moved.append(row)
    return report
