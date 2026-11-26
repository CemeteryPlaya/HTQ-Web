"""Что передать до увольнения (аудит связей 26.11).

Предупреждения предпросмотра «Применить к карточке» у приказа об увольнении
(``order_apply.preview``), а не запреты: уходит человек — за ним остаётся
работа, которую иначе никто не увидит, пока она не встанет.

* В кадрах: он руководитель отдела (``Department.manager``), временно
  исполняет должность дольше даты увольнения (``ActingAssignment``), оформляет
  выход новых сотрудников (настройка «Рекрутинга»).
* У соседей — по учётной записи: открытые задачи, которые он ведёт
  (``tasks.interface.open_tasks_of``), согласования, ждущие его решения
  (``signoff.interface.count_awaiting``), действующие «Проекты», где он
  руководитель (``project.interface.managed_projects``; у компании, чьё БЗО
  ведётся в другой, — в схеме компании данных, как счёт обучения).

Сосед выключен — его строки просто нет (``fallback(expected=True)``):
предупреждение — подсказка, и без него увольнение оформляется как раньше.
"""
from __future__ import annotations

from datetime import date

from apps.core.services import ServiceDisabled
from apps.hr.models import ActingAssignment, Department, Employee
from htqweb.fallback import fallback
from htqweb.tenancy.context import current_company_or_none


def _ru(value: date) -> str:
    return value.strftime("%d.%m.%Y")


def _quoted(names: list[str]) -> str:
    return ", ".join(f"«{name}»" for name in names)


def _in_hr(employee: Employee, on: date) -> list[str]:
    out: list[str] = []
    departments = list(Department.objects.filter(manager=employee, is_active=True)
                       .order_by("name").values_list("name", flat=True))
    if departments:
        word = "отдела" if len(departments) == 1 else "отделов"
        out.append(f"Руководитель {word} {_quoted(departments)} — назначьте нового "
                   f"руководителя в оргструктуре.")
    for acting in (ActingAssignment.objects.select_related("position")
                   .filter(employee=employee, date_to__gt=on).order_by("date_from")):
        out.append(f"Временно исполняет должность «{acting.position.title}» до "
                   f"{_ru(acting.date_to)} — сократите назначение датой увольнения.")
    if employee.user_id is not None:
        from apps.hr.recruitment import settings as recruitment_settings

        if recruitment_settings.onboarding_user_id() == employee.user_id:
            out.append("Оформляет выход новых сотрудников (настройки «Рекрутинга») — "
                       "назначьте другого.")
    return out


def _skipped(site: str, exc: Exception) -> list[str]:
    return fallback(site, [], reason="соседний модуль выключен — его дела не проверены",
                    expected=True, exc=exc)


def _tasks(user_id: int) -> list[str]:
    from apps.tasks import interface as tasks

    try:
        found = tasks.open_tasks_of(user_id)
    except ServiceDisabled as exc:
        return _skipped("hr.dismissal.tasks_unavailable", exc)
    if not found["count"]:
        return []
    keys = ", ".join(found["keys"]) + (", …" if found["count"] > len(found["keys"]) else "")
    return [f"Открытых задач, которые он ведёт (исполнитель или владелец): {found['count']} "
            f"({keys}) — передайте их до увольнения."]


def _approvals(user_id: int) -> list[str]:
    from apps.signoff import interface as signoff

    try:
        waiting = signoff.count_awaiting(user_id)
    except ServiceDisabled as exc:
        return _skipped("hr.dismissal.signoff_unavailable", exc)
    if not waiting:
        return []
    return [f"Ждут его решения согласований: {waiting}. Уже назначенные задачи согласования "
            f"на другого не переходят — пусть решит их до увольнения, иначе процесс "
            f"придётся отозвать и запустить заново."]


def _projects(user_id: int) -> list[str]:
    from apps.companies import interface as companies
    from apps.project import interface as project
    from htqweb.tenancy.db import use_company

    slug = current_company_or_none()
    data_slug = (companies.bpp_data_company(slug) if slug else None) or slug
    try:
        if data_slug and data_slug != slug:
            with use_company(data_slug):
                rows = project.managed_projects(user_id)
        else:
            rows = project.managed_projects(user_id)
    except ServiceDisabled as exc:
        return _skipped("hr.dismissal.projects_unavailable", exc)
    if not rows:
        return []
    names = [f"{row['code']} {row['name']}" for row in rows]
    word = "«Проекта»" if len(rows) == 1 else "«Проектов»"
    return [f"Руководитель {word}: {', '.join(names)} — назначьте нового руководителя "
            f"в «Проектах»."]


def warnings(employee: Employee, on: date) -> list[str]:
    """Строки «что передать» для предпросмотра увольнения ``employee`` с ``on``."""
    out = _in_hr(employee, on)
    if employee.user_id is not None:
        out += _tasks(employee.user_id)
        out += _approvals(employee.user_id)
        out += _projects(employee.user_id)
    return out
