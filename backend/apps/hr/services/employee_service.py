"""Бизнес-логика сотрудников — порт services/hr/app/services/employee_service.py
(+ repositories/employee_repo.py в части, которую он использовал).

Р2: dramatiq-события ``employee_upserted``/``employee_deleted`` НЕ
портируются — реплик-соседей, слушающих их, больше нет (та же логика, что
и в department_service.py).

Формат ответа (EmployeeOut) переиспользует
``department_service.serialize_employee`` — он уже реализует ровно ту же
форму (нужную и для ``GET /departments/{id}/employees``, и здесь), дублировать
второй сериализатор незачем.
"""
from __future__ import annotations

from django.db import transaction
from django.db.models import Count, Q, Value
from django.db.models.functions import Coalesce, Concat

from apps.hr.models import AuditLog, Department, Employee, EmployeeStatus, Position
from apps.hr.services import audit_service
from htqweb.tenancy.context import current_company_or_none


class EmployeeNotFound(Exception):
    """404 {"detail": "Employee not found"} — вьюха решает точный detail."""


class DepartmentNotFound(Exception):
    """422 {"detail": "Department not found"} — department_id не существует."""


class PositionNotFound(Exception):
    """422 {"detail": "Position not found"} — position_id не существует."""


class SiteNotFound(Exception):
    """422 {"detail": "Site not found"} — объекта (``tasks.Site``) нет."""


class SiteClosed(Exception):
    """422 — объект закрыт (26.11): заново на него не ставят; ``detail`` — текст."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


class EmailAlreadyInUse(Exception):
    """409 {"detail": "Email already in use"}."""


class PersonnelNumberTaken(Exception):
    """409: табельный номер уже у другого сотрудника."""

    def __init__(self, number: str) -> None:
        self.detail = f"Табельный номер «{number}» уже занят другим сотрудником"
        super().__init__(self.detail)


class EmployeeHasRecords(Exception):
    """409: у сотрудника есть кадровые записи — карточку не удаляют.

    Удаление — только для карточки, заведённой по ошибке. Ушедшего сотрудника
    оформляют приказом об увольнении: иначе договор, приказы и личное дело
    остались бы привязаны к невидимой карточке, без даты увольнения и без
    отметки о прекращении договора в ЕСУТД.
    """

    def __init__(self, records: list[str]) -> None:
        self.records = records
        self.detail = (
            "Карточку нельзя удалить: у сотрудника есть " + ", ".join(records)
            + ". Удалить можно только карточку, заведённую по ошибке; "
            "ушедшего сотрудника оформите приказом об увольнении."
        )
        super().__init__(self.detail)


# Кадровые записи, при которых карточку не удаляют (обратные связи модели
# Employee). Порядок — порядок слов в ответе. Анкета, воинский учёт, роли в
# PMO и шаблоны графика сюда не входят: это данные самой карточки, а не след
# того, что сотрудник работал.
_DELETION_BLOCKERS: tuple[tuple[str, str], ...] = (
    ("employment_contracts", "трудовой договор"),
    ("personnel_orders", "кадровые приказы"),
    ("personnel_history", "записи кадровой истории"),
    ("bonuses", "премии"),
    ("awards", "поощрения"),
    ("reprimands", "взыскания"),
    ("leave_requests", "заявления на отпуск"),
    ("vacation_schedule_lines", "строки графика отпусков"),
    ("business_trips", "командировки"),
    ("trainings", "обучение"),
    ("time_entries", "учёт рабочего времени"),
    ("documents", "документы"),
    ("personnel_file_entries", "опись личного дела"),
)


def deletion_blockers(employee: Employee) -> list[str]:
    """Что мешает удалить карточку — пусто, если она заведена по ошибке."""
    from apps.files import interface as files
    from apps.hr.personnel_file.catalog import OWNER_TYPE

    found = [label for rel, label in _DELETION_BLOCKERS
             if getattr(employee, rel).exists()]
    if files.owners_with_documents(OWNER_TYPE, [employee.pk]):
        found.append("файлы личного дела")
    return found


def _assert_personnel_number_free(number: str | None, *, exclude_id: int | None = None) -> None:
    if not number:
        return
    qs = Employee.objects.filter(personnel_number=number)
    if exclude_id is not None:
        qs = qs.exclude(pk=exclude_id)
    if qs.exists():
        raise PersonnelNumberTaken(number)


def _assert_site_exists(site_id: int | None) -> None:
    """Объект проверяется в справочнике задач. Выключенный у компании модуль
    задач — ``ServiceDisabled`` (503): назначить объект, которого не
    проверить, нельзя, а пустое значение проверки не требует. Зовётся только
    для НОВОГО объекта (создание, смена), поэтому закрытый — отказ
    ``SiteClosed`` (26.11), а уже стоящий у сотрудника закрытый не мешает."""
    if site_id is None:
        return
    from apps.hr.services import work_sites
    from apps.tasks import interface as tasks

    rows = tasks.list_sites_brief([site_id])
    if not rows:
        raise SiteNotFound
    if rows[0]["status"] == work_sites.CLOSED:
        raise SiteClosed(work_sites.closed_detail(rows[0]))


def _assert_department_exists(department_id: int) -> None:
    if not Department.objects.filter(id=department_id).exists():
        raise DepartmentNotFound


def _assert_position_exists(position_id: int) -> None:
    if not Position.objects.filter(id=position_id).exists():
        raise PositionNotFound


def _email_taken(email: str) -> bool:
    # Порт repo.get_by_email: уникальность проверяется только среди активных
    # (мягко удалённые не блокируют повторное использование email).
    return Employee.objects.filter(email=email, is_deleted=False).exists()


# ── чтение ──────────────────────────────────────────────────────────────────

def get_employee(id: int) -> Employee:
    """Порт EmployeeService.get_employee (via repo.get_with_relations)."""
    employee = (
        Employee.objects.filter(id=id, is_deleted=False)
        .select_related("department", "position")
        .first()
    )
    if employee is None:
        raise EmployeeNotFound
    return employee


def get_my_employee(token) -> Employee | None:
    """Порт резолюции ``GET /me/`` в роутере исходника.

    БЕЗ фильтра ``is_deleted`` — сверено буквально с исходником: router
    строит запрос без ``.where(Employee.is_deleted == False)``, в отличие от
    ``get_employee``/``list_employees``. Мягко удалённый (уволенный) сотрудник
    по-прежнему видит собственную анкету через ``/me/``.
    """
    qs = Employee.objects.select_related("department", "position")
    if token.email:
        qs = qs.filter(Q(user_id=token.user_id) | Q(email=token.email))
    else:
        qs = qs.filter(user_id=token.user_id)
    return qs.first()


def list_employees(
    *,
    department_id: int | None = None,
    status: str | None = None,
    search: str | None = None,
    page: int = 1,
    limit: int = 20,
    placement: str | None = None,
    site_id: int | None = None,
    counts: dict | None = None,
) -> tuple[list[Employee], int]:
    """Страница реестра. ``placement`` (25.11): ``office`` — ЦО (объект не
    указан), ``site`` — на объектах; ``site_id`` — на одном объекте.
    ``counts`` — словарь, который заполняется числом по вкладкам «Все / ЦО /
    Объекты» тем же отбором, кроме самого места работы."""
    qs = Employee.objects.filter(is_deleted=False).select_related("department", "position")
    if department_id is not None:
        qs = qs.filter(department_id=department_id)
    if status is not None:
        qs = qs.filter(status=status)
    pattern = (search or "").strip()
    if pattern:
        # Поиск реестра «Сотрудники» идёт здесь, а не в браузере: тот искал
        # только по загруженной первой странице. Поэтому поля — те же, что
        # искал экран: ФИО в обоих порядках, почта, телефон, должность, отдел.
        qs = qs.annotate(
            _full_name=Concat("first_name", Value(" "), "last_name"),
            _fio=Concat("last_name", Value(" "), "first_name", Value(" "),
                        Coalesce("middle_name", Value(""))),
        ).filter(
            Q(first_name__icontains=pattern)
            | Q(last_name__icontains=pattern)
            | Q(middle_name__icontains=pattern)
            | Q(email__icontains=pattern)
            | Q(phone__icontains=pattern)
            | Q(position__title__icontains=pattern)
            | Q(department__name__icontains=pattern)
            | Q(_full_name__icontains=pattern)
            | Q(_fio__icontains=pattern)
        )

    if counts is not None:
        counts.update(qs.order_by().aggregate(
            all=Count("id"),
            office=Count("id", filter=Q(site_id__isnull=True)),
            site=Count("id", filter=Q(site_id__isnull=False)),
        ))
    if site_id is not None:
        qs = qs.filter(site_id=site_id)
    elif placement == "office":
        qs = qs.filter(site_id__isnull=True)
    elif placement == "site":
        qs = qs.filter(site_id__isnull=False)

    total = qs.count()
    offset = (page - 1) * limit
    # Полный порядок, а не только фамилия: при однофамильцах на границе
    # страниц порядок без «id» отдавал бы человека дважды или ни разу.
    items = list(qs.order_by("last_name", "first_name", "middle_name", "id")[offset:offset + limit])
    return items, total


def get_history(id: int) -> list[dict]:
    """Порт GET /{id}/history — последние 100 записей hr_auditlog, desc."""
    logs = (
        AuditLog.objects.filter(entity_type="employee", entity_id=id)
        .order_by("-created_at")[:100]
    )
    return [
        {
            "id": log.id,
            "action": log.action,
            "old_values": log.old_values,
            "new_values": log.new_values,
            "changed_by": log.changed_by,
            "created_at": log.created_at.isoformat(),
        }
        for log in logs
    ]


# ── запись ──────────────────────────────────────────────────────────────────

def ensure_company_membership(user_id: int | None) -> None:
    """Учётка, привязанная к карточке, — участник компании этой карточки.

    Без членства токен на поддомен компании не выдаётся, и учётка оставалась
    без входа, пока суперпользователь не выдаст членство руками, — хотя форма
    «Создать нового пользователя» затем показывает пароль именно затем, чтобы
    человек вошёл. Членство — только в ТЕКУЩЕЙ компании, с базовой ролью
    ``employee-basic``; уже выданное не трогается (``grant_membership``
    идемпотентна). Увольнение и удаление карточки членство не отзывают: это
    отдельное решение, как и снятие ролей при отзыве членства.

    Членство БЕЗ входа (решение 19.10) — если человек входит в компанию, чьё
    БЗО ведётся здесь: ПМ из Hi-Tech Group LTD «просто есть» в штате головного
    офиса, работает с его данными через свой поддомен, а войти в головной
    офис не может.
    """
    if user_id is None:
        return
    slug = current_company_or_none()
    if slug is None:  # public: компании ещё не заведены (pytest, dev до bootstrap)
        return
    from apps.companies import interface as companies

    login_allowed = not any(companies.user_may_enter_company(user_id, delegator)
                            for delegator in companies.companies_delegating_bpp_to(slug))
    companies.grant_membership(slug, user_id, login_allowed=login_allowed)


@transaction.atomic
def create_employee(data, *, changed_by_id: int) -> Employee:
    _assert_department_exists(data.department_id)
    _assert_position_exists(data.position_id)
    _assert_site_exists(getattr(data, "site_id", None))
    if _email_taken(data.email):
        raise EmailAlreadyInUse
    _assert_personnel_number_free(data.personnel_number)
    if data.user_id is not None:
        # ``user_id`` приходит прямо из тела запроса и до сих пор писался в
        # модель как есть: несуществующая учётка проходила молча, а занятая
        # другим сотрудником всплывала как IntegrityError, то есть 500
        # «что-то пошло не так» вместо внятных 422/409.
        #
        # Импорт ленивый: employee_prefill_service импортирует ЭТОТ модуль
        # (он ниже уровнем), и на верхнем уровне вышел бы цикл.
        from apps.hr.services import employee_prefill_service as link_svc

        link_svc.assert_user_available(data.user_id)

    employee = Employee.objects.create(**data.model_dump())
    ensure_company_membership(employee.user_id)
    audit_service.log(
        entity_type="employee",
        entity_id=employee.id,
        action="create",
        new_values=data.model_dump(mode="json"),
        changed_by=changed_by_id,
    )
    return get_employee(employee.id)


@transaction.atomic
def update_employee(id: int, data, *, changed_by_id: int,
                    force_identity: bool = False) -> tuple[Employee, object | None]:
    employee = get_employee(id)
    patch = data.model_dump(exclude_none=True)

    # Идентичность связанного сотрудника принадлежит его аккаунту (спека
    # 2026-08-25 §3): такие поля не пишутся в строку, а уходят заявкой, и
    # дальше по коду patch содержит только трудовые поля. У «скелета» без
    # user_id владельца нет — capture вернёт патч нетронутым.
    from apps.hr.services import identity_fields, identity_request_service

    if force_identity:
        # Право hr.identity.force: поля идентичности пишутся сразу. Ожидающая
        # заявка по этим же полям снимается — иначе её подтверждение вернуло бы
        # старое значение поверх нового, и выглядело бы это штатно.
        identity_request = None
        identity_request_service.supersede(
            employee, set(patch) & set(identity_fields.SYNCABLE),
            actor_id=changed_by_id,
        )
    else:
        patch, identity_request = identity_request_service.capture(
            employee, patch, actor_id=changed_by_id,
        )

    if "department_id" in patch:
        _assert_department_exists(patch["department_id"])
    if "position_id" in patch:
        _assert_position_exists(patch["position_id"])
    if "site_id" in data.model_fields_set:
        # Не через exclude_none выше: явный null — «снять объект». Неизменный
        # объект не трогается и не проверяется (он мог быть удалён в задачах).
        if data.site_id != employee.site_id:
            _assert_site_exists(data.site_id)
            patch["site_id"] = data.site_id
        else:
            patch.pop("site_id", None)
    if "email" in patch and patch["email"] != employee.email and _email_taken(patch["email"]):
        raise EmailAlreadyInUse
    if "personnel_number" in patch:
        # Пустая строка — «снять номер»: в базе незаданный номер — NULL.
        patch["personnel_number"] = patch["personnel_number"] or None
        _assert_personnel_number_free(patch["personnel_number"], exclude_id=employee.pk)

    old_values = {field: getattr(employee, field) for field in patch}
    for field, value in patch.items():
        setattr(employee, field, value)
    if patch:
        employee.save()

    audit_service.log(
        entity_type="employee",
        entity_id=id,
        action="update",
        old_values={k: str(v) for k, v in old_values.items()},
        new_values={
            **{k: str(v) for k, v in patch.items()},
            # След заявки в кадровом журнале: без него правка идентичности
            # выглядела бы как «ничего не изменилось».
            **({"identity_request_id": str(identity_request.id)}
               if identity_request is not None else {}),
        },
        changed_by=changed_by_id,
    )
    # Заявка возвращается ВМЕСТЕ с сотрудником, а не только пишется в журнал.
    # Правка идентичности не применяется сразу — она уходит на подтверждение
    # владельцу аккаунта, и без этого признака вызывающий не может отличить
    # «сохранено» от «отправлено на подтверждение»: строка сотрудника в обоих
    # случаях возвращается прежней, и для человека правка выглядит пропавшей.
    return get_employee(id), identity_request


@transaction.atomic
def delete_employee(id: int, *, changed_by_id: int) -> None:
    """Мягкое удаление — порт repo.soft_delete: is_deleted=True И
    status='terminated' (обе колонки, не только is_deleted).

    Только для карточки без кадровых записей (``deletion_blockers``), иначе
    ``EmployeeHasRecords`` — сотрудника увольняют приказом."""
    employee = get_employee(id)
    blockers = deletion_blockers(employee)
    if blockers:
        raise EmployeeHasRecords(blockers)
    employee.is_deleted = True
    employee.status = EmployeeStatus.TERMINATED
    employee.save()
    audit_service.log(
        entity_type="employee",
        entity_id=id,
        action="delete",
        changed_by=changed_by_id,
    )


@transaction.atomic
def transfer_employee(id: int, data, *, changed_by_id: int) -> Employee:
    """Порт transfer_employee. ``data.effective_date`` намеренно игнорируется
    (буквальное поведение исходника — EmployeeTransfer его несёт, но
    employee_service его нигде не читает)."""
    employee = get_employee(id)
    _assert_department_exists(data.department_id)
    if data.position_id:
        _assert_position_exists(data.position_id)

    old_department_id = employee.department_id
    employee.department_id = data.department_id
    if data.position_id:
        employee.position_id = data.position_id
    employee.save()

    audit_service.log(
        entity_type="employee",
        entity_id=id,
        action="update",
        old_values={"department_id": str(old_department_id)},
        new_values={"department_id": str(data.department_id)},
        changed_by=changed_by_id,
    )
    return get_employee(id)
