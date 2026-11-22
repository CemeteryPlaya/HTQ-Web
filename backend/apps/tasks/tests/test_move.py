"""Перестановка карточки и перенос между колонками — ``POST tasks/<id>/move``
(канбан, этап 2, K2.3).

Спека этапа 2 §1, §K2.3, §5 «``test_move.py``»; решения S2-04…S2-07, S2-19,
S2-20, S2-22, S2-23, S2-27, S2-28. Порядок проверок: доска видна → задача
видна и на доске → смена статуса (право, FSM) → право на порядок. Соседи
проверяются по ВИДИМОМУ порядку, ранг считается до следующей карточки ПОЛНОГО
порядка; 409 ``board_order_stale`` — одно тело при любой причине. Ранг наружу
не уходит.
"""

from __future__ import annotations

import threading
from datetime import timedelta

import pytest
from django.db import connection
from django.test import Client
from django.utils import timezone

from apps.notifications.models import Notification
from apps.tasks.models import (BoardCardRank, BoardKind, DepartmentLinkKind, Status, Task,
                               TaskActivity, TaskDepartmentLink)
from apps.tasks.services import board_move, board_rank

from .helpers import BASE, patch_json, post_json
from .org_fixtures import (ELEVATED, EMP_DEV, EMP_IT, HEAD_IT, OD, OUTSIDER, PM,
                           add_assignee, add_watcher, as_elevated, as_user, make_board,
                           make_org, make_task, make_tasks)
from .test_boards_api import FLAG_TABLE

pytestmark = pytest.mark.django_db

DEPT = BoardKind.DEPARTMENT
PROJECT = BoardKind.PROJECT
PERSONAL = BoardKind.PERSONAL


@pytest.fixture
def org():
    return make_org()


# ── помощники ────────────────────────────────────────────────────────────

def _ref(kind: str, board_id=None) -> dict:
    return {"kind": kind} if board_id is None else {"kind": kind, "id": board_id}


def _move(headers, task_id, board: dict, status, **neighbours):
    body = {"board": board, "status": str(status), **neighbours}
    return post_json(Client(), f"{BASE}/tasks/{task_id}/move", body, **headers)


def _code(response) -> str | None:
    return response.json().get("code")


def _keys(value) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in _keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in _keys(v)}
    return set()


def _column(n: int, **fields) -> list[Task]:
    """``n`` задач; первая — самая новая (без рангов идёт первой, S2-01)."""
    tasks = [make_task(**fields) for _ in range(n)]
    base = timezone.now()
    for i, task in enumerate(tasks):
        Task.objects.filter(pk=task.pk).update(created_at=base - timedelta(minutes=i))
    return tasks


def _rank_rows(kind: str, board_id: int, tasks: list[Task]) -> list[str]:
    """Ранги строками ``BoardCardRank`` — в порядке ``tasks``."""
    ranks = board_rank.spread(len(tasks))
    for task, rank in zip(tasks, ranks):
        BoardCardRank.objects.create(board_kind=kind, board_id=board_id, task=task, rank=rank)
    return ranks


def _rank(kind: str, board_id: int, task) -> str | None:
    return (BoardCardRank.objects.filter(board_kind=kind, board_id=board_id, task=task)
            .values_list("rank", flat=True).first())


def _journal(task) -> list:
    return list(TaskActivity.objects.filter(task=task)
                .values_list("field_name", "old_value", "new_value", "actor_id"))


def _column_ids(headers, path: str, status: str) -> list[int]:
    response = Client().get(path, **headers)
    assert response.status_code == 200, response.content
    column = next(c for c in response.json()["columns"] if c["status"] == status)
    return [card["id"] for card in column["cards"]]


def _hr_off(monkeypatch):
    from apps.core import services as core_services

    real = core_services.service_status
    monkeypatch.setattr(core_services, "service_status",
                        lambda name: (False, "выключено") if name == "hr" else real(name))


# ── перестановка в колонке ───────────────────────────────────────────────

def test_reorder_ranks_between_neighbours_without_journal(org):
    a, b, c = _column(3, department_id=org.dev.id, status=Status.TODO)
    rank_a, rank_b = _rank_rows(DEPT, org.it.id, [a, b])
    response = _move(as_user(HEAD_IT), c.pk, _ref(DEPT, org.it.id), Status.TODO,
                     after_id=a.pk, before_id=b.pk)
    assert response.status_code == 200, response.content
    assert rank_a < _rank(DEPT, org.it.id, c) < rank_b
    assert _journal(c) == []
    assert response.json()["id"] == c.pk and response.json()["status"] == "todo"


def test_move_response_is_board_card_without_rank(org):
    a, c = _column(2, department_id=org.dev.id, status=Status.TODO)
    response = _move(as_user(HEAD_IT), c.pk, _ref(DEPT, org.it.id), Status.TODO,
                     after_id=a.pk)
    assert response.status_code == 200, response.content
    board = Client().get(f"{BASE}/boards/departments/{org.it.id}", **as_user(HEAD_IT)).json()
    card = next(card for col in board["columns"] for card in col["cards"] if card["id"] == c.pk)
    assert response.json() == card
    assert "rank" not in _keys(response.json())


def test_same_status_by_watcher_on_personal_board(org):
    """S2-27: тот же статус — чистая перестановка без ``can_progress``."""
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    add_watcher(task, OUTSIDER)
    response = _move(as_user(OUTSIDER), task.pk, _ref(PERSONAL), Status.TODO)
    assert response.status_code == 200, response.content
    assert _rank(PERSONAL, OUTSIDER, task) is not None
    assert _journal(task) == []


def test_reorder_does_not_touch_the_task_row(org):
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    before = Task.objects.get(pk=task.pk).updated_at
    assert _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id),
                 Status.TODO).status_code == 200
    assert Task.objects.get(pk=task.pk).updated_at == before


# ── смена статуса ────────────────────────────────────────────────────────

def _notes(task) -> list[tuple]:
    return [(recipient, actor, event, title.replace(task.key, "<key>"))
            for recipient, actor, event, title in
            Notification.objects.filter(target_type="task", target_id=str(task.pk))
            .values_list("recipient_id", "actor_id", "event", "title")]


def test_status_change_journals_and_notifies_like_patch(org):
    moved, patched = (make_task(department_id=org.dev.id, assignee_id=EMP_DEV,
                                status=Status.IN_PROGRESS) for _ in range(2))
    for task in (moved, patched):
        add_assignee(task, EMP_DEV)
    response = _move(as_user(HEAD_IT), moved.pk, _ref(DEPT, org.it.id), Status.IN_REVIEW)
    assert response.status_code == 200, response.content
    assert response.json()["status"] == "in_review"
    assert patch_json(Client(), f"{BASE}/tasks/{patched.pk}/", {"status": "in_review"},
                      **as_user(HEAD_IT)).status_code == 200
    assert _journal(moved) == [("status", "in_progress", "in_review", HEAD_IT)]
    assert _notes(moved) == _notes(patched) == [
        (EMP_DEV, HEAD_IT, "tasks.task",
         "Статус задачи <key> изменён: В работе → На ревью")]
    assert Task.objects.get(pk=moved.pk).status == Status.IN_REVIEW


def test_move_to_done_stamps_completion(org):
    task = make_task(department_id=org.dev.id, status=Status.IN_PROGRESS)
    assert _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id),
                 Status.DONE).status_code == 200
    task.refresh_from_db()
    assert task.completed_at is not None and task.progress_percent == 100


def test_forbidden_transition_is_400_with_allowed(org):
    task = make_task(department_id=org.dev.id, status=Status.BACKLOG)
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.DONE)
    assert response.status_code == 400
    assert _code(response) == "task_transition_invalid"
    assert response.json()["details"] == {"allowed": ["todo", "in_progress", "cancelled"]}
    task.refresh_from_db()
    assert task.status == Status.BACKLOG and _journal(task) == []
    assert not BoardCardRank.objects.filter(task=task).exists()


def test_status_moves_card_into_target_column(org):
    a, b = _column(2, department_id=org.dev.id, status=Status.IN_PROGRESS)
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.IN_PROGRESS,
                     after_id=a.pk, before_id=b.pk)
    assert response.status_code == 200, response.content
    assert _column_ids(as_user(HEAD_IT), f"{BASE}/boards/departments/{org.it.id}",
                       "in_progress") == [a.pk, task.pk, b.pk]


# ── права ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("status", [Status.TODO, Status.IN_PROGRESS])
def test_director_on_department_board_is_403(org, status):
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    response = _move(as_user(OD), task.pk, _ref(DEPT, org.it.id), status)
    assert (response.status_code, _code(response)) == (403, "task_move_forbidden")
    assert not BoardCardRank.objects.filter(task=task).exists()


def test_watcher_status_change_on_personal_board_is_403(org):
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    add_watcher(task, OUTSIDER)
    response = _move(as_user(OUTSIDER), task.pk, _ref(PERSONAL), Status.IN_PROGRESS)
    assert (response.status_code, _code(response)) == (403, "task_move_forbidden")
    task.refresh_from_db()
    assert task.status == Status.TODO


@pytest.mark.parametrize("where", ["department", "project"])
def test_head_reorders_subtree_task_without_participation(org, where):
    project = make_board("П-M1", department=org.it)
    task = make_task(department_id=org.dev.id, status=Status.TODO, project=project)
    board = _ref(DEPT, org.it.id) if where == "department" else _ref(PROJECT, project.pk)
    response = _move(as_user(HEAD_IT), task.pk, board, Status.TODO)
    assert response.status_code == 200, response.content


def test_head_on_project_board_outside_his_subtree_is_403(org):
    """Задача отдела ops, видимая главе it только связью-отправителем: прав
    она не даёт, владельцем доски он не является."""
    project = make_board("П-M2", department=org.it, owner_id=PM)
    task = make_task(department_id=org.ops.id, status=Status.TODO, project=project)
    TaskDepartmentLink.objects.create(task=task, department_id=org.it.id,
                                      kind=DepartmentLinkKind.ORIGIN)
    response = _move(as_user(HEAD_IT), task.pk, _ref(PROJECT, project.pk), Status.TODO)
    assert (response.status_code, _code(response)) == (403, "task_move_forbidden")


def test_project_board_owner_reorders_but_cannot_change_status(org):
    project = make_board("П-M3", members=(PM,), department=org.it, owner_id=PM)
    task = make_task(department_id=org.dev.id, status=Status.TODO, project=project)
    assert _move(as_user(PM), task.pk, _ref(PROJECT, project.pk),
                 Status.TODO).status_code == 200
    response = _move(as_user(PM), task.pk, _ref(PROJECT, project.pk), Status.IN_PROGRESS)
    assert (response.status_code, _code(response)) == (403, "task_move_forbidden")


def test_elevated_moves_anything(org):
    task = make_task(department_id=org.ops.id, status=Status.TODO)
    response = _move(as_elevated(), task.pk, _ref(DEPT, org.ops.id), Status.IN_PROGRESS)
    assert response.status_code == 200, response.content


@pytest.mark.parametrize(("user", "where", "expected"), FLAG_TABLE)
def test_can_flags_match_move(org, user, where, expected):
    """Флаги карточки доски (K2.2) — те же функции, что проверяют ``move``:
    ``can.reorder`` ⇔ перестановка 200, ``can.status`` ⇔ смена статуса 200."""
    project = make_board("П-F1", members=(PM,), department=org.it, owner_id=PM)
    task = make_task(department_id=org.dev.id, assignee_id=EMP_DEV, project=project,
                     status=Status.TODO)
    add_assignee(task, EMP_DEV)
    add_watcher(task, OUTSIDER)
    board = {"personal": _ref(PERSONAL), "dev": _ref(DEPT, org.dev.id),
             "it": _ref(DEPT, org.it.id), "project": _ref(PROJECT, project.pk)}[where]
    path = {"personal": f"{BASE}/boards/personal",
            "dev": f"{BASE}/boards/departments/{org.dev.id}",
            "it": f"{BASE}/boards/departments/{org.it.id}",
            "project": f"{BASE}/boards/projects/{project.pk}"}[where]
    headers = as_elevated() if user == ELEVATED else as_user(user)
    response = Client().get(path, **headers)
    can = next(card for col in response.json()["columns"] for card in col["cards"]
               if card["id"] == task.pk)["can"]
    reordered = _move(headers, task.pk, board, Status.TODO).status_code
    progressed = _move(headers, task.pk, board, Status.IN_PROGRESS).status_code
    assert (can["status"], can["reorder"]) == expected
    assert (progressed == 200, reordered == 200) == (can["status"], can["reorder"])
    assert {reordered, progressed} <= {200, 403}


# ── доска, задача, соседи ────────────────────────────────────────────────

def test_task_not_on_board_is_404(org):
    task = make_task(department_id=org.ops.id, reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, _ref(DEPT, org.it.id), Status.TODO)
    assert (response.status_code, _code(response)) == (404, "task_not_on_board")


def test_invisible_task_is_404(org):
    task = make_task(department_id=org.ops.id, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, _ref(PERSONAL), Status.TODO)
    assert response.status_code == 404
    assert _code(response) is None


def test_invisible_board_is_404(org):
    task = make_task(department_id=org.it.id, reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, _ref(DEPT, org.ops.id), Status.TODO)
    assert (response.status_code, _code(response)) == (404, "board_not_found")


def test_hr_off_department_board_is_503_first(org, monkeypatch):
    _hr_off(monkeypatch)
    response = _move(as_user(EMP_IT), 10 ** 9, _ref(DEPT, org.it.id), Status.TODO)
    assert (response.status_code, _code(response)) == (503, "service_disabled")


def test_stale_neighbours_answer_identical_409(org):
    """S2-20: другой столбец, невидимая карточка, карточка не с этой доски,
    несоседние в видимом порядке, обратный порядок, несуществующая — одно
    тело ответа байт в байт, без ``details`` и без рангов."""
    project = make_board("П-S1", department=org.it)
    a, b, c = _column(3, department_id=org.it.id, status=Status.TODO, project=project)
    hidden = make_task(department_id=org.ops.id, status=Status.TODO, project=project)
    other_column = make_task(department_id=org.it.id, status=Status.IN_PROGRESS,
                             project=project)
    off_board = make_task(department_id=org.it.id, status=Status.TODO)
    task = make_task(department_id=org.it.id, status=Status.TODO, project=project,
                     assignee_id=EMP_IT)
    board = _ref(PROJECT, project.pk)
    cases = [
        {"after_id": other_column.pk},
        {"before_id": other_column.pk},
        {"after_id": hidden.pk},
        {"after_id": off_board.pk},
        {"after_id": a.pk, "before_id": c.pk},
        {"after_id": c.pk, "before_id": a.pk},
        {"after_id": task.pk},
        {"after_id": 10 ** 9},
    ]
    bodies = []
    for neighbours in cases:
        response = _move(as_user(EMP_IT), task.pk, board, Status.TODO, **neighbours)
        assert response.status_code == 409, (neighbours, response.content)
        bodies.append(response.content)
    assert len(set(bodies)) == 1
    payload = _move(as_user(EMP_IT), task.pk, board, Status.TODO, after_id=hidden.pk).json()
    assert payload["code"] == "board_order_stale"
    assert "details" not in payload and "rank" not in _keys(payload)
    assert not BoardCardRank.objects.filter(task=task).exists()
    assert b  # соседи a и c разделены видимой b


def test_stale_neighbours_do_not_change_status(org):
    a = make_task(department_id=org.dev.id, status=Status.TODO)
    task = make_task(department_id=org.dev.id, status=Status.IN_PROGRESS)
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.IN_REVIEW,
                     after_id=a.pk)
    assert response.status_code == 409
    task.refresh_from_db()
    assert task.status == Status.IN_PROGRESS and _journal(task) == []


def test_insert_skips_rank_of_invisible_card_between_visible_neighbours(org):
    """S2-05, S2-19: ранг — до следующей карточки ПОЛНОГО порядка, поэтому
    вставка не совпадает с рангом скрытой карточки между видимыми соседями."""
    project = make_board("П-S2", department=org.it)
    a = make_task(department_id=org.it.id, status=Status.TODO, project=project)
    hidden = make_task(department_id=org.ops.id, status=Status.TODO, project=project)
    b = make_task(department_id=org.it.id, status=Status.TODO, project=project)
    rank_a, rank_hidden, _ = _rank_rows(PROJECT, project.pk, [a, hidden, b])
    task = make_task(department_id=org.it.id, status=Status.TODO, project=project,
                     assignee_id=EMP_IT)
    response = _move(as_user(EMP_IT), task.pk, _ref(PROJECT, project.pk), Status.TODO,
                     after_id=a.pk, before_id=b.pk)
    assert response.status_code == 200, response.content
    assert rank_a < _rank(PROJECT, project.pk, task) < rank_hidden


def test_before_only_anchors_on_full_order_predecessor(org):
    """Только ``before_id``: якорь — карточка перед ней в полном порядке,
    даже невидимая вызывающему."""
    project = make_board("П-S3", department=org.it)
    hidden = make_task(department_id=org.ops.id, status=Status.TODO, project=project)
    b = make_task(department_id=org.it.id, status=Status.TODO, project=project)
    rank_hidden, rank_b = _rank_rows(PROJECT, project.pk, [hidden, b])
    task = make_task(department_id=org.it.id, status=Status.TODO, project=project,
                     assignee_id=EMP_IT)
    response = _move(as_user(EMP_IT), task.pk, _ref(PROJECT, project.pk), Status.TODO,
                     before_id=b.pk)
    assert response.status_code == 200, response.content
    assert rank_hidden < _rank(PROJECT, project.pk, task) < rank_b


# ── материализация, перебалансировка ─────────────────────────────────────

def test_first_reorder_materializes_only_up_to_anchor(org):
    cards = _column(5, department_id=org.dev.id, status=Status.TODO)
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    Task.objects.filter(pk=task.pk).update(created_at=timezone.now() - timedelta(days=1))
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.TODO,
                     after_id=cards[1].pk, before_id=cards[2].pk)
    assert response.status_code == 200, response.content
    ranked = set(BoardCardRank.objects.filter(board_kind=DEPT, board_id=org.it.id)
                 .values_list("task_id", flat=True))
    assert ranked == {cards[0].pk, cards[1].pk, task.pk}
    assert _column_ids(as_user(HEAD_IT), f"{BASE}/boards/departments/{org.it.id}", "todo") == [
        cards[0].pk, cards[1].pk, task.pk, cards[2].pk, cards[3].pk, cards[4].pk]


def test_move_into_empty_column(org):
    """Колонка без других карточек: якоря нет, ранг — между краями."""
    task = make_task(department_id=org.dev.id, status=Status.TODO)
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.TODO)
    assert response.status_code == 200, response.content
    assert list(BoardCardRank.objects.filter(board_kind=DEPT, board_id=org.it.id)
                .values_list("task_id", flat=True)) == [task.pk]
    assert _column_ids(as_user(HEAD_IT), f"{BASE}/boards/departments/{org.it.id}",
                       "todo") == [task.pk]


def test_move_without_neighbours_goes_to_column_end(org):
    cards = _column(3, department_id=org.dev.id, status=Status.TODO)
    task = make_task(department_id=org.dev.id, status=Status.IN_PROGRESS)
    response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.TODO)
    assert response.status_code == 200, response.content
    assert _column_ids(as_user(HEAD_IT), f"{BASE}/boards/departments/{org.it.id}",
                       "todo") == [*(c.pk for c in cards), task.pk]


def test_hundred_inserts_in_one_place_rebalance_keep_order(org, monkeypatch):
    """Сто вставок сразу под A: ранг растёт, у предела длины колонка
    перебалансируется, порядок цел. Предел опущен, чтобы до него дойти за
    сто вставок (настоящий ``MAX_LEN`` — через ~250)."""
    monkeypatch.setattr(board_rank, "MAX_LEN", 6)
    calls = []
    real = board_rank.rebalance
    monkeypatch.setattr(board_rank, "rebalance",
                        lambda *args: calls.append(len(args[2])) or real(*args))
    a, b = _column(2, department_id=org.dev.id, status=Status.TODO)
    _rank_rows(DEPT, org.it.id, [a, b])
    inserted = make_tasks(100, department_id=org.dev.id, status=Status.TODO)
    headers = as_user(HEAD_IT)
    for task in inserted:
        response = _move(headers, task.pk, _ref(DEPT, org.it.id), Status.TODO, after_id=a.pk)
        assert response.status_code == 200, response.content
    assert calls, "перебалансировки не было"
    ranks = dict(BoardCardRank.objects.filter(board_kind=DEPT, board_id=org.it.id)
                 .values_list("task_id", "rank"))
    assert max(len(rank) for rank in ranks.values()) <= 6
    expected = [a.pk, *(t.pk for t in reversed(inserted)), b.pk]
    assert sorted(ranks, key=ranks.get) == expected
    assert _column_ids(headers, f"{BASE}/boards/departments/{org.it.id}", "todo") == expected


def test_two_consecutive_inserts_with_same_neighbours_get_distinct_ranks(org):
    a, b = _column(2, department_id=org.dev.id, status=Status.TODO)
    rank_a, rank_b = _rank_rows(DEPT, org.it.id, [a, b])
    x, y = (make_task(department_id=org.dev.id, status=Status.TODO) for _ in range(2))
    for task in (x, y):
        response = _move(as_user(HEAD_IT), task.pk, _ref(DEPT, org.it.id), Status.TODO,
                         after_id=a.pk)
        assert response.status_code == 200, response.content
    rank_x, rank_y = _rank(DEPT, org.it.id, x), _rank(DEPT, org.it.id, y)
    assert rank_x != rank_y
    assert rank_a < rank_x < rank_b and rank_a < rank_y < rank_b
    # Пара a/b больше не соседняя: между ними видны x и y.
    stale = _move(as_user(HEAD_IT), x.pk, _ref(DEPT, org.it.id), Status.TODO,
                  after_id=a.pk, before_id=b.pk)
    assert stale.status_code == 409


def test_equal_neighbour_ranks_after_patch_rebalance_not_409(org):
    """S2-23: после ``PATCH status`` карточка несёт свой ранг в новую колонку;
    соседи с равными рангами — перебалансировка и 200, а не вечный 409."""
    headers = as_user(HEAD_IT)
    board = _ref(DEPT, org.it.id)
    x = make_task(department_id=org.dev.id, status=Status.TODO)
    y = make_task(department_id=org.dev.id, status=Status.IN_PROGRESS)
    assert _move(headers, x.pk, board, Status.TODO).status_code == 200
    assert _move(headers, y.pk, board, Status.IN_PROGRESS).status_code == 200
    assert _rank(DEPT, org.it.id, x) == _rank(DEPT, org.it.id, y)
    assert patch_json(Client(), f"{BASE}/tasks/{y.pk}/", {"status": "todo"},
                      **headers).status_code == 200
    first, second = _column_ids(headers, f"{BASE}/boards/departments/{org.it.id}", "todo")
    z = make_task(department_id=org.dev.id, status=Status.TODO)
    response = _move(headers, z.pk, board, Status.TODO, after_id=first, before_id=second)
    assert response.status_code == 200, response.content
    ranks = [_rank(DEPT, org.it.id, pk) for pk in (first, z.pk, second)]
    assert ranks[0] < ranks[1] < ranks[2]
    assert _column_ids(headers, f"{BASE}/boards/departments/{org.it.id}", "todo") == [
        first, z.pk, second]


# ── тело запроса ─────────────────────────────────────────────────────────

def test_personal_board_with_id_is_422(org):
    task = make_task(reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, {"kind": "personal", "id": EMP_IT}, Status.TODO)
    assert response.status_code == 422, response.content


def test_department_board_without_id_is_422(org):
    task = make_task(reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, {"kind": "department"}, Status.TODO)
    assert response.status_code == 422, response.content


@pytest.mark.parametrize("extra", [{"rank": "V"}, {"position": 0}])
def test_extra_body_field_is_422(org, extra):
    task = make_task(reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, _ref(PERSONAL), Status.TODO, **extra)
    assert response.status_code == 422, response.content


def test_extra_board_field_is_422(org):
    task = make_task(reporter_id=EMP_IT, status=Status.TODO)
    response = _move(as_user(EMP_IT), task.pk, {"kind": "personal", "user_id": 5},
                     Status.TODO)
    assert response.status_code == 422, response.content


def test_move_path_without_slash_and_with_slash(org):
    task = make_task(reporter_id=EMP_IT, status=Status.TODO)
    body = {"board": _ref(PERSONAL), "status": "todo"}
    for path in (f"{BASE}/tasks/{task.pk}/move", f"{BASE}/tasks/{task.pk}/move/"):
        assert post_json(Client(), path, body, **as_user(EMP_IT)).status_code == 200


# ── параллельные записи ──────────────────────────────────────────────────

def _run_parallel(calls) -> list:
    """Запросы в потоках; поток, не закончивший за 30 с, — провал (взаимная
    блокировка не должна вешать прогон)."""
    results: list = [None] * len(calls)

    def run(i, call):
        try:
            results[i] = call()
        except Exception as exc:          # провал потока — в результат
            results[i] = exc
        finally:
            connection.close()

    threads = [threading.Thread(target=run, args=(i, call)) for i, call in enumerate(calls)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert not any(thread.is_alive() for thread in threads), "поток завис"
    return results


@pytest.mark.django_db(transaction=True)
def test_parallel_moves_into_one_gap_get_distinct_ranks():
    org = make_org()
    a, b = _column(2, department_id=org.dev.id, status=Status.TODO)
    rank_a, rank_b = _rank_rows(DEPT, org.it.id, [a, b])
    x, y = (make_task(department_id=org.dev.id, status=Status.TODO) for _ in range(2))
    headers = as_user(HEAD_IT)
    barrier = threading.Barrier(2, timeout=10)

    def call(task):
        def go():
            barrier.wait()
            return _move(headers, task.pk, _ref(DEPT, org.it.id), Status.TODO,
                         after_id=a.pk).status_code
        return go

    assert _run_parallel([call(x), call(y)]) == [200, 200]
    rank_x, rank_y = _rank(DEPT, org.it.id, x), _rank(DEPT, org.it.id, y)
    assert rank_x != rank_y
    assert rank_a < rank_x < rank_b and rank_a < rank_y < rank_b


@pytest.mark.django_db(transaction=True)
def test_parallel_moves_on_parent_and_child_boards_do_not_deadlock(monkeypatch):
    """S2-22: доски ``it`` и ``it.dev`` над общими задачами, порядок обратный.
    Оба потока держат блокировку своей задачи одновременно (барьер после неё)
    и вставляют ранг соседней — ``FOR NO KEY UPDATE`` с ``FOR KEY SHARE``
    вставки не конфликтует; с ``FOR UPDATE`` это взаимная блокировка."""
    org = make_org()
    x, y = _column(2, department_id=org.dev.id, status=Status.TODO)
    headers = as_user(HEAD_IT)
    barrier = threading.Barrier(2, timeout=10)
    real = board_move._lock_task

    def locked(task_id):
        task = real(task_id)
        barrier.wait()
        return task

    monkeypatch.setattr(board_move, "_lock_task", locked)

    def call(board_id, task, after):
        return lambda: _move(headers, task.pk, _ref(DEPT, board_id), Status.TODO,
                             after_id=after.pk).status_code

    results = _run_parallel([call(org.it.id, x, y), call(org.dev.id, y, x)])
    assert results == [200, 200]
    assert _rank(DEPT, org.it.id, y) < _rank(DEPT, org.it.id, x)
    assert _rank(DEPT, org.dev.id, x) < _rank(DEPT, org.dev.id, y)
