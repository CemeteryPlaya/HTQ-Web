"""Кандидаты: анкета, реестр, удаление, архив, карточка сотрудника.

Анкету заводит рекрутер вручную (решение 22.11): ФИО раздельно — из них
потом собирается карточка сотрудника, — телефон или почта, источник,
отметка о согласии кандидата на обработку персональных данных (без неё
анкета не сохраняется), резюме — файлом в ``apps.files`` (владелец
``hr.application``, ``apps/hr/file_owners.py``).

Удаление — физическое и вместе с файлами и журналом: данные кандидата не
копим. Принятого не удаляют — сначала его возвращают из «Принят».
"""

from __future__ import annotations

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.files import interface as files
from apps.hr.models import (
    Application,
    ApplicationEvent,
    ApplicationEventKind,
    ApplicationSource,
    ApplicationStatus,
    Document,
    Employee,
    VacancyStatus,
)

from . import vacancies
from .access import Ctx, RecruitmentError, names

OWNER_TYPE = "hr.application"
PAGE_LIMIT = 500
#: Этапы, с которых ФИО видит автор заявки на карточке задачи.
SHORTLIST = (ApplicationStatus.INTERVIEW, ApplicationStatus.OFFER, ApplicationStatus.HIRED)
_ARCHIVE = (ApplicationStatus.REJECTED, ApplicationStatus.HIRED)


def full_name(application: Application) -> str:
    parts = (application.last_name, application.first_name, application.middle_name)
    return " ".join(p for p in parts if p) or application.candidate_name


def _label(choices, value) -> str:
    try:
        return choices(value).label if value else ""
    except ValueError:
        return str(value)


def _iso(value):
    return value.isoformat() if value else None


def log(application: Application, kind: str, actor_id: int | None, *, from_status: str = "",
        to_status: str = "", comment: str = "") -> None:
    ApplicationEvent.objects.create(
        application=application, kind=kind, actor_id=actor_id, from_status=from_status,
        to_status=to_status, comment=comment)


def serialize(application: Application, *, people: dict) -> dict:
    employee = application.employee
    return {
        "id": application.id,
        "vacancy_id": application.vacancy_id,
        "vacancy_title": application.vacancy.title,
        "last_name": application.last_name,
        "first_name": application.first_name,
        "middle_name": application.middle_name,
        "full_name": full_name(application),
        "phone": application.candidate_phone or "",
        "email": application.candidate_email or "",
        "source": application.source,
        "source_label": _label(ApplicationSource, application.source),
        "status": application.status,
        "status_label": _label(ApplicationStatus, application.status),
        "notes": application.notes or "",
        "cover_letter": application.cover_letter or "",
        "pd_consent_at": _iso(application.pd_consent_at),
        "interview_at": _iso(application.interview_at),
        "interview_place": application.interview_place,
        "interviewer_id": application.interviewer_id,
        "interviewer_name": people.get(application.interviewer_id),
        "interview_task_id": application.interview_task_id,
        "start_date": _iso(application.start_date),
        "onboarding_task_id": application.onboarding_task_id,
        "employee_id": application.employee_id,
        "employee_name": (" ".join(p for p in (employee.last_name, employee.first_name,
                                               employee.middle_name) if p)
                          if employee is not None else None),
        "rejection_reason": application.rejection_reason,
        "applied_at": _iso(application.applied_at),
        "status_changed_at": _iso(application.status_changed_at),
    }


def _out_many(rows: list[Application]) -> list[dict]:
    people = names({a.interviewer_id for a in rows})
    return [serialize(a, people=people) for a in rows]


def _scoped(ctx: Ctx):
    qs = Application.objects.select_related("vacancy", "employee")
    if ctx.department_id is not None:
        qs = qs.filter(vacancy__department_id=ctx.department_id)
    return qs


def for_vacancy(ctx: Ctx, vacancy) -> list[dict]:
    rows = list(_scoped(ctx).filter(vacancy=vacancy).order_by("-applied_at", "-id"))
    return _out_many(rows)


def list_out(ctx: Ctx, *, vacancy_id: int | None = None, status: str | None = None,
             q: str | None = None) -> dict:
    ctx.require("view")
    qs = _scoped(ctx)
    if vacancy_id:
        qs = qs.filter(vacancy_id=vacancy_id)
    if status == "active":
        qs = qs.exclude(status__in=_ARCHIVE)
    elif status:
        qs = qs.filter(status=status)
    if q:
        qs = qs.filter(Q(candidate_name__icontains=q) | Q(last_name__icontains=q)
                       | Q(first_name__icontains=q) | Q(candidate_phone__icontains=q)
                       | Q(candidate_email__icontains=q))
    qs = qs.order_by("-applied_at", "-id")
    total = qs.count()
    return {"items": _out_many(list(qs[:PAGE_LIMIT])), "total": total,
            "truncated": total > PAGE_LIMIT}


def get_visible(ctx: Ctx, application_id: int, *, lock: bool = False) -> Application:
    qs = _scoped(ctx)
    if lock:
        qs = qs.select_for_update(of=("self",))
    application = qs.filter(pk=application_id).first()
    if application is None:
        raise RecruitmentError("Кандидат не найден", status=404)
    return application


def detail_out(ctx: Ctx, application: Application) -> dict:
    out = _out_many([application])[0]
    events = list(application.events.all())
    people = names({e.actor_id for e in events})
    out["events"] = [
        {"id": e.id, "kind": e.kind, "kind_label": _label(ApplicationEventKind, e.kind),
         "from_status": e.from_status, "to_status": e.to_status,
         "to_status_label": _label(ApplicationStatus, e.to_status),
         "comment": e.comment, "actor_id": e.actor_id, "actor_name": people.get(e.actor_id),
         "at": _iso(e.created_at)}
        for e in events]
    return out


def _clean_contacts(phone: str, email: str) -> tuple[str | None, str]:
    phone, email = (phone or "").strip(), (email or "").strip()
    if not phone and not email:
        raise RecruitmentError("Укажите телефон или почту кандидата", status=422)
    return phone or None, email


@transaction.atomic
def create(ctx: Ctx, data, actor_id: int | None) -> Application:
    ctx.require("create")
    vacancy = vacancies.get_visible(ctx, data.vacancy_id, lock=True)
    if vacancy.status == VacancyStatus.CLOSED:
        raise RecruitmentError("Вакансия закрыта — кандидатов в неё не добавляют")
    if not data.pd_consent:
        raise RecruitmentError(
            "Отметьте, что кандидат дал согласие на обработку персональных данных", status=422)
    phone, email = _clean_contacts(data.phone, data.email)
    now = timezone.now()
    application = Application(
        vacancy=vacancy, last_name=data.last_name, first_name=data.first_name,
        middle_name=data.middle_name, candidate_phone=phone, candidate_email=email,
        source=data.source, cover_letter=data.cover_letter, notes=data.notes,
        pd_consent_at=now, created_by=actor_id, status=ApplicationStatus.NEW,
        status_changed_at=now)
    application.candidate_name = full_name(application)
    application.save()
    log(application, ApplicationEventKind.CREATED, actor_id, to_status=ApplicationStatus.NEW)
    return application


_EDITABLE = ("last_name", "first_name", "middle_name", "source", "cover_letter", "notes")


@transaction.atomic
def update(ctx: Ctx, application_id: int, changes: dict, actor_id: int | None) -> Application:
    ctx.require("edit")
    application = get_visible(ctx, application_id, lock=True)
    for field in _EDITABLE:
        if field in changes:
            setattr(application, field, changes[field])
    if "phone" in changes or "email" in changes:
        phone, email = _clean_contacts(
            changes.get("phone", application.candidate_phone or ""),
            changes.get("email", application.candidate_email or ""))
        application.candidate_phone, application.candidate_email = phone, email
    if not application.last_name or not application.first_name:
        raise RecruitmentError("Фамилия и имя кандидата обязательны", status=422)
    application.candidate_name = full_name(application)
    application.save()
    if changes:
        log(application, ApplicationEventKind.EDITED, actor_id)
    return application


@transaction.atomic
def delete(ctx: Ctx, application_id: int, actor_id: int | None) -> None:
    ctx.require("delete")
    application = get_visible(ctx, application_id, lock=True)
    if application.status == ApplicationStatus.HIRED:
        raise RecruitmentError("Принятого кандидата не удаляют — сначала верните его из «Принят»")
    if application.employee_id is not None:
        # 26.11: резюме и оффер связанного кандидата — документы личного дела
        # (``personnel_file/hr_docs_link.py``); без анкеты они выпали бы из дела.
        raise RecruitmentError("Кандидат связан с карточкой сотрудника — его резюме и оффер "
                               "в личном деле, анкету не удаляют")
    from . import tasks_link

    tasks_link.remove(application.interview_task_id, actor_id)
    tasks_link.remove(application.onboarding_task_id, actor_id)
    files.owner_deleted(OWNER_TYPE, application.id, actor_id=actor_id)
    application.delete()


@transaction.atomic
def link_employee(ctx: Ctx, application_id: int, employee_id: int,
                  actor_id: int | None) -> Application:
    """Карточка сотрудника заведена обычной формой по данным кандидата —
    связать её с анкетой (ссылка на карточке «Выход сотрудника»)."""
    ctx.require("edit")
    application = get_visible(ctx, application_id, lock=True)
    if application.status != ApplicationStatus.HIRED:
        raise RecruitmentError("Карточку сотрудника связывают с принятым кандидатом")
    employee = Employee.objects.filter(pk=employee_id, is_deleted=False).first()
    if employee is None:
        raise RecruitmentError("Сотрудник не найден", status=404)
    application.employee = employee
    application.save(update_fields=["employee", "updated_at"])
    log(application, ApplicationEventKind.EMPLOYEE, actor_id,
        comment=" ".join(p for p in (employee.last_name, employee.first_name) if p))
    # Чек-лист «Выход сотрудника» (вариант А, 26.11): что сделано здесь —
    # отмечается само; «Рабочее место» и документы остаются кадровику.
    from . import pipeline, tasks_link

    done = [pipeline.ITEM_EMPLOYEE] + ([pipeline.ITEM_ACCOUNT] if employee.user_id else [])
    tasks_link.check_items(application.onboarding_task_id, done, actor_id)
    return application


def archive(ctx: Ctx) -> dict:
    """``GET applications/archive/`` — экран «Архив»: отклонённые и принятые
    кандидаты области плюс последние документы старого реестра (форма ответа
    прежняя)."""
    ctx.require("view")
    rows = _scoped(ctx).filter(status__in=_ARCHIVE).order_by("-created_at")
    docs = Document.objects.order_by("-created_at")[:200]
    return {
        "applications": [
            {"id": a.id, "vacancy_id": a.vacancy_id, "vacancy_title": a.vacancy.title,
             "candidate_name": full_name(a), "candidate_email": a.candidate_email,
             "status": a.status, "created_at": _iso(a.created_at)}
            for a in rows
        ],
        "documents": [
            {"id": d.id, "title": d.title, "doc_type": d.doc_type,
             "employee_id": d.employee_id, "created_at": _iso(d.created_at)}
            for d in docs
        ],
    }
