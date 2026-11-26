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


# ── Резюме и оффер кандидата — владелец ``hr.application`` (22.11, 26.11) ──
#
# Видят: держатель ``view`` на ``hr.recruitment`` в своей области, автор заявки
# и проводящий собеседование — им резюме нужно для решения. Меняет: держатель
# ``edit``. Удаление физическое — данные кандидата не копим, — пока кандидат
# не связан с карточкой сотрудника: с этого момента его резюме и оффер —
# документы личного дела (``personnel_file/hr_docs_link.py``, 75 лет), и
# удаление только мягкое (``was_sent``).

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
            "Резюме и оффер прикладывает кадровик с правом «Подбор: правка». "
            "Если это ошибка, обратитесь к администратору.")


def _application_in_file(owner_id) -> bool:
    """Кандидат связан с карточкой — его файлы уже в личном деле."""
    from apps.hr.models import Application

    return Application.objects.filter(pk=owner_id, employee__isnull=False).exists()


def _lock_application(owner_id) -> None:
    from apps.hr.models import Application

    Application.objects.select_for_update().filter(pk=owner_id).first()


# ── Кадровые документы — подписанный экземпляр и приложения (24.11) ─────────
#
# У каждого из семи типов («Кадровые документы») свой владелец — ключ его
# предмета согласования (``hr_documents_service.files_owner``). Видит файлы
# тот, кто видит документ: ``view`` на узле типа и область отдела, как реестр;
# меняет — держатель ``edit``. Прикладывать можно и после утверждения и
# регистрации: подписанный экземпляр появляется именно тогда. Удаление у
# черновика — физическое, у отправленного на согласование и дальше — мягкое
# (документ — основание кадровой записи).

def _hr_doc(key: str, owner_id, token):
    from apps.hr.services import hr_documents_service as docs

    spec = docs.SPECS[key]
    if getattr(token, "is_superuser", False):
        return spec.model.objects.filter(pk=owner_id).first()
    access = _access(token)
    if "view" not in access.flags_for(spec.node):
        return None
    try:
        return docs.get(spec, int(owner_id), docs.ctx_for(access))
    except docs.DocError:
        return None


def _hr_doc_callbacks(key: str) -> dict:
    from apps.hr.services import hr_documents_service as docs

    spec = docs.SPECS[key]

    def can_view(owner_id, token) -> bool:
        return _hr_doc(key, owner_id, token) is not None

    def can_modify(owner_id, token) -> None:
        if _hr_doc(key, owner_id, token) is None:
            raise files.FilesForbidden("Документ не найден или вне вашей области.")
        if getattr(token, "is_superuser", False):
            return
        if "edit" not in _access(token).flags_for(spec.node):
            raise files.FilesForbidden(
                f"Файлы документа «{spec.label}» прикладывает кадровик с правом их вести. "
                "Если это ошибка, обратитесь к администратору.")

    def was_sent(owner_id) -> bool:
        obj = spec.model.objects.filter(pk=owner_id).first()
        state = getattr(obj, "approval_state", None) if obj is not None else None
        return state is None or state != "draft"

    def lock(owner_id) -> None:
        spec.model.objects.select_for_update().filter(pk=owner_id).first()

    return {"can_view": can_view, "can_modify": can_modify, "was_sent": was_sent, "lock": lock}


def _register_hr_docs() -> None:
    from apps.hr.services import hr_documents_service as docs

    for key, spec in docs.SPECS.items():
        prefix = docs.FILE_PREFIX[key]
        files.register_owner(
            docs.files_owner(spec), label=spec.label, service="hr", tenant=True,
            folder=f"hr-doc-{key}", model=spec.model,
            file_types=(
                files.FileTypeSpec(f"{prefix}_signed", cardinality=files.SINGLE),
                files.FileTypeSpec(f"{prefix}_file", max_documents=20),
            ),
            **_hr_doc_callbacks(key),
        )


def register() -> None:
    _register_hr_docs()
    from apps.hr.models import Application

    files.register_owner(
        APPLICATION_OWNER, label="Кандидат", service="hr", tenant=True,
        folder="hr-application", model=Application,
        file_types=(files.FileTypeSpec("hr_resume"),
                    files.FileTypeSpec("hr_offer", cardinality=files.SINGLE)),
        can_view=can_view_resume, can_modify=can_modify_resume,
        was_sent=_application_in_file, lock=_lock_application,
    )
    files.register_owner(
        catalog.OWNER_TYPE, label="Личное дело сотрудника", service="hr", tenant=True,
        folder=catalog.OWNER_FOLDER, model=Employee,
        file_types=tuple(files.FileTypeSpec(item.code) for item in catalog.file_items()),
        can_view=can_view, can_modify=can_modify,
        was_sent=lambda owner_id: True, lock=_lock, on_event=_on_event,
        can_view_type=can_view_type,
    )
