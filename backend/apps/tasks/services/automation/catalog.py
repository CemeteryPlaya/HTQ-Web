"""Каталог автоматизации: триггеры, условия, действия (этап S4, разбор Trello §3).

Каждый элемент — Pydantic-схема параметров с ключом ``type``. Из схем же
собирается ``GET automation/catalog`` для конструктора S5; фразы правил по
ключам строит фронт. ``validate`` проверяет автоматизацию целиком при
сохранении: вид и триггер согласованы, действия допустимы для вида, ссылки на
метки, свои поля и шаблоны чек-листов ЭТОЙ доски и на людей компании живые.
Ссылка, ставшая мёртвой после сохранения, — сбой правила в журнале запусков.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter, ValidationError, model_validator

from apps.companies import interface as companies
from htqweb.errors import DomainError
from htqweb.tenancy.context import current_company_or_none

from ...models import TRANSITIONS, AutomationKind, BoardField, BoardFieldType, BoardSettings, Label
from .. import board_fields
from .. import task_notify
from . import context

MAX_CONDITIONS = 20
MAX_ACTIONS = 20
MAX_PEOPLE = 50
#: Автоматизаций на доске (всех видов, включая выключенные).
AUTOMATION_LIMIT = 100
#: Карточек за один запуск команды или кнопки доски над колонкой.
CARDS_PER_RUN = 200

StatusKey = Literal["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"]
PriorityKey = Literal["critical", "high", "medium", "low", "trivial"]
Position = Literal["top", "bottom"]
FieldValue = Union[bool, int, float, str, None]
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class _Spec(BaseModel):
    model_config = {"extra": "forbid"}


def _need(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


# ── триггеры правил ─────────────────────────────────────────────────────

class CardCreated(_Spec):
    """Задача появилась на доске (в колонке X): создана, пришла с другой
    доски — перевод, смена отдела или проекта (спецификация логики §3) — или
    любым способом."""

    type: Literal["card_created"]
    how: Literal["created", "arrived", "any"] = "created"
    status: StatusKey | None = None


class Moved(_Spec):
    """Перенесена: из X, в Y, из X в Y или любой перенос."""

    type: Literal["moved"]
    from_status: StatusKey | None = None
    to_status: StatusKey | None = None

    @model_validator(mode="after")
    def _distinct(self) -> "Moved":
        _need(not self.from_status or self.from_status != self.to_status,
              "Колонки «из» и «в» совпадают")
        return self


class StatusMark(_Spec):
    """Отмечена выполненной (в «Готово»), снята отметка (из «Готово»), отменена."""

    type: Literal["completed", "uncompleted", "cancelled"]


class ColumnCount(_Spec):
    """В колонке стало ровно / больше / меньше N карточек."""

    type: Literal["column_count"]
    status: StatusKey
    op: Literal["eq", "gt", "lt"] = "eq"
    count: int = Field(..., ge=0, le=100000)


class LabelEvent(_Spec):
    type: Literal["label_added", "label_removed"]
    label_id: int | None = None


class AttachmentEvent(_Spec):
    # «Вложение удалено» нет: вложения задачи в платформе не удаляются.
    type: Literal["attachment_added"]


class AssigneeEvent(_Spec):
    type: Literal["assignee_added", "assignee_removed"]
    user_id: int | None = None


class SupervisorEvent(_Spec):
    type: Literal["supervisor_set", "supervisor_removed"]


class DueEvent(_Spec):
    """Срок поставлен (был пуст), перенесён (был другой), снят."""

    type: Literal["due_set", "due_changed", "due_removed"]


class ChecklistEvent(_Spec):
    type: Literal["checklist_added", "checklist_completed", "checklist_uncompleted"]
    title: str | None = Field(default=None, max_length=200)


class ItemEvent(_Spec):
    type: Literal["item_checked", "item_unchecked", "item_added"]
    text: str | None = Field(default=None, max_length=500)
    checklist_title: str | None = Field(default=None, max_length=200)


class CommentEvent(_Spec):
    type: Literal["comment_added"]
    match: Literal["any", "starts_with", "contains"] = "any"
    text: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def _text_for_match(self) -> "CommentEvent":
        _need(self.match == "any" or self.text.strip(), "Нужен текст для сравнения")
        return self


class FieldEvent(_Spec):
    """Своё поле: задано, очищено, равно значению, флажок отмечен или снят,
    число больше или меньше N."""

    type: Literal["field_changed"]
    field_id: int
    op: Literal["set", "cleared", "equals", "checked", "unchecked", "gt", "lt"] = "set"
    value: FieldValue = None


class FieldsFilledEvent(_Spec):
    type: Literal["fields_filled"]


class PriorityEvent(_Spec):
    """Приоритет изменён — на X или на любой (этап S4c)."""

    type: Literal["priority_changed"]
    to: PriorityKey | None = None


class SubtasksEvent(_Spec):
    """Все подзадачи завершены («Готово» или «Отменена»), и хотя бы одна
    выполнена: событие родителя, когда завершилась последняя открытая."""

    type: Literal["subtasks_completed"]


RuleTrigger = Annotated[Union[
    CardCreated, Moved, StatusMark, ColumnCount, LabelEvent, AttachmentEvent,
    AssigneeEvent, SupervisorEvent, DueEvent, ChecklistEvent, ItemEvent, CommentEvent,
    FieldEvent, FieldsFilledEvent, PriorityEvent, SubtasksEvent,
], Field(discriminator="type")]

#: Триггеры смены колонки — только у них есть «Запретить перенос» (K-38).
MOVE_TRIGGERS = frozenset({"moved", "completed", "uncompleted", "cancelled"})


# ── «триггеры» кнопок и команд ──────────────────────────────────────────

class CardsScope(_Spec):
    """Над какими карточками доски: колонка и условия автоматизации."""

    status: StatusKey | None = None


class CardButtonTrigger(_Spec):
    type: Literal["card_button"]


class BoardButtonTrigger(_Spec):
    """Кнопка на доске: ``cards`` — над карточками, без него — действия
    уровня доски (создать задачу, сортировать колонку, уведомить)."""

    type: Literal["board_button"]
    cards: CardsScope | None = None


class DueTrigger(_Spec):
    """За N дней до срока (``offset_days`` < 0), в день срока (0), через N
    дней после (> 0); дни календарные или рабочие."""

    type: Literal["due"]
    offset_days: int = Field(default=0, ge=-365, le=365)
    working: bool = False


class ScheduleTrigger(_Spec):
    """Каждый день, по будням, по дням недели (1 — понедельник), N-го числа
    месяца — в ЧЧ:ММ по Алматы."""

    type: Literal["schedule"]
    freq: Literal["daily", "weekdays", "weekly", "monthly"]
    weekdays: list[int] = Field(default_factory=list, max_length=7)
    day_of_month: int | None = Field(default=None, ge=1, le=31)
    time: str = "09:00"
    cards: CardsScope | None = None

    @model_validator(mode="after")
    def _shape(self) -> "ScheduleTrigger":
        _need(bool(_TIME.match(self.time)), "Время — ЧЧ:ММ")
        _need(all(1 <= day <= 7 for day in self.weekdays), "Дни недели — от 1 до 7")
        _need(self.freq != "weekly" or bool(self.weekdays), "Выберите дни недели")
        _need(self.freq != "monthly" or self.day_of_month is not None, "Выберите число месяца")
        return self


#: Тип триггера каждого вида автоматизации — один источник для адаптеров
#: ``TRIGGERS_BY_KIND`` и для сторожа полноты ``REF_PLACES`` (волна 4, AC-27).
TRIGGER_TYPES: dict[AutomationKind, type] = {
    AutomationKind.RULE: RuleTrigger,
    AutomationKind.CARD_BUTTON: CardButtonTrigger,
    AutomationKind.BOARD_BUTTON: BoardButtonTrigger,
    AutomationKind.DUE: DueTrigger,
    AutomationKind.SCHEDULE: ScheduleTrigger,
}

TRIGGERS_BY_KIND = {kind: TypeAdapter(trigger) for kind, trigger in TRIGGER_TYPES.items()}


# ── условия ─────────────────────────────────────────────────────────────

class InColumn(_Spec):
    type: Literal["in_column"]
    status: StatusKey
    negate: bool = False


class HasLabel(_Spec):
    type: Literal["has_label"]
    label_id: int
    negate: bool = False


class Assigned(_Spec):
    """Назначена: на кого-нибудь, ни на кого, на человека, только на него."""

    type: Literal["assigned"]
    who: Literal["anyone", "nobody", "user", "only_user"] = "anyone"
    user_id: int | None = None

    @model_validator(mode="after")
    def _user(self) -> "Assigned":
        _need(self.who not in ("user", "only_user") or self.user_id is not None,
              "Выберите человека")
        return self


class HasDue(_Spec):
    type: Literal["has_due"]
    negate: bool = False


class DueWindow(_Spec):
    type: Literal["due_window"]
    window: Literal["today", "overdue", "within_days", "this_week", "this_month"]
    days: int | None = Field(default=None, ge=1, le=365)
    negate: bool = False

    @model_validator(mode="after")
    def _days(self) -> "DueWindow":
        _need(self.window != "within_days" or self.days is not None, "Укажите число дней")
        return self


class ChecklistsState(_Spec):
    """Все чек-листы выполнены (есть пункты, и все отмечены) или есть
    невыполненный пункт."""

    type: Literal["checklists_complete", "checklists_incomplete"]


class HasChecklist(_Spec):
    type: Literal["has_checklist"]
    title: str = Field(..., min_length=1, max_length=200)
    negate: bool = False


class TextMatch(_Spec):
    """Название или описание: начинается с, содержит; описание — пустое."""

    type: Literal["title", "description"]
    match: Literal["starts_with", "contains", "empty"]
    text: str = Field(default="", max_length=500)
    negate: bool = False

    @model_validator(mode="after")
    def _shape(self) -> "TextMatch":
        _need(not (self.type == "title" and self.match == "empty"), "Название не бывает пустым")
        _need(self.match == "empty" or self.text.strip(), "Нужен текст для сравнения")
        return self


class FieldCondition(_Spec):
    type: Literal["field"]
    field_id: int
    op: Literal["set", "empty", "equals", "checked", "unchecked", "gt", "lt"] = "set"
    value: FieldValue = None


class FieldsFilledCondition(_Spec):
    type: Literal["fields_filled"]
    negate: bool = False


class ActorCondition(_Spec):
    """Кто сделал: конкретный человек, кто угодно кроме него, автоматизация,
    человек (не автоматизация)."""

    type: Literal["actor"]
    op: Literal["is", "is_not", "automation", "person"]
    user_id: int | None = None

    @model_validator(mode="after")
    def _user(self) -> "ActorCondition":
        _need(self.op not in ("is", "is_not") or self.user_id is not None, "Выберите человека")
        return self


class Stalled(_Spec):
    """«Застряла» (этап S4c): в текущей колонке дольше N дней — от последней
    смены статуса; без ручного движения N дней — от последней правки или
    комментария человека (правки автоматизации движением не считаются)."""

    type: Literal["in_column_for", "idle_for"]
    days: int = Field(..., ge=1, le=365)
    working: bool = False
    negate: bool = False


class ActorRole(_Spec):
    """Кем сделано — по роли в задаче: исполнитель, руководитель задачи,
    автор, глава отдела доски (владелец проекта). Правка автоматизации — ни
    одна роль."""

    type: Literal["actor_role"]
    role: Literal["assignee", "supervisor", "author", "board_admin"]
    negate: bool = False


class PriorityCondition(_Spec):
    """Приоритет равен, не равен, не ниже или не выше X."""

    type: Literal["priority"]
    op: Literal["is", "is_not", "at_least", "at_most"] = "is"
    value: PriorityKey


class TaskFlag(_Spec):
    """С датой начала; есть незавершённые подзадачи."""

    type: Literal["has_start", "has_open_subtasks"]
    negate: bool = False


Condition = Annotated[Union[
    InColumn, HasLabel, Assigned, HasDue, DueWindow, ChecklistsState, HasChecklist,
    TextMatch, FieldCondition, FieldsFilledCondition, ActorCondition, Stalled, ActorRole,
    PriorityCondition, TaskFlag,
], Field(discriminator="type")]


# ── действия ────────────────────────────────────────────────────────────

class MoveAction(_Spec):
    type: Literal["move"]
    status: StatusKey
    position: Position = "bottom"


class RepositionAction(_Spec):
    type: Literal["reposition"]
    position: Position = "top"


class PlainAction(_Spec):
    """Действие без параметров."""

    type: Literal["cancel", "complete", "remove_all_labels", "clear_due", "set_start_today",
                  "clear_start", "check_all", "reset_all", "join_actor", "remove_all_assignees",
                  "watch_actor"]


class BlockAction(_Spec):
    """Запретить перенос (K-38): ответ — 409 с этим текстом."""

    type: Literal["block"]
    message: str = Field(..., min_length=1, max_length=1000)


class LabelAction(_Spec):
    type: Literal["add_label", "remove_label"]
    label_id: int


class CreateTaskAction(_Spec):
    """Создать задачу в колонке доски автоматизации (название с переменными).
    Этап S4c: сразу с описанием, исполнителями, сроком через N дней, метками,
    чек-листом по шаблону доски и приоритетом; ``unique`` — не создавать,
    если на доске уже есть незавершённая задача с тем же названием."""

    type: Literal["create_task"]
    summary: str = Field(..., min_length=1, max_length=500)
    status: Literal["backlog", "todo"] = "todo"
    description: str = Field(default="", max_length=10000)
    assignee_ids: list[int] = Field(default_factory=list, max_length=MAX_PEOPLE)
    due_in_days: int | None = Field(default=None, ge=0, le=3650)
    due_working: bool = False
    label_ids: list[int] = Field(default_factory=list, max_length=20)
    template_id: str | None = Field(default=None, max_length=16)
    priority: PriorityKey | None = None
    unique: bool = False


class CopyTaskAction(_Spec):
    """Скопировать задачу (название, описание, метки, чек-листы) в колонку."""

    type: Literal["copy_task"]
    summary: str = Field(default="{cardname}", min_length=1, max_length=500)
    status: Literal["backlog", "todo"] = "todo"


class SetDueAction(_Spec):
    """Срок: сегодня, через N дней (рабочих или календарных), из своего
    поля-даты; этап S4c — следующий рабочий день, последний рабочий день
    недели или месяца (прошёл — следующей недели или месяца)."""

    type: Literal["set_due"]
    mode: Literal["today", "in_days", "field", "next_workday", "end_of_week",
                  "end_of_month"] = "in_days"
    days: int = Field(default=0, ge=0, le=3650)
    working: bool = False
    field_id: int | None = None

    @model_validator(mode="after")
    def _field(self) -> "SetDueAction":
        _need(self.mode != "field" or self.field_id is not None, "Выберите поле-дату")
        return self


class ShiftDueAction(_Spec):
    type: Literal["shift_due"]
    days: int = Field(..., ge=-3650, le=3650)
    working: bool = False

    @model_validator(mode="after")
    def _nonzero(self) -> "ShiftDueAction":
        _need(self.days != 0, "Сдвиг — не ноль дней")
        return self


class AddChecklistAction(_Spec):
    """Чек-лист по шаблону доски (пункты копируются) или пустой."""

    type: Literal["add_checklist"]
    title: str = Field(..., min_length=1, max_length=200)
    template_id: str | None = Field(default=None, max_length=16)


class ItemAction(_Spec):
    type: Literal["add_item", "check_item", "uncheck_item", "remove_item"]
    text: str = Field(..., min_length=1, max_length=500)
    checklist_title: str | None = Field(default=None, max_length=200)


class UserAction(_Spec):
    type: Literal["add_assignee", "remove_assignee"]
    user_id: int


class PickAssigneeAction(_Spec):
    """Назначить исполнителем случайного или следующего по очереди из списка."""

    type: Literal["random_assignee", "round_robin_assignee"]
    user_ids: list[int] = Field(..., min_length=1, max_length=MAX_PEOPLE)


class SupervisorAction(_Spec):
    type: Literal["set_supervisor"]
    who: Literal["user", "actor"] = "user"
    user_id: int | None = None

    @model_validator(mode="after")
    def _user(self) -> "SupervisorAction":
        _need(self.who != "user" or self.user_id is not None, "Выберите человека")
        return self


class RenameAction(_Spec):
    type: Literal["rename"]
    summary: str = Field(..., min_length=1, max_length=500)


class DescriptionAction(_Spec):
    type: Literal["set_description"]
    text: str = Field(default="", max_length=10000)
    mode: Literal["replace", "append"] = "replace"


class CommentAction(_Spec):
    """Комментарий; ``@card`` в тексте — уведомить участников задачи."""

    type: Literal["comment"]
    text: str = Field(..., min_length=1, max_length=5000)


class NotifyAction(_Spec):
    """Уведомить выбранных сотрудников (колокольчик, почта и Telegram — по
    их настройкам центра уведомлений)."""

    type: Literal["notify"]
    user_ids: list[int] = Field(..., min_length=1, max_length=MAX_PEOPLE)
    text: str = Field(..., min_length=1, max_length=1000)


class SetFieldAction(_Spec):
    """Своё поле: значение (у флажка — да или нет); у даты — сегодня или
    через N дней."""

    type: Literal["set_field"]
    field_id: int
    mode: Literal["value", "today", "in_days"] = "value"
    value: FieldValue = None
    days: int = Field(default=0, ge=0, le=3650)
    working: bool = False


class ClearFieldAction(_Spec):
    type: Literal["clear_field"]
    field_id: int


class IncrementFieldAction(_Spec):
    type: Literal["increment_field"]
    field_id: int
    by: float

    @model_validator(mode="after")
    def _nonzero(self) -> "IncrementFieldAction":
        _need(self.by != 0, "Шаг — не ноль")
        return self


class ShiftFieldDateAction(_Spec):
    type: Literal["shift_field_date"]
    field_id: int
    days: int = Field(..., ge=-3650, le=3650)
    working: bool = False

    @model_validator(mode="after")
    def _nonzero(self) -> "ShiftFieldDateAction":
        _need(self.days != 0, "Сдвиг — не ноль дней")
        return self


#: Роли «уведомить по роли»: адресаты считаются по задаче при запуске.
NOTIFY_ROLES = ("assignees", "supervisor", "author", "watchers", "board_admins")


class NotifyRolesAction(_Spec):
    """Уведомить по роли (этап S4c): исполнителей, руководителя задачи,
    автора, наблюдателей, главу отдела доски или владельца проекта. Людей в
    настройках нет — сменились люди, правило не ломается."""

    type: Literal["notify_roles"]
    roles: list[Literal["assignees", "supervisor", "author", "watchers", "board_admins"]] = Field(
        ..., min_length=1, max_length=len(NOTIFY_ROLES))
    text: str = Field(..., min_length=1, max_length=1000)

    @model_validator(mode="after")
    def _distinct(self) -> "NotifyRolesAction":
        _need(len(set(self.roles)) == len(self.roles), "Роли повторяются")
        return self


class SetPriorityAction(_Spec):
    type: Literal["set_priority"]
    value: PriorityKey


class CreateSubtaskAction(_Spec):
    """Подзадача карточки (этап S4c): родитель — карточка, отдел, проект,
    объект и приоритет — как у неё; исполнители — никто, как у карточки или
    тот, кто это сделал."""

    type: Literal["create_subtask"]
    summary: str = Field(..., min_length=1, max_length=500)
    status: Literal["backlog", "todo"] = "todo"
    assign: Literal["none", "same", "actor"] = "none"
    due_in_days: int | None = Field(default=None, ge=0, le=3650)
    due_working: bool = False
    template_id: str | None = Field(default=None, max_length=16)


class RemoveChecklistAction(_Spec):
    """Удалить чек-лист X; без названия — все чек-листы карточки."""

    type: Literal["remove_checklist"]
    title: str | None = Field(default=None, max_length=200)


class RemoveCheckedItemsAction(_Spec):
    """Удалить отмеченные пункты чек-листа X; без названия — всех."""

    type: Literal["remove_checked_items"]
    checklist_title: str | None = Field(default=None, max_length=200)


class SortColumnAction(_Spec):
    """Сортировать колонку доски (кнопка доски и расписание)."""

    type: Literal["sort_column"]
    status: StatusKey
    by: Literal["due", "priority", "title", "created", "field"] = "due"
    field_id: int | None = None
    direction: Literal["asc", "desc"] = "asc"

    @model_validator(mode="after")
    def _field(self) -> "SortColumnAction":
        _need(self.by != "field" or self.field_id is not None, "Выберите поле")
        return self


Action = Annotated[Union[
    MoveAction, RepositionAction, PlainAction, BlockAction, LabelAction, CreateTaskAction,
    CopyTaskAction, SetDueAction, ShiftDueAction, AddChecklistAction, ItemAction, UserAction,
    PickAssigneeAction, SupervisorAction, RenameAction, DescriptionAction, CommentAction,
    NotifyAction, SetFieldAction, ClearFieldAction, IncrementFieldAction, ShiftFieldDateAction,
    SortColumnAction, NotifyRolesAction, SetPriorityAction, CreateSubtaskAction,
    RemoveChecklistAction, RemoveCheckedItemsAction,
], Field(discriminator="type")]

_CONDITIONS = TypeAdapter(list[Condition])
_ACTIONS = TypeAdapter(list[Action])

#: Действия уровня доски — у кнопки доски и расписания без карточек.
BOARD_ACTIONS = frozenset({"create_task", "sort_column", "notify"})
#: Сортировка — только уровня доски: у карточки своей колонки нет смысла.
CARD_ONLY_EXCLUDED = frozenset({"sort_column", "block"})


# ── проверка автоматизации ──────────────────────────────────────────────

def _invalid(message: str, **details) -> DomainError:
    return DomainError("automation_invalid", message, status=422, details=details or None)


#: Тексты ошибок Pydantic по-русски: их видит администратор доски.
_MESSAGES = {
    "missing": "обязательное поле не заполнено",
    "extra_forbidden": "лишнее поле",
    "literal_error": "недопустимое значение",
    "enum": "недопустимое значение",
    "int_parsing": "нужно целое число", "int_type": "нужно целое число",
    "int_from_float": "нужно целое число",
    "float_parsing": "нужно число", "float_type": "нужно число",
    "bool_parsing": "нужно «да» или «нет»", "bool_type": "нужно «да» или «нет»",
    "string_type": "нужен текст",
    "string_too_short": "пустой текст",
    "string_too_long": "слишком длинный текст",
    "list_type": "нужен список",
    "too_short": "список пуст",
    "too_long": "слишком много элементов",
    "greater_than_equal": "значение меньше допустимого",
    "greater_than": "значение меньше допустимого",
    "less_than_equal": "значение больше допустимого",
    "less_than": "значение больше допустимого",
    "union_tag_invalid": "неизвестный тип",
    "union_tag_not_found": "не указан тип",
    "model_type": "нужен объект", "dict_type": "нужен объект",
}


def _message(error: dict) -> str:
    if error.get("type") == "value_error":
        return error.get("msg", "").removeprefix("Value error, ") or "неверное значение"
    return _MESSAGES.get(error.get("type"), "неверное значение")


def _parse(adapter: TypeAdapter, raw, where: str):
    try:
        return adapter.validate_python(raw)
    except ValidationError as exc:
        first = exc.errors()[0]
        place = ".".join(str(part) for part in first.get("loc", ()))
        raise _invalid(f"{where}: {_message(first)}",
                       path=f"{where}.{place}".rstrip(".")) from exc


def _is_card_scope(kind: str, trigger) -> bool:
    """Действия над карточкой (а не уровня доски)."""
    if kind in (AutomationKind.BOARD_BUTTON, AutomationKind.SCHEDULE):
        return trigger.cards is not None
    return True


class _Refs:
    """Ссылки автоматизации: проверяются одним запросом на вид ссылки."""

    def __init__(self, board):
        self.board = board
        self.labels: set[int] = set()
        self.fields: dict[int, list[tuple[str, object]]] = {}
        self.templates: set[str] = set()
        self.users: set[int] = set()

    def field(self, field_id: int, use: str, spec) -> None:
        self.fields.setdefault(field_id, []).append((use, spec))

    def check(self) -> None:
        if self.labels:
            known = set(Label.objects.filter(pk__in=self.labels).values_list("pk", flat=True))
            if missing := sorted(self.labels - known):
                raise _invalid("Метки нет — обновите доску", label_ids=missing)
        if self.fields:
            rows = {field.pk: field for field in BoardField.objects.filter(
                pk__in=list(self.fields), board_kind=self.board.kind, board_id=self.board.id)}
            if missing := sorted(set(self.fields) - set(rows)):
                raise _invalid("Поля нет на этой доске — обновите доску", field_ids=missing)
            for field_id, uses in self.fields.items():
                for use, spec in uses:
                    _check_field_use(rows[field_id], use, spec)
        if self.templates:
            row = BoardSettings.objects.filter(board_kind=self.board.kind,
                                               board_id=self.board.id).first()
            known = {item["id"] for item in board_fields.templates_of(row)}
            if missing := sorted(self.templates - known):
                raise _invalid("Шаблона чек-листа нет на этой доске", template_ids=missing)
        slug = current_company_or_none()
        if self.users and slug:
            members = set(companies.active_member_ids(slug))
            if missing := sorted(self.users - members):
                raise _invalid("Человек не работает в компании", user_ids=missing)


def _check_value(field: BoardField, value) -> None:
    try:
        parsed = board_fields.parse_value(field, value)
    except DomainError as exc:
        raise _invalid(f"Поле «{field.name}»: {exc.message}") from exc
    if parsed is None:
        raise _invalid(f"Поле «{field.name}»: нужно значение")


def _check_field_use(field: BoardField, use: str, spec) -> None:
    """Операция подходит к типу поля, значение — к его типу. ``use`` —
    trigger, condition, set, clear, increment, shift_date, due_from, sort."""
    kind = field.field_type

    def need(condition: bool, what: str) -> None:
        if not condition:
            raise _invalid(f"Поле «{field.name}» — {what}")

    if use in ("trigger", "condition"):
        if spec.op in ("checked", "unchecked"):
            need(kind == BoardFieldType.CHECKBOX, "не флажок")
        elif spec.op in ("gt", "lt"):
            need(kind == BoardFieldType.NUMBER, "не число")
            _check_value(field, spec.value)
        elif spec.op == "equals":
            need(kind != BoardFieldType.CHECKBOX, "флажок сравнивается отметкой")
            _check_value(field, spec.value)
    elif use == "set":
        if spec.mode in ("today", "in_days"):
            need(kind == BoardFieldType.DATE, "не дата")
        elif kind == BoardFieldType.CHECKBOX:
            need(isinstance(spec.value, bool), "флажок: да или нет")
        else:
            _check_value(field, spec.value)
    elif use == "increment":
        need(kind == BoardFieldType.NUMBER, "не число")
    elif use in ("shift_date", "due_from"):
        need(kind == BoardFieldType.DATE, "не дата")


# ── места ссылок (волна 4, п.12; спека §2.3 п.7, G-18) ─────────────────

def _param(step, name: str):
    """Параметр шага — у модели Pydantic и у dict нормализованного JSON."""
    if isinstance(step, dict):
        return step.get(name)
    return getattr(step, name, None)


def _always(step) -> bool:
    return True


def _not_null(name: str):
    return lambda step: _param(step, name) is not None


def _filled(name: str):
    return lambda step: bool(_param(step, name))


def _equals(name: str, *values):
    return lambda step: _param(step, name) in values


@dataclass(frozen=True)
class RefPlace:
    """Место ссылки в шаге автоматизации.

    ``ref`` — вид ссылки: ``label|user|field|option|template``; ``many`` —
    список; ``use`` — употребление поля для ``_check_field_use`` (только у
    ``field``); ``when`` — когда место читает ``_collect``; ``shown`` — когда
    место видно во фразе конструктора (``show`` слота в ``phrases.ts``);
    ``resets`` — параметры того же шага, что уходят в ``None`` вместе с ним;
    ``field_param`` — у ``option``: параметр поля, чей это вариант.
    """

    role: str
    types: frozenset[str]
    param: str
    ref: str
    many: bool = False
    use: str | None = None
    when: Callable = _always
    shown: Callable = _always
    resets: tuple[str, ...] = ()
    field_param: str | None = None


def _place(role, types, param, ref, **kw) -> RefPlace:
    return RefPlace(role, frozenset(types), param, ref, **kw)


#: Одна таблица мест ссылок: по ней ``_collect`` собирает ссылки при
#: сохранении, а ``strip_foreign`` вычищает чужие из черновика шаблона. Её
#: полноту сторожит обход моделей каталога (``test_automation_ref_places``).
REF_PLACES: tuple[RefPlace, ...] = (
    _place("trigger", ("label_added", "label_removed"), "label_id", "label",
           when=_not_null("label_id")),
    _place("trigger", ("assignee_added", "assignee_removed"), "user_id", "user",
           when=_not_null("user_id")),
    _place("trigger", ("field_changed",), "field_id", "field", use="trigger",
           resets=("op", "value")),
    _place("trigger", ("field_changed",), "value", "option", field_param="field_id",
           when=_equals("op", "equals"), shown=_equals("op", "equals", "gt", "lt")),
    _place("condition", ("has_label",), "label_id", "label"),
    _place("condition", ("field",), "field_id", "field", use="condition",
           resets=("op", "value")),
    _place("condition", ("field",), "value", "option", field_param="field_id",
           when=_equals("op", "equals"), shown=_equals("op", "equals", "gt", "lt")),
    _place("condition", ("assigned",), "user_id", "user", when=_not_null("user_id"),
           shown=_equals("who", "user", "only_user")),
    _place("condition", ("actor",), "user_id", "user", when=_not_null("user_id"),
           shown=_equals("op", "is", "is_not")),
    _place("action", ("add_label", "remove_label"), "label_id", "label"),
    _place("action", ("add_assignee", "remove_assignee"), "user_id", "user"),
    _place("action", ("random_assignee", "round_robin_assignee", "notify"), "user_ids", "user",
           many=True),
    _place("action", ("set_supervisor",), "user_id", "user", when=_not_null("user_id"),
           shown=_equals("who", "user")),
    _place("action", ("add_checklist",), "template_id", "template", when=_filled("template_id")),
    _place("action", ("create_task",), "label_ids", "label", many=True),
    _place("action", ("create_task",), "assignee_ids", "user", many=True),
    _place("action", ("create_task",), "template_id", "template", when=_filled("template_id")),
    _place("action", ("create_subtask",), "template_id", "template",
           when=_filled("template_id")),
    _place("action", ("set_field",), "field_id", "field", use="set", resets=("value",)),
    _place("action", ("set_field",), "value", "option", field_param="field_id",
           when=_equals("mode", "value"), shown=_equals("mode", "value")),
    _place("action", ("clear_field",), "field_id", "field", use="clear"),
    _place("action", ("increment_field",), "field_id", "field", use="increment"),
    _place("action", ("shift_field_date",), "field_id", "field", use="shift_date"),
    _place("action", ("set_due",), "field_id", "field", use="due_from",
           when=_equals("mode", "field"), shown=_equals("mode", "field")),
    _place("action", ("sort_column",), "field_id", "field", use="sort",
           when=_equals("by", "field"), shown=_equals("by", "field")),
)

_PLACES_BY_STEP: dict[tuple[str, str], list[RefPlace]] = {}
for _ref_place in REF_PLACES:
    for _step_type in _ref_place.types:
        _PLACES_BY_STEP.setdefault((_ref_place.role, _step_type), []).append(_ref_place)


def _places(role: str, step) -> list[RefPlace]:
    return _PLACES_BY_STEP.get((role, _param(step, "type") or ""), [])


def _steps(trigger, conditions, actions):
    """Шаги автоматизации по порядку обхода: ``(роль, путь, шаг)``."""
    yield "trigger", "trigger", trigger
    for index, condition in enumerate(conditions):
        yield "condition", f"conditions.{index}", condition
    for index, action in enumerate(actions):
        yield "action", f"actions.{index}", action


def _collect(refs: _Refs, trigger, conditions, actions) -> None:
    """Ссылки разобранной автоматизации — по ``REF_PLACES`` при ``when``
    строки. Строки вариантов (``option``) не читаются: вариант сверяет
    ``_check_field_use`` по употреблению поля."""
    for role, _path, step in _steps(trigger, conditions, actions):
        for place in _places(role, step):
            if place.ref == "option" or not place.when(step):
                continue
            value = _param(step, place.param)
            if place.ref == "field":
                refs.field(value, place.use, step)
                continue
            target = {"label": refs.labels, "user": refs.users,
                      "template": refs.templates}[place.ref]
            if place.many:
                target.update(value)
            else:
                target.add(value)


def parse_steps(kind: str, payload: dict, *, message: str) -> tuple:
    """Шаги шаблона или правила → модели текущего каталога. Не разобрались
    (каталог менялся, а шаблон живёт бессрочно) — 422
    ``automation_template_outdated`` с ``message``, без частичного результата."""
    try:
        trigger = TRIGGERS_BY_KIND[kind].validate_python(payload.get("trigger"))
        conditions = _CONDITIONS.validate_python(payload.get("conditions", []))
        actions = _ACTIONS.validate_python(payload.get("actions", []))
    except (KeyError, AttributeError, ValidationError) as exc:
        raise DomainError("automation_template_outdated", message, status=422) from exc
    return trigger, conditions, actions


TEMPLATE_OUTDATED = "Шаблон сохранён в прежнем виде автоматизаций — сохраните его заново с доски"


def _option_valid(field: BoardField, value) -> bool:
    try:
        board_fields.parse_value(field, value)
    except DomainError:
        return False
    return True


def strip_foreign(board, kind: str, payload: dict) -> tuple:
    """Черновик шаблона для доски ``board``: чужие ссылки → ``None``/вон из
    списка (спека §2.3 п.7). ``payload`` разбирается текущим каталогом
    (неразборчивый — 422 ``automation_template_outdated``), вычистка идёт по
    нормализованному JSON-копии, в базу ничего не пишется. Проверяется каждое
    непустое значение места независимо от ``when`` и ``shown`` (вариант — только
    при своём ``when``); в ``removed`` — строки только видимых мест.

    → ``(trigger, conditions, actions, removed)``."""
    trigger_spec, condition_specs, action_specs = parse_steps(kind, payload,
                                                              message=TEMPLATE_OUTDATED)
    trigger = trigger_spec.model_dump(mode="json")
    conditions = [spec.model_dump(mode="json") for spec in condition_specs]
    actions = [spec.model_dump(mode="json") for spec in action_specs]

    wanted: dict[str, set] = {"label": set(), "user": set(), "field": set(), "template": set()}
    for role, _path, step in _steps(trigger, conditions, actions):
        for place in _places(role, step):
            if place.ref == "option":
                continue
            value = _param(step, place.param)
            wanted[place.ref].update(value if place.many else
                                     ([value] if value not in (None, "") else []))
    labels = (set(Label.objects.filter(pk__in=wanted["label"]).values_list("pk", flat=True))
              if wanted["label"] else set())
    slug = current_company_or_none()
    users = (set(companies.active_member_ids(slug)) if wanted["user"] and slug
             else set(wanted["user"]))
    fields = {field.pk: field for field in BoardField.objects.filter(
        pk__in=[fid for fid in wanted["field"] if isinstance(fid, int)],
        board_kind=board.kind, board_id=board.id)} if wanted["field"] else {}
    templates = set()
    if wanted["template"]:
        row = BoardSettings.objects.filter(board_kind=board.kind, board_id=board.id).first()
        templates = {item["id"] for item in board_fields.templates_of(row)}
    known = {"label": labels, "user": users, "field": set(fields), "template": templates}

    removed: list[dict] = []
    for role, path, step in _steps(trigger, conditions, actions):
        before = dict(step)
        for place in _places(role, step):
            shown = place.shown(before)
            value = _param(step, place.param)
            where = f"{path}.{place.param}"
            if place.ref == "option":
                if value is None or not place.when(before):
                    continue
                field = fields.get(_param(step, place.field_param))
                if field is None or field.field_type != BoardFieldType.LIST:
                    continue
                if not _option_valid(field, value):
                    step[place.param] = None
                    if shown:
                        removed.append({"path": where, "ref": "option", "id": str(value),
                                        "required": True})
                continue
            if place.many:
                kept = [item for item in value or [] if item in known[place.ref]]
                gone = [item for item in value or [] if item not in known[place.ref]]
                if gone:
                    step[place.param] = kept
                    if shown:
                        removed.extend({"path": where, "ref": place.ref, "id": item,
                                        "required": not kept} for item in gone)
                continue
            if value in (None, "") or value in known[place.ref]:
                continue
            step[place.param] = None
            for name in place.resets:
                if name in step:
                    step[name] = None
            if shown:
                removed.append({"path": where, "ref": place.ref, "id": value, "required": True})
    return trigger, conditions, actions, removed


# ── логика автоматизации (спецификация §11) ─────────────────────────────

#: Переменные текстов действий (``actions.render``).
VARIABLES = ("cardname", "username", "date", "duedate")
_VARIABLE = re.compile(r"\{([^{}]*)\}")
#: Поля действия, текст которых подставляет переменные.
_RENDERED = {"create_task": ("summary", "description"), "copy_task": ("summary",),
             "rename": ("summary",), "set_description": ("text",), "comment": ("text",),
             "notify": ("text",), "notify_roles": ("text",), "create_subtask": ("summary",)}
#: Действия, которым нужен «сделавший» (кто запустил событие или нажал кнопку).
_ACTOR_ACTIONS = frozenset({"join_actor", "watch_actor"})


def _status_name(status: str) -> str:
    return task_notify.STATUS_LABELS.get(status, status)


def _fixed_status(trigger, conditions) -> str | None:
    """Колонка карточки в момент срабатывания — если её задают триггер или
    условия. Противоречие («перенесена в X» и «в колонке Y») — отказ."""
    trigger_type = getattr(trigger, "type", "")
    status = None
    if trigger_type == "moved":
        status = trigger.to_status
    elif trigger_type == "completed":
        status = "done"
    elif trigger_type == "cancelled":
        status = "cancelled"
    elif trigger_type == "card_created":
        status = trigger.status
    for index, condition in enumerate(conditions):
        if condition.type != "in_column" or condition.negate:
            continue
        if status is not None and condition.status != status:
            raise _invalid(
                f"Условие «в колонке «{_status_name(condition.status)}»» никогда не сойдётся: "
                f"карточка в этот момент в «{_status_name(status)}»",
                path=f"conditions.{index}")
        status = condition.status
    return status


def _move_target(action) -> str | None:
    if action.type == "move":
        return action.status
    if action.type == "complete":
        return "done"
    if action.type == "cancel":
        return "cancelled"
    return None


def _check_logic(kind: str, trigger, conditions, actions) -> None:
    """Правила, которые форма параметров не ловит: противоречие триггера и
    условий, невозможный переход по цепочке действий, «сделавший» у команд,
    переменные и пустой комментарий."""
    status = _fixed_status(trigger, conditions)
    for index, action in enumerate(actions):
        target = _move_target(action)
        if target is None:
            continue
        if status is not None and target != status and target not in TRANSITIONS.get(status, ()):
            raise _invalid(f"Действие {index + 1}: из «{_status_name(status)}» в "
                           f"«{_status_name(target)}» перенести нельзя",
                           path=f"actions.{index}")
        status = target
    if kind in (AutomationKind.DUE, AutomationKind.SCHEDULE):
        for index, condition in enumerate(conditions):
            if condition.type in ("actor", "actor_role"):
                raise _invalid("У команды нет «сделавшего» — условие «кто сделал» не подходит",
                               path=f"conditions.{index}")
        for index, action in enumerate(actions):
            if (action.type in _ACTOR_ACTIONS
                    or (action.type == "set_supervisor" and action.who == "actor")
                    or (action.type == "create_subtask" and action.assign == "actor")):
                raise _invalid(f"Действие {index + 1}: у команды нет «сделавшего» — "
                               "выберите человека", path=f"actions.{index}")
    for index, action in enumerate(actions):
        for attr in _RENDERED.get(action.type, ()):
            text = getattr(action, attr) or ""
            if unknown := sorted({name for name in _VARIABLE.findall(text)
                                  if name not in VARIABLES}):
                known = ", ".join("{" + name + "}" for name in VARIABLES)
                raise _invalid(f"Действие {index + 1}: неизвестная переменная {{{unknown[0]}}} — "
                               f"доступны {known}", path=f"actions.{index}.{attr}")
            if action.type == "comment" and not text.replace("@card", "").strip():
                raise _invalid(f"Действие {index + 1}: кроме «@card» нужен текст комментария",
                               path=f"actions.{index}.text")


def references(rule) -> _Refs:
    """Ссылки сохранённой автоматизации — без проверки доски: метки, поля с их
    употреблениями, шаблоны чек-листов, люди (``refs.py``, спецификация §10).
    Сохранённое уже прошло проверку; не разобралось — ссылок нет."""
    refs = _Refs(None)
    try:
        trigger = TRIGGERS_BY_KIND[rule.kind].validate_python(rule.trigger)
        conditions = _CONDITIONS.validate_python(rule.conditions)
        actions = _ACTIONS.validate_python(rule.actions)
    except (KeyError, ValidationError):
        return refs
    _collect(refs, trigger, conditions, actions)
    return refs


def validate(board, kind: str, trigger: dict, conditions: list, actions: list) -> tuple:
    """Автоматизация целиком → нормализованные ``(trigger, conditions,
    actions)``; ошибка — 422 ``automation_invalid`` с местом в ``details``."""
    if kind not in TRIGGERS_BY_KIND:
        raise _invalid("Неизвестный вид автоматизации")
    trigger_spec = _parse(TRIGGERS_BY_KIND[kind], trigger, "trigger")
    if len(conditions) > MAX_CONDITIONS:
        raise _invalid(f"Условий — не больше {MAX_CONDITIONS}")
    if len(actions) > MAX_ACTIONS:
        raise _invalid(f"Действий — не больше {MAX_ACTIONS}")
    if not actions:
        raise _invalid("Добавьте хотя бы одно действие")
    condition_specs = _parse(_CONDITIONS, conditions, "conditions")
    action_specs = _parse(_ACTIONS, actions, "actions")

    card_scope = _is_card_scope(kind, trigger_spec)
    types = [action.type for action in action_specs]
    if "block" in types:
        if kind != AutomationKind.RULE or trigger_spec.type not in MOVE_TRIGGERS:
            raise _invalid("«Запретить перенос» — только у правила на перенос карточки")
        if len(types) != 1:
            raise _invalid("«Запретить перенос» — единственное действие правила")
    if card_scope:
        if wrong := sorted(set(types) & {"sort_column"}):
            raise _invalid("Сортировка колонки — только у кнопки доски и расписания без "
                           "карточек", actions=wrong)
    else:
        if condition_specs:
            raise _invalid("Условия отбирают карточки — выберите колонку карточек")
        if wrong := sorted(set(types) - BOARD_ACTIONS):
            raise _invalid("Это действие — над карточкой: выберите колонку карточек",
                           actions=wrong)

    _check_logic(kind, trigger_spec, condition_specs, action_specs)
    refs = _Refs(board)
    _collect(refs, trigger_spec, condition_specs, action_specs)
    refs.check()
    return (trigger_spec.model_dump(mode="json"),
            [condition.model_dump(mode="json") for condition in condition_specs],
            [action.model_dump(mode="json") for action in action_specs])


# ── каталог для конструктора ────────────────────────────────────────────

_TRIGGER_GROUPS = {
    "move": (CardCreated, Moved, StatusMark, ColumnCount),
    "changes": (LabelEvent, AttachmentEvent, AssigneeEvent, SupervisorEvent, PriorityEvent,
                SubtasksEvent),
    "dates": (DueEvent,),
    "checklists": (ChecklistEvent, ItemEvent),
    "content": (CommentEvent,),
    "fields": (FieldEvent, FieldsFilledEvent),
}
_ACTION_GROUPS = {
    "move": (MoveAction, RepositionAction, BlockAction),
    "labels": (LabelAction,),
    "tasks": (CreateTaskAction, CopyTaskAction, CreateSubtaskAction),
    "dates": (SetDueAction, ShiftDueAction),
    "checklists": (AddChecklistAction, ItemAction, RemoveChecklistAction, RemoveCheckedItemsAction),
    "members": (UserAction, PickAssigneeAction, SupervisorAction),
    "content": (RenameAction, DescriptionAction, CommentAction, NotifyAction, NotifyRolesAction),
    "fields": (SetFieldAction, ClearFieldAction, IncrementFieldAction, ShiftFieldDateAction,
               SetPriorityAction),
    "sort": (SortColumnAction,),
}
_PLAIN_GROUPS = {
    "cancel": "move", "complete": "move", "remove_all_labels": "labels", "clear_due": "dates",
    "set_start_today": "dates", "clear_start": "dates", "check_all": "checklists",
    "reset_all": "checklists", "join_actor": "members", "remove_all_assignees": "members",
    "watch_actor": "members",
}


def _keys(model) -> list[str]:
    return list(model.model_fields["type"].annotation.__args__)


def _entries(groups: dict) -> list[dict]:
    out = []
    for group, models in groups.items():
        for model in models:
            schema = model.model_json_schema()
            for key in _keys(model):
                out.append({"type": key, "group": group, "schema": schema})
    return out


def describe() -> dict:
    """Каталог для конструктора автоматизации (S5)."""
    actions = _entries(_ACTION_GROUPS)
    plain_schema = PlainAction.model_json_schema()
    actions += [{"type": key, "group": group, "schema": plain_schema}
                for key, group in _PLAIN_GROUPS.items()]
    return {
        "triggers": _entries(_TRIGGER_GROUPS),
        "kinds": {str(kind.value): adapter.json_schema() for kind, adapter in TRIGGERS_BY_KIND.items()
                  if kind != AutomationKind.RULE},
        "conditions": [{"type": key, "schema": model.model_json_schema()}
                       for model in Condition.__origin__.__args__ for key in _keys(model)],
        "actions": actions,
        "board_actions": sorted(BOARD_ACTIONS),
        "move_triggers": sorted(MOVE_TRIGGERS),
        "transitions": {status: sorted(targets) for status, targets in TRANSITIONS.items()},
        "field_ops": FIELD_OPS,
        "param_kinds": PARAM_KINDS,
        "variables": list(VARIABLES),
        "limits": {"conditions": MAX_CONDITIONS, "actions": MAX_ACTIONS, "people": MAX_PEOPLE,
                   "automations": AUTOMATION_LIMIT, "chain_depth": context.MAX_DEPTH,
                   "chain_actions": context.MAX_ACTIONS, "chain_created": context.MAX_CREATED,
                   "cards_per_run": CARDS_PER_RUN},
    }


#: Что можно с полем каждого типа: в триггере, в условии, в действиях
#: (``_check_field_use`` — та же таблица при сохранении).
FIELD_OPS = {
    BoardFieldType.TEXT.value: {"trigger": ["set", "cleared", "equals"],
                                "condition": ["set", "empty", "equals"],
                                "actions": ["set_field", "clear_field"]},
    BoardFieldType.NUMBER.value: {"trigger": ["set", "cleared", "equals", "gt", "lt"],
                                  "condition": ["set", "empty", "equals", "gt", "lt"],
                                  "actions": ["set_field", "clear_field", "increment_field"]},
    BoardFieldType.DATE.value: {"trigger": ["set", "cleared", "equals"],
                                "condition": ["set", "empty", "equals"],
                                "actions": ["set_field", "clear_field", "shift_field_date",
                                            "set_due"]},
    BoardFieldType.CHECKBOX.value: {"trigger": ["checked", "unchecked"],
                                    "condition": ["checked", "unchecked"],
                                    "actions": ["set_field", "clear_field"]},
    BoardFieldType.LIST.value: {"trigger": ["set", "cleared", "equals"],
                                "condition": ["set", "empty", "equals"],
                                "actions": ["set_field", "clear_field"]},
}

#: Вид параметра по его имени — чем его выбирать в конструкторе.
PARAM_KINDS = {
    "status": "column", "from_status": "column", "to_status": "column",
    "label_id": "label", "field_id": "field", "value": "field_value",
    "user_id": "person", "user_ids": "people", "template_id": "template",
    "days": "number", "count": "number", "offset_days": "number", "day_of_month": "number",
    "time": "time", "weekdays": "weekdays",
    "title": "text", "text": "text", "summary": "text", "checklist_title": "text",
    "message": "text",
    # Этап S4c.
    "roles": "roles", "role": "choice", "assignee_ids": "people", "label_ids": "labels",
    "due_in_days": "number", "description": "text", "to": "priority", "priority": "priority",
}
