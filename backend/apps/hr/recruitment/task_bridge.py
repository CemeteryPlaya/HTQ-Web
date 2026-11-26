"""Обработчики типов задач рекрутинга — регистрируются из ``HrConfig.ready()``.

* ``recruitment`` («Подбор сотрудника») — ставит руководитель из окна
  «Создать задачу». ``prepare`` проверяет блок заявки (должность из отдела,
  число мест, дата выхода) и отправляет задачу в отдел подбора;
  ``created`` заводит вакансию; ``status_changed``/``deleted`` двигают её
  состояние (``vacancies.apply_task_status``); ``card`` — блок заявки.
* ``interview`` («Собеседование») и ``onboarding`` («Выход сотрудника») —
  ставит только сам рекрутинг (``pipeline``), из окна их не создать.

Контракт колбэков — ``apps/tasks/services/type_handlers.py``. Каждый колбэк
первой строкой зовёт ``require_service("hr")``: выключенные кадры — 503
правки задачи этого типа, как у любого выключенного предмета.
"""

from __future__ import annotations

from datetime import date

from django.utils import timezone
from pydantic import BaseModel, Field, ValidationError

from apps.core.services import require_service
from apps.hr.models import Department, Position
from apps.tasks import interface as tasks
from htqweb.http import validation_detail

from . import card, pipeline, settings, vacancies
from .access import RecruitmentError

FORBIDDEN = ("Заявку на подбор ставит руководитель отдела — "
             "попросите его поставить задачу «Подбор сотрудника»")


class RecruitmentTaskIn(BaseModel):
    """Блок ``extension`` задачи «Подбор сотрудника»."""

    position_id: int
    department_id: int
    headcount: int = Field(1, ge=1, le=100)
    desired_start: date | None = None
    requirements: str = Field("", max_length=5000)
    #: Объект, где будет работать принятый (26.11); пусто — ЦО.
    site_id: int | None = None


def _hint() -> str:
    require_service("hr")
    department_id = settings.recruiting_department_id()
    if department_id is None:
        return ("Отдел подбора ещё не задан: кадровая служба задаёт его "
                "в «Рекрутинг» → «Настройки»")
    name = Department.objects.filter(pk=department_id).values_list("name", flat=True).first()
    return f"Задача уйдёт в отдел «{name}»: там её возьмёт рекрутер, ход подбора — на карточке"


def _prepare(extension, actor_id: int | None) -> dict:
    require_service("hr")
    try:
        data = RecruitmentTaskIn.model_validate(extension)
    except ValidationError as exc:
        raise RecruitmentError(validation_detail(exc), status=422) from exc
    if not Department.objects.filter(pk=data.department_id, is_active=True).exists():
        raise RecruitmentError("Отдел не найден или закрыт", status=422)
    if not Position.objects.filter(pk=data.position_id, department_id=data.department_id,
                                   is_active=True).exists():
        raise RecruitmentError("Должность не из выбранного отдела", status=422)
    if data.desired_start is not None and data.desired_start < timezone.localdate():
        raise RecruitmentError("Дата выхода уже прошла", status=422)
    vacancies.check_site(data.site_id)
    recruiting = settings.recruiting_department_id()
    if recruiting is None:
        raise RecruitmentError(
            "Не задан отдел подбора: кадровая служба задаёт его в «Рекрутинг» → «Настройки»")
    return {"department_id": recruiting, "due_date": data.desired_start,
            "data": data.model_dump()}


def _created(task_id: int, data: dict, actor_id: int | None) -> None:
    require_service("hr")
    vacancies.create_for_task(task_id, data, actor_id)


def _status_changed(task_id: int, old: str, new: str, actor_id: int | None) -> None:
    require_service("hr")
    vacancies.apply_task_status(task_id, new, actor_id)


def _deleted(task_id: int, actor_id: int | None) -> None:
    require_service("hr")
    vacancies.apply_task_status(task_id, "cancelled", actor_id)


def _interview_status(task_id: int, old: str, new: str, actor_id: int | None) -> None:
    require_service("hr")
    pipeline.interview_task_status(task_id, new, actor_id)


def register() -> None:
    tasks.register_type_handler(
        "recruitment", owner="hr", label="Подбор сотрудника", creatable=True,
        hint=_hint, prepare=_prepare, created=_created, status_changed=_status_changed,
        deleted=_deleted, card=card.recruitment, forbidden_message=FORBIDDEN)
    tasks.register_type_handler(
        "interview", owner="hr", label="Собеседование",
        status_changed=_interview_status, card=card.interview)
    tasks.register_type_handler(
        "onboarding", owner="hr", label="Выход сотрудника", card=card.onboarding)
