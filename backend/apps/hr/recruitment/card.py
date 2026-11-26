"""Блоки окна карточки задачи — колбэк ``card`` обработчиков типов.

Задачи уже проверили, что человек видит задачу; здесь решается, что из
подбора ему показать:

* заявка — должность, отдел, принято x из N, срок, кандидаты по этапам всем,
  кто видит задачу; ФИО с «Собеседования» и дальше — автору заявки,
  рекрутеру (исполнителю задачи) и держателю узла ``hr.recruitment``;
* собеседование — кандидат, время и место; телефон и резюме — тем, кому
  резюме открывает владелец файлов (``file_owners.can_view_resume``);
* выход сотрудника — кандидат, дата выхода, карточка сотрудника и данные
  для формы «Создать карточку» держателю ``hr.employees: create``.
"""

from __future__ import annotations

from apps.core.services import require_service
from apps.hr.models import Application, ApplicationStatus, Vacancy, VacancyCloseReason, VacancyStatus

from . import access, candidates, tasks_link, vacancies


def _label(choices, value) -> str:
    try:
        return choices(value).label if value else ""
    except ValueError:
        return str(value)


def _iso(value):
    return value.isoformat() if value else None


def _recruiter_role(ctx, department_id) -> bool:
    return bool(ctx and ctx.can("view") and ctx.sees_department(department_id))


def recruitment(task_id: int, token) -> dict | None:
    require_service("hr")
    vacancy = (Vacancy.objects.select_related("position", "department")
               .filter(task_id=task_id).first())
    if vacancy is None:
        return None
    ctx = access.from_token(token)
    stages = vacancies.stage_counts([vacancy.id])[vacancy.id]
    brief = tasks_link.brief(task_id)
    recruiter_id = brief["assignee_id"] if brief else None
    viewer = getattr(token, "user_id", None)
    recruiter_role = _recruiter_role(ctx, vacancy.department_id)
    sees_people = recruiter_role or (viewer is not None
                                     and viewer in (vacancy.requested_by, recruiter_id))
    shortlist = []
    if sees_people:
        rows = (Application.objects.filter(vacancy=vacancy, status__in=candidates.SHORTLIST)
                .order_by("status", "interview_at", "id"))
        shortlist = [{"id": a.id, "name": candidates.full_name(a), "status": a.status,
                      "status_label": _label(ApplicationStatus, a.status),
                      "interview_at": _iso(a.interview_at), "start_date": _iso(a.start_date)}
                     for a in rows]
    people = access.names([vacancy.requested_by, recruiter_id])
    return {
        "vacancy_id": vacancy.id,
        "title": vacancy.title,
        "position_title": vacancy.position.title,
        "department_name": vacancy.department.name,
        "headcount": vacancy.headcount,
        "hired": stages["hired"],
        "stages": stages,
        "desired_start": _iso(vacancy.desired_start),
        "site_name": vacancies.site_names([vacancy.site_id]).get(vacancy.site_id),
        "status": vacancy.status,
        "status_label": _label(VacancyStatus, vacancy.status),
        "close_reason": vacancy.close_reason,
        "close_reason_label": _label(VacancyCloseReason, vacancy.close_reason),
        "requirements": vacancy.requirements,
        "requested_by_name": people.get(vacancy.requested_by),
        "recruiter_name": people.get(recruiter_id),
        "shortlist": shortlist,
        "can_open": recruiter_role,
    }


def interview(task_id: int, token) -> dict | None:
    require_service("hr")
    application = (Application.objects.select_related("vacancy")
                   .filter(interview_task_id=task_id).first())
    if application is None:
        return None
    from apps.hr import file_owners

    ctx = access.from_token(token)
    sees_resume = token is not None and file_owners.can_view_resume(application.id, token)
    people = access.names([application.interviewer_id])
    return {
        "application_id": application.id,
        "candidate": candidates.full_name(application),
        "phone": (application.candidate_phone or "") if sees_resume else "",
        "vacancy_title": application.vacancy.title,
        "interview_at": _iso(application.interview_at),
        "interview_place": application.interview_place,
        "interviewer_name": people.get(application.interviewer_id),
        "status": application.status,
        "status_label": _label(ApplicationStatus, application.status),
        "resume_owner": ({"type": candidates.OWNER_TYPE, "id": application.id}
                         if sees_resume else None),
        "can_open": _recruiter_role(ctx, application.vacancy.department_id),
    }


def onboarding(task_id: int, token) -> dict | None:
    require_service("hr")
    application = (Application.objects
                   .select_related("vacancy__position", "vacancy__department", "employee")
                   .filter(onboarding_task_id=task_id).first())
    if application is None:
        return None
    ctx = access.from_token(token)
    vacancy = application.vacancy
    employee = application.employee
    can_create = bool(ctx and ctx.creates_employees and employee is None
                      and application.status == ApplicationStatus.HIRED)
    return {
        "application_id": application.id,
        "candidate": candidates.full_name(application),
        "start_date": _iso(application.start_date),
        "vacancy_title": vacancy.title,
        "position_title": vacancy.position.title,
        "department_name": vacancy.department.name,
        "employee": ({"id": employee.id,
                      "name": " ".join(p for p in (employee.last_name, employee.first_name,
                                                   employee.middle_name) if p)}
                     if employee is not None else None),
        "can_create_employee": can_create,
        "prefill": ({"last_name": application.last_name, "first_name": application.first_name,
                     "middle_name": application.middle_name,
                     "email": application.candidate_email or "",
                     "phone": application.candidate_phone or "",
                     "department_id": vacancy.department_id, "position_id": vacancy.position_id,
                     # Объект вакансии (26.11) — в карточку принятого.
                     "site_id": vacancy.site_id,
                     "hire_date": _iso(application.start_date),
                     # Вариант А (26.11): форма сразу предлагает завести
                     # учётную запись по анкете — карточка и вход одним окном.
                     "suggest_account": True}
                    if can_create else None),
        # Карточка уже есть, а учётной записи нет — подсказка блока.
        "employee_has_account": (employee.user_id is not None) if employee is not None else None,
        "can_open": _recruiter_role(ctx, vacancy.department_id),
    }
