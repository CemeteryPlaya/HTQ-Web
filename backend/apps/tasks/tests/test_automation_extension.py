"""Расширение каталога автоматизации (этап S4c, решения E-01…E-03 от 02.11).

Новые блоки: «уведомить по роли», «застряла N дней», «кем сделано — по роли»,
приоритет, полное «создать задачу» с «только если такой ещё нет», подзадачи,
удаление чек-листов и отмеченных пунктов, сроки «следующий рабочий день» и
«конец недели / месяца» по производственному календарю; шаблон HTQ — четыре
новые автоматизации (спецификация логики §17).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from django.test import Client
from django.utils import timezone

from apps.notifications.models import Notification
from apps.tasks import schemas
from apps.tasks.models import (AutomationKind, AutomationRule, BoardSettings, Status, Task,
                               TaskActivity, TaskAssignee, TaskChecklist, TaskComment)
from apps.tasks.services import checklist_service, task_service
from apps.tasks.services.automation import catalog, context, presets, scheduled
from htqweb.errors import DomainError

from .automation_helpers import add_rule, assigned_task, dept_board, label, members, statuses
from .helpers import BASE, patch_json, post_json
from .org_fixtures import EMP_DEV, EMP_IT, HEAD_IT, as_user, make_org, make_task

pytestmark = pytest.mark.django_db

ALMATY = context.local_tz()
BUTTON = {"type": "card_button"}
STRANGER = 424242          # учётки нет и в компании его нет


@pytest.fixture
def org():
    made = make_org()
    members(EMP_IT, EMP_DEV, HEAD_IT)
    return made


def _button(org, actions_, conditions=None, name="Кнопка"):
    return add_rule(dept_board(org.it), BUTTON, actions_, conditions,
                    kind=AutomationKind.CARD_BUTTON, name=name)


def _press(task, rule, who=EMP_IT, status=200):
    response = post_json(Client(), f"{BASE}/tasks/{task.pk}/buttons/{rule.pk}", {}, **as_user(who))
    assert response.status_code == status, response.content
    task.refresh_from_db()
    return task


def _status(task, status, user=EMP_IT):
    task_service.update_task(task.pk, schemas.TaskUpdate(status=status), user_id=user)
    task.refresh_from_db()


def _on(monkeypatch, day: date) -> None:
    """«Сегодня» платформы — ``day``, 10:00 по Алматы."""
    moment = datetime(day.year, day.month, day.day, 10, 0, tzinfo=ALMATY)
    monkeypatch.setattr(context, "now_local", lambda: moment)


def _rejected(org, kind, trigger, actions_, conditions=None) -> str:
    with pytest.raises(DomainError) as caught:
        catalog.validate(dept_board(org.it), kind, trigger, conditions or [], actions_)
    assert caught.value.code == "automation_invalid"
    return caught.value.message


def _recipients(text: str) -> set[int]:
    return set(Notification.objects.filter(title__contains=text)
               .values_list("recipient_id", flat=True))


# ── проверка при сохранении ─────────────────────────────────────────────

@pytest.mark.parametrize(("kind", "trigger", "actions_", "conditions", "message"), [
    ("due", {"type": "due", "offset_days": 1}, [{"type": "complete"}],
     [{"type": "actor_role", "role": "supervisor"}], "кто сделал"),
    ("schedule", {"type": "schedule", "freq": "daily", "time": "09:00",
                  "cards": {"status": "todo"}},
     [{"type": "create_subtask", "summary": "Часть", "assign": "actor"}], [], "сделавшего"),
    ("board_button", {"type": "board_button"},
     [{"type": "notify_roles", "roles": ["author"], "text": "Посмотрите"}], [], "над карточкой"),
    ("rule", {"type": "moved"},
     [{"type": "notify_roles", "roles": ["author", "author"], "text": "Посмотрите"}], [],
     "повторяются"),
    ("rule", {"type": "moved"},
     [{"type": "create_task", "summary": "Отчёт", "description": "{nope}"}], [],
     "неизвестная переменная"),
])
def test_new_blocks_are_checked_on_save(org, kind, trigger, actions_, conditions, message):
    assert message in _rejected(org, kind, trigger, actions_, conditions)


def test_create_task_references_are_checked(org):
    gone = label("Временная (S4c)")
    gone_id = gone.pk
    gone.delete()
    moved = {"type": "moved"}
    assert "Метки нет" in _rejected(org, "rule", moved, [
        {"type": "create_task", "summary": "Отчёт", "label_ids": [gone_id]}])
    assert "Шаблона чек-листа нет" in _rejected(org, "rule", moved, [
        {"type": "create_task", "summary": "Отчёт", "template_id": "nope"}])
    # Люди сверяются с компанией запроса: исполнитель не из компании ломает
    # автоматизацию при запуске (спецификация §10).
    stranger = _button(org, [{"type": "create_task", "summary": "Отчёт",
                              "assignee_ids": [STRANGER]}], name="Чужой")
    _press(assigned_task(org.it, EMP_IT), stranger, status=422)
    stranger.refresh_from_db()
    assert not stranger.enabled and "не работает в компании" in stranger.broken_reason


def test_describe_lists_the_new_blocks():
    described = catalog.describe()
    groups = {item["type"]: item["group"] for item in described["triggers"] + described["actions"]}
    assert groups["priority_changed"] == groups["subtasks_completed"] == "changes"
    assert groups["notify_roles"] == "content" and groups["create_subtask"] == "tasks"
    assert groups["remove_checklist"] == groups["remove_checked_items"] == "checklists"
    assert groups["set_priority"] == "fields"
    conditions = {item["type"] for item in described["conditions"]}
    assert {"in_column_for", "idle_for", "actor_role", "priority", "has_start",
            "has_open_subtasks"} <= conditions


# ── приоритет ───────────────────────────────────────────────────────────

def test_priority_trigger_condition_and_action(org):
    urgent = label("Критично (S4c)")
    critical = add_rule(dept_board(org.it), {"type": "priority_changed", "to": "critical"},
                        [{"type": "add_label", "label_id": urgent.pk}], name="Критический — метка")
    task = assigned_task(org.it, EMP_IT)
    task_service.update_task(task.pk, schemas.TaskUpdate(priority="high"), user_id=EMP_IT)
    assert statuses(critical) == []
    task_service.update_task(task.pk, schemas.TaskUpdate(priority="critical"), user_id=EMP_IT)
    assert task.labels.filter(pk=urgent.pk).exists() and statuses(critical) == ["ok"]
    calm = _button(org, [{"type": "set_priority", "value": "low"}],
                   [{"type": "priority", "op": "at_least", "value": "high"}], name="Остыть")
    assert _press(task, calm).priority == "low"
    _press(task, calm, status=409)                     # теперь «не ниже высокого» не сходится


# ── подзадачи ───────────────────────────────────────────────────────────

def test_subtasks_inherit_the_card_and_the_parent_hears_when_all_are_done(org):
    parent = assigned_task(org.it, EMP_IT, priority="high", summary="Смета")
    split = _button(org, [{"type": "create_subtask", "summary": "Часть — {cardname}",
                           "assign": "same", "due_in_days": 2}], name="Разбить")
    _press(parent, split)
    child = Task.objects.get(parent=parent)
    assert (child.department_id, child.priority, child.summary) == (org.it.id, "high", "Часть — Смета")
    assert child.due_date == context.today() + timedelta(days=2)
    assert set(TaskAssignee.objects.filter(task=child).values_list("user_id", flat=True)) == {EMP_IT}
    second = make_task(department_id=org.it.id, parent=parent, status=Status.TODO)

    open_check = _button(org, [{"type": "add_label", "label_id": label("Есть открытые").pk}],
                         [{"type": "has_open_subtasks"}], name="Открытые")
    _press(parent, open_check)
    done_rule = add_rule(dept_board(org.it), {"type": "subtasks_completed"},
                         [{"type": "comment", "text": "Все подзадачи готовы"}], name="Подзадачи")
    _status(child, Status.IN_PROGRESS)
    _status(child, Status.DONE)
    assert statuses(done_rule) == []                   # вторая ещё открыта
    _status(second, Status.CANCELLED)
    assert statuses(done_rule) == ["ok"]
    assert TaskComment.objects.filter(task=parent, body="Все подзадачи готовы").exists()
    _press(parent, open_check, status=409)             # открытых больше нет


def test_only_cancelled_subtasks_do_not_complete_the_parent(org):
    parent = assigned_task(org.it, EMP_IT)
    child = make_task(department_id=org.it.id, parent=parent, status=Status.TODO)
    done_rule = add_rule(dept_board(org.it), {"type": "subtasks_completed"},
                         [{"type": "comment", "text": "Готово"}], name="Подзадачи")
    _status(child, Status.CANCELLED)
    assert statuses(done_rule) == []


# ── «застряла» ──────────────────────────────────────────────────────────

def test_in_column_for_counts_calendar_and_working_days(org, monkeypatch):
    task = assigned_task(org.it, EMP_IT, status=Status.BLOCKED)
    TaskActivity.objects.create(task=task, actor_id=EMP_IT, field_name="status",
                                old_value="in_progress", new_value="blocked")
    TaskActivity.objects.filter(task=task).update(created_at=datetime(2026, 11, 2, 12, 0, tzinfo=ALMATY))
    _on(monkeypatch, date(2026, 11, 13))              # пт: 11 календарных, 9 рабочих дней
    flag = {"type": "add_label", "label_id": label("Застряла (S4c)").pk}
    _press(task, _button(org, [flag], [{"type": "in_column_for", "days": 10}], name="Календарь"))
    _press(task, _button(org, [flag], [{"type": "in_column_for", "days": 11}], name="11"), status=409)
    _press(task, _button(org, [flag], [{"type": "in_column_for", "days": 8, "working": True}],
                         name="Рабочие 8"))
    _press(task, _button(org, [flag], [{"type": "in_column_for", "days": 9, "working": True}],
                         name="Рабочие 9"), status=409)


def test_idle_for_ignores_automation_but_not_people(org, monkeypatch):
    task = assigned_task(org.it, EMP_IT)
    long_ago = datetime(2026, 11, 2, 12, 0, tzinfo=ALMATY)
    Task.objects.filter(pk=task.pk).update(created_at=long_ago)
    TaskComment.objects.create(task=task, author_id=None, body="Напоминание", via_rule_id=1)
    _on(monkeypatch, date(2026, 11, 13))
    idle = _button(org, [{"type": "add_label", "label_id": label("Без движения").pk}],
                   [{"type": "idle_for", "days": 7}], name="Без движения")
    _press(task, idle)                                 # комментарий автоматизации — не движение
    task.labels.clear()
    TaskActivity.objects.filter(task=task).delete()    # нажатие кнопки — правка автоматизации
    human = TaskComment.objects.create(task=task, author_id=EMP_IT, body="Делаю")
    TaskComment.objects.filter(pk=human.pk).update(
        created_at=datetime(2026, 11, 13, 9, 0, tzinfo=ALMATY))
    _press(task, idle, status=409)                     # человек написал сегодня


# ── кем сделано ─────────────────────────────────────────────────────────

def test_actor_role_lets_only_the_supervisor_close(org):
    add_rule(dept_board(org.it), {"type": "moved", "to_status": "done"},
             [{"type": "block", "message": "Принимает руководитель задачи"}],
             [{"type": "actor_role", "role": "supervisor", "negate": True}], name="Приёмка")
    task = assigned_task(org.it, EMP_IT, status=Status.IN_PROGRESS, supervisor_id=HEAD_IT)
    response = patch_json(Client(), f"{BASE}/tasks/{task.pk}/", {"status": "done"}, **as_user(EMP_IT))
    assert response.status_code == 409 and response.json()["detail"] == "Принимает руководитель задачи"
    response = patch_json(Client(), f"{BASE}/tasks/{task.pk}/", {"status": "done"}, **as_user(HEAD_IT))
    assert response.status_code == 200, response.content


# ── уведомить по роли ───────────────────────────────────────────────────

def test_notify_roles_reaches_roles_but_not_the_initiator_or_strangers(org):
    task = assigned_task(org.it, EMP_IT, supervisor_id=EMP_DEV)       # автор — HEAD_IT
    _press(task, _button(org, [{"type": "notify_roles",
                                "roles": ["assignees", "supervisor", "author", "board_admins"],
                                "text": "Проверьте смету"}]))
    # Нажавший (исполнитель) не уведомляется; HEAD_IT — и автор, и глава отдела.
    assert _recipients("Проверьте смету") == {EMP_DEV, HEAD_IT}
    gone = assigned_task(org.it, EMP_IT, supervisor_id=STRANGER)
    rule = _button(org, [{"type": "notify_roles", "roles": ["supervisor"], "text": "Никому"}],
                   name="Руководителю")
    _press(gone, rule)
    assert _recipients("Никому") == set()
    rule.refresh_from_db()
    assert rule.enabled and not rule.broken_reason   # ушедший адресат правило не ломает


# ── полное «создать задачу» ─────────────────────────────────────────────

def test_create_task_with_people_due_labels_checklist_and_unique(org):
    urgent = label("Срочно (S4c)")
    BoardSettings.objects.update_or_create(
        board_kind="department", board_id=org.it.id,
        defaults={"checklist_templates": [{"id": "tpl1", "title": "Проверка", "items": ["Раз", "Два"]}]})
    button = _button(org, [{"type": "create_task", "summary": "Отчёт: {cardname}",
                            "description": "Срок карточки {duedate}", "assignee_ids": [EMP_DEV],
                            "due_in_days": 3, "label_ids": [urgent.pk], "template_id": "tpl1",
                            "priority": "high", "unique": True}], name="Отчёт")
    task = assigned_task(org.it, EMP_IT, summary="Смета")
    _press(task, button)
    created = Task.objects.get(summary="Отчёт: Смета")
    assert (created.department_id, created.priority) == (org.it.id, "high")
    assert created.due_date == context.today() + timedelta(days=3)
    assert set(TaskAssignee.objects.filter(task=created).values_list("user_id", flat=True)) == {EMP_DEV}
    assert set(created.labels.values_list("pk", flat=True)) == {urgent.pk}
    checklist = TaskChecklist.objects.get(task=created)
    assert checklist.title == "Проверка"
    assert list(checklist.items.order_by("position").values_list("text", flat=True)) == ["Раз", "Два"]
    _press(task, button)                               # такая уже есть — вторую не создаёт
    assert Task.objects.filter(summary="Отчёт: Смета").count() == 1


# ── чек-листы ───────────────────────────────────────────────────────────

def test_remove_checked_items_and_checklists(org):
    task = assigned_task(org.it, EMP_IT)
    first = checklist_service.add_checklist(task, "Чек-лист", ["Раз", "Два"], EMP_IT)
    checklist_service.add_checklist(task, "Этапы", ["Старт"], EMP_IT)
    checklist_service.set_item_done(task, first.items.get(text="Раз"), True, EMP_IT)
    _press(task, _button(org, [{"type": "remove_checked_items"}], name="Убрать отмеченные"))
    assert list(first.items.values_list("text", flat=True)) == ["Два"]
    _press(task, _button(org, [{"type": "remove_checklist", "title": "этапы"}], name="Убрать этапы"))
    assert list(TaskChecklist.objects.filter(task=task).values_list("title", flat=True)) == ["Чек-лист"]
    _press(task, _button(org, [{"type": "remove_checklist"}], name="Убрать все"))
    assert not TaskChecklist.objects.filter(task=task).exists()


# ── даты ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize(("today", "mode", "expected"), [
    (date(2026, 11, 6), "next_workday", date(2026, 11, 9)),     # пт → пн
    (date(2026, 11, 4), "end_of_week", date(2026, 11, 6)),      # ср → пт этой недели
    (date(2026, 11, 7), "end_of_week", date(2026, 11, 13)),     # сб → пт следующей
    (date(2026, 11, 4), "end_of_month", date(2026, 11, 30)),    # 30.11.2026 — понедельник
])
def test_due_modes_follow_the_production_calendar(org, monkeypatch, today, mode, expected):
    _on(monkeypatch, today)
    task = assigned_task(org.it, EMP_IT)
    assert _press(task, _button(org, [{"type": "set_due", "mode": mode}])).due_date == expected


def test_has_start_condition(org):
    task = assigned_task(org.it, EMP_IT)
    started = _button(org, [{"type": "clear_start"}], [{"type": "has_start"}], name="Начато")
    _press(task, started, status=409)
    Task.objects.filter(pk=task.pk).update(start_date=context.today())
    assert _press(task, started).start_date is None


# ── шаблон HTQ ──────────────────────────────────────────────────────────

def test_htq_done_check_tells_author_and_supervisor_not_the_one_who_submitted(org):
    presets.apply(dept_board(org.it), "htq_process", HEAD_IT)
    task = assigned_task(org.it, EMP_IT, status=Status.IN_PROGRESS, supervisor_id=EMP_DEV)
    submit = AutomationRule.objects.get(board_id=org.it.id, preset_key="htq.submit")
    assert _press(task, submit).status == Status.DONE
    assert _recipients("сдана — проверьте") == {HEAD_IT, EMP_DEV}


def test_htq_blocked_stuck_reminds_the_supervisor_after_five_working_days(org, monkeypatch):
    presets.apply(dept_board(org.it), "htq_process", HEAD_IT)
    rule = AutomationRule.objects.get(board_id=org.it.id, preset_key="htq.blocked_stuck")
    task = assigned_task(org.it, EMP_IT, status=Status.BLOCKED, supervisor_id=EMP_DEV)
    TaskActivity.objects.create(task=task, actor_id=EMP_IT, field_name="status",
                                old_value="in_progress", new_value="blocked")
    TaskActivity.objects.filter(task=task).update(created_at=datetime(2026, 11, 2, 12, 0, tzinfo=ALMATY))
    _on(monkeypatch, date(2026, 11, 9))               # пн: пятый рабочий день — ещё рано
    scheduled.run_cards(rule, scheduled.column_tasks(rule), actor_id=None, event_type="schedule")
    assert _recipients("больше 5 рабочих дней") == set()
    _on(monkeypatch, date(2026, 11, 10))              # вт: шестой
    scheduled.run_cards(rule, scheduled.column_tasks(rule), actor_id=None, event_type="schedule")
    assert _recipients("больше 5 рабочих дней") == {EMP_DEV}


def test_htq_reminder_and_escalation_are_due_commands():
    rules = {key: (kind, trigger) for key, kind, _name, _icon, trigger, _c, _a
             in presets._automations(1, 2, 3, "t")}
    assert rules["htq.due_reminder"] == (AutomationKind.DUE,
                                         {"type": "due", "offset_days": -1, "working": True})
    assert rules["htq.overdue_escalation"] == (AutomationKind.DUE,
                                               {"type": "due", "offset_days": 3, "working": True})
