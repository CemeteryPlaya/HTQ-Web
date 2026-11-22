"""Файлы личного дела — владелец ``hr.employee`` платформенной ``apps.files``.

Зовётся из ``HrConfig.ready()``. Одна файловая подсистема на платформу:
файлы дела лежат в ``apps.files``, видны на её панели
``/api/files/v1/hr.employee/<id>/files/`` и журналируются там же (каждое
скачивание — ``file_downloaded`` с IP и user-agent). Образец —
``apps/tender/file_owners.py``.

Типы файлов — пункты перечня с файлом (``personnel_file.catalog``), справочник
— миграция ``files/0009_hr_personnel_file_types``.

Права — по узлу ``hr.personnel_file`` (``access/0030``) и области кадровых
прав вызывающего: видит дело тот, кто видит сотрудника (свой отдел или вся
компания) и держит ``view`` на узле; меняет — держатель ``edit``.
Чувствительные пункты (справка о судимости, документы иностранца, изменение
ПД) видит только держатель ``view`` на ``hr.employees.passport``.

Дело хранится 75 лет, поэтому ``was_sent`` всегда ``True``: удалённый документ
получает ``deleted_at``, а не стирается. Дело, переданное в архив
(``PersonnelFile.handed_to_archive_at``, этап 5), не меняется никем: загрузка,
новая версия и удаление — 409 ``E-FIL-06`` (``FilesLocked``).

Колбэк ``_on_event`` ведёт строки описи (``PersonnelFileEntry``): документ
загружен — строка заведена с датой загрузки (кадровик поправит на дату
документа), удалён — строка снята.
"""

from __future__ import annotations

from django.utils import timezone

from apps.files import interface as files
from apps.hr import rbac
from apps.hr.models import Employee, PersonnelFileEntry
from apps.hr.personnel_file import archive, catalog
from htqweb.tenancy.context import current_company_or_none

NODE = "hr.personnel_file"
PASSPORT_NODE = "hr.employees.passport"


def _access(token) -> rbac.NodeAccess:
    return rbac.NodeAccess(token, current_company_or_none())


def _employee(owner_id) -> Employee | None:
    return Employee.objects.filter(pk=owner_id, is_deleted=False).first()


def can_view(owner_id, token) -> bool:
    employee = _employee(owner_id)
    if employee is None:
        return False
    if getattr(token, "is_superuser", False):
        return True
    access = _access(token)
    return ("view" in access.flags_for(NODE)
            and access.can_see_department(employee.department_id))


def can_modify(owner_id, token) -> None:
    # Дело в архиве не пополняется и не чистится никем, включая
    # суперпользователя: исправление — через отмену отметки о передаче.
    archived = archive.archived_on(int(owner_id))
    if archived:
        raise files.FilesLocked(archive.locked_detail(archived))
    if getattr(token, "is_superuser", False):
        return
    if "edit" not in _access(token).flags_for(NODE):
        raise files.FilesForbidden(
            "Вести личное дело может кадровик с правом «Личное дело: правка». "
            "Если это ошибка, обратитесь к администратору.")


def can_view_type(owner_id, token, file_type) -> bool:
    if file_type not in catalog.sensitive_codes() or getattr(token, "is_superuser", False):
        return True
    return "view" in _access(token).flags_for(PASSPORT_NODE)


def _lock(owner_id) -> None:
    Employee.objects.select_for_update().filter(pk=owner_id).first()


def _on_event(owner_id, event: str, actor_id: int | None, payload: dict) -> None:
    document_id = payload.get("document_id")
    if not document_id:
        return
    if event == "file_attached":
        PersonnelFileEntry.objects.get_or_create(
            file_document_id=str(document_id),
            defaults={"employee_id": int(owner_id),
                      "item_code": payload.get("file_type") or "",
                      "doc_date": timezone.localdate()})
    elif event == "file_deleted":
        PersonnelFileEntry.objects.filter(file_document_id=str(document_id)).delete()


# ── Резюме кандидата — владелец ``hr.application`` (рекрутинг, 22.11) ──────
#
# Видят: держатель ``view`` на ``hr.recruitment`` в своей области, автор заявки
# и проводящий собеседование — им резюме нужно для решения. Меняет: держатель
# ``edit``. ``was_sent`` всегда ``False`` — удаление физическое: данные
# кандидата не копим.

RECRUITMENT_NODE = "hr.recruitment"
APPLICATION_OWNER = "hr.application"


def _application(owner_id):
    from apps.hr.models import Application

    return (Application.objects.select_related("vacancy")
            .filter(pk=owner_id).first())


def can_view_resume(owner_id, token) -> bool:
    application = _application(owner_id)
    if application is None:
        return False
    if getattr(token, "is_superuser", False):
        return True
    viewer = getattr(token, "user_id", None)
    if viewer is not None and viewer in (application.vacancy.requested_by,
                                         application.interviewer_id):
        return True
    access = _access(token)
    return ("view" in access.flags_for(RECRUITMENT_NODE)
            and access.can_see_department(application.vacancy.department_id))


def can_modify_resume(owner_id, token) -> None:
    if getattr(token, "is_superuser", False):
        return
    access = _access(token)
    application = _application(owner_id)
    if ("edit" not in access.flags_for(RECRUITMENT_NODE) or application is None
            or not access.can_see_department(application.vacancy.department_id)):
        raise files.FilesForbidden(
            "Резюме прикладывает кадровик с правом «Подбор: правка». "
            "Если это ошибка, обратитесь к администратору.")


def _lock_application(owner_id) -> None:
    from apps.hr.models import Application

    Application.objects.select_for_update().filter(pk=owner_id).first()


def register() -> None:
    from apps.hr.models import Application

    files.register_owner(
        APPLICATION_OWNER, label="Кандидат", service="hr", tenant=True,
        folder="hr-application", model=Application,
        file_types=(files.FileTypeSpec("hr_resume"),),
        can_view=can_view_resume, can_modify=can_modify_resume,
        was_sent=lambda owner_id: False, lock=_lock_application,
    )
    files.register_owner(
        catalog.OWNER_TYPE, label="Личное дело сотрудника", service="hr", tenant=True,
        folder=catalog.OWNER_FOLDER, model=Employee,
        file_types=tuple(files.FileTypeSpec(item.code) for item in catalog.file_items()),
        can_view=can_view, can_modify=can_modify,
        was_sent=lambda owner_id: True, lock=_lock, on_event=_on_event,
        can_view_type=can_view_type,
    )
