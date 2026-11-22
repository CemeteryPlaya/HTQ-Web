"""Настройки рекрутинга компании — строки ``OrgSettings``.

* ``recruitment.department_id`` — отдел подбора: туда уходят задачи
  «Подбор сотрудника». Без него заявку не поставить (409 с подсказкой).
* ``recruitment.onboarding_user_id`` — кто оформляет выход принятого
  (исполнитель подзадачи «Выход сотрудника»). Пусто — рекрутер заявки.
"""

from __future__ import annotations

from apps.hr.models import Department, Employee, OrgSettings

from .access import RecruitmentError, names

DEPARTMENT_KEY = "recruitment.department_id"
ONBOARDING_KEY = "recruitment.onboarding_user_id"

_UNSET = object()


def _read_int(key: str) -> int | None:
    value = OrgSettings.objects.filter(key=key).values_list("value", flat=True).first()
    try:
        return int(value) if value else None
    except ValueError:
        return None


def _write(key: str, value: int | None, description: str) -> None:
    if value is None:
        OrgSettings.objects.filter(key=key).delete()
        return
    OrgSettings.objects.update_or_create(
        key=key, defaults={"value": str(value), "description": description})


def recruiting_department_id() -> int | None:
    """Действующий отдел подбора или ``None``."""
    department_id = _read_int(DEPARTMENT_KEY)
    if department_id is None:
        return None
    return Department.objects.filter(pk=department_id, is_active=True).values_list(
        "id", flat=True).first()


def onboarding_user_id() -> int | None:
    return _read_int(ONBOARDING_KEY)


def out() -> dict:
    department_id = recruiting_department_id()
    department_name = (Department.objects.filter(pk=department_id)
                       .values_list("name", flat=True).first() if department_id else None)
    onboarding = onboarding_user_id()
    return {
        "department_id": department_id,
        "department_name": department_name,
        "onboarding_user_id": onboarding,
        "onboarding_user_name": names([onboarding]).get(onboarding) if onboarding else None,
    }


def update(*, department_id=_UNSET, onboarding_user_id=_UNSET) -> dict:
    if department_id is not _UNSET:
        if department_id is not None and not Department.objects.filter(
                pk=department_id, is_active=True).exists():
            raise RecruitmentError("Отдел не найден или закрыт", status=422)
        _write(DEPARTMENT_KEY, department_id, "Отдел подбора: туда уходят заявки на подбор")
    if onboarding_user_id is not _UNSET:
        if onboarding_user_id is not None and not Employee.objects.filter(
                user_id=onboarding_user_id, is_deleted=False,
                termination_date__isnull=True).exists():
            raise RecruitmentError(
                "Оформлять выход может только работающий сотрудник с учётной записью",
                status=422)
        _write(ONBOARDING_KEY, onboarding_user_id, "Кто оформляет выход принятых кандидатов")
    return out()
