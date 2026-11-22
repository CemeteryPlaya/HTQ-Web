"""Действия автоматизации поверх сервисов задач (этап S4; каталог — ``catalog``).

Действия идут по порядку; сбой любого — сбой правила: движок откатывает его
целиком. Права не проверяются (K-39): сервисы зовутся внутренним путём
(``scope=None``) от имени актора исполнения — у правила «Автоматизация»
(``None``), у кнопки — нажавший. Их правки отдают события сами — цепочку
продолжает движок. Действия уровня доски (кнопка доски и расписание без
карточек) работают без задачи: создать задачу, сортировать колонку,
уведомить.
"""

from __future__ import annotations

import random
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

from apps.companies import interface as companies
from apps.refdata import interface as refdata
from htqweb.errors import DomainError
from htqweb.tenancy.context import current_company_or_none

from ... import schemas
from ...models import (TERMINAL_STATUSES, TRANSITIONS, AutomationRule, BoardField, BoardFieldType,
                       BoardKind, BoardSettings, Label, Priority, Task, TaskAssignee,
                       TaskChecklist, TaskChecklistItem, TaskFieldValue)
from .. import board_fields
from .. import board_service
from .. import checklist_service
from .. import hydration
from .. import task_content_service
from .. import task_notify
from .. import task_service
from . import context
from . import refs
from .context import ChainLimit, Running
from .refs import RefMissing


class ActionError(DomainError):
    def __init__(self, message: str):
        super().__init__("automation_action_failed", message, status=422)


class _Ctx:
    def __init__(self, rule, task: Task | None, event, now: Running | None):
        self.rule = rule
        self.task = task
        self.event = event
        # Кто действует (журнал, уведомления) и кто сделал событие.
        self.actor = now.actor_id if now is not None else None
        self.event_actor = event.actor_id if event is not None else None
        self.board = board_service.board_for(rule.board_kind, rule.board_id)

    def fresh(self) -> Task:
        self.task.refresh_from_db()
        return self.task


# ── общее ───────────────────────────────────────────────────────────────

def _status_label(status: str) -> str:
    return task_notify.STATUS_LABELS.get(status, status)


def render(ctx: _Ctx, template: str) -> str:
    """Переменные: ``{cardname}``, ``{username}``, ``{date}``, ``{duedate}``."""
    task = ctx.task
    who = ctx.event_actor
    name = (hydration.user_name(hydration.user_briefs([who]), who) if who else None) \
        or "Автоматизация"
    due = task.due_date.strftime("%d.%m.%Y") if task is not None and task.due_date else ""
    return (template.replace("{cardname}", task.summary if task is not None else "")
            .replace("{username}", name)
            .replace("{date}", context.today().strftime("%d.%m.%Y"))
            .replace("{duedate}", due)).strip()


def _update(ctx: _Ctx, **changes) -> None:
    task_service.update_task(ctx.task.pk, schemas.TaskUpdate(**changes), user_id=ctx.actor,
                             scope=None)
    ctx.fresh()


def _set_status(ctx: _Ctx, target: str) -> bool:
    task = ctx.fresh()
    if task.status == target:
        return False
    if target not in TRANSITIONS.get(task.status, frozenset()):
        raise ActionError(f"Из колонки «{_status_label(task.status)}» в «{_status_label(target)}» "
                          "перенести нельзя")
    _update(ctx, status=target)
    return True


def _add_days(start: date, days: int, working: bool) -> date:
    """Через ``days`` дней (рабочих — по производственному календарю РК)."""
    if not working:
        return start + timedelta(days=days)
    step = 1 if days >= 0 else -1
    current, left = start, abs(days)
    while left:
        current += timedelta(days=step)
        if refdata.is_working_day(current):
            left -= 1
    return current


def _field(ctx: _Ctx, field_id: int) -> BoardField:
    field = BoardField.objects.filter(pk=field_id).first()
    if field is None:
        raise RefMissing("удалено поле из действия")
    if (field.board_kind, field.board_id) not in board_fields.home_board_keys(ctx.task):
        raise ActionError(f"Поле «{field.name}» не с доски этой задачи")
    return field


def _field_value(ctx: _Ctx, field: BoardField):
    row = TaskFieldValue.objects.filter(task=ctx.task, field=field).first()
    return board_fields.value_json(field, row)


def _store(ctx: _Ctx, field: BoardField, raw) -> None:
    value = board_fields.parse_value(field, raw)
    board_fields.store_value(ctx.task, field, value, ctx.actor)


# ── перемещение ─────────────────────────────────────────────────────────

def _move(ctx: _Ctx, action: dict) -> dict:
    _set_status(ctx, action["status"])
    board_service.place(ctx.board, ctx.fresh(), action.get("position", "bottom"))
    return {"to": action["status"]}


def _reposition(ctx: _Ctx, action: dict) -> dict:
    board_service.place(ctx.board, ctx.fresh(), action.get("position", "top"))
    return {}


def _cancel(ctx: _Ctx, action: dict) -> dict:
    _set_status(ctx, "cancelled")
    return {}


def _complete(ctx: _Ctx, action: dict) -> dict:
    _set_status(ctx, "done")
    return {}


# ── метки ───────────────────────────────────────────────────────────────

def _labels(ctx: _Ctx) -> set[int]:
    return set(ctx.task.labels.values_list("pk", flat=True))


def _add_label(ctx: _Ctx, action: dict) -> dict:
    _require_label(action["label_id"])
    labels = _labels(ctx)
    if action["label_id"] not in labels:
        _update(ctx, label_ids=sorted(labels | {action["label_id"]}))
    return {}


def _require_label(label_id: int) -> None:
    if not Label.objects.filter(pk=label_id).exists():
        raise RefMissing("удалена метка из действия")


def _remove_label(ctx: _Ctx, action: dict) -> dict:
    _require_label(action["label_id"])
    labels = _labels(ctx)
    if action["label_id"] in labels:
        _update(ctx, label_ids=sorted(labels - {action["label_id"]}))
    return {}


def _remove_all_labels(ctx: _Ctx, action: dict) -> dict:
    if _labels(ctx):
        _update(ctx, label_ids=[])
    return {}


# ── задачи ──────────────────────────────────────────────────────────────

def _board_home(ctx: _Ctx) -> dict:
    if ctx.rule.board_kind == BoardKind.DEPARTMENT:
        return {"department_id": ctx.rule.board_id}
    return {"project_id": ctx.rule.board_id}


def _count_created() -> None:
    """Предел новых задач за цепочку (спецификация §4)."""
    chain = context.current()
    if chain is None:
        return
    chain.created += 1
    if chain.created > context.MAX_CREATED:
        raise ChainLimit(f"больше {context.MAX_CREATED} новых задач за цепочку")


def _created(ctx: _Ctx, created: Task) -> dict:
    """Новая задача — на доску правила; само правило на ней уже не сработает:
    «создана → создать задачу» иначе плодило бы задачи."""
    chain = context.current()
    if chain is not None:
        chain.executed.add((ctx.rule.pk, created.pk))
    board_service.place_new(ctx.board, created)
    return {"task_id": created.pk, "key": created.key}


def _due_in(action: dict) -> date | None:
    """Срок новой задачи — через N дней от сегодня (этап S4c)."""
    days = action.get("due_in_days")
    return None if days is None else _add_days(context.today(), days, action.get("due_working", False))


def _template(ctx: _Ctx, template_id: str) -> dict:
    """Шаблон чек-листа доски автоматизации; удалён — поломка (§10)."""
    row = BoardSettings.objects.filter(board_kind=ctx.rule.board_kind,
                                       board_id=ctx.rule.board_id).first()
    template = next((item for item in board_fields.templates_of(row)
                     if item["id"] == template_id), None)
    if template is None:
        raise RefMissing("удалён шаблон чек-листа из действия")
    return template


def _open_twin(ctx: _Ctx, summary: str) -> bool:
    """На доске автоматизации уже есть незавершённая задача с таким
    названием — «только если такой ещё нет» (как «unique» в Trello)."""
    rows = Task.objects.filter(is_deleted=False, summary__iexact=summary.strip()).exclude(
        status__in=TERMINAL_STATUSES)
    if ctx.rule.board_kind == BoardKind.DEPARTMENT:
        return rows.filter(department_id=ctx.rule.board_id).exists()
    return rows.filter(project_id=ctx.rule.board_id).exists()


def _crew_of(user_ids) -> list:
    return [schemas.AssigneeAssignment(user_id=uid, role="primary" if index == 0 else "collaborator")
            for index, uid in enumerate(dict.fromkeys(user_ids))]


def _create_task(ctx: _Ctx, action: dict) -> dict:
    summary = render(ctx, action["summary"])[:500] or "Задача"
    if action.get("unique") and _open_twin(ctx, summary):
        return {"skipped": "exists"}
    people = action.get("assignee_ids") or []
    _require_members(people)
    labels = action.get("label_ids") or []
    for label_id in labels:
        _require_label(label_id)
    template = _template(ctx, action["template_id"]) if action.get("template_id") else None
    _count_created()
    reporter = ctx.event_actor or ctx.rule.created_by
    created = task_service.create_task(
        schemas.TaskCreate(summary=summary,
                           description=render(ctx, action.get("description") or "")[:10000],
                           status=action.get("status", "todo"), reporter_id=reporter,
                           priority=action.get("priority") or Priority.MEDIUM,
                           assignees=_crew_of(people), label_ids=sorted(set(labels)),
                           due_date=_due_in(action), **_board_home(ctx)),
        user_id=reporter, scope=None)
    if template is not None:
        checklist_service.add_checklist(created, template["title"], template["items"], ctx.actor)
    return _created(ctx, created)


def _create_subtask(ctx: _Ctx, action: dict) -> dict:
    """Подзадача карточки (этап S4c): родитель — карточка; отдел, проект,
    объект и приоритет — её же, поэтому домашние доски у них общие."""
    parent = ctx.fresh()
    assign = action.get("assign", "none")
    if assign == "same":
        crew = [schemas.AssigneeAssignment(user_id=uid, role=role) for uid, role in _crew(ctx)]
    elif assign == "actor" and ctx.event_actor:
        crew = _crew_of([ctx.event_actor])
    else:
        crew = []
    template = _template(ctx, action["template_id"]) if action.get("template_id") else None
    _count_created()
    reporter = ctx.event_actor or ctx.rule.created_by
    created = task_service.create_task(
        schemas.TaskCreate(summary=render(ctx, action["summary"])[:500] or "Подзадача",
                           status=action.get("status", "todo"), reporter_id=reporter,
                           parent_id=parent.pk, department_id=parent.department_id,
                           project_id=parent.project_id, site_id=parent.site_id,
                           priority=parent.priority, assignees=crew, due_date=_due_in(action)),
        user_id=reporter, scope=None)
    if template is not None:
        checklist_service.add_checklist(created, template["title"], template["items"], ctx.actor)
    return _created(ctx, created)


def _copy_task(ctx: _Ctx, action: dict) -> dict:
    _count_created()
    source = ctx.fresh()
    reporter = ctx.event_actor or ctx.rule.created_by
    created = task_service.create_task(
        schemas.TaskCreate(summary=render(ctx, action.get("summary") or "{cardname}")[:500]
                           or source.summary,
                           description=source.description, status=action.get("status", "todo"),
                           reporter_id=reporter, department_id=source.department_id,
                           project_id=source.project_id, priority=source.priority,
                           label_ids=sorted(_labels(ctx))),
        user_id=reporter, scope=None)
    for checklist in TaskChecklist.objects.filter(task=source).order_by("position", "id"):
        items = list(checklist.items.order_by("position", "id").values_list("text", flat=True))
        checklist_service.add_checklist(created, checklist.title, items, ctx.actor)
    return _created(ctx, created)


# ── даты ────────────────────────────────────────────────────────────────

def _set_due(ctx: _Ctx, action: dict) -> dict:
    today = context.today()
    mode = action.get("mode", "in_days")
    if mode == "today":
        due = today
    elif mode == "in_days":
        due = _add_days(today, action.get("days", 0), action.get("working", False))
    elif mode == "next_workday":
        due = _add_days(today, 1, True)
    elif mode in ("end_of_week", "end_of_month"):
        due = _period_end(today, mode)
    else:
        field = _field(ctx, action["field_id"])
        value = _field_value(ctx, field)
        if not value:
            raise ActionError(f"Поле «{field.name}» пустое — срок взять неоткуда")
        due = date.fromisoformat(value)
    _update(ctx, due_date=due)
    return {"due": due.isoformat()}


def _period_bounds(day: date, mode: str) -> tuple[date, date]:
    if mode == "end_of_week":
        first = day - timedelta(days=day.weekday())
        return first, first + timedelta(days=6)
    first = day.replace(day=1)
    return first, (first + timedelta(days=32)).replace(day=1) - timedelta(days=1)


def _period_end(today: date, mode: str) -> date:
    """Последний рабочий день недели или месяца (производственный календарь);
    прошёл или рабочих дней не осталось — того же следующего периода."""
    first, last = _period_bounds(today, mode)
    for _attempt in range(3):
        day = last
        while day >= max(first, today):
            if refdata.is_working_day(day):
                return day
            day -= timedelta(days=1)
        first, last = _period_bounds(last + timedelta(days=1), mode)
    return last


def _shift_due(ctx: _Ctx, action: dict) -> dict:
    task = ctx.fresh()
    if task.due_date is None:
        raise ActionError("У задачи нет срока — сдвигать нечего")
    due = _add_days(task.due_date, action["days"], action.get("working", False))
    _update(ctx, due_date=due)
    return {"due": due.isoformat()}


def _clear_due(ctx: _Ctx, action: dict) -> dict:
    if ctx.fresh().due_date is not None:
        _update(ctx, due_date=None)
    return {}


def _set_start_today(ctx: _Ctx, action: dict) -> dict:
    _update(ctx, start_date=context.today())
    return {}


def _clear_start(ctx: _Ctx, action: dict) -> dict:
    if ctx.fresh().start_date is not None:
        _update(ctx, start_date=None)
    return {}


# ── чек-листы ───────────────────────────────────────────────────────────

def _same(left: str | None, right: str | None) -> bool:
    return (left or "").strip().casefold() == (right or "").strip().casefold()


def _add_checklist(ctx: _Ctx, action: dict) -> dict:
    items = _template(ctx, action["template_id"])["items"] if action.get("template_id") else []
    checklist = checklist_service.add_checklist(ctx.task, action["title"], items, ctx.actor)
    return {"checklist_id": checklist.pk}


def _checklists(ctx: _Ctx, title: str | None):
    rows = TaskChecklist.objects.filter(task=ctx.task).order_by("position", "id")
    return [row for row in rows if title is None or _same(row.title, title)]


def _matching_items(ctx: _Ctx, action: dict) -> list[TaskChecklistItem]:
    lists = _checklists(ctx, action.get("checklist_title"))
    return [item for item in TaskChecklistItem.objects.select_related("checklist")
            .filter(checklist__in=lists).order_by("checklist__position", "position", "id")
            if _same(item.text, action["text"])]


def _add_item(ctx: _Ctx, action: dict) -> dict:
    title = action.get("checklist_title")
    lists = _checklists(ctx, title)
    # Чек-листа с таким названием нет — заводится (у Trello без него
    # действие бессмысленно).
    checklist = lists[0] if lists else checklist_service.add_checklist(
        ctx.task, title or "Чек-лист", [], ctx.actor)
    checklist_service.add_item_to(ctx.task, checklist, action["text"], ctx.actor)
    return {}


def _set_items(ctx: _Ctx, items, done: bool) -> dict:
    for item in items:
        checklist_service.set_item_done(ctx.task, item, done, ctx.actor)
    return {"items": len(items)}


def _check_item(ctx: _Ctx, action: dict) -> dict:
    return _set_items(ctx, _matching_items(ctx, action), True)


def _uncheck_item(ctx: _Ctx, action: dict) -> dict:
    return _set_items(ctx, _matching_items(ctx, action), False)


def _all_items(ctx: _Ctx, done: bool) -> list[TaskChecklistItem]:
    return list(TaskChecklistItem.objects.select_related("checklist")
                .filter(checklist__task=ctx.task, is_done=not done)
                .order_by("checklist__position", "position", "id"))


def _check_all(ctx: _Ctx, action: dict) -> dict:
    return _set_items(ctx, _all_items(ctx, True), True)


def _reset_all(ctx: _Ctx, action: dict) -> dict:
    return _set_items(ctx, _all_items(ctx, False), False)


def _remove_item(ctx: _Ctx, action: dict) -> dict:
    items = _matching_items(ctx, action)
    for item in items:
        checklist_service.remove_item(ctx.task, item, ctx.actor)
    return {"items": len(items)}


def _remove_checklist(ctx: _Ctx, action: dict) -> dict:
    rows = _checklists(ctx, action.get("title"))
    for row in rows:
        checklist_service.remove_checklist(ctx.task, row, ctx.actor)
    return {"checklists": len(rows)}


def _remove_checked_items(ctx: _Ctx, action: dict) -> dict:
    items = list(TaskChecklistItem.objects.select_related("checklist")
                 .filter(checklist__in=_checklists(ctx, action.get("checklist_title")), is_done=True)
                 .order_by("checklist__position", "position", "id"))
    for item in items:
        checklist_service.remove_item(ctx.task, item, ctx.actor)
    return {"items": len(items)}


# ── участники ───────────────────────────────────────────────────────────

def _crew(ctx: _Ctx) -> list[tuple[int, str]]:
    task = ctx.fresh()
    rows = [(row.user_id, row.role) for row in
            TaskAssignee.objects.filter(task=task).order_by("assigned_at", "user_id")]
    if task.assignee_id and all(uid != task.assignee_id for uid, _role in rows):
        rows.insert(0, (task.assignee_id, "primary"))
    return rows


def _replace_crew(ctx: _Ctx, crew: list[tuple[int, str]]) -> None:
    if crew and all(role != "primary" for _uid, role in crew):
        crew = [(crew[0][0], "primary")] + crew[1:]
    task_service.replace_assignees(
        ctx.task.pk, [schemas.AssigneeAssignment(user_id=uid, role=role) for uid, role in crew],
        actor_id=ctx.actor)
    ctx.fresh()


def _require_members(user_ids) -> None:
    """Человек из настроек автоматизации больше не работает в компании —
    поломка (решение L-01), а не назначение ушедшего."""
    slug = current_company_or_none()
    if not slug:
        return
    members = set(companies.active_member_ids(slug))
    if gone := [uid for uid in user_ids if uid not in members]:
        people = ", ".join(task_notify.person_name(uid) for uid in gone)
        raise RefMissing(f"больше не работает в компании: {people}")


def _add_person(ctx: _Ctx, user_id: int | None) -> dict:
    if not user_id:
        return {"skipped": "нет человека"}
    crew = _crew(ctx)
    if any(uid == user_id for uid, _role in crew):
        return {}
    _replace_crew(ctx, crew + [(user_id, "primary" if not crew else "collaborator")])
    return {"user_id": user_id}


def _join_actor(ctx: _Ctx, action: dict) -> dict:
    return _add_person(ctx, ctx.event_actor)


def _add_assignee(ctx: _Ctx, action: dict) -> dict:
    _require_members([action["user_id"]])
    return _add_person(ctx, action["user_id"])


def _remove_assignee(ctx: _Ctx, action: dict) -> dict:
    crew = _crew(ctx)
    if any(uid == action["user_id"] for uid, _role in crew):
        _replace_crew(ctx, [(uid, role) for uid, role in crew if uid != action["user_id"]])
    return {}


def _remove_all_assignees(ctx: _Ctx, action: dict) -> dict:
    if _crew(ctx):
        _replace_crew(ctx, [])
    return {}


def _random_assignee(ctx: _Ctx, action: dict) -> dict:
    _require_members(action["user_ids"])
    return _add_person(ctx, random.choice(action["user_ids"]))


def _round_robin_assignee(ctx: _Ctx, action: dict) -> dict:
    """Следующий по кругу. Счётчик — в базе под блокировкой строки и в
    точке сохранения правила: откат правила откатывает и сдвиг, две цепочки
    разом не выберут одного человека."""
    people = action["user_ids"]
    _require_members(people)
    rule = AutomationRule.objects.select_for_update().get(pk=ctx.rule.pk)
    state = dict(rule.state or {})
    index = int(state.get("round_robin", -1)) + 1
    state["round_robin"] = index % len(people)
    AutomationRule.objects.filter(pk=rule.pk).update(state=state)
    ctx.rule.state = state
    return _add_person(ctx, people[index % len(people)])


def _set_supervisor(ctx: _Ctx, action: dict) -> dict:
    user_id = ctx.event_actor if action.get("who") == "actor" else action.get("user_id")
    if not user_id:
        return {"skipped": "нет человека"}
    if action.get("who") != "actor":
        _require_members([user_id])
    task_service.set_supervisor(ctx.task.pk, user_id, ctx.actor)
    return {"user_id": user_id}


def _watch_actor(ctx: _Ctx, action: dict) -> dict:
    if ctx.event_actor:
        task_service.add_watcher(ctx.task.pk, ctx.event_actor)
    return {}


# ── содержимое ──────────────────────────────────────────────────────────

def _rename(ctx: _Ctx, action: dict) -> dict:
    summary = render(ctx, action["summary"])[:500]
    if summary and summary != ctx.fresh().summary:
        _update(ctx, summary=summary)
    return {}


def _set_description(ctx: _Ctx, action: dict) -> dict:
    text = render(ctx, action.get("text", ""))
    current = ctx.fresh().description or ""
    if action.get("mode") == "append" and current:
        text = f"{current}\n\n{text}"
    _update(ctx, description=text[:10000])
    return {}


def _comment(ctx: _Ctx, action: dict) -> dict:
    # Комментарий и так уведомляет участников задачи (K-30): «@card» Trello
    # здесь лишь убирается из текста.
    body = render(ctx, action["text"]).replace("@card", "").strip()
    if not body:
        raise ActionError("Пустой комментарий")
    task_content_service.create_comment(ctx.task.pk, body, author_id=ctx.actor)
    return {}


def _notify(ctx: _Ctx, action: dict) -> dict:
    _require_members(action["user_ids"])
    text = render(ctx, action["text"])
    if ctx.task is not None:
        task_notify.automation_notice(ctx.task, ctx.actor, action["user_ids"], text)
    else:
        task_notify.board_notice(ctx.rule.board_kind, ctx.rule.board_id, ctx.actor,
                                 action["user_ids"], text)
    return {"people": len(action["user_ids"])}


def _role_people(ctx: _Ctx, roles) -> set[int]:
    """Адресаты «уведомить по роли» — по задаче сейчас (этап S4c)."""
    task = ctx.fresh()
    people: set = set()
    if "assignees" in roles:
        people.update(uid for uid, _role in _crew(ctx))
    if "supervisor" in roles:
        people.add(task.supervisor_id)
    if "author" in roles:
        people.add(task.reporter_id)
    if "watchers" in roles:
        people.update(task.watchers.values_list("user_id", flat=True))
    if "board_admins" in roles:
        people.update(refs.board_admin_ids(ctx.rule.board_kind, ctx.rule.board_id))
    people.discard(None)
    return people


def _notify_roles(ctx: _Ctx, action: dict) -> dict:
    """Ушедший из компании адресат просто не получает уведомления: людей в
    настройках нет, ломаться нечему (в отличие от «уведомить сотрудников»)."""
    people = _role_people(ctx, action["roles"])
    slug = current_company_or_none()
    if slug:
        people &= set(companies.active_member_ids(slug))
    if people:
        task_notify.automation_notice(ctx.task, ctx.actor, sorted(people), render(ctx, action["text"]))
    return {"people": len(people)}


def _set_priority(ctx: _Ctx, action: dict) -> dict:
    if ctx.fresh().priority != action["value"]:
        _update(ctx, priority=action["value"])
    return {}


# ── свои поля ───────────────────────────────────────────────────────────

def _set_field(ctx: _Ctx, action: dict) -> dict:
    field = _field(ctx, action["field_id"])
    mode = action.get("mode", "value")
    if mode == "today":
        raw = context.today().isoformat()
    elif mode == "in_days":
        raw = _add_days(context.today(), action.get("days", 0),
                        action.get("working", False)).isoformat()
    elif field.field_type == BoardFieldType.CHECKBOX:
        raw = bool(action.get("value"))
    else:
        raw = action.get("value")
    _store(ctx, field, raw)
    return {}


def _clear_field(ctx: _Ctx, action: dict) -> dict:
    board_fields.store_value(ctx.task, _field(ctx, action["field_id"]), None, ctx.actor)
    return {}


def _increment_field(ctx: _Ctx, action: dict) -> dict:
    field = _field(ctx, action["field_id"])
    try:
        current = Decimal(_field_value(ctx, field) or "0")
        result = current + Decimal(str(action["by"]))
    except InvalidOperation as exc:
        raise ActionError(f"Поле «{field.name}» — не число") from exc
    _store(ctx, field, format(result, "f"))
    return {}


def _shift_field_date(ctx: _Ctx, action: dict) -> dict:
    field = _field(ctx, action["field_id"])
    value = _field_value(ctx, field)
    if not value:
        raise ActionError(f"Поле «{field.name}» пустое — сдвигать нечего")
    _store(ctx, field, _add_days(date.fromisoformat(value), action["days"],
                                 action.get("working", False)).isoformat())
    return {}


# ── сортировка колонки ──────────────────────────────────────────────────

_PRIORITY_ORDER = {Priority.CRITICAL: 0, Priority.HIGH: 1, Priority.MEDIUM: 2,
                   Priority.LOW: 3, Priority.TRIVIAL: 4}


def _sort_column(ctx: _Ctx, action: dict) -> dict:
    by = action.get("by", "due")
    reverse = action.get("direction") == "desc"
    if by == "due":
        def key(task):
            return (task.due_date is None, task.due_date or date.max)
    elif by == "priority":
        def key(task):
            return _PRIORITY_ORDER.get(task.priority, 9)
    elif by == "title":
        def key(task):
            return task.summary.casefold()
    elif by == "created":
        def key(task):
            return task.created_at
    else:
        field = BoardField.objects.filter(pk=action["field_id"]).first()
        if field is None:
            raise ActionError("Поля из правила больше нет")

        def key(task):
            row = next((value for value in task.field_values.all()
                        if value.field_id == field.pk), None)
            value = board_fields.value_json(field, row)
            return (value in (None, False, ""), str(value or ""))
    count = board_service.sort_column(ctx.board, action["status"], key, reverse=reverse)
    return {"cards": count}


_HANDLERS = {
    "move": _move, "reposition": _reposition, "cancel": _cancel, "complete": _complete,
    "add_label": _add_label, "remove_label": _remove_label,
    "remove_all_labels": _remove_all_labels,
    "create_task": _create_task, "copy_task": _copy_task,
    "set_due": _set_due, "shift_due": _shift_due, "clear_due": _clear_due,
    "set_start_today": _set_start_today, "clear_start": _clear_start,
    "add_checklist": _add_checklist, "add_item": _add_item, "check_item": _check_item,
    "uncheck_item": _uncheck_item, "check_all": _check_all, "reset_all": _reset_all,
    "remove_item": _remove_item,
    "join_actor": _join_actor, "add_assignee": _add_assignee,
    "remove_assignee": _remove_assignee, "remove_all_assignees": _remove_all_assignees,
    "random_assignee": _random_assignee, "round_robin_assignee": _round_robin_assignee,
    "set_supervisor": _set_supervisor, "watch_actor": _watch_actor,
    "rename": _rename, "set_description": _set_description, "comment": _comment,
    "notify": _notify,
    "set_field": _set_field, "clear_field": _clear_field,
    "increment_field": _increment_field, "shift_field_date": _shift_field_date,
    "sort_column": _sort_column,
    # Этап S4c.
    "notify_roles": _notify_roles, "set_priority": _set_priority,
    "create_subtask": _create_subtask, "remove_checklist": _remove_checklist,
    "remove_checked_items": _remove_checked_items,
}


def run_all(rule, task: Task | None, event, now: Running | None) -> list[dict]:
    """Действия правила по порядку; итог каждого — для журнала запусков."""
    ctx = _Ctx(rule, task, event, now)
    results = []
    for action in rule.actions:
        handler = _HANDLERS.get(action.get("type"))
        if handler is None:
            raise ActionError(f"Неизвестное действие «{action.get('type')}»")
        if task is None and action["type"] not in ("create_task", "sort_column", "notify"):
            raise ActionError("Действие над карточкой — без карточки")
        if task is not None:
            ctx.fresh()
        results.append({"type": action["type"], **(handler(ctx, action) or {})})
    return results
