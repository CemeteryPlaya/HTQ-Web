"""Доски задач: личная, отдела и проекта — чтение (канбан, этап 2, K2.2).

Спека этапа 2 §1, §K2.2; решения S2-01, S2-03, S2-07…S2-14, S2-18, S2-19,
S2-26. Доска — запрос, а не таблица (K-01): ключ — пара ``(kind, id)``,
набор карточек — условие над ``Task``:

* ``personal`` — участие вызывающего (``task_service.participant_exists_q``);
  владелец — только ``token.user_id``, наружу id не отдаётся;
* ``department:b`` — основной отдел или связь в поддереве ``b``; открыть —
  ``b`` в своих поддеревьях, «все отделы» или ``elevated``;
* ``project:p`` — задачи доски; видимость вызывающего сверху, если он не
  ``elevated`` и доска не из его ``board_refs`` (узел ``project.board``).

Выборка — одна, без ``DISTINCT`` (S2-18): все условия — ``Exists``, карточки
и счётчики колонок — окнами ``RowNumber``/``Count`` по статусу, первые 200 на
колонку отрезает фильтр по окну; ``description`` не грузится. Ранг карточки
(``BoardCardRank`` этой доски) участвует только в сортировке и наружу не
уходит (S2-19). Флаги ``can`` — те же функции, что проверяют ручки (S2-26).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta

from django.db import models, transaction
from django.db.models import (BooleanField, CharField, Count, Exists, ExpressionWrapper, F,
                              OuterRef, Q, Subquery, Value, Window)
from django.db.models.functions import Collate, RowNumber
from django.http import Http404
from django.utils import timezone

from apps.core.services import ServiceDisabled
from apps.hr import interface as hr
from htqweb.errors import DomainError
from htqweb.fallback import fallback

from ..models import (AssigneeRole, BoardCardRank, BoardKind, DepartmentLinkKind, Project,
                      Status, TERMINAL_STATUSES, Task, TaskAssignee, TaskAttachment,
                      TaskComment, TaskDelegate, TaskWatcher)
from . import board_rank
from . import board_scope
from . import department_rules
from . import hydration
from . import project_service
from . import task_scope
from . import task_service

#: Колонки доски — статусы в порядке FSM; в ответе есть всегда (§1).
COLUMNS: tuple[str, ...] = (Status.BACKLOG, Status.TODO, Status.IN_PROGRESS,
                            Status.IN_REVIEW, Status.BLOCKED, Status.DONE, Status.CANCELLED)

#: Карточек в колонке ответа; остальное — ``has_more`` (S2-08).
COLUMN_LIMIT = 200

#: Окно «Готово»/«Отменено» по умолчанию, суток (K-26).
DEFAULT_DONE_DAYS = 30
MAX_DONE_DAYS = 3650

#: Роли на личной доске — старшая первой (S2-12).
ROLES: tuple[str, ...] = ("assignee", "supervisor", "reporter", "delegate", "watcher")

DUE_VALUES = ("overdue", "soon", "none")

#: Сводка профиля (§K2.5): карточек в «новых» и «ближайших».
SUMMARY_LIMIT = 5
#: «Ближайшие» — рабочие колонки; бэклог, блок и завершённые не входят.
UPCOMING_STATUSES = (Status.TODO, Status.IN_PROGRESS, Status.IN_REVIEW)

#: Быстрое добавление (S2-09): всем — «Бэклог» и «К выполнению», администратору
#: задач ещё три рабочих колонки; «Готово»/«Отменено» — никому.
CREATE_STATUSES = (Status.BACKLOG, Status.TODO)
ELEVATED_CREATE_STATUSES = CREATE_STATUSES + (Status.IN_PROGRESS, Status.IN_REVIEW,
                                              Status.BLOCKED)

#: Предзагрузка карточек: метки, исполнители, делегаты и наблюдатели (флаги и
#: ``my_role``), связи отделов (глава отдела, ``relation``).
CARD_PREFETCH = ("labels", "assignees", "delegates", "watchers", "department_links")

NEUTRAL_BACKGROUND = {"type": "gradient", "value": "neutral"}


@dataclass(frozen=True)
class Board:
    """Открытая вызывающим доска.

    ``board_id`` — ключ рангов: ``user_id`` владельца у личной, id отдела,
    ``Project.id``. Наружу у личной доски id не отдаётся (``public_id``).
    """

    kind: str
    board_id: int
    title: str | None = None
    project: Project | None = None
    #: Поддерево отдела доски (у доски отдела).
    subtree: frozenset[int] = field(default_factory=frozenset)
    #: Доска проекта видна целиком — без видимости вызывающего поверх.
    sees_all: bool = False

    @property
    def public_id(self) -> int | None:
        return None if self.kind == BoardKind.PERSONAL else self.board_id

    @property
    def background(self) -> dict:
        if self.project is not None:
            return {"type": "color", "value": self.project.color}
        return dict(NEUTRAL_BACKGROUND)


@dataclass(frozen=True)
class Filters:
    """Фильтры доски (§K2.2). ``role``/``new`` — только у личной."""

    q: str | None = None
    label: int | None = None
    member: int | None = None
    due: str | None = None
    done_days: int = DEFAULT_DONE_DAYS
    role: str | None = None
    new: bool = False


def _not_found() -> DomainError:
    return DomainError("board_not_found", "Доска не найдена", status=404)


# ── доска ────────────────────────────────────────────────────────────────

def resolve_board(kind: str, board_id: int | None, scope) -> Board:
    """Доска, которую вызывающий может открыть; иначе 404 ``board_not_found``
    (нет доски и нет доступа — один ответ, S2-03).

    У личной ``board_id`` не читается: владелец — только ``scope.user_id``.
    Доска отдела при выключенном ``hr`` — 503 до любых 404 (поддерево не
    посчитать): ``hr`` спрашивается первым, ``ServiceDisabled`` уходит в гейт.
    """
    if kind == BoardKind.PERSONAL:
        return Board(kind=BoardKind.PERSONAL, board_id=scope.user_id)
    if kind == BoardKind.DEPARTMENT:
        return _department_board(int(board_id), scope)
    if kind == BoardKind.PROJECT:
        return _project_board(int(board_id), scope)
    raise _not_found()


def _department_board(department_id: int, scope) -> Board:
    subtrees = hr.department_subtree_ids([department_id])     # hr выключен — 503
    if department_id not in subtrees:
        raise _not_found()
    if not (scope.elevated or scope.all_departments
            or department_id in scope.department_ids):
        raise _not_found()
    brief = hr.get_department_brief(department_id) or {}
    return Board(kind=BoardKind.DEPARTMENT, board_id=department_id,
                 title=brief.get("name"),
                 subtree=frozenset(subtrees[department_id]))


def _project_board(project_id: int, scope) -> Board:
    """Видимость доски — прежние правила списка досок (``project_service``)."""
    try:
        project = project_service.get_project(
            project_id, employee_scope=not scope.elevated,
            department_ids=scope.department_ids, refs=scope.board_refs)
    except Http404:
        raise _not_found() from None
    return Board(kind=BoardKind.PROJECT, board_id=project.pk, title=project.name,
                 project=project, sees_all=scope.elevated or _in_refs(project, scope))


def _in_refs(project: Project, scope) -> bool:
    """Доска «Проекта» держателя ``project.board`` — ему видны все её задачи
    (K-14): то же правило, что ``board_scope.board_q``."""
    refs = scope.board_refs
    if not project.project_ref or refs is None:
        return False
    return refs == board_scope.ALL_LINKED or project.project_ref in refs


def board_full_q(board: Board) -> Q:
    """Весь набор карточек доски — без видимости вызывающего: полный порядок
    колонки для записи рангов (``board_rank.column_order``, S2-05)."""
    if board.kind == BoardKind.PERSONAL:
        return task_service.participant_exists_q(board.board_id)
    if board.kind == BoardKind.DEPARTMENT:
        return task_service.department_q(board.subtree)
    return Q(project_id=board.board_id)


def board_base_q(board: Board, scope) -> Q:
    """Набор карточек доски для вызывающего (§1): личная — участие, отдела —
    поддерево (доступ проверен — видно целиком), проекта — задачи доски с
    видимостью вызывающего, если доска не видна ему целиком."""
    q = board_full_q(board)
    if board.kind == BoardKind.PROJECT and not board.sees_all:
        visible = task_service.visibility_exists_q(scope)
        if visible is not None:
            q &= visible
    return q


# ── фильтры ──────────────────────────────────────────────────────────────

def _assignee_q(user_id: int) -> Q:
    return Q(assignee_id=user_id) | Exists(
        TaskAssignee.objects.filter(task=OuterRef("pk"), user_id=user_id))


def is_new_q(user_id: int) -> Q:
    """«Новая» для ``user_id`` (K2.5, мастер-план §3.3): его строка исполнителя
    не просмотрена. Только по строке самого вызывающего — чужие не читаются."""
    return Q(Exists(TaskAssignee.objects.filter(task=OuterRef("pk"), user_id=user_id,
                                                seen_at__isnull=True)))


def _role_conditions(user_id: int) -> dict[str, Q]:
    def rows(model):
        return Exists(model.objects.filter(task=OuterRef("pk"), user_id=user_id))

    return {"assignee": _assignee_q(user_id),
            "supervisor": Q(supervisor_id=user_id),
            "reporter": Q(reporter_id=user_id),
            "delegate": Q(rows(TaskDelegate)),
            "watcher": Q(rows(TaskWatcher))}


def _role_q(role: str, user_id: int) -> Q:
    """Старшая роль вызывающего — ровно ``role`` (как ``my_role`` карточки)."""
    conditions = _role_conditions(user_id)
    q = conditions[role]
    for senior in ROLES[:ROLES.index(role)]:
        q &= ~conditions[senior]
    return q


def done_window_q(done_days: int) -> Q:
    """«Готово»/«Отменено» — только завершённые за ``done_days`` суток; ``0`` —
    все. Без ``completed_at`` (старые данные) при окне — не показываются."""
    if done_days <= 0:
        return Q()
    cutoff = timezone.now() - timedelta(days=done_days)
    return ~Q(status__in=list(TERMINAL_STATUSES)) | Q(completed_at__gte=cutoff)


def filters_q(filters: Filters, board: Board) -> Q:
    q = done_window_q(filters.done_days)
    if filters.q:
        q &= (Q(summary__icontains=filters.q) | Q(description__icontains=filters.q)
              | Q(key__icontains=filters.q))
    if filters.label is not None:
        q &= Q(Exists(Task.labels.through.objects.filter(task_id=OuterRef("pk"),
                                                         label_id=filters.label)))
    if filters.member is not None:
        q &= _assignee_q(filters.member)
    if filters.due:
        today = timezone.localdate()
        if filters.due == "overdue":
            q &= Q(due_date__lt=today) & ~Q(status__in=list(TERMINAL_STATUSES))
        elif filters.due == "soon":
            q &= Q(due_date__gte=today, due_date__lte=today + timedelta(days=2))
        else:
            q &= Q(due_date__isnull=True)
    if board.kind == BoardKind.PERSONAL:
        if filters.role:
            q &= _role_q(filters.role, board.board_id)
        if filters.new:
            q &= is_new_q(board.board_id)
    return q


# ── сборка ───────────────────────────────────────────────────────────────

def _card_order() -> list:
    """Полный ключ порядка колонки (S2-01): ранг, затем новые выше, затем id."""
    return [F("card_rank").asc(nulls_last=True), F("created_at").desc(), F("id").desc()]


def _rank_subquery(board: Board):
    rank = (BoardCardRank.objects
            .filter(board_kind=board.kind, board_id=board.board_id, task=OuterRef("pk"))
            .values("rank")[:1])
    return Collate(Subquery(rank, output_field=CharField()), "C")


def build_board(board: Board, scope, filters: Filters) -> dict:
    """Доска колонками: одна выборка карточек и счётчиков колонок (S2-18),
    затем ``build_cards`` — предзагрузка, счётчики и гидратация пакетами."""
    rows = list(
        Task.objects.filter(is_deleted=False)
        .filter(board_base_q(board, scope))
        .filter(filters_q(filters, board))
        .defer("description")
        .select_related("project")
        .annotate(
            has_description=ExpressionWrapper(~Q(description=""), output_field=BooleanField()),
            card_rank=_rank_subquery(board),
        )
        .annotate(
            column_row=Window(RowNumber(), partition_by=[F("status")], order_by=_card_order()),
            column_count=Window(Count("*"), partition_by=[F("status")]),
        )
        .filter(column_row__lte=COLUMN_LIMIT)
        .order_by(*_card_order())
    )
    cards = iter(build_cards(rows, board, scope))
    by_status: dict[str, list[dict]] = {status: [] for status in COLUMNS}
    counts: dict[str, int] = dict.fromkeys(COLUMNS, 0)
    for task in rows:
        by_status.setdefault(task.status, []).append(next(cards))
        counts[task.status] = task.column_count
    return {
        "board": {"kind": board.kind, "id": board.public_id, "title": board.title,
                  "background": board.background},
        "columns": [{"status": status, "count": counts[status], "cards": by_status[status],
                     "has_more": counts[status] > COLUMN_LIMIT} for status in COLUMNS],
        "can": {"create_statuses": create_statuses(board, scope)},
    }


def _card_rows(queryset):
    """Карточки без описания (``has_description`` — аннотацией) и с проектом —
    как основная выборка доски."""
    return (queryset.defer("description").select_related("project")
            .annotate(has_description=ExpressionWrapper(~Q(description=""),
                                                        output_field=BooleanField())))


def personal_summary(scope) -> dict:
    """``GET boards/personal/summary`` — блок профиля (спека §K2.5, K-28).

    Владелец — только вызывающий (``elevated`` тоже получает свою). Набор —
    личная доска без фильтров (окно «Готово»/«Отменено» по умолчанию):
    ``columns`` и ``overdue_count`` совпадают с её счётчиками и с фильтром
    ``due=overdue``, ``new_count`` — с ``new=1``. ``new`` — до 5 новых по
    времени назначения вызывающего (новые выше), ``upcoming`` — до 5 рабочих
    (``todo``/``in_progress``/``in_review``) по сроку, без срока — в конце.

    Запросов — постоянное число: счётчики одним агрегатом, две выборки
    карточек по 5 и одна сборка ``build_cards`` на обе.
    """
    board = resolve_board(BoardKind.PERSONAL, None, scope)
    user_id = board.board_id
    tasks = (Task.objects.filter(is_deleted=False)
             .filter(board_base_q(board, scope))
             .filter(done_window_q(DEFAULT_DONE_DAYS)))

    new_q = filters_q(Filters(new=True), board)
    overdue_q = filters_q(Filters(due="overdue"), board)
    totals = tasks.order_by().aggregate(
        new_count=Count("pk", filter=new_q),
        overdue_count=Count("pk", filter=overdue_q),
        **{f"status_{status}": Count("pk", filter=Q(status=status)) for status in COLUMNS},
    )

    assigned_at = (TaskAssignee.objects.filter(task=OuterRef("pk"), user_id=user_id)
                   .values("assigned_at")[:1])
    new = list(_card_rows(tasks.filter(is_new_q(user_id)))
               .annotate(my_assigned_at=Subquery(assigned_at))
               .order_by(F("my_assigned_at").desc(nulls_last=True), F("id").desc())
               [:SUMMARY_LIMIT])
    upcoming = list(_card_rows(tasks.filter(status__in=UPCOMING_STATUSES))
                    .order_by(F("due_date").asc(nulls_last=True), F("created_at").desc(),
                              F("id").desc())
                    [:SUMMARY_LIMIT])
    cards = build_cards(new + upcoming, board, scope)
    return {
        "new": cards[:len(new)],
        "new_count": totals["new_count"],
        "upcoming": cards[len(new):],
        "columns": [{"status": status, "count": totals[f"status_{status}"]}
                    for status in COLUMNS],
        "overdue_count": totals["overdue_count"],
    }


def _side_counts(task_ids: list[int]) -> dict[tuple[str, int], int]:
    """Комментарии и вложения — один сгруппированный запрос на все карточки."""
    if not task_ids:
        return {}
    comments = (TaskComment.objects.filter(task_id__in=task_ids)
                .values("task_id").annotate(n=Count("id"), side=Value("comments"))
                .values_list("side", "task_id", "n"))
    attachments = (TaskAttachment.objects.filter(task_id__in=task_ids)
                   .values("task_id").annotate(n=Count("id"), side=Value("attachments"))
                   .values_list("side", "task_id", "n"))
    return {(side, task_id): n for side, task_id, n in comments.union(attachments, all=True)}


def _has_description(task: Task) -> bool:
    flag = getattr(task, "has_description", None)
    return bool(task.description) if flag is None else bool(flag)


def _my_role(task: Task, user_id: int) -> str | None:
    """Старшая роль на личной доске (S2-12) — по предзагруженным строкам."""
    if task.assignee_id == user_id or any(a.user_id == user_id for a in task.assignees.all()):
        return "assignee"
    if task.supervisor_id == user_id:
        return "supervisor"
    if task.reporter_id == user_id:
        return "reporter"
    if any(d.user_id == user_id for d in task.delegates.all()):
        return "delegate"
    if any(w.user_id == user_id for w in task.watchers.all()):
        return "watcher"
    return None


def _is_new(task: Task, user_id: int) -> bool:
    """Признак «новая» на личной доске — по предзагруженным строкам
    исполнителей (то же условие, что ``is_new_q``, без запроса на карточку)."""
    return any(a.user_id == user_id and a.seen_at is None for a in task.assignees.all())


def _relation(task: Task, subtree: frozenset[int]) -> str | None:
    """Чем задача приходится доске отдела: основной отдел, связь-участник,
    связь-отправитель (только она — «отправлено в …»)."""
    if task.department_id in subtree:
        return "own"
    kinds = {link.kind for link in task.department_links.all() if link.department_id in subtree}
    if DepartmentLinkKind.MEMBER in kinds:
        return "linked"
    if DepartmentLinkKind.ORIGIN in kinds:
        return "sent"
    return None


def _members(task: Task) -> list[TaskAssignee]:
    """Исполнители карточки: основной первым, затем по времени назначения."""
    return sorted(task.assignees.all(),
                  key=lambda a: (a.role != AssigneeRole.PRIMARY, a.assigned_at, a.pk))


def build_cards(tasks: list[Task], board: Board, scope) -> list[dict]:
    """Облегчённые карточки доски (§K2.2) — для доски и ответов записи (K2.3+).

    Число запросов не зависит от числа карточек: предзагрузка ``CARD_PREFETCH``
    (уже загруженное Django не перечитывает), один запрос счётчиков, по одному
    батчу имён пользователей и отделов. Ранга в карточке нет (S2-19).
    """
    tasks = list(tasks)
    if not tasks:
        return []
    models.prefetch_related_objects(tasks, *CARD_PREFETCH)
    counts = _side_counts([task.pk for task in tasks])
    users = hydration.user_briefs(a.user_id for task in tasks for a in task.assignees.all())
    departments = hydration.department_briefs(task.department_id for task in tasks)
    personal = board.kind == BoardKind.PERSONAL
    out = []
    for task in tasks:
        project = task.project if task.project_id else None
        out.append({
            "id": task.pk,
            "key": task.key,
            "summary": task.summary,
            "status": task.status,
            "priority": task.priority,
            "labels": [{"id": label.pk, "name": label.name, "color": label.color}
                       for label in sorted(task.labels.all(), key=lambda lb: lb.pk)],
            "due_date": task.due_date,
            "completed_at": task.completed_at,
            "progress_percent": task.progress_percent,
            "has_description": _has_description(task),
            "counts": {"comments": counts.get(("comments", task.pk), 0),
                       "attachments": counts.get(("attachments", task.pk), 0)},
            "members": [{"user_id": a.user_id,
                         "name": hydration.user_name(users, a.user_id),
                         "avatar_url": hydration.user_avatar(users, a.user_id),
                         "role": a.role} for a in _members(task)],
            "project": (None if project is None else
                        {"id": project.pk, "name": project.name, "color": project.color}),
            "department": (None if task.department_id is None else
                           {"id": task.department_id,
                            "name": hydration.department_name(departments,
                                                              task.department_id)}),
            "relation": (_relation(task, board.subtree)
                         if board.kind == BoardKind.DEPARTMENT else None),
            "my_role": _my_role(task, board.board_id) if personal else None,
            # Только личная (K-28): на общих досках признак раскрыл бы, что
            # открыл или не открыл другой человек.
            "is_new": _is_new(task, board.board_id) if personal else False,
            "can": {"status": task_service.can_progress(task, scope),
                    "reorder": can_reorder(task, board, scope)},
        })
    return out


# ── права ────────────────────────────────────────────────────────────────

def can_reorder(task: Task, board: Board, scope) -> bool:
    """Порядок карточки в колонке (S2-07, мастер-план §5.3): администратор
    задач; на личной — её владелец (это доска самого вызывающего); на доске
    отдела — право на статус или глава отдела доски; на доске проекта — право
    на статус или владелец доски. ОД и ГД («все отделы», доски) — нет."""
    if scope.elevated or board.kind == BoardKind.PERSONAL:
        return True
    if task_service.can_progress(task, scope):
        return True
    if board.kind == BoardKind.DEPARTMENT:
        return board.board_id in scope.managed_subtree
    owner = board.project.owner_id if board.project is not None else None
    return owner is not None and owner == scope.user_id


def _create_rules_error(board: Board, scope, department_ids) -> DomainError | None:
    """Отказ, которым создание на этой доске не пройдёт правил, или ``None``:
    доска отдела — правила отдела (``origin_for_create``: глава в чужой отдел —
    да, со связью ``origin``; рядовой и директор с одним «все отделы» — нет),
    доска проекта — право ставить в неё задачи (S2-21). Ошибка та же, что
    поднимет само создание."""
    if board.kind == BoardKind.DEPARTMENT:
        try:
            department_rules.origin_for_create(scope, department_ids)
        except DomainError as exc:
            return exc
    elif board.kind == BoardKind.PROJECT:
        if not task_service.can_create_on_project(board.project, scope):
            return task_service.project_forbidden()
    return None


def create_statuses(board: Board, scope, *, department_ids=None) -> list[str]:
    """Колонки быстрого добавления (S2-09): пусто, если создание на этой доске
    не пройдёт правил; иначе «Бэклог» и «К выполнению» (+ три рабочие у
    администратора задач). Одна функция для ответа доски и для ``POST`` (K2.4).

    ``department_ids`` — отделы будущей задачи (``POST`` с отделом из
    поддерева доски); по умолчанию — сам отдел доски, как у карточки, которую
    добавляют без отдела.
    """
    if department_ids is None:
        department_ids = [board.board_id] if board.kind == BoardKind.DEPARTMENT else []
    if _create_rules_error(board, scope, department_ids) is not None:
        return []
    allowed = ELEVATED_CREATE_STATUSES if scope.elevated else CREATE_STATUSES
    return [str(status) for status in allowed]


# ── быстрое добавление ──────────────────────────────────────────────────

def _mismatch(message: str) -> DomainError:
    return DomainError("task_board_mismatch", message, status=422)


def _with_board_defaults(data, board: Board):
    """Отдел или проект доски — в тело задачи, если не присланы (S2-10), ДО
    правил отдела: подстановка после них открыла бы ОД запись в чужой отдел.
    Присланное, противоречащее доске, — 422 ``task_board_mismatch``.

    Доска отдела: основной отдел задачи (``department_id`` или первый из
    ``department_ids``) — из поддерева доски. Доска проекта: проект — этот.
    Пакет работ (``roadmap_id``) задаёт проект сам; чужой проект пакета
    ловит проверка «задача на доске» после создания.
    """
    if board.kind == BoardKind.DEPARTMENT:
        primary = data.department_id or (data.department_ids[0] if data.department_ids
                                         else None)
        if primary is None:
            return data.model_copy(update={"department_id": board.board_id})
        if primary not in board.subtree:
            raise _mismatch("Отдел задачи не из отдела этой доски")
    elif board.kind == BoardKind.PROJECT:
        if data.project_id is None:
            return data.model_copy(update={"project_id": board.board_id})
        if data.project_id != board.board_id:
            raise _mismatch("Проект задачи не совпадает с доской")
    return data


def _check_create_status(data, board: Board, scope) -> None:
    """Статус новой карточки — из ``create_statuses`` доски (S2-09). Создание
    не пройдёт правил (список пуст) — их собственный отказ (403); статус не
    из списка — прежний 422 ``task_status_initial``, «Готово»/«Отменено» — и
    у администратора задач."""
    department_ids = None
    if board.kind == BoardKind.DEPARTMENT:
        department_ids = list(dict.fromkeys(
            ([data.department_id] if data.department_id else []) + list(data.department_ids)))
    statuses = create_statuses(board, scope, department_ids=department_ids)
    if str(data.status) in statuses:
        return
    if not statuses:
        raise _create_rules_error(board, scope, department_ids or [])
    raise DomainError("task_status_initial",
                      "В эту колонку доски новую задачу не поставить", status=422)


def place_new_card(board: Board, task: Task) -> None:
    """Новая карточка — в конец своей колонки доски (S2-02): вся
    неранжированная часть колонки (в окне) получает ранги в нынешнем порядке,
    карточка — ранг после последнего. Под ``lock_board``."""
    kind, board_id = board.kind, board.board_id
    order = [row for row in board_rank.column_order(kind, board_id, task.status,
                                                    board_full_q(board))
             if row[0] != task.pk]
    if order:
        order = board_rank.materialize_through(kind, board_id, order, len(order) - 1)
    rank = board_rank.between(order[-1][1] if order else None, None)
    if len(rank) > board_rank.MAX_LEN:
        order = board_rank.rebalance(kind, board_id, order)
        rank = board_rank.between(order[-1][1], None)
    board_rank.place(kind, board_id, task.pk, rank)


def create_on_board(data, request) -> Task:
    """``POST tasks/`` с ``board`` (спека этапа 2 §K2.4).

    Порядок: доска (отдела при выключенном ``hr`` — 503 до прочих проверок;
    невидимая — 404) → отдел/проект доски по умолчанию и противоречие (422
    ``task_board_mismatch``) → статус из ``create_statuses`` → создание с
    прежними правилами (``task_service.create_task``) → замок доски →
    задача на доске для вызывающего (иначе 422 и откат) → ранг в конце
    колонки. Всё после доски — одной транзакцией.
    """
    scope = task_scope.for_request(request)
    board = resolve_board(data.board.kind, data.board.id, scope)
    data = _with_board_defaults(data, board)
    _check_create_status(data, board, scope)
    with transaction.atomic():
        task = task_service.create_task(data, user_id=request.token.user_id, scope=scope)
        board_rank.lock_board(board.kind, board.board_id)
        on_board = Task.objects.filter(board_base_q(board, scope), pk=task.pk,
                                       is_deleted=False).exists()
        if not on_board:
            raise _mismatch("Задача не попадает на эту доску")
        place_new_card(board, task)
    return task


# ── список досок ─────────────────────────────────────────────────────────

def _department_row(row: dict, source: str) -> dict:
    path = row.get("path") or ""
    return {"id": row["id"], "name": row["name"], "path": path, "depth": path.count("."),
            "source": source, "is_active": bool(row.get("is_active"))}


def _within(path: str, root: str | None) -> bool:
    return root is not None and (path == root or path.startswith(f"{root}."))


def _departments(scope) -> list[dict]:
    """Отделы, чьи доски можно открыть (§K2.2, Q-K17): у «всех отделов» и
    администратора — все отделы компании, неактивные в конце; у остальных —
    действующие отделы своего поддерева (``own``) и управляемых (``managed``)."""
    if scope.elevated or scope.all_departments:
        rows = hr.list_departments_brief(limit=100_000)
        rows = sorted(rows, key=lambda r: (not r.get("is_active"), r.get("path") or ""))
        return [_department_row(row, "all") for row in rows]
    if not scope.department_ids:
        return []
    briefs = {row["id"]: row for row in hr.get_departments_brief(sorted(scope.department_ids))}
    own_path = (briefs.get(scope.own_department_id) or {}).get("path")
    rows = sorted((row for row in briefs.values() if row.get("is_active")),
                  key=lambda r: r.get("path") or "")
    return [_department_row(row, "own" if _within(row.get("path") or "", own_path)
                            else "managed") for row in rows]


def list_boards(scope) -> dict:
    """``GET boards/`` — доски, которые вызывающий может открыть."""
    try:
        departments = _departments(scope)
    except ServiceDisabled as exc:
        departments = fallback("tasks.board_service.hr_unavailable", [],
                               reason="hr выключен — список досок без отделов",
                               expected=True, exc=exc)
    projects = project_service.list_projects(
        employee_scope=not scope.elevated, department_ids=scope.department_ids,
        refs=scope.board_refs)
    platform = hydration.project_briefs(p.project_ref for p in projects)
    return {
        "personal": True,
        "departments": departments,
        "projects": [{"id": p.pk, "name": p.name, "color": p.color,
                      "project_ref": p.project_ref,
                      "project_code": (platform.get(p.project_ref) or {}).get("code")}
                     for p in projects],
    }
