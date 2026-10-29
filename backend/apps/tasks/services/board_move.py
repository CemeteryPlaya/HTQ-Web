"""Перестановка карточки и перенос между колонками доски (канбан, этап 2, K2.3).

Спека этапа 2 §1, §K2.3; решения S2-04…S2-07, S2-19, S2-20, S2-22, S2-23,
S2-27, S2-28. Одна ручка ``POST tasks/<id>/move`` и для порядка в колонке, и
для смены статуса.

Порядок проверок до замков: доска видна (404 ``board_not_found``, у доски
отдела при выключенном ``hr`` — 503) → задача видна (404) и входит в набор
доски (404 ``task_not_on_board``) → смена статуса: право (403
``task_move_forbidden``) и FSM (400 ``task_transition_invalid``) → право на
порядок (403 ``task_move_forbidden``). Тот же статус — чистая перестановка:
ни ``can_progress``, ни журнала (S2-27).

Запись — в одной транзакции: замок доски, затем ``FOR NO KEY UPDATE`` строки
задачи (порядок «доска → задача», S2-04, S2-22), повтор проверок на
заблокированной строке (S2-28), смена статуса (``task_service.change_status``,
S2-06), ранг. Соседи проверяются по ВИДИМОМУ вызывающему порядку, а ранг
считается до следующей карточки ПОЛНОГО порядка (S2-05): так две вставки в
одну щель получают разные ранги и не совпадают с рангом скрытой карточки
(S2-19). Ответ 409 — одно тело при любой причине (S2-20); ранг наружу не
уходит ни в ответе, ни в ошибке.
"""

from __future__ import annotations

from django.db import models, transaction
from django.http import Http404

from htqweb.errors import DomainError

from ..models import Task
from . import board_rank
from . import board_service
from . import task_scope
from . import task_service


def _forbidden(message: str) -> DomainError:
    return DomainError("task_move_forbidden", message, status=403)


def _stale() -> DomainError:
    """Соседи не годятся — по любой причине одно и то же тело, без
    подробностей: иначе ответ различал бы невидимую карточку и чужую колонку."""
    return DomainError("board_order_stale",
                       "Порядок карточек на доске изменился — обновите доску", status=409)


def _authorize(task: Task, board, scope, target: str) -> None:
    """Задача на доске и права вызывающего — до замков и повторно на
    заблокированной строке (S2-28). ``assignees``/``delegates``/
    ``department_links`` — из предзагрузки, если она есть."""
    on_board = (Task.objects.filter(board_service.board_base_q(board, scope),
                                    pk=task.pk, is_deleted=False).exists())
    if not on_board:
        raise DomainError("task_not_on_board", "Задачи нет на этой доске", status=404)
    if target != task.status:
        if not task_service.can_progress(task, scope):
            raise _forbidden("Менять статус этой задачи вы не вправе")
        if not task.can_transition_to(target):
            allowed = [str(status) for status in board_service.COLUMNS
                       if task.can_transition_to(status)]
            raise DomainError("task_transition_invalid",
                              "Такой переход статуса недоступен", status=400,
                              details={"allowed": allowed})
    if not board_service.can_reorder(task, board, scope):
        raise _forbidden("Менять порядок карточек этой задачи вы не вправе")


def _lock_task(task_id: int) -> Task:
    """Строка задачи под ``FOR NO KEY UPDATE`` (S2-22): вставка ранга с FK на
    задачу (FOR KEY SHARE) на соседней доске её не ждёт. Предзагрузка — для
    проверок прав и карточки ответа; сама она строки не блокирует."""
    task = (Task.objects.select_for_update(no_key=True)
            .filter(pk=task_id, is_deleted=False).first())
    if task is None:
        raise Http404("Task not found")
    models.prefetch_related_objects([task], *board_service.CARD_PREFETCH)
    return task


def _neighbour_rank(order, anchor: int) -> str | None:
    """Ранг строго между якорем и следующей карточкой полного порядка;
    ``None`` — нужна перебалансировка (ранги равны или ранг слишком длинный)."""
    low = order[anchor][1] if anchor >= 0 else None
    high = order[anchor + 1][1] if anchor + 1 < len(order) else None
    if low is not None and high is not None and low >= high:
        return None
    rank = board_rank.between(low, high)
    return rank if len(rank) <= board_rank.MAX_LEN else None


def _rank_for(task: Task, board, scope, after_id: int | None,
              before_id: int | None) -> str:
    """Ранг карточки в колонке её (уже нового) статуса; под замком доски."""
    kind, board_id = board.kind, board.board_id
    order = [row for row in board_rank.column_order(
        kind, board_id, task.status, board_service.board_full_q(board)) if row[0] != task.pk]
    visible = [task_id for task_id, _ in board_rank.column_order(
        kind, board_id, task.status, board_service.board_base_q(board, scope))
        if task_id != task.pk]

    # Соседи — по видимому порядку: видимы, на этой доске, в этой колонке и
    # ``before_id`` идёт сразу за ``after_id``.
    seen = {task_id: i for i, task_id in enumerate(visible)}
    if after_id is not None and after_id not in seen:
        raise _stale()
    if before_id is not None and before_id not in seen:
        raise _stale()
    if (after_id is not None and before_id is not None
            and seen[before_id] != seen[after_id] + 1):
        raise _stale()

    # Якорь — по полному порядку: над ``before_id`` может стоять карточка,
    # невидимая вызывающему. ``-1`` — начало колонки.
    position = {task_id: i for i, (task_id, _) in enumerate(order)}
    if after_id is not None:
        anchor = position[after_id]
    elif before_id is not None:
        anchor = position[before_id] - 1
    else:
        anchor = len(order) - 1

    if anchor >= 0:
        order = board_rank.materialize_through(kind, board_id, order, anchor)
    rank = _neighbour_rank(order, anchor)
    if rank is None:
        # Ранжированная часть колонки — сплошной верх (ранг ASC NULLS LAST),
        # после материализации она включает якорь; ниже — без строк (S2-02).
        ranked = sum(1 for _, value in order if value is not None)
        order = board_rank.rebalance(kind, board_id, order[:ranked]) + order[ranked:]
        rank = _neighbour_rank(order, anchor)
        if rank is None:                                 # после spread не бывает
            raise RuntimeError("перебалансировка не освободила место для карточки")
    return rank


def move(task_id: int, request, data) -> dict:
    """``POST tasks/<id>/move``: карточка в формате доски (K2.2)."""
    scope = task_scope.for_request(request)
    board = board_service.resolve_board(data.board.kind, data.board.id, scope)
    target = str(data.status)
    task = task_service.load_for_action(task_id, request)        # невидимая — 404
    _authorize(task, board, scope, target)

    with transaction.atomic():
        board_rank.lock_board(board.kind, board.board_id)
        task = _lock_task(task_id)
        # Параллельный перенос или правка могли сменить отдел, исполнителей
        # и статус между проверкой и замком — проверки повторяются (S2-28).
        _authorize(task, board, scope, target)
        status_changed = target != task.status
        if status_changed:
            task_service.change_status(task, target, scope.user_id)
        rank = _rank_for(task, board, scope, data.after_id, data.before_id)
        board_rank.place(board.kind, board.board_id, task.pk, rank)
        if status_changed:
            # Чистая перестановка строку задачи не трогает (``updated_at``).
            task.save()

    return board_service.build_cards([task], board, scope)[0]
