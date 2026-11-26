"""Вакансии: реестр, карточка, правка и состояние — в связке с задачей заявки.

Вакансия рождается только из задачи «Подбор сотрудника» (``create_for_task``,
колбэк ``created`` обработчика типа). Её состояние и колонка задачи ходят
вместе, и обе стороны идемпотентны — совпало, ничего не делаем, поэтому
петли «вакансия двигает задачу → задача сообщает вакансии» нет:

========================================  ==================================
Задача                                    Вакансия
========================================  ==================================
Бэклог, К выполнению, В работе, На        открыта
проверке
В ожидании (blocked)                      приостановлена
Готово                                    закрыта: укомплектована, если
                                          приняты все, иначе «закрыта»
Отменена или удалена                      закрыта: отменена; открытые
                                          собеседования отменяются
========================================  ==================================

Обратно (действия рекрутера и найм) — ``set_state`` и ``after_hire_change``.
"""

from __future__ import annotations

from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone

from apps.hr.models import (
    Application,
    ApplicationStatus,
    Department,
    Position,
    Vacancy,
    VacancyCloseReason,
    VacancyStatus,
)

from . import tasks_link
from .access import Ctx, RecruitmentError, names

STAGES = tuple(ApplicationStatus.values)
PAGE_LIMIT = 500

OPEN, ON_HOLD, CLOSED = VacancyStatus.OPEN, VacancyStatus.ON_HOLD, VacancyStatus.CLOSED
ACTIONS = ("hold", "resume", "cancel", "close", "reopen")
_WORKING = {"backlog", "todo", "in_progress", "in_review"}


def _label(choices, value) -> str:
    try:
        return choices(value).label if value else ""
    except ValueError:
        return str(value)


def _iso(value):
    return value.isoformat() if value else None


def stage_counts(vacancy_ids) -> dict[int, dict[str, int]]:
    ids = list(vacancy_ids)
    out = {vacancy_id: dict.fromkeys(STAGES, 0) for vacancy_id in ids}
    rows = (Application.objects.filter(vacancy_id__in=ids)
            .values("vacancy_id", "status").annotate(n=Count("id")))
    for row in rows:
        if row["status"] in out[row["vacancy_id"]]:
            out[row["vacancy_id"]][row["status"]] = row["n"]
    return out


def hired_count(vacancy: Vacancy) -> int:
    return Application.objects.filter(vacancy=vacancy, status=ApplicationStatus.HIRED).count()


def check_site(site_id: int | None, *, current: int | None = None) -> None:
    """Объект вакансии (26.11): есть в справочнике и не закрыт — закрытый
    допустим, только если он уже стоит у вакансии (правка других полей)."""
    if site_id is None:
        return
    from apps.hr.services import work_sites

    site = work_sites.brief(site_id)
    if site is None:
        raise RecruitmentError("Объект не найден", status=422)
    if site["status"] == work_sites.CLOSED and site_id != current:
        raise RecruitmentError(work_sites.closed_detail(site), status=422)


def site_names(site_ids) -> dict[int, str]:
    """Подписи объектов вакансий — одним запросом; «Задачи» выключены — пусто."""
    from apps.hr.services import work_sites

    ids = {site_id for site_id in site_ids if site_id}
    if not ids:
        return {}
    return {row["id"]: row["name"] for row in work_sites.catalog()["items"] if row["id"] in ids}


def serialize(vacancy: Vacancy, *, counts: dict, task: dict | None, people: dict,
              sites: dict[int, str] | None = None) -> dict:
    stages = counts.get(vacancy.id) or dict.fromkeys(STAGES, 0)
    recruiter_id = task["assignee_id"] if task else None
    return {
        "id": vacancy.id,
        "title": vacancy.title,
        "position_id": vacancy.position_id,
        "position_title": vacancy.position.title,
        "department_id": vacancy.department_id,
        "department_name": vacancy.department.name,
        "headcount": vacancy.headcount,
        "hired": stages["hired"],
        "stages": stages,
        "candidates": sum(stages.values()),
        "status": vacancy.status,
        "status_label": _label(VacancyStatus, vacancy.status),
        "close_reason": vacancy.close_reason,
        "close_reason_label": _label(VacancyCloseReason, vacancy.close_reason),
        "desired_start": _iso(vacancy.desired_start),
        # Где будет работать принятый (26.11); пусто — ЦО.
        "site_id": vacancy.site_id,
        "site_name": (sites or {}).get(vacancy.site_id) if vacancy.site_id else None,
        "requested_by": vacancy.requested_by,
        "requested_by_name": people.get(vacancy.requested_by),
        "recruiter_id": recruiter_id,
        "recruiter_name": people.get(recruiter_id),
        "task": ({"id": task["id"], "key": task["key"], "status": task["status"]}
                 if task else None),
        "opened_at": _iso(vacancy.opened_at),
        "closed_at": _iso(vacancy.closed_at),
    }


def _out_many(vacancies: list[Vacancy]) -> list[dict]:
    counts = stage_counts(v.id for v in vacancies)
    tasks = tasks_link.briefs(v.task_id for v in vacancies)
    people = names({v.requested_by for v in vacancies}
                   | {row["assignee_id"] for row in tasks.values()})
    sites = site_names(v.site_id for v in vacancies)
    return [serialize(v, counts=counts, task=tasks.get(v.task_id), people=people, sites=sites)
            for v in vacancies]


def _scoped(ctx: Ctx):
    qs = Vacancy.objects.select_related("position", "department")
    if ctx.department_id is not None:
        qs = qs.filter(department_id=ctx.department_id)
    return qs


_STATUS_FILTERS = {
    "active": Q(status__in=(OPEN, ON_HOLD)),
    "open": Q(status=OPEN),
    "on_hold": Q(status=ON_HOLD),
    "closed": Q(status=CLOSED),
    "all": Q(),
}


def list_out(ctx: Ctx, *, status: str = "active", department_id: int | None = None,
             q: str | None = None) -> dict:
    ctx.require("view")
    base = _scoped(ctx)
    if department_id:
        base = base.filter(department_id=department_id)
    if q:
        base = base.filter(Q(title__icontains=q) | Q(position__title__icontains=q))
    counts = {key: base.filter(condition).count()
              for key, condition in _STATUS_FILTERS.items() if key in ("active", "closed", "all")}
    qs = base.filter(_STATUS_FILTERS.get(status, Q())).order_by("-opened_at", "-id")
    total = qs.count()
    return {"items": _out_many(list(qs[:PAGE_LIMIT])), "total": total,
            "truncated": total > PAGE_LIMIT, "counts": counts}


def get_visible(ctx: Ctx, vacancy_id: int, *, lock: bool = False) -> Vacancy:
    qs = _scoped(ctx)
    if lock:
        qs = qs.select_for_update(of=("self",))
    vacancy = qs.filter(pk=vacancy_id).first()
    if vacancy is None:
        raise RecruitmentError("Вакансия не найдена", status=404)
    return vacancy


def detail_out(ctx: Ctx, vacancy: Vacancy) -> dict:
    out = _out_many([vacancy])[0]
    out.update(requirements=vacancy.requirements, description=vacancy.description)
    return out


def for_task(task_id: int, *, lock: bool = False) -> Vacancy | None:
    qs = Vacancy.objects.select_related("position", "department")
    if lock:
        qs = qs.select_for_update(of=("self",))
    return qs.filter(task_id=task_id).first()


def create_for_task(task_id: int, data: dict, actor_id: int | None) -> Vacancy:
    """Колбэк ``created`` задачи «Подбор сотрудника»: блок уже проверен в
    ``prepare``."""
    position = Position.objects.get(pk=data["position_id"])
    return Vacancy.objects.create(
        title=position.title, department_id=data["department_id"], position=position,
        requirements=data.get("requirements") or "", headcount=data["headcount"],
        desired_start=data.get("desired_start"), requested_by=actor_id, task_id=task_id,
        site_id=data.get("site_id"), status=OPEN)


# ── состояние ────────────────────────────────────────────────────────────

def _apply(vacancy: Vacancy, status: str, reason: str) -> None:
    vacancy.status = status
    vacancy.close_reason = reason
    vacancy.closed_at = timezone.localdate() if status == CLOSED else None
    vacancy.save(update_fields=["status", "close_reason", "closed_at", "updated_at"])


def _cancel_interviews(vacancy: Vacancy, actor_id: int | None) -> None:
    for task_id in (Application.objects.filter(vacancy=vacancy, interview_task_id__isnull=False)
                    .values_list("interview_task_id", flat=True)):
        tasks_link.cancel_if_open(task_id, actor_id)


def _target_for_task(vacancy: Vacancy, task_status: str) -> tuple[str, str]:
    if task_status in _WORKING:
        return OPEN, ""
    if task_status == "blocked":
        return ON_HOLD, ""
    if task_status == "done":
        filled = hired_count(vacancy) >= vacancy.headcount
        return CLOSED, (VacancyCloseReason.FILLED if filled else VacancyCloseReason.MANUAL)
    return CLOSED, VacancyCloseReason.CANCELLED


def apply_task_status(task_id: int, task_status: str, actor_id: int | None) -> None:
    """Колбэк ``status_changed``/``deleted`` задачи заявки."""
    vacancy = for_task(task_id, lock=True)
    if vacancy is None:
        return
    target = _target_for_task(vacancy, task_status)
    if (vacancy.status, vacancy.close_reason) == target:
        return
    _apply(vacancy, *target)
    if target == (CLOSED, VacancyCloseReason.CANCELLED):
        _cancel_interviews(vacancy, actor_id)


def _working_status(vacancy: Vacancy) -> str:
    brief = tasks_link.brief(vacancy.task_id)
    return "in_progress" if brief and brief["assignee_id"] else "todo"


_STATE_ERRORS = {
    "hold": "Приостановить можно только открытую вакансию",
    "resume": "Возобновить можно только приостановленную вакансию",
    "cancel": "Вакансия уже закрыта",
    "close": "Вакансия уже закрыта",
    "reopen": "Открыть снова можно только закрытую вакансию",
}


@transaction.atomic
def set_state(ctx: Ctx, vacancy_id: int, action: str, actor_id: int | None) -> Vacancy:
    """Действие рекрутера; колонка задачи заявки идёт следом."""
    ctx.require("edit")
    vacancy = get_visible(ctx, vacancy_id, lock=True)
    allowed = {"hold": vacancy.status == OPEN, "resume": vacancy.status == ON_HOLD,
               "cancel": vacancy.status != CLOSED, "close": vacancy.status != CLOSED,
               "reopen": vacancy.status == CLOSED}
    if action not in allowed:
        raise RecruitmentError("Неизвестное действие", status=404)
    if not allowed[action]:
        raise RecruitmentError(_STATE_ERRORS[action])
    if action == "hold":
        _apply(vacancy, ON_HOLD, "")
        tasks_link.move(vacancy.task_id, "blocked", actor_id)
    elif action in ("resume", "reopen"):
        _apply(vacancy, OPEN, "")
        tasks_link.move(vacancy.task_id, _working_status(vacancy), actor_id)
    elif action == "cancel":
        _apply(vacancy, CLOSED, VacancyCloseReason.CANCELLED)
        _cancel_interviews(vacancy, actor_id)
        tasks_link.move(vacancy.task_id, "cancelled", actor_id)
    else:
        filled = hired_count(vacancy) >= vacancy.headcount
        _apply(vacancy, CLOSED,
               VacancyCloseReason.FILLED if filled else VacancyCloseReason.MANUAL)
        tasks_link.move(vacancy.task_id, "done", actor_id)
    return vacancy


def after_hire_change(vacancy: Vacancy, actor_id: int | None) -> None:
    """После найма или его отмены: приняты все — вакансия укомплектована и
    заявка в «Готово»; место освободилось у укомплектованной — открыта снова."""
    hired = hired_count(vacancy)
    if hired >= vacancy.headcount and vacancy.status != CLOSED:
        _apply(vacancy, CLOSED, VacancyCloseReason.FILLED)
        tasks_link.move(vacancy.task_id, "done", actor_id)
    elif (hired < vacancy.headcount and vacancy.status == CLOSED
          and vacancy.close_reason == VacancyCloseReason.FILLED):
        _apply(vacancy, OPEN, "")
        tasks_link.move(vacancy.task_id, _working_status(vacancy), actor_id)


@transaction.atomic
def update(ctx: Ctx, vacancy_id: int, changes: dict, actor_id: int | None) -> Vacancy:
    ctx.require("edit")
    vacancy = get_visible(ctx, vacancy_id, lock=True)
    if vacancy.status == CLOSED:
        raise RecruitmentError("Закрытую вакансию не правят — сначала откройте её снова")
    department_id = changes.get("department_id", vacancy.department_id)
    position_id = changes.get("position_id", vacancy.position_id)
    if "department_id" in changes or "position_id" in changes:
        if not Department.objects.filter(pk=department_id, is_active=True).exists():
            raise RecruitmentError("Отдел не найден или закрыт", status=422)
        if not Position.objects.filter(pk=position_id, department_id=department_id,
                                       is_active=True).exists():
            raise RecruitmentError("Должность не из выбранного отдела", status=422)
        if not ctx.sees_department(department_id):
            raise RecruitmentError("Отдел вне вашей области подбора", status=403)
    if "headcount" in changes:
        hired = hired_count(vacancy)
        if changes["headcount"] < hired:
            raise RecruitmentError(f"Принято уже {hired} — мест не может быть меньше")
    if "site_id" in changes:
        check_site(changes["site_id"], current=vacancy.site_id)
    for field in ("title", "department_id", "position_id", "headcount", "desired_start",
                  "requirements", "description", "site_id"):
        if field in changes:
            setattr(vacancy, field, changes[field])
    vacancy.save()
    if "desired_start" in changes:
        tasks_link.update(vacancy.task_id, actor_id, due_date=vacancy.desired_start)
    if "headcount" in changes:
        after_hire_change(vacancy, actor_id)
    return vacancy


def claim(ctx: Ctx, vacancy_id: int, actor_id: int) -> None:
    """«Взять в работу» из Рекрутинга: рекрутер — исполнитель задачи заявки."""
    ctx.require("edit")
    vacancy = get_visible(ctx, vacancy_id)
    if not vacancy.task_id:
        raise RecruitmentError("У вакансии нет задачи-заявки — исполнителя ставить некуда")
    tasks_link.claim(vacancy.task_id, actor_id)
