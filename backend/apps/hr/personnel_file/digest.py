"""Разделы ежедневной сводки кадровика по личным делам.

* «Кадры: внести в ЕСУТД» (этап 3) — невнесённые в ЕСУТД заключения,
  допсоглашения и прекращения договоров;
* «Кадры: передать дела в архив» (этап 5) — дела, закрытые больше года назад
  и не переданные в архив организации (п. 200 Правил № 236, см.
  ``archive.py``). Только закрытые: уволенных без закрытого дела сводка не
  перечисляет — после выкатки это были бы все давно уволенные, каждое утро;
  их показывает фильтр «К закрытию» реестра.

Получают те, кто ведёт личные дела (``edit`` на ``hr.personnel_file``), по
сотрудникам своей области (свой отдел или вся компания). Регистрирует
``HrConfig.ready()``, если центр установлен, — как у ``bpp`` и ``signoff``:
граф зависимостей идёт от источника к центру.

Тенантный: данные лежат в схеме компании, сводка зовёт источник в контексте
каждой компании пользователя и сама делает ссылку абсолютной.
"""

from __future__ import annotations

SOURCE_KEY = "hr.esutd"
SECTION = "Кадры: внести в ЕСУТД"
LANDING_URL = "/hr/esutd"
ARCHIVE_SOURCE_KEY = "hr.archive_due"
ARCHIVE_SECTION = "Кадры: передать дела в архив"
ARCHIVE_LANDING_URL = "/hr/personnel-files?filter=archive_due"
NODE = "hr.personnel_file"


def _employees_in_scope(user_id: int):
    """Сотрудники, по которым человек ведёт личные дела; ``None`` — не ведёт."""
    from types import SimpleNamespace

    from apps.hr import rbac
    from apps.hr.models import Employee
    from htqweb.tenancy.context import current_company_or_none

    # Права — те же, что у экрана: держатель правки личных дел в этой компании.
    # Объект с ``user_id`` — всё, что нужно резолверу ролей (как токен запроса).
    who = SimpleNamespace(user_id=user_id, is_superuser=False, email=None)
    access = rbac.NodeAccess(who, current_company_or_none())
    if "edit" not in access.flags_for(NODE):
        return None
    employees = Employee.objects.filter(is_deleted=False)
    if not access.can_read_all:
        if access.department_id is None:
            return None
        employees = employees.filter(department_id=access.department_id)
    return employees


def archive_items(user_id: int) -> list[dict]:
    """``[{title, url, since}]`` — «Сейтов Айдар: дело № 12 закрыто 03.11.2025»."""
    from django.utils import timezone

    from apps.core.services import service_enabled
    from apps.hr.models import PersonnelFile
    from apps.hr.personnel_file import archive

    if not service_enabled("hr"):
        return []
    employees = _employees_in_scope(user_id)
    if employees is None:
        return []
    today = timezone.localdate()
    files = (PersonnelFile.objects
             .filter(employee__in=employees, closed_at__isnull=False,
                     handed_to_archive_at__isnull=True)
             .select_related("employee").order_by("closed_at", "employee_id"))
    items = []
    for pf in files:
        due = archive.due_at(pf)
        if due is None or due > today:
            continue
        employee = pf.employee
        name = " ".join(p for p in (employee.last_name, employee.first_name) if p)
        number = f"дело № {pf.number}" if pf.number else "дело"
        items.append({
            "title": f"{name}: {number} закрыто {pf.closed_at:%d.%m.%Y}",
            "url": f"/hr/employees/{employee.pk}?tab=personnel-file",
            "since": due.isoformat(),
        })
    return items


def esutd_items(user_id: int) -> list[dict]:
    """``[{title, url, since}]`` — «Сейтов Айдар: заключение договора — до 10.11».

    Выключенный ``hr`` или ``refdata`` — не сбой источника, а «нечего
    вносить»: иначе сводка каждое утро писала бы
    ``notifications.digest.source_failed`` на каждого пользователя компании.
    """
    from datetime import date

    from apps.core.services import service_enabled
    from apps.hr.personnel_file import esutd

    if not (service_enabled("hr") and service_enabled("refdata")):
        return []
    employees = _employees_in_scope(user_id)
    if employees is None:
        return []

    items = []
    for row in esutd.pending(employees):
        if row["status"] == esutd.OVERDUE:
            when = f"просрочено на {row['days']} дн."
        else:
            when = f"до {date.fromisoformat(row['deadline']):%d.%m}" if row["deadline"] else ""
        title = f"{row['employee_name']}: {row['label'].lower()} — {when}".rstrip(" —")
        items.append({
            "title": title,
            "url": f"/hr/employees/{row['employee_id']}?tab=personnel-file&section=contract",
            "since": row["event_date"],
        })
    return items


def register() -> None:
    from apps.notifications import interface as notifications

    notifications.register_digest_source(
        SOURCE_KEY, esutd_items, tenant=True, section=SECTION, landing_url=LANDING_URL)
    notifications.register_digest_source(
        ARCHIVE_SOURCE_KEY, archive_items, tenant=True, section=ARCHIVE_SECTION,
        landing_url=ARCHIVE_LANDING_URL)
