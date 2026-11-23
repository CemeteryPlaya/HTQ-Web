"""Celery tasks for the tasks domain.

Ported from ``services/task/app/workers/`` — Dramatiq actors plus an
APScheduler process become ``@shared_task`` + ``django_celery_beat`` rows
(PLAN.md §3). Every task opens with ``require_service("tasks")``, which the
reflective meta-test ``apps/core/tests/test_invariants.py`` (Test 1) verifies
by AST rather than by string match: a disabled domain must not keep doing
background work just because its HTTP surface is gated.

``tasks`` is a tenant app (``settings.TENANT_APPS``): its tables live in a
company's own Postgres schema, not ``public``. A Celery task has no HTTP
request to inherit a company from, so ``task_deadline_reminder`` and
``calendar_event_reminder`` are ``@company_task`` and take ``company_slug``
as a named argument at the call site (``htqweb/tenancy/celery.py``). beat
does not schedule them directly — it schedules the two ``*_dispatch``
companions below, which have no company of their own and fan out one real
task per active company (docs/multi-company-tenancy-followups.md п.1).

What did NOT come across, and why:

* ``workers/replica_sync.py`` — kept ``task_users``/``task_departments`` in
  step with user-service and hr-service over Redis pub/sub. Decision Р2
  deletes the replicas, so the subscriber has nothing to write.
* ``workers/notify_sync.py`` — turned messenger/email pub/sub events into
  ``Notification`` rows. In the monolith the producing app calls
  ``apps.tasks.interface.push_notification`` directly (a function call, in
  the same transaction), so the bus hop is gone. The de-duplication window
  that subscriber implemented lives in ``interface.push_notification``.
* ``workers/actors.py::notification_dispatch`` — was a stub that only
  logged ("TODO: write Notification row"). The real write now happens
  inline in ``task_service``; a queue hop to do a single INSERT would be
  latency with no benefit, and reproducing a never-implemented actor would
  be porting a bug.
"""

from __future__ import annotations

import logging
from datetime import datetime, time, timedelta

from celery import shared_task
from django.utils import timezone

from apps.core.services import require_service
from htqweb.tenancy.celery import company_dispatch_task, company_task, fan_out_to_companies

logger = logging.getLogger(__name__)


#: Название в заголовке напоминания — с запасом до 255 символов заголовка.
_NAME_LIMIT = 200


def _name(value: str) -> str:
    value = (value or "").strip()
    return value if len(value) <= _NAME_LIMIT else value[:_NAME_LIMIT - 1] + "…"


def _due_title(summary: str, days: int) -> str:
    """Заголовок напоминания о сроке: готовая фраза — её читает и Telegram."""
    name = _name(summary)
    if days < 0:
        return f"Задача «{name}» просрочена на {-days} дн."
    if days == 0:
        return f"Срок задачи «{name}» — сегодня"
    if days == 1:
        return f"Срок задачи «{name}» — завтра"
    return f"Срок задачи «{name}» — через {days} дн."


def _starts_title(title: str, minutes: int) -> str:
    """Заголовок напоминания о событии календаря — готовая фраза."""
    name = _name(title)
    if minutes <= 0:
        return f"Событие «{name}» начинается"
    return f"Событие «{name}» начнётся через {minutes} мин."


@shared_task(name="apps.tasks.tasks.task_deadline_reminder")
@company_task
def task_deadline_reminder() -> int:
    """Notify assignees of tasks due today or tomorrow.

    Ported from ``workers/scheduler.py::task_deadline_reminder`` (hourly, on
    the minute). The original enqueued a Dramatiq message per task; here the
    notification is written directly — since A1.5 of the BZO module into the
    notification center (``apps.notifications``, no e-mail; Telegram per the recipient's groups), which is what
    that message was always going to do.

    The title is a ready sentence with the task's name (``_due_title``), not
    the old ``task_due_<N>d`` code: Telegram shows the title as is, and only
    the bell knew how to translate the code (old rows still render there).
    The job runs hourly, so each task is reminded at most once per calendar
    day: the title is stable within a day and ``dedupe_window_seconds``
    reaches back to local midnight. Returns the number of notifications
    written — useful in flower and asserted by the tests.

    Called as ``task_deadline_reminder.delay(company_slug="...")`` — the
    ``@company_task`` wrapper consumes ``company_slug`` before this body
    runs and does not forward it (see ``htqweb/tenancy/celery.py``), so the
    function itself takes no arguments.
    """
    require_service("tasks")

    from apps.notifications import interface as notifications
    from htqweb.tenancy.context import current_company_or_none

    from .models import Status, Task

    today = timezone.localdate()
    horizon = today + timedelta(days=1)
    due = list(Task.objects.filter(
        due_date__isnull=False, due_date__lte=horizon, is_deleted=False,
        assignee_id__isnull=False,
    ).exclude(status__in=[Status.DONE, Status.CANCELLED]))

    company = current_company_or_none()
    # Окно дедупликации — с местной полуночи: одно напоминание о задаче в день.
    midnight = timezone.make_aware(datetime.combine(today, time.min))
    since_midnight = int((timezone.now() - midnight).total_seconds()) + 1
    written = 0
    for task in due:
        # Лента — в центре уведомлений (A1.5), без почты, как было; Telegram — по разделам получателя.
        written += len(notifications.notify(
            recipients=[task.assignee_id], event="tasks.task_due",
            title=_due_title(task.summary, (task.due_date - today).days),
            company_slug=company, target_type="task", target_id=str(task.id),
            deliver=False, dedupe_window_seconds=since_midnight))
    if written:
        logger.info("task_deadline_reminder wrote %d notifications", written)
    return written


@shared_task(name="apps.tasks.tasks.task_deadline_reminder_dispatch")
@company_dispatch_task
def task_deadline_reminder_dispatch() -> dict:
    """Dispatcher: fan ``task_deadline_reminder`` out to every active company.

    No company of its own — reads
    ``apps.companies.interface.active_company_slugs()`` and queues one
    ``task_deadline_reminder`` per active company, ``company_slug`` as a
    named argument. Enqueue failure for one company does not stop the fan
    for the rest (``fan_out_to_companies``). This is what beat schedules now
    (``apps/tasks/migrations/0019_tasks_periodic_tasks_use_dispatchers.py``).
    """
    require_service("tasks")
    return fan_out_to_companies(task_deadline_reminder,
                                label="tasks.task_deadline_reminder_dispatch")


@shared_task(name="apps.tasks.tasks.calendar_event_reminder")
@company_task
def calendar_event_reminder() -> int:
    """Remind participants of events starting within the next 15 minutes.

    Ported from ``workers/scheduler.py::calendar_event_reminder`` (every 5
    minutes). The original published to Redis for the messenger bot and
    de-duplicated through an in-process list of ``(event_id, user_id)``
    pairs — which silently forgot everything on restart and did not
    de-duplicate across the two scheduler processes.

    This writes a notification-center row instead (``apps.notifications``,
    no e-mail, since A1.5 of the BZO module; Telegram per the recipient's groups) and de-duplicates on the
    database (``notifications.interface.unread_pairs``): a participant
    already holding an unread notification about the same event is skipped. That survives restarts and concurrent workers, which
    the in-memory list never did.

    Called as ``calendar_event_reminder.delay(company_slug="...")`` — see
    ``task_deadline_reminder``'s docstring above for why the function itself
    takes no ``company_slug`` parameter.
    """
    require_service("tasks")

    from apps.notifications import interface as notifications
    from htqweb.tenancy.context import current_company_or_none

    from .models import CalendarEventParticipant

    now = timezone.now()
    horizon = now + timedelta(minutes=15)
    upcoming = list(
        CalendarEventParticipant.objects
        .filter(event__start_at__gte=now, event__start_at__lte=horizon,
                rsvp_status__in=("pending", "accepted"))
        .select_related("event")
    )
    if not upcoming:
        return 0

    company = current_company_or_none()
    already = notifications.unread_pairs(
        target_type="calendar_event",
        target_ids=[str(p.event_id) for p in upcoming],
        recipient_ids=[p.user_id for p in upcoming], company_slug=company)

    written = 0
    for participant in upcoming:
        if (str(participant.event_id), participant.user_id) in already:
            continue
        starts_in = max(0, int(
            (participant.event.start_at - now).total_seconds() // 60))
        # Лента — в центре уведомлений (A1.5), без почты, как было; Telegram — по разделам получателя.
        written += len(notifications.notify(
            recipients=[participant.user_id], event="tasks.calendar_reminder",
            title=_starts_title(participant.event.title, starts_in), company_slug=company,
            target_type="calendar_event", target_id=str(participant.event_id),
            deliver=False))
    if written:
        logger.info("calendar_event_reminder wrote %d notifications", written)
    return written


@shared_task(name="apps.tasks.tasks.calendar_event_reminder_dispatch")
@company_dispatch_task
def calendar_event_reminder_dispatch() -> dict:
    """Dispatcher: fan ``calendar_event_reminder`` out to every active company.

    Same shape as ``task_deadline_reminder_dispatch`` above — see its
    docstring for the fan-out contract.
    """
    require_service("tasks")
    return fan_out_to_companies(calendar_event_reminder,
                                label="tasks.calendar_event_reminder_dispatch")


# ── автоматизация досок (канбан, этап S4) ──────────────────────────────

@shared_task(name="apps.tasks.tasks.automation_due")
@company_task
def automation_due() -> int:
    """Команды досок «по сроку» на сегодня (по Алматы) — по разу на «задачу +
    срок» (``services/automation/scheduled.py``). Возвращает число сработавших."""
    require_service("tasks")
    from .services.automation import scheduled

    return scheduled.run_due()


@shared_task(name="apps.tasks.tasks.automation_due_dispatch")
@company_dispatch_task
def automation_due_dispatch() -> dict:
    """Диспетчер ``automation_due`` веером по действующим компаниям."""
    require_service("tasks")
    return fan_out_to_companies(automation_due, label="tasks.automation_due_dispatch")


@shared_task(name="apps.tasks.tasks.automation_schedule")
@company_task
def automation_schedule() -> int:
    """Команды досок «по расписанию», чьё время пришло."""
    require_service("tasks")
    from .services.automation import scheduled

    return scheduled.run_schedules()


@shared_task(name="apps.tasks.tasks.automation_schedule_dispatch")
@company_dispatch_task
def automation_schedule_dispatch() -> dict:
    """Диспетчер ``automation_schedule`` веером по действующим компаниям."""
    require_service("tasks")
    return fan_out_to_companies(automation_schedule, label="tasks.automation_schedule_dispatch")


@shared_task(name="apps.tasks.tasks.automation_runs_purge")
@company_task
def automation_runs_purge() -> int:
    """Раз в сутки: журнал запусков автоматизации старше 90 дней — вон, и
    ночная сверка ссылок (ушедшие сотрудники, отделы и проекты досок ломают
    автоматизации — спецификация логики §10)."""
    require_service("tasks")
    from .services.automation import refs, scheduled

    return scheduled.purge_runs() + refs.sweep()


@shared_task(name="apps.tasks.tasks.automation_runs_purge_dispatch")
@company_dispatch_task
def automation_runs_purge_dispatch() -> dict:
    """Диспетчер ``automation_runs_purge`` веером по действующим компаниям."""
    require_service("tasks")
    return fan_out_to_companies(automation_runs_purge,
                                label="tasks.automation_runs_purge_dispatch")
