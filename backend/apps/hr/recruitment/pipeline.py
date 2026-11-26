"""Смена этапа кандидата и её последствия.

Переходы свободные, как и раньше (рекрутер двигает кандидата вперёд и
назад), проверки и действия — только у трёх этапов:

* «Собеседование» — дата и время и кто проводит (по умолчанию автор
  заявки). Подзадача «Собеседование» заявки у проводящего со сроком в день
  собеседования; повторное назначение переносит её срок и исполнителя.
* «Принят» — дата выхода и свободное место (иначе 409). Подзадача «Выход
  сотрудника» с чек-листом — тому, кто оформляет выход (настройка), иначе
  рекрутеру заявки. Принят последний — вакансия укомплектована, заявка в
  «Готово» (``vacancies.after_hire_change``).
* «Отказ» — причина.

У кандидата на досках видна только карточка ТЕКУЩЕГО этапа (решение
пользователя 23.11): уход с этапа — в любую сторону, к «Отказу» тоже —
убирает его подзадачу с досок (мягкое удаление, журнал задачи остаётся в
базе), и открытую, и уже закрытую проводящим; новый этап ставит свою.
Уход из «Принят» ещё и открывает снова вакансию, укомплектованную этим
наймом.
"""

from __future__ import annotations

from zoneinfo import ZoneInfo

from django.conf import settings as django_settings
from django.db import transaction
from django.utils import timezone

from apps.hr.models import (
    Application,
    ApplicationEventKind,
    ApplicationStatus,
    Employee,
    Vacancy,
    VacancyCloseReason,
    VacancyStatus,
)

from . import candidates, settings, tasks_link, vacancies
from .access import Ctx, RecruitmentError

NEW, REVIEWED, INTERVIEW = ApplicationStatus.NEW, ApplicationStatus.REVIEWED, ApplicationStatus.INTERVIEW
HIRED, REJECTED = ApplicationStatus.HIRED, ApplicationStatus.REJECTED

#: Пункты, которые рекрутинг закрывает сам (``candidates.link_employee``):
#: карточка связана с кандидатом — первый, у карточки есть учётная запись —
#: второй. Тексты — ключ поиска пункта: правка текста здесь отвяжет пункты
#: уже поставленных задач (у них останется прежний текст).
ITEM_EMPLOYEE = "Карточка сотрудника в «Кадрах»"
ITEM_ACCOUNT = "Учётная запись в системе"
ONBOARDING_CHECKLIST = (
    "Выход сотрудника",
    [
        ITEM_EMPLOYEE,
        ITEM_ACCOUNT,
        "Трудовой договор и приказ о приёме",
        "Личное дело: документы при приёме",
        "Договор — в ЕСУТД (5 рабочих дней со дня подписания)",
        "Рабочее место",
    ],
)


def _platform_tz() -> ZoneInfo:
    return ZoneInfo(django_settings.PLATFORM_TIME_ZONE)


def _aware(moment):
    """Время собеседования из формы приходит без пояса — это время платформы."""
    if moment is None or timezone.is_aware(moment):
        return moment
    return timezone.make_aware(moment, _platform_tz())


def _local(moment):
    return moment.astimezone(_platform_tz())


def _require_person(user_id: int | None, message: str) -> int:
    if user_id is None or not Employee.objects.filter(
            user_id=user_id, is_deleted=False, termination_date__isnull=True).exists():
        raise RecruitmentError(message, status=422)
    return user_id


def _schedule_interview(application: Application, vacancy: Vacancy, data,
                        actor_id: int | None) -> None:
    moment = _aware(data.interview_at or application.interview_at)
    if moment is None:
        raise RecruitmentError("Укажите дату и время собеседования", status=422)
    interviewer = _require_person(
        data.interviewer_id or application.interviewer_id or vacancy.requested_by,
        "Укажите, кто проводит собеседование: работающего сотрудника с учётной записью")
    place = (data.interview_place or "").strip() or application.interview_place
    application.interview_at = moment
    application.interviewer_id = interviewer
    application.interview_place = place
    local = _local(moment)
    name = candidates.full_name(application)
    summary = f"Собеседование: {name} — {vacancy.title}"
    description = (f"{local:%d.%m.%Y %H:%M}" + (f", {place}" if place else "")
                   + f". Кандидат на вакансию «{vacancy.title}». "
                   "Резюме — в блоке «Кандидат» этой карточки; итог напишите в комментарии.")
    if tasks_link.is_open(application.interview_task_id):
        tasks_link.update(application.interview_task_id, actor_id, summary=summary,
                          description=description, due_date=local.date(),
                          assignee_id=interviewer)
    else:
        # Прошлое собеседование уже закрыто проводящим — новый круг ставит
        # новую карточку, а закрытую убирает: на досках — только текущая.
        tasks_link.remove(application.interview_task_id, actor_id)
        application.interview_task_id = tasks_link.create(
            type_slug="interview", summary=summary, description=description,
            parent_id=vacancy.task_id, assignee_id=interviewer, reporter_id=actor_id,
            due_date=local.date())


def _onboarding_assignee(vacancy: Vacancy, actor_id: int | None) -> int | None:
    configured = settings.onboarding_user_id()
    if configured:
        return configured
    brief = tasks_link.brief(vacancy.task_id)
    return (brief or {}).get("assignee_id") or actor_id


def _hire(application: Application, vacancy: Vacancy, data, old: str,
          actor_id: int | None) -> None:
    start = data.start_date or application.start_date
    if start is None:
        raise RecruitmentError("Укажите дату выхода", status=422)
    if old != HIRED:
        hired = vacancies.hired_count(vacancy)
        if hired >= vacancy.headcount:
            raise RecruitmentError(
                f"Все места заняты: принято {hired} из {vacancy.headcount}. "
                "Чтобы принять ещё, увеличьте число мест в вакансии")
    application.start_date = start
    name = candidates.full_name(application)
    current = tasks_link.brief(application.onboarding_task_id)
    if current is not None and current["status"] != "cancelled":
        # Карточка выхода уже есть — открытая или выполненная кадровиком:
        # новая дата выхода переносит её срок, вторую карточку не ставим.
        tasks_link.update(application.onboarding_task_id, actor_id, due_date=start)
        return
    tasks_link.remove(application.onboarding_task_id, actor_id)     # отменённая — с досок
    site = vacancies.site_names([vacancy.site_id]).get(vacancy.site_id) if vacancy.site_id else None
    application.onboarding_task_id = tasks_link.create(
        type_slug="onboarding", summary=f"Выход сотрудника: {name} — {vacancy.title}",
        description=(f"Дата выхода — {start:%d.%m.%Y}. Отдел — {vacancy.department.name}, "
                     f"должность — {vacancy.position.title}"
                     + (f", объект — {site}" if site else "") + "."),
        parent_id=vacancy.task_id, assignee_id=_onboarding_assignee(vacancy, actor_id),
        reporter_id=actor_id, due_date=start, checklist=ONBOARDING_CHECKLIST)


@transaction.atomic
def change_stage(ctx: Ctx, application_id: int, data, actor_id: int | None) -> Application:
    ctx.require("edit")
    application = candidates.get_visible(ctx, application_id, lock=True)
    vacancy = (Vacancy.objects.select_related("position", "department")
               .select_for_update(of=("self",)).get(pk=application.vacancy_id))
    old, new = application.status, data.status
    if old == new and new not in (INTERVIEW, HIRED):
        raise RecruitmentError("Кандидат уже на этом этапе", status=422)
    if (vacancy.status == VacancyStatus.CLOSED
            and vacancy.close_reason == VacancyCloseReason.CANCELLED and new != REJECTED):
        raise RecruitmentError("Вакансия отменена — кандидата можно только отклонить")

    if new == INTERVIEW:
        _schedule_interview(application, vacancy, data, actor_id)
    elif new == HIRED:
        _hire(application, vacancy, data, old, actor_id)
    elif new == REJECTED:
        reason = (data.rejection_reason or "").strip()
        if len(reason) < 3:
            raise RecruitmentError("Напишите причину отказа", status=422)
        application.rejection_reason = reason

    if new != INTERVIEW and tasks_link.remove(application.interview_task_id, actor_id):
        application.interview_task_id = None
    if new != HIRED and tasks_link.remove(application.onboarding_task_id, actor_id):
        application.onboarding_task_id = None

    if old != new:
        application.status = new
        application.status_changed_at = timezone.now()
    application.save()
    kind = (ApplicationEventKind.INTERVIEW if old == new == INTERVIEW
            else ApplicationEventKind.STAGE)
    candidates.log(application, kind, actor_id, from_status=old, to_status=new,
                   comment=(data.comment or "").strip())
    if HIRED in (old, new):
        vacancies.after_hire_change(vacancy, actor_id)
    return application


def interview_task_status(task_id: int, new_status: str, actor_id: int | None) -> None:
    """Колбэк подзадачи «Собеседование»: проведённое — строка в журнале
    кандидата (итог проводящий пишет комментарием в задаче)."""
    if new_status != "done":
        return
    application = Application.objects.filter(interview_task_id=task_id).first()
    if application is not None:
        candidates.log(application, ApplicationEventKind.INTERVIEW, actor_id,
                       comment="Собеседование проведено")
