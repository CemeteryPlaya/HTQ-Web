"""Celery tasks and the domain's public ``interface``.

The reflective meta-test already proves each ``@shared_task`` opens with
``require_service``; these tests cover what it does *behaviourally* — that a
disabled domain actually refuses the work, and that the ported jobs write
what the originals enqueued.
"""

import datetime as dt

import pytest
from django.utils import timezone

from apps.core.models import ServiceStatus
from apps.core.services import ServiceDisabled
from apps.tasks import interface, tasks as celery_tasks
# Колокольчик — в центре уведомлений (A1.5 модуля БЗО).
from apps.notifications.models import Notification
from apps.tasks.models import (
    CalendarEvent, CalendarEventParticipant, Status, Task,
)


@pytest.fixture(autouse=True)
def _quiet_center(monkeypatch):
    """Без доставки и Socket.IO: тесты про то, ЧТО попало в ленту."""
    from apps.notifications.services import center

    monkeypatch.setattr(center, "_enqueue", lambda ids: None)
    monkeypatch.setattr(center, "_realtime", lambda rows: None)


def _mk_task(**over) -> Task:
    fields = {"key": f"TASK-{Task.objects.count() + 1}", "summary": "S"}
    fields.update(over)
    return Task.objects.create(**fields)


def _disable_tasks():
    ServiceStatus.objects.update_or_create(app_label="tasks",
                                           defaults={"enabled": False})


# ── deadline reminder ───────────────────────────────────────────────────
#
# tasks is a TENANT_APPS member (Task/CalendarEvent/Notification live in a
# company's schema), and both reminders are now ``@company_task``
# (htqweb/tenancy/celery.py) — beat no longer calls them directly, it calls
# the ``*_dispatch`` companions (see test_tasks_dispatch.py). These tests
# exercise the real per-company task body, so they need an actual migrated
# company schema (``company_context``) rather than the default public
# search_path the old, company-less versions relied on.
# ``transaction=True``: the fixture's teardown TRUNCATEs the company schema
# on a separate connection state; without it, a still-open outer test
# transaction leaves pending trigger events and TRUNCATE fails (same reason
# apps/companies/tests/test_fixtures.py uses it for every test consuming
# these fixtures).

@pytest.mark.django_db(transaction=True)
def test_deadline_reminder_notifies_assignees_due_today_and_tomorrow(company_context):
    today = timezone.localdate()
    due_today = _mk_task(due_date=today, assignee_id=11, summary="Смета на фасад")
    due_tomorrow = _mk_task(due_date=today + dt.timedelta(days=1),
                            assignee_id=12, summary="Акт сверки")
    overdue = _mk_task(due_date=today - dt.timedelta(days=3), assignee_id=14,
                       summary="Отчёт по объекту")
    _mk_task(due_date=today + dt.timedelta(days=5), assignee_id=13)   # later

    assert celery_tasks.task_deadline_reminder(company_slug=company_context["slug"]) == 3
    verbs = dict(Notification.objects.values_list("recipient_id", "title"))
    # Заголовок — готовая фраза с названием задачи: его читает и Telegram,
    # который коды фронта не переводит.
    assert verbs[11] == "Срок задачи «Смета на фасад» — сегодня"
    assert verbs[12] == "Срок задачи «Акт сверки» — завтра"
    assert verbs[14] == "Задача «Отчёт по объекту» просрочена на 3 дн."
    assert 13 not in verbs
    assert set(Notification.objects.values_list("target_id", flat=True)) == {
        str(due_today.id), str(due_tomorrow.id), str(overdue.id)}


@pytest.mark.django_db(transaction=True)
def test_deadline_reminder_is_sent_once_a_day(company_context):
    """Напоминание ежечасное: без дедупликации просроченная задача слала бы
    исполнителю сообщение каждый час (и в Telegram)."""
    today = timezone.localdate()
    _mk_task(due_date=today - dt.timedelta(days=2), assignee_id=11, summary="Акт")
    _mk_task(due_date=today, assignee_id=12, summary="Смета")
    slug = company_context["slug"]
    assert celery_tasks.task_deadline_reminder(company_slug=slug) == 2
    assert celery_tasks.task_deadline_reminder(company_slug=slug) == 0
    assert Notification.objects.count() == 2


@pytest.mark.django_db(transaction=True)
def test_deadline_reminder_counts_the_day_from_midnight(company_context):
    """«Раз в день» — по календарному дню, а не скользящим окном: вчерашнее
    напоминание (даже за минуту до полуночи) сегодняшнее не гасит."""
    today = timezone.localdate()
    task = _mk_task(due_date=today - dt.timedelta(days=1), assignee_id=11, summary="Акт")
    slug = company_context["slug"]
    assert celery_tasks.task_deadline_reminder(company_slug=slug) == 1
    midnight = timezone.make_aware(dt.datetime.combine(today, dt.time.min))
    Notification.objects.update(created_at=midnight - dt.timedelta(minutes=1))
    assert celery_tasks.task_deadline_reminder(company_slug=slug) == 1
    assert Notification.objects.filter(target_id=str(task.id)).count() == 2


@pytest.mark.django_db(transaction=True)
def test_deadline_reminder_skips_closed_deleted_and_unassigned(company_context):
    today = timezone.localdate()
    _mk_task(due_date=today, assignee_id=11, status=Status.DONE)
    _mk_task(due_date=today, assignee_id=12, status=Status.CANCELLED)
    _mk_task(due_date=today, assignee_id=13, is_deleted=True)
    _mk_task(due_date=today, assignee_id=None)
    assert celery_tasks.task_deadline_reminder(company_slug=company_context["slug"]) == 0


@pytest.mark.django_db
def test_deadline_reminder_refuses_to_run_when_the_service_is_off():
    """A gated HTTP surface is not enough — background work must stop too.

    ``require_service`` runs before any query touches the company schema
    (see ``@company_task``'s ordering in htqweb/tenancy/celery.py), so this
    does not need a real migrated schema — any well-formed slug does, since
    ``ServiceDisabled`` fires first.
    """
    _disable_tasks()
    with pytest.raises(ServiceDisabled):
        celery_tasks.task_deadline_reminder(company_slug="t-fixture-off-check")


@pytest.mark.django_db
def test_deadline_reminder_requires_company_slug():
    """@company_task is mandatory: no company_slug means MissingCompanyArgument,
    never a silent fall-through to public."""
    from htqweb.tenancy.celery import MissingCompanyArgument

    with pytest.raises(MissingCompanyArgument):
        celery_tasks.task_deadline_reminder()


# ── calendar reminder ───────────────────────────────────────────────────

def _upcoming_event(minutes: int) -> CalendarEvent:
    start = timezone.now() + dt.timedelta(minutes=minutes)
    return CalendarEvent.objects.create(
        title="Планёрка", start_at=start, end_at=start + dt.timedelta(hours=1))


@pytest.mark.django_db(transaction=True)
def test_calendar_reminder_notifies_participants_in_the_window(company_context):
    soon = _upcoming_event(10)
    later = _upcoming_event(90)
    CalendarEventParticipant.objects.create(event=soon, user_id=11,
                                            rsvp_status="accepted")
    CalendarEventParticipant.objects.create(event=soon, user_id=12,
                                            rsvp_status="pending")
    CalendarEventParticipant.objects.create(event=soon, user_id=13,
                                            rsvp_status="declined")
    CalendarEventParticipant.objects.create(event=later, user_id=14,
                                            rsvp_status="accepted")

    assert celery_tasks.calendar_event_reminder(company_slug=company_context["slug"]) == 2
    recipients = set(Notification.objects.values_list("recipient_id", flat=True))
    assert recipients == {11, 12}          # declined and out-of-window skipped
    row = Notification.objects.get(recipient_id=11)
    assert row.target_type == "calendar_event"
    assert row.target_id == str(soon.id)
    assert row.title == "Событие «Планёрка» начнётся через 9 мин." or         row.title == "Событие «Планёрка» начнётся через 10 мин."


@pytest.mark.django_db(transaction=True)
def test_calendar_reminder_deduplicates_across_runs(company_context):
    """The original de-duplicated in a process-local list, so a restart or a
    second worker re-spammed everyone. This does it on the database."""
    event = _upcoming_event(10)
    CalendarEventParticipant.objects.create(event=event, user_id=11,
                                            rsvp_status="accepted")
    slug = company_context["slug"]
    assert celery_tasks.calendar_event_reminder(company_slug=slug) == 1
    assert celery_tasks.calendar_event_reminder(company_slug=slug) == 0
    assert Notification.objects.count() == 1


@pytest.mark.django_db(transaction=True)
def test_calendar_reminder_re_notifies_once_the_first_was_read(company_context):
    event = _upcoming_event(10)
    CalendarEventParticipant.objects.create(event=event, user_id=11,
                                            rsvp_status="accepted")
    slug = company_context["slug"]
    celery_tasks.calendar_event_reminder(company_slug=slug)
    Notification.objects.update(is_read=True)
    assert celery_tasks.calendar_event_reminder(company_slug=slug) == 1


@pytest.mark.django_db
def test_calendar_reminder_refuses_to_run_when_the_service_is_off():
    _disable_tasks()
    with pytest.raises(ServiceDisabled):
        celery_tasks.calendar_event_reminder(company_slug="t-fixture-off-check")


@pytest.mark.django_db
def test_calendar_reminder_requires_company_slug():
    from htqweb.tenancy.celery import MissingCompanyArgument

    with pytest.raises(MissingCompanyArgument):
        celery_tasks.calendar_event_reminder()


# ── periodic registration ───────────────────────────────────────────────

@pytest.mark.django_db
def test_both_jobs_are_registered_in_beat():
    """beat calls the dispatchers, not the (now company-aware) real tasks —
    followups.md п.1 + apps/tasks/migrations/
    0019_tasks_periodic_tasks_use_dispatchers.py. The row names are
    unchanged: only ``task`` was repointed, so anything keyed on the old
    name (admin, monitoring) keeps working."""
    from django_celery_beat.models import PeriodicTask

    jobs = {row.name: row for row in PeriodicTask.objects.filter(
        name__startswith="tasks.")}
    assert set(jobs) == {"tasks.task_deadline_reminder",
                         "tasks.calendar_event_reminder",
                         "tasks.automation_due",
                         "tasks.automation_schedule",
                         "tasks.automation_runs_purge"}
    assert all(row.enabled for row in jobs.values())
    # Schedules carried over from the APScheduler originals.
    assert jobs["tasks.task_deadline_reminder"].crontab.minute == "0"
    assert jobs["tasks.calendar_event_reminder"].crontab.minute == "*/5"
    assert jobs["tasks.task_deadline_reminder"].task == \
        "apps.tasks.tasks.task_deadline_reminder_dispatch"
    assert jobs["tasks.calendar_event_reminder"].task == \
        "apps.tasks.tasks.calendar_event_reminder_dispatch"
    # Board automation (kanban S4, migration 0036): dispatchers too.
    assert jobs["tasks.automation_due"].interval.every == 15
    assert jobs["tasks.automation_schedule"].interval.every == 5
    purge = jobs["tasks.automation_runs_purge"].crontab
    assert (purge.minute, purge.hour, str(purge.timezone)) == ("10", "3", "Asia/Almaty")
    for name in ("automation_due", "automation_schedule", "automation_runs_purge"):
        assert jobs[f"tasks.{name}"].task == f"apps.tasks.tasks.{name}_dispatch"


# ── interface ───────────────────────────────────────────────────────────

@pytest.mark.django_db
def test_get_task_brief_shape():
    task = _mk_task(assignee_id=11, department_id=3)
    brief = interface.get_task_brief(task.id)
    assert brief == {"id": task.id, "key": task.key, "summary": task.summary,
                     "status": Status.TODO, "assignee_id": 11,
                     "department_id": 3}


@pytest.mark.django_db
def test_get_task_brief_hides_soft_deleted_and_unknown():
    deleted = _mk_task(is_deleted=True)
    assert interface.get_task_brief(deleted.id) is None
    assert interface.get_task_brief(999) is None


@pytest.mark.django_db
def test_get_tasks_brief_is_batched_and_omits_unknown_ids():
    """The query count must not grow with the number of ids — that is the
    whole difference between a bulk brief and a loop of single ones. Asserted
    as "same cost for 2 ids as for 6" rather than a fixed number, because the
    service gate issues its own (cached) lookup first."""
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    tasks = [_mk_task() for _ in range(6)]

    # Warm the service-gate cache first: its ServiceStatus lookup is cached
    # with a short TTL, so an unwarmed first call carries one extra query and
    # would make the two measurements incomparable.
    interface.get_tasks_brief([])

    with CaptureQueriesContext(connection) as few:
        rows = interface.get_tasks_brief([tasks[0].id, tasks[1].id, 999])
    assert {row["id"] for row in rows} == {tasks[0].id, tasks[1].id}

    with CaptureQueriesContext(connection) as many:
        assert len(interface.get_tasks_brief([t.id for t in tasks])) == 6

    assert len(many.captured_queries) == len(few.captured_queries)


@pytest.mark.django_db
def test_push_notification_creates_a_row():
    created = interface.push_notification(
        recipient_id=11, verb="chat_message", actor_id=12,
        actor_avatar_url="https://a/1.png", target_type="chat", target_id=5)
    assert created["recipient_id"] == 11
    row = Notification.objects.get(pk=created["id"])
    assert row.actor_avatar_url == "https://a/1.png"


@pytest.mark.django_db
def test_push_notification_deduplicates_within_the_window():
    """Carried over from notify_sync's window: a redelivered event must not
    double up in the bell."""
    kwargs = dict(recipient_id=11, verb="chat_message", actor_id=12,
                  target_type="chat", target_id=5)
    assert interface.push_notification(**kwargs) is not None
    assert interface.push_notification(**kwargs) is None
    assert Notification.objects.count() == 1


@pytest.mark.django_db
def test_push_notification_lets_a_different_target_through():
    interface.push_notification(recipient_id=11, verb="chat_message",
                                target_type="chat", target_id=5)
    assert interface.push_notification(recipient_id=11, verb="chat_message",
                                       target_type="chat",
                                       target_id=6) is not None


@pytest.mark.django_db
def test_push_notification_allows_a_repeat_outside_the_window():
    kwargs = dict(recipient_id=11, verb="chat_message", target_type="chat",
                  target_id=5)
    first = interface.push_notification(**kwargs)
    Notification.objects.filter(pk=first["id"]).update(
        created_at=timezone.now() - dt.timedelta(minutes=10))
    assert interface.push_notification(**kwargs) is not None


@pytest.mark.django_db
@pytest.mark.parametrize("call", [
    lambda: interface.get_task_brief(1),
    lambda: interface.get_tasks_brief([1]),
    lambda: interface.push_notification(recipient_id=1, verb="v"),
])
def test_interface_refuses_when_the_service_is_off(call):
    _disable_tasks()
    with pytest.raises(ServiceDisabled):
        call()
